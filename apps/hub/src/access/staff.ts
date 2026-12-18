import {
  EMAIL_PERMISSIONS,
  isPermission,
  normalizeEmail,
  PERMISSION_DESCRIPTIONS,
  PERMISSIONS,
  type Permission,
} from '@pos/core'
import { inTransaction, type SqliteDatabase } from '@pos/db'
import { type Author, insertVersioned, updateVersioned } from './records'
import { type AccessService, type AccountLink, DataError } from './service'

// Staff and roles (task 1.3b, ADR-013, ADR-019): the admin creates roles, decides which permissions
// each one has and adds each person: waiters and supervisors with a PIN, everyone else with the
// email of their Faro account and a temporary password. Everything is per restaurant. Two rules
// protect the location:
// - there is always at least one active person who can manage staff, with email (or a username
//   from before), otherwise nobody could get back into this screen;
// - default roles are not renamed or archived, but their permissions can be changed.

export class StaffError extends Error {}

export interface StaffRole {
  id: string
  name: string
  /** Default role: it is not renamed or archived. */
  system: boolean
  active: boolean
  permissions: Permission[]
  /** How many active people have it. */
  people: number
}

export interface StaffMember {
  id: string
  name: string
  roleId: string
  active: boolean
  /** The username they sign in to the register with (from before ADR-019); usually `null`. */
  user: string | null
  /** The email of their Faro account; `null` if they sign in with their PIN (or a username). */
  email: string | null
  /** How their Faro account stands with the cloud (`local` without email). */
  account: AccountLink
  /** They have a temporary password and must put their own. */
  mustChangePassword: boolean
  /** They have a temporary password that works only on this PC (set without internet). */
  onlyThisPc: boolean
  /** Blocked in the restaurant (task 1.11d): who, when and why; `null` if not. */
  blocked: { at: string; by: string | null; byName: string | null; reason: string } | null
}

export interface StaffDevice {
  id: string
  name: string
  type: string
  registeredAt: string | null
  revokedAt: string | null
  /** Last use of a session on that device, and whose. */
  lastUsed: string | null
  lastPerson: string | null
}

const NAME_MAX_LENGTH = 60

function validName(name: string, what: string): string {
  const n = name.trim()
  if (n.length === 0 || n.length > NAME_MAX_LENGTH)
    throw new StaffError(`El nombre ${what} debe tener entre 1 y ${NAME_MAX_LENGTH} letras`)
  return n
}

/** What the staff screen sees: all roles and people, archived ones included. */
export function readStaff(
  db: SqliteDatabase,
  restaurantId: string,
  access: AccessService,
): { roles: StaffRole[]; people: StaffMember[]; devices: StaffDevice[] } {
  const roles = db
    .prepare(
      `SELECT r.id, r.name, r.system, r.active,
         (SELECT count(*) FROM users u WHERE u.role_id = r.id AND u.active = 1) AS people
       FROM roles r WHERE r.restaurant_id = ? AND r.hidden = 0
       ORDER BY r.system DESC, r.created_at, r.id`,
    )
    .all(restaurantId)
    .map((f) => ({
      id: String(f.id),
      name: String(f.name),
      system: f.system === 1,
      active: f.active === 1,
      permissions: rolePermissions(db, String(f.id)),
      people: Number(f.people),
    }))
  const people = db
    .prepare(
      // The technical users of kitchen screens are not people (ADR-015).
      `SELECT u.id, u.name, u.role_id, u.active, u.blocked_at, u.blocked_by, u.blocked_reason,
              b.name AS blocked_by_name
       FROM users u LEFT JOIN users b ON b.id = u.blocked_by
       WHERE u.restaurant_id = ? AND u.screen = 0 ORDER BY u.active DESC, u.name, u.id`,
    )
    .all(restaurantId)
    .map((f) => {
      const id = String(f.id)
      const account = access.accountOf(id)
      return {
        id,
        name: String(f.name),
        roleId: String(f.role_id),
        active: f.active === 1,
        user: access.userOf(id),
        email: access.emailOf(id),
        account: account.link,
        mustChangePassword: account.mustChange,
        onlyThisPc: account.onlyThisPc,
        blocked:
          f.blocked_at === null
            ? null
            : {
                at: String(f.blocked_at),
                by: f.blocked_by === null ? null : String(f.blocked_by),
                byName: f.blocked_by_name === null ? null : String(f.blocked_by_name),
                reason: String(f.blocked_reason),
              },
      }
    })
  // Devices, most recently used first: the lost one is usually one that is not in use.
  const devices = db
    .prepare(
      `SELECT d.id, d.name, d.type, d.paired_at, d.revoked_at, s.last_used, u.name AS person
       FROM devices d
       LEFT JOIN sessions s ON s.id = (
         SELECT id FROM sessions WHERE device_id = d.id ORDER BY last_used DESC LIMIT 1)
       LEFT JOIN users u ON u.id = s.user_id
       WHERE d.restaurant_id = ? AND d.active = 1
       ORDER BY d.revoked_at IS NOT NULL, coalesce(s.last_used, d.paired_at) DESC`,
    )
    .all(restaurantId)
    .map((f) => ({
      id: String(f.id),
      name: String(f.name),
      type: String(f.type),
      registeredAt: f.paired_at === null ? null : String(f.paired_at),
      revokedAt: f.revoked_at === null ? null : String(f.revoked_at),
      lastUsed: f.last_used === null ? null : String(f.last_used),
      lastPerson: f.person === null ? null : String(f.person),
    }))
  return { roles, people, devices }
}

function rolePermissions(db: SqliteDatabase, roleId: string): Permission[] {
  return db
    .prepare(
      'SELECT permission FROM role_permissions WHERE role_id = ? AND active = 1 ORDER BY permission',
    )
    .all(roleId)
    .map((f) => String(f.permission))
    .filter(isPermission)
}

/** Creates a role or changes its name, its permissions or whether it is active. Returns its id. */
export function saveRole(
  db: SqliteDatabase,
  restaurantId: string,
  access: AccessService,
  data: { id?: string; name: string; permissions: readonly string[]; active?: boolean },
  author: Author,
  now: string,
): string {
  const name = validName(data.name, 'del rol')
  const permissions = [...new Set(data.permissions)]
  const unknown = permissions.find((p) => !isPermission(p))
  if (unknown) throw new StaffError(`Permiso desconocido: ${unknown}`)

  return inTransaction(db, () => {
    const current = data.id
      ? db
          .prepare('SELECT * FROM roles WHERE restaurant_id = ? AND id = ?')
          .get(restaurantId, data.id)
      : undefined
    if (data.id && !current) throw new StaffError('Ese rol no existe')
    if (current?.hidden === 1) throw new StaffError('Ese rol no existe')
    const active = data.active ?? (current ? current.active === 1 : true)
    if (current?.system === 1) {
      if (name !== current.name)
        throw new StaffError('Los roles de fábrica no se renombran: crea uno nuevo')
      if (!active) throw new StaffError('Los roles de fábrica no se archivan')
    }
    if (active) {
      const duplicate = db
        .prepare('SELECT id, name FROM roles WHERE restaurant_id = ? AND active = 1 AND hidden = 0')
        .all(restaurantId)
        .find(
          (f) =>
            f.id !== data.id &&
            String(f.name).toLocaleLowerCase('es') === name.toLocaleLowerCase('es'),
        )
      if (duplicate) throw new StaffError(`Ya hay un rol que se llama «${duplicate.name}»`)
    }

    let roleId: string
    if (current) {
      roleId = String(current.id)
      if (!active && current.active === 1) {
        const people = db
          .prepare('SELECT count(*) AS n FROM users WHERE role_id = ? AND active = 1')
          .get(roleId)
        if (Number(people?.n) > 0)
          throw new StaffError('Ese rol tiene personas: pásalas a otro rol antes de archivarlo')
      }
      if (name !== current.name || active !== (current.active === 1))
        updateVersioned(
          db,
          'roles',
          restaurantId,
          roleId,
          { name, active: active ? 1 : 0 },
          author,
          now,
        )
    } else {
      roleId = insertVersioned(db, 'roles', restaurantId, { name, system: 0 }, author, now)
    }

    // A removed permission is archived; if it is given again, the same row is reactivated.
    const rows = db
      .prepare('SELECT id, permission, active FROM role_permissions WHERE role_id = ?')
      .all(roleId)
    for (const permission of PERMISSIONS) {
      const row = rows.find((f) => f.permission === permission)
      const wants = permissions.includes(permission)
      if (!row) {
        if (wants)
          insertVersioned(
            db,
            'role_permissions',
            restaurantId,
            { role_id: roleId, permission },
            author,
            now,
          )
      } else if (wants !== (row.active === 1)) {
        updateVersioned(
          db,
          'role_permissions',
          restaurantId,
          String(row.id),
          { active: wants ? 1 : 0 },
          author,
          now,
        )
      }
    }
    const roleUsers = db
      .prepare('SELECT id FROM users WHERE role_id = ? AND active = 1')
      .all(roleId)
      .map((f) => String(f.id))
    requireEmail(db, restaurantId, access, roleUsers)
    requireAdmin(db, restaurantId)
    return roleId
  })
}

/**
 * How a person signs in: with their PIN (waiters and supervisors), or with the email of their Faro
 * account (ADR-019) and a temporary password the admin gives them. `password` keeps a username
 * from before ADR-019 as it is (or changes its password): nobody new gets one.
 */
export type StaffMemberAccess =
  | { type: 'pin' }
  | { type: 'email'; email: string; password?: string }
  | { type: 'password'; user: string; password?: string }

const NO_NEW_USERNAMES = 'Ahora se entra con correo: ponle a esta persona su correo'

/**
 * Creates a person or changes their name, role, how they sign in or whether they are active.
 * Returns their id and the PIN if it is new or was regenerated (the PIN is shown only this time).
 * Changing the role or how they sign in closes their sessions, so their device asks them to sign
 * in again with the new one.
 */
export function saveStaffMember(
  db: SqliteDatabase,
  restaurantId: string,
  access: AccessService,
  data: {
    id?: string
    name: string
    roleId: string
    active?: boolean
    access?: StaffMemberAccess
    regeneratePin?: boolean
  },
  author: Author,
  now: string,
): { userId: string; pin: string | null } {
  const name = validName(data.name, 'de la persona')
  return inTransaction(db, () => {
    const role = db
      .prepare('SELECT active FROM roles WHERE restaurant_id = ? AND id = ? AND hidden = 0')
      .get(restaurantId, data.roleId)
    if (!role) throw new StaffError('Ese rol no existe')

    const current = data.id
      ? db
          .prepare('SELECT * FROM users WHERE restaurant_id = ? AND id = ?')
          .get(restaurantId, data.id)
      : undefined
    if (data.id && (!current || current.screen === 1)) throw new StaffError('Esa persona no existe')
    const active = data.active ?? (current ? current.active === 1 : true)
    if (active && role.active !== 1) throw new StaffError('Ese rol está archivado')

    // Only data errors (email taken, short password) are shown as is.
    const withError = <T>(job: () => T): T => {
      try {
        return job()
      } catch (e) {
        throw e instanceof DataError ? new StaffError(e.message) : e
      }
    }

    if (!current) {
      const signInMethod = data.access ?? { type: 'pin' }
      if (signInMethod.type === 'password') throw new StaffError(NO_NEW_USERNAMES)
      if (signInMethod.type === 'email' && !signInMethod.password)
        throw new StaffError('Escribe una contraseña temporal para esta persona')
      const { userId, pin } = withError(() =>
        access.insertUser(
          {
            name,
            roleId: data.roleId,
            ...(signInMethod.type === 'email'
              ? { email: signInMethod.email, password: signInMethod.password }
              : {}),
          },
          author,
        ),
      )
      requireEmail(db, restaurantId, access, [userId])
      requireAdmin(db, restaurantId)
      return { userId, pin }
    }

    const userId = String(current.id)
    const changesRole = data.roleId !== current.role_id

    // How they sign in goes first: so when reactivating them, their email or username no longer
    // clashes with someone else's.
    let newPin: string | null = null
    const signInMethod = data.access
    if (signInMethod?.type === 'pin' && access.hasPassword(userId))
      newPin = access.removePassword(userId)
    if (signInMethod?.type === 'email') {
      const currentEmail = access.emailOf(userId)
      const sameEmail = currentEmail !== null && normalizeEmail(signInMethod.email) === currentEmail
      if (!sameEmail) {
        if (!signInMethod.password)
          throw new StaffError('Escribe una contraseña temporal para esta persona')
        withError(() =>
          access.assignEmail(userId, signInMethod.email, signInMethod.password as string),
        )
      } else if (signInMethod.password) {
        // A new temporary password before the account went up: only on this PC so far.
        if (access.accountOf(userId).link !== 'pending')
          throw new StaffError(
            'Su cuenta ya está en Faro: para darle una contraseña temporal usa «Restablecer contraseña»',
          )
        withError(() =>
          access.assignEmail(userId, currentEmail as string, signInMethod.password as string),
        )
      }
    }
    if (signInMethod?.type === 'password') {
      const currentUser = access.userOf(userId)
      if (currentUser === null || signInMethod.user.trim().toLowerCase() !== currentUser)
        throw new StaffError(NO_NEW_USERNAMES)
      if (signInMethod.password)
        withError(() =>
          access.setPassword(userId, signInMethod.user, signInMethod.password as string),
        )
    }

    // While they were archived, their PIN, email or username may have gone to someone else: the PIN
    // is swapped for a free one; the email or username must be changed by whoever reactivates them.
    if (active && current.active !== 1) {
      const clashes = (column: 'pin_hash' | 'username' | 'email') =>
        db
          .prepare(
            `SELECT 1 FROM user_credentials esta JOIN user_credentials otra
               ON otra.restaurant_id = esta.restaurant_id AND otra.${column} = esta.${column}
             WHERE esta.user_id = ? AND otra.current = 1 AND otra.user_id <> esta.user_id`,
          )
          .get(userId) !== undefined
      if (clashes('email'))
        throw new StaffError(
          `Su correo «${access.emailOf(userId)}» ya lo tiene otra persona: ponle otro, con una contraseña temporal`,
        )
      if (clashes('username'))
        throw new StaffError(
          `Su usuario «${access.userOf(userId)}» ya lo tiene otra persona: ponle su correo, con una contraseña temporal`,
        )
      if (clashes('pin_hash')) newPin = access.regeneratePin(userId)
    }

    if (name !== current.name || changesRole || active !== (current.active === 1))
      updateVersioned(
        db,
        'users',
        restaurantId,
        userId,
        { name, role_id: data.roleId, active: active ? 1 : 0 },
        author,
        now,
      )
    if (changesRole || !active) closeSessionsOf(db, restaurantId, userId, now)

    if (data.regeneratePin && access.hasPassword(userId))
      throw new StaffError('Esta persona entra con correo: no tiene PIN')
    const pin = data.regeneratePin ? access.regeneratePin(userId) : newPin
    requireEmail(db, restaurantId, access, [userId])
    requireAdmin(db, restaurantId)
    return { userId, pin }
  })
}

/** Closes every open session of the person; returns their ids (to tell the devices). */
export function closeSessionsOf(
  db: SqliteDatabase,
  restaurantId: string,
  userId: string,
  now: string,
  /** Closed by a block (task 1.11d): what was done in them before it is reviewed when it arrives. */
  byBlock = false,
): string[] {
  return db
    .prepare(
      'UPDATE sessions SET closed_at = ?, closed_by_block = ? WHERE restaurant_id = ? AND user_id = ? AND closed_at IS NULL RETURNING id',
    )
    .all(now, byBlock ? 1 : 0, restaurantId, userId)
    .map((f) => String(f.id))
}

// ── Blocking (task 1.11d, ADR-020) ───────────────────────────────────

export const BLOCK_REASON_MAX_LENGTH = 200

/** An active person of the staff (not a kitchen screen), or a `StaffError`. */
function staffMember(db: SqliteDatabase, restaurantId: string, userId: string) {
  const f = db
    .prepare(
      'SELECT id, name, active, screen, blocked_at FROM users WHERE restaurant_id = ? AND id = ?',
    )
    .get(restaurantId, userId)
  if (!f || f.screen === 1) throw new StaffError('Esa persona no existe')
  if (f.active !== 1) throw new StaffError('Esa persona está archivada')
  return { name: String(f.name), blocked: f.blocked_at !== null }
}

/**
 * Blocks a person in the restaurant: their sessions close now and they do not sign in, with a PIN
 * or with their email, until unblocked. Reversible and distinct from archiving (they keep their
 * role, PIN and account). The reason is required. Nobody blocks themselves, and someone who can
 * manage the staff must remain. Returns the sessions closed. Blocking someone already blocked
 * changes nothing (the first block's who, when and why stay).
 */
export function blockStaffMember(
  db: SqliteDatabase,
  restaurantId: string,
  userId: string,
  reason: string,
  author: Author,
  now: string,
): { sessionIds: string[]; changed: boolean } {
  const why = reason.trim()
  if (why.length === 0 || why.length > BLOCK_REASON_MAX_LENGTH)
    throw new StaffError(`Escribe el motivo del bloqueo (hasta ${BLOCK_REASON_MAX_LENGTH} letras)`)
  if (userId === author.userId) throw new StaffError('No puedes bloquearte a ti mismo')
  return inTransaction(db, () => {
    const member = staffMember(db, restaurantId, userId)
    if (member.blocked)
      return { sessionIds: closeSessionsOf(db, restaurantId, userId, now, true), changed: false }
    updateVersioned(
      db,
      'users',
      restaurantId,
      userId,
      { blocked_at: now, blocked_by: author.userId, blocked_reason: why },
      author,
      now,
    )
    const sessionIds = closeSessionsOf(db, restaurantId, userId, now, true)
    requireAdmin(db, restaurantId)
    return { sessionIds, changed: true }
  })
}

/** Unblocks a person: they can sign in again. Unblocking someone not blocked changes nothing. */
export function unblockStaffMember(
  db: SqliteDatabase,
  restaurantId: string,
  userId: string,
  author: Author,
  now: string,
): { changed: boolean } {
  return inTransaction(db, () => {
    const member = staffMember(db, restaurantId, userId)
    if (!member.blocked) return { changed: false }
    updateVersioned(
      db,
      'users',
      restaurantId,
      userId,
      { blocked_at: null, blocked_by: null, blocked_reason: null },
      author,
      now,
    )
    return { changed: true }
  })
}

/** Closes every session of an active person of the staff (from the panel). */
export function closeStaffSessions(
  db: SqliteDatabase,
  restaurantId: string,
  userId: string,
  author: Author,
  now: string,
): string[] {
  if (userId === author.userId)
    throw new StaffError('Para cerrar tus propias sesiones, sal desde cada equipo')
  return inTransaction(db, () => {
    staffMember(db, restaurantId, userId)
    return closeSessionsOf(db, restaurantId, userId, now)
  })
}

const PERMISSION_NAME = new Map(
  PERMISSION_DESCRIPTIONS.flatMap((g) => g.permissions.map((p) => [p.permission, p.name] as const)),
)

/**
 * Someone who signs in with a PIN cannot have permissions that require an email
 * (`EMAIL_PERMISSIONS`, ADR-019): a 4-digit PIN is easier to guess, and configuring and the
 * register are the system administrator's and the cashier's. It is checked at the end of the
 * change, inside the transaction.
 */
function requireEmail(
  db: SqliteDatabase,
  restaurantId: string,
  access: AccessService,
  userIds: readonly string[],
) {
  for (const id of userIds) {
    const f = db
      .prepare('SELECT name, active FROM users WHERE restaurant_id = ? AND id = ?')
      .get(restaurantId, id)
    if (f?.active !== 1 || access.hasPassword(id)) continue
    const sensitive = access.configuredPermissionsOf(id).find((p) => EMAIL_PERMISSIONS.has(p))
    if (sensitive)
      throw new StaffError(
        `${f.name} entra con PIN y su rol permite «${PERMISSION_NAME.get(sensitive) ?? sensitive}»: ponle su correo, o quita ese permiso`,
      )
  }
}

/**
 * The active people, with email (or a username from before), who can manage that restaurant's
 * staff, from oldest to newest. Used by startup, `reset-admin` and the rule against running out of admins:
 * so all three count the same people.
 */
export function admins(db: SqliteDatabase, restaurantId: string): string[] {
  return db
    .prepare(
      `SELECT u.id FROM users u
       JOIN roles r ON r.id = u.role_id AND r.active = 1
       JOIN role_permissions rp ON rp.role_id = r.id AND rp.active = 1 AND rp.permission = 'manage_users'
       JOIN user_credentials c ON c.user_id = u.id
         AND (c.email IS NOT NULL OR c.username IS NOT NULL)
       WHERE u.restaurant_id = ? AND u.active = 1 AND u.blocked_at IS NULL
       ORDER BY u.created_at, u.id`,
    )
    .all(restaurantId)
    .map((f) => String(f.id))
}

/** Ensures someone who can manage staff remains (otherwise the whole change is rolled back). */
function requireAdmin(db: SqliteDatabase, restaurantId: string) {
  if (admins(db, restaurantId).length === 0)
    throw new StaffError(
      'Tiene que quedar al menos una persona que pueda administrar el personal, con su correo',
    )
}
