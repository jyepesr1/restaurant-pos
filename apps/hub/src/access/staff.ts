import {
  type AnyOperation,
  EditError,
  isPermission,
  type Permission,
  type Secrets,
  STAFF_OPERATIONS,
  type StaffMemberAccess,
  type StaffMemberResult,
  staffAdmins,
} from '@pos/core'
import { inTransaction, type SqliteDatabase } from '@pos/db'
import { ZodError } from 'zod'
import { type CloudEditor, editRecords } from '../records/edit'
import { loadRecords, runLocally } from '../records/local'
import { type Author, updateVersioned } from './records'
import type { AccessService, AccountLink } from './service'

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

/** Runs a staff operation of the shared rules on this hub (task 1.11b), with the hub's errors. */
function runStaff<R>(
  db: SqliteDatabase,
  restaurantId: string,
  access: AccessService,
  name: 'staff.role' | 'staff.person',
  data: unknown,
  author: Author,
  now: string,
  options: { baseVersion?: number },
): R {
  try {
    return runLocally<R>(
      { db, restaurantId, secrets: access.editSecrets(), clock: () => now },
      STAFF_OPERATIONS[name] as AnyOperation,
      data,
      author,
      options,
    ).result
  } catch (e) {
    if (e instanceof EditError) throw new StaffError(e.message)
    if (e instanceof ZodError) throw new StaffError('Datos con formato inesperado')
    throw e
  }
}

/**
 * A staff operation from the register's screen (task 1.11b): through the cloud when this PC is
 * connected to it, here otherwise. The same errors as `saveRole` and `saveStaffMember`.
 */
export async function editStaff<R>(
  db: SqliteDatabase,
  restaurantId: string,
  access: AccessService,
  name: 'staff.role' | 'staff.person',
  data: unknown,
  author: Author,
  now: string,
  options: { baseVersion?: number },
  cloud: CloudEditor | null | undefined,
  /** Computed beforehand off the event loop (`AccessService.prepareEditSecrets`); or blocking. */
  secrets: Secrets = access.editSecrets(),
): Promise<{ result: R; sessionIds: string[] }> {
  try {
    const r = await editRecords<R>(
      { db, restaurantId, secrets, clock: () => now, cloud },
      name,
      STAFF_OPERATIONS[name] as AnyOperation,
      data,
      author,
      options,
    )
    return { result: r.result, sessionIds: r.sessionIds }
  } catch (e) {
    if (e instanceof EditError) throw new StaffError(e.message)
    if (e instanceof ZodError) throw new StaffError('Datos con formato inesperado')
    throw e
  }
}

/** Creates a role or changes its name, its permissions or whether it is active. Returns its id. */
export function saveRole(
  db: SqliteDatabase,
  restaurantId: string,
  access: AccessService,
  data: { id?: string; name: string; permissions: readonly string[]; active?: boolean },
  author: Author,
  now: string,
  options: { baseVersion?: number } = {},
): string {
  return runStaff<{ id: string }>(
    db,
    restaurantId,
    access,
    'staff.role',
    { ...data, permissions: [...data.permissions] },
    author,
    now,
    options,
  ).id
}

/** How a person signs in (the shared rules' `StaffMemberAccess`). */
export type { StaffMemberAccess }

/**
 * Creates a person or changes their name, role, how they sign in or whether they are active.
 * Returns their id and the PIN if it is new or was regenerated (the PIN is shown only this time).
 * Changing the role or how they sign in closes their sessions, so their device asks them to sign
 * in again with the new one. With `newId`, saving a new person again gives the same one.
 */
export function saveStaffMember(
  db: SqliteDatabase,
  restaurantId: string,
  access: AccessService,
  data: {
    id?: string
    newId?: string
    name: string
    roleId: string
    active?: boolean
    access?: StaffMemberAccess
    regeneratePin?: boolean
  },
  author: Author,
  now: string,
  options: { baseVersion?: number } = {},
): { userId: string; pin: string | null; repeated?: boolean } {
  const r = runStaff<StaffMemberResult>(
    db,
    restaurantId,
    access,
    'staff.person',
    {
      ...(data.id !== undefined ? { id: data.id } : {}),
      ...(data.newId !== undefined ? { new_id: data.newId } : {}),
      name: data.name,
      role_id: data.roleId,
      ...(data.active !== undefined ? { active: data.active } : {}),
      ...(data.access !== undefined ? { access: data.access } : {}),
      ...(data.regeneratePin !== undefined ? { regenerate_pin: data.regeneratePin } : {}),
    },
    author,
    now,
    options,
  )
  return r.repeated
    ? { userId: r.userId, pin: null, repeated: true }
    : { userId: r.userId, pin: r.pin }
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

/**
 * The active people, with email (or a username from before), who can manage that restaurant's
 * staff, from oldest to newest. Used by startup, `reset-admin` and the rule against running out of
 * admins: so all three count the same people (the shared rule, `staffAdmins`).
 */
export function admins(db: SqliteDatabase, restaurantId: string): string[] {
  return staffAdmins(
    loadRecords(db, restaurantId, ['roles', 'role_permissions', 'users', 'user_credentials']),
  )
}

/** Ensures someone who can manage staff remains (otherwise the whole change is rolled back). */
function requireAdmin(db: SqliteDatabase, restaurantId: string) {
  if (admins(db, restaurantId).length === 0)
    throw new StaffError(
      'Tiene que quedar al menos una persona que pueda administrar el personal, con su correo',
    )
}
