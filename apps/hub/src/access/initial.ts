import {
  DEFAULT_ROLES,
  LEGACY_ROLE_NAMES,
  newId,
  RETIRED_ROLES,
  ROLE_KEYS,
  type RoleKey,
} from '@pos/core'
import { inTransaction, type SqliteDatabase } from '@pos/db'
import { insertVersioned, SYSTEM, updateVersioned } from './records'
import { generatePassword } from './secrets'
import type { AccessService } from './service'

// The minimum for a freshly installed hub to work: the restaurant, its location, the default
// roles and an admin. Running it again does not duplicate anything.

const TIME_ZONE = 'America/Bogota'

/** The hub's restaurant; if there is none, creates it with its main location. */
export function ensureRestaurant(db: SqliteDatabase, now: string): string {
  const existing = db
    .prepare('SELECT id FROM restaurants WHERE active = 1 ORDER BY created_at, id LIMIT 1')
    .get()
  if (existing) return String(existing.id)

  return inTransaction(db, () => {
    // The version counter requires the restaurant to exist: this first record takes version 1.
    const id = newId()
    db.prepare(
      `INSERT INTO restaurants (id, restaurant_id, created_at, updated_at, version, name, config)
       VALUES (?, ?, ?, ?, 1, 'Mi restaurante', '{}')`,
    ).run(id, id, now, now)
    db.prepare("INSERT INTO counters (restaurant_id, name, value) VALUES (?, 'catalog', 1)").run(id)
    insertVersioned(
      db,
      'locations',
      id,
      { name: 'Principal', address: null, time_zone: TIME_ZONE },
      SYSTEM,
      now,
    )
    return id
  })
}

/**
 * The default roles, recognized by their key (`roles.system_key`, ADR-019). A hub from before
 * ADR-013 converts its own: Contador becomes Reportes, and Gerente and Cocina remain as the
 * restaurant's own roles, with their permissions and their people. A hub from before ADR-019 gets
 * the key of each built-in role from its old name, its «Administrador» becomes «Administrador del
 * sistema», and it gets the Supervisor role.
 */
export function ensureRoles(
  db: SqliteDatabase,
  restaurantId: string,
  now: string,
): Record<RoleKey, string> {
  return inTransaction(db, () => {
    const findSystemRole = (name: string) =>
      db
        .prepare(
          'SELECT id FROM roles WHERE restaurant_id = ? AND system = 1 AND hidden = 0 AND name = ? ORDER BY created_at LIMIT 1',
        )
        .get(restaurantId, name)
    const findByKey = (key: RoleKey) =>
      db
        .prepare('SELECT id, name FROM roles WHERE restaurant_id = ? AND system_key = ?')
        .get(restaurantId, key)
    for (const [oldName, fresh] of Object.entries(RETIRED_ROLES.rename)) {
      const role = findSystemRole(oldName)
      if (role && !findSystemRole(fresh) && !findByKey('reports'))
        updateVersioned(db, 'roles', restaurantId, String(role.id), { name: fresh }, SYSTEM, now)
    }
    for (const name of RETIRED_ROLES.toCustom) {
      const role = findSystemRole(name)
      if (role)
        updateVersioned(db, 'roles', restaurantId, String(role.id), { system: 0 }, SYSTEM, now)
    }

    const roles = {} as Record<RoleKey, string>
    for (const key of ROLE_KEYS) {
      const role = DEFAULT_ROLES[key]
      let existing = findByKey(key)
      if (!existing) {
        // A built-in role from before ADR-019, by the name it had (or the current one).
        const old = findSystemRole(LEGACY_ROLE_NAMES[key]) ?? findSystemRole(role.name)
        if (old) {
          updateVersioned(
            db,
            'roles',
            restaurantId,
            String(old.id),
            { system_key: key },
            SYSTEM,
            now,
          )
          existing = findByKey(key)
        }
      }
      if (existing) {
        // ADR-019: «Administrador» is «Administrador del sistema» (once: a later name is kept).
        if (key === 'admin' && existing.name === LEGACY_ROLE_NAMES.admin)
          updateVersioned(
            db,
            'roles',
            restaurantId,
            String(existing.id),
            { name: role.name },
            SYSTEM,
            now,
          )
        roles[key] = String(existing.id)
        continue
      }
      const roleId = insertVersioned(
        db,
        'roles',
        restaurantId,
        { name: role.name, system: 1, system_key: key },
        SYSTEM,
        now,
      )
      for (const permission of role.permissions)
        insertVersioned(
          db,
          'role_permissions',
          restaurantId,
          { role_id: roleId, permission },
          SYSTEM,
          now,
        )
      roles[key] = roleId
    }
    grantOnce(db, restaurantId, roles.admin, 'remote_access', REMOTE_ACCESS_GRANTED, now)
    grantOnce(db, restaurantId, roles.admin, 'authorize_remotely', AUTHORIZE_REMOTELY_GRANTED, now)
    return roles
  })
}

/** Local counter (`counters`, 1 = done): the one-time grant of `remote_access` already happened. */
export const REMOTE_ACCESS_GRANTED = 'remote_access_granted'

/** Local counter: the one-time grant of `authorize_remotely` (task 1.11d) already happened. */
export const AUTHORIZE_REMOTELY_GRANTED = 'authorize_remotely_granted'

/**
 * A permission that came after the restaurant was created goes to the Administrador del sistema
 * once: «Entrar desde fuera del local» (the cloud panel, ADR-017) and «Autorizar a distancia»
 * (ADR-020). A new restaurant's role already has them (`DEFAULT_ROLES`). If the admin takes one
 * away afterwards, it is not given back: the row stays archived and the counter says the grant
 * was already made.
 */
function grantOnce(
  db: SqliteDatabase,
  restaurantId: string,
  adminRole: string,
  permission: string,
  counter: string,
  now: string,
) {
  const done = db
    .prepare('SELECT 1 FROM counters WHERE restaurant_id = ? AND name = ?')
    .get(restaurantId, counter)
  if (done) return
  const row = db
    .prepare('SELECT 1 FROM role_permissions WHERE role_id = ? AND permission = ?')
    .get(adminRole, permission)
  if (!row)
    insertVersioned(
      db,
      'role_permissions',
      restaurantId,
      { role_id: adminRole, permission },
      SYSTEM,
      now,
    )
  db.prepare('INSERT INTO counters (restaurant_id, name, value) VALUES (?, ?, 1)').run(
    restaurantId,
    counter,
  )
}

/** Username the admin who creates the hub signs in with. */
export const ADMIN_USERNAME = 'admin'

export interface Admin {
  /** Always null since ADR-019: the system administrator has no PIN. Kept for the window's text. */
  pin: string | null
  /** New username and password, if they were created in this startup. */
  user: string | null
  password: string | null
  alerts: string[]
}

/**
 * If no active user can manage users, creates the «Administrador del sistema» with a username and
 * password (a hub created without the cloud, as in development: one installed from the cloud gets
 * its admin with the account's email, `install.ts`). If the PIN key is new but there were already
 * PINs stored the old way (the key was lost), they no longer work: it alerts that they must be
 * regenerated. An admin from before ADR-013, who signed in with a PIN, gets a username and password.
 */
export function ensureAdmin(
  db: SqliteDatabase,
  access: AccessService,
  adminRole: string,
  newKey: boolean,
): Admin {
  const restaurantId = access.restaurant
  // Someone who can manage users, with or without a password (one from before ADR-013 has none).
  const admin = db
    .prepare(
      `SELECT u.id FROM users u
       JOIN roles r ON r.id = u.role_id AND r.active = 1
       JOIN role_permissions rp ON rp.role_id = r.id AND rp.active = 1 AND rp.permission = 'manage_users'
       WHERE u.restaurant_id = ? AND u.active = 1
       ORDER BY u.created_at, u.id LIMIT 1`,
    )
    .get(restaurantId)
  if (!admin) {
    const password = generatePassword()
    access.createUser({
      name: 'Administrador del sistema',
      roleId: adminRole,
      user: ADMIN_USERNAME,
      password,
    })
    return { pin: null, user: ADMIN_USERNAME, password, alerts: [] }
  }
  const result: Admin = { pin: null, user: null, password: null, alerts: [] }
  const adminId = String(admin.id)
  // Since task 1.12 the PINs are verifiers that do not depend on the key: only those still stored
  // as the old HMAC, which this new key cannot open, are lost.
  if (newKey && access.unconvertedPins() > 0)
    result.alerts.push(
      'The PIN key is missing (was the database restored without it?). The old PINs no longer work:',
      "regenerate each person's PIN in «Personal y roles».",
    )
  if (!access.hasPassword(adminId)) {
    const user = freeUsername(db, restaurantId, ADMIN_USERNAME)
    const password = generatePassword()
    access.assignPassword(adminId, user, password)
    result.user = user
    result.password = password
    result.alerts.push(
      'From now on the admin signs in at the register with a username and password; give them their email in «Personal y roles».',
    )
  }
  return result
}

/** `admin`, or `admin2`, `admin3`… if someone else already has it. */
function freeUsername(db: SqliteDatabase, restaurantId: string, base: string): string {
  for (let i = 1; ; i++) {
    const name = i === 1 ? base : `${base}${i}`
    const taken = db
      .prepare(
        'SELECT 1 FROM user_credentials WHERE restaurant_id = ? AND username = ? AND current = 1',
      )
      .get(restaurantId, name)
    if (!taken) return name
  }
}
