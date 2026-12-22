import { z } from 'zod'
import {
  EMAIL_PERMISSIONS,
  isPermission,
  isValidPassword,
  normalizeEmail,
  PASSWORD_MIN_LENGTH,
  PERMISSION_DESCRIPTIONS,
  PERMISSIONS,
  type Permission,
} from '../access/permissions'
import { isValidId, newId } from '../id'
import type { RecordRow } from './entities'
import { type AnyOperation, type EditContext, type EditEffects, operation } from './operation'
import { EditError, type RecordSet } from './record-set'

// Staff and roles (tasks 1.3b and 1.11b, ADR-013, ADR-019): the admin creates roles, decides which
// permissions each one has and adds each person: waiters and supervisors with a PIN, everyone else
// with the email of their Faro account and a temporary password. The same rules run in the cloud
// and in a hub without it. Two rules protect the restaurant:
// - there is always at least one active person who can manage staff, with email (or a username
//   from before), otherwise nobody could get back into this screen;
// - default roles are not renamed or archived, but their permissions can be changed.
//
// A person's credentials are their `user_credentials` record (id: the person's): a PIN only as its
// verifier with the restaurant's salt, so a PIN is free if no current credential has the same
// verifier. A credential is current while its person is active.

const NAME_MAX_LENGTH = 60
const NO_NEW_USERNAMES = 'Ahora se entra con correo: ponle a esta persona su correo'
const NO_PIN = 'Esta persona entra con correo: no tiene PIN'
const TEMPORARY_PASSWORD = 'Escribe una contraseña temporal para esta persona'

const PERMISSION_NAME = new Map(
  PERMISSION_DESCRIPTIONS.flatMap((g) => g.permissions.map((p) => [p.permission, p.name] as const)),
)

/** A username as stored (from before ADR-019): no accents, lowercase, 3 to 40 characters. */
export function normalizeUsername(user: string): string | null {
  const u = user
    .trim()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
  return /^[a-z0-9._-]{3,40}$/.test(u) ? u : null
}

function validName(name: string, what: string): string {
  const n = name.trim()
  if (n.length === 0 || n.length > NAME_MAX_LENGTH)
    throw new EditError(`El nombre ${what} debe tener entre 1 y ${NAME_MAX_LENGTH} letras`)
  return n
}

const SomeId = z.string().min(1).max(64)

export const RoleData = z.strictObject({
  id: SomeId.optional(),
  name: z.string().max(100),
  permissions: z.array(z.string().max(50)).max(100),
  /**
   * The permissions the screen could show. One it did not know (a register PC from before that
   * permission existed) stays as the role has it: saving the role there must not take it away.
   * Without it, the screen is from before phase 2.
   */
  known: z.array(z.string().max(50)).max(100).optional(),
  active: z.boolean().optional(),
})
export type RoleData = z.infer<typeof RoleData>

/**
 * How a person signs in: with their PIN (waiters and supervisors), or with the email of their Faro
 * account (ADR-019) and a temporary password the admin gives them. `password` keeps a username
 * from before ADR-019 as it is (or changes its password): nobody new gets one.
 */
export const StaffMemberAccess = z.union([
  z.strictObject({ type: z.literal('pin') }),
  z.strictObject({
    type: z.literal('email'),
    email: z.string().max(254),
    password: z.string().max(200).optional(),
  }),
  z.strictObject({
    type: z.literal('password'),
    user: z.string().max(100),
    password: z.string().max(200).optional(),
  }),
])
export type StaffMemberAccess = z.infer<typeof StaffMemberAccess>

export const StaffMemberData = z.strictObject({
  /** An existing person. */
  id: SomeId.optional(),
  /**
   * The id a new person gets, chosen by the screen when the form opens: saving twice (a double
   * tap, a lost answer) gives the same person, not two (1.3b).
   */
  new_id: z.string().refine(isValidId, 'Debe ser un ULID').optional(),
  name: z.string().max(100),
  role_id: SomeId,
  active: z.boolean().optional(),
  access: StaffMemberAccess.optional(),
  regenerate_pin: z.boolean().optional(),
})
export type StaffMemberData = z.infer<typeof StaffMemberData>

export interface StaffMemberResult {
  userId: string
  /** The new PIN, shown only this time; `null` if it did not change. */
  pin: string | null
  /** The save was a repetition of one already made (`new_id`): nothing changed. */
  repeated?: boolean
}

// ── Reading the set ──────────────────────────────────────────────────

const isActive = (row: RecordRow | undefined) => row?.active === 1
const credentialOf = (set: RecordSet, userId: string) => set.get('user_credentials', userId)
const emailOf = (set: RecordSet, userId: string) => {
  const email = credentialOf(set, userId)?.email
  return email == null ? null : String(email)
}
const usernameOf = (set: RecordSet, userId: string) => {
  const user = credentialOf(set, userId)?.username
  return user == null ? null : String(user)
}
/** Whether that person signs in with a password (email, or a username from before). */
const hasPassword = (set: RecordSet, userId: string) =>
  usernameOf(set, userId) !== null || emailOf(set, userId) !== null

/** Credentials of active people (`current`), except that person's. */
const currentCredentials = (set: RecordSet, except?: string) =>
  set
    .all('user_credentials')
    .filter((c) => c.id !== except && isActive(set.get('users', String(c.id))))

/** The permissions of the person's role, blocked or not (what the staff rules check). */
function configuredPermissions(set: RecordSet, userId: string): Permission[] {
  const user = set.get('users', userId)
  if (!isActive(user)) return []
  const role = set.get('roles', String(user?.role_id))
  if (!isActive(role)) return []
  return set
    .active('role_permissions')
    .filter((rp) => rp.role_id === role?.id)
    .map((rp) => String(rp.permission))
    .filter(isPermission)
    .sort()
}

/**
 * The active people, not blocked, with email (or a username from before), who can manage the
 * staff, from oldest to newest: the rule against running out of admins, startup and `reset-admin`
 * count the same people.
 */
export function staffAdmins(set: RecordSet): string[] {
  return set
    .active('users')
    .filter((u) => u.blocked_at == null)
    .filter((u) => {
      const id = String(u.id)
      return hasPassword(set, id) && configuredPermissions(set, id).includes('manage_users')
    })
    .sort((a, b) => {
      const ka = `${a.created_at}|${a.id}`
      const kb = `${b.created_at}|${b.id}`
      return ka < kb ? -1 : ka > kb ? 1 : 0
    })
    .map((u) => String(u.id))
}

/**
 * Someone who signs in with a PIN cannot have permissions that require an email
 * (`EMAIL_PERMISSIONS`, ADR-019): a 4-digit PIN is easier to guess, and configuring and the
 * register are the system administrator's and the cashier's.
 */
function requireEmail(set: RecordSet, userIds: readonly string[]) {
  for (const id of userIds) {
    const user = set.get('users', id)
    if (!isActive(user) || hasPassword(set, id)) continue
    const sensitive = configuredPermissions(set, id).find((p) => EMAIL_PERMISSIONS.has(p))
    if (sensitive)
      throw new EditError(
        `${user?.name} entra con PIN y su rol permite «${PERMISSION_NAME.get(sensitive) ?? sensitive}»: ponle su correo, o quita ese permiso`,
      )
  }
}

/** Ensures someone who can manage staff remains (otherwise nothing of the change is saved). */
function requireAdmin(set: RecordSet) {
  if (staffAdmins(set).length === 0)
    throw new EditError(
      'Tiene que quedar al menos una persona que pueda administrar el personal, con su correo',
    )
}

// ── Credentials ──────────────────────────────────────────────────────

const NO_ACCOUNT = {
  email: null,
  account_link: 'local',
  username: null,
  password_hash: null,
  password_changed_at: null,
} as const

/** Writes the person's credential (creating it if they had none). */
function setCredential(set: RecordSet, userId: string, fields: RecordRow) {
  if (credentialOf(set, userId)) set.update('user_credentials', userId, fields)
  else
    set.insert('user_credentials', userId, {
      user_id: userId,
      pin_hash: null,
      pin_generated_at: null,
      ...NO_ACCOUNT,
      ...fields,
    })
}

/** A PIN no current credential has, and its verifier. */
function freePin(set: RecordSet, ctx: EditContext): { pin: string; verifier: string } {
  const taken = new Set(
    currentCredentials(set)
      .map((c) => c.pin_hash)
      .filter((h): h is string => typeof h === 'string'),
  )
  for (let i = 0; i < 500; i++) {
    const pin = ctx.secrets.newPin()
    const verifier = ctx.secrets.pinVerifier(pin)
    if (!taken.has(verifier)) return { pin, verifier }
  }
  throw new EditError('No quedan PIN libres: archiva usuarios que ya no trabajen')
}

/** The email as stored, if it is one and nobody else current in the restaurant has it. */
function validEmail(set: RecordSet, userId: string, email: string): string {
  const address = normalizeEmail(email)
  if (!address) throw new EditError('Escribe un correo válido, como ana@turestaurante.co')
  if (currentCredentials(set, userId).some((c) => c.email === address))
    throw new EditError(`Ya hay alguien con el correo «${address}»`)
  return address
}

function validUsername(set: RecordSet, userId: string, user: string): string {
  const name = normalizeUsername(user)
  if (!name)
    throw new EditError(
      'El usuario lleva de 3 a 40 letras (sin tildes ni espacios), números, punto o guion',
    )
  if (currentCredentials(set, userId).some((c) => c.username === name))
    throw new EditError(`Ya hay alguien con el usuario «${name}»`)
  return name
}

function requirePassword(password: string) {
  if (!isValidPassword(password))
    throw new EditError(`La contraseña debe tener al menos ${PASSWORD_MIN_LENGTH} caracteres`)
}

/** What a change of credentials leaves for the store: sessions to close and accounts to create. */
interface Effects {
  closeSessions: Set<string>
  accounts: NonNullable<EditEffects['accounts']>
}

/**
 * Gives the person an email and a temporary password (ADR-019): from then on they sign in with
 * them, with no PIN and no username, and must change the password. Their account is created or
 * linked by the store (`accounts`). Closes their sessions if they had any.
 */
function assignEmail(
  set: RecordSet,
  ctx: EditContext,
  effects: Effects,
  userId: string,
  email: string,
  temporaryPassword: string,
) {
  const address = validEmail(set, userId, email)
  requirePassword(temporaryPassword)
  setCredential(set, userId, {
    ...NO_ACCOUNT,
    email: address,
    account_link: 'pending',
    pin_hash: null,
    pin_generated_at: null,
  })
  effects.accounts = effects.accounts.filter((a) => a.userId !== userId)
  effects.accounts.push({
    userId,
    email: address,
    name: String(set.get('users', userId)?.name ?? ''),
    verifier: ctx.secrets.passwordHash(temporaryPassword),
  })
  effects.closeSessions.add(userId)
}

/** Sets or changes the username and password of someone from before ADR-019. */
function setPassword(
  set: RecordSet,
  ctx: EditContext,
  effects: Effects,
  userId: string,
  user: string,
  password: string,
) {
  const name = validUsername(set, userId, user)
  requirePassword(password)
  setCredential(set, userId, {
    username: name,
    password_hash: ctx.secrets.passwordHash(password),
    password_changed_at: ctx.now,
    pin_hash: null,
    pin_generated_at: null,
  })
  effects.closeSessions.add(userId)
}

/** Removes email, username and password: from then on they sign in with a new PIN. */
function removePassword(set: RecordSet, ctx: EditContext, effects: Effects, userId: string) {
  const { pin, verifier } = freePin(set, ctx)
  setCredential(set, userId, {
    ...NO_ACCOUNT,
    pin_hash: verifier,
    pin_generated_at: ctx.now,
    password_changed_at: ctx.now,
  })
  effects.accounts = effects.accounts.filter((a) => a.userId !== userId)
  effects.closeSessions.add(userId)
  return pin
}

function regeneratePin(set: RecordSet, ctx: EditContext, effects: Effects, userId: string) {
  if (hasPassword(set, userId)) throw new EditError(NO_PIN)
  if (!credentialOf(set, userId)) throw new Error('Ese usuario no tiene credencial')
  const { pin, verifier } = freePin(set, ctx)
  set.update('user_credentials', userId, { pin_hash: verifier, pin_generated_at: ctx.now })
  effects.closeSessions.add(userId)
  return pin
}

const outcome = <R>(result: R, effects: Effects) => ({
  result,
  effects: {
    ...(effects.closeSessions.size > 0 ? { closeSessions: [...effects.closeSessions] } : {}),
    ...(effects.accounts.length > 0 ? { accounts: effects.accounts } : {}),
  },
})

const newEffects = (): Effects => ({ closeSessions: new Set(), accounts: [] })

// ── Operations ───────────────────────────────────────────────────────

/** Creates a role or changes its name, its permissions or whether it is active. Gives its id. */
/** Permissions added since screens say which ones they know (`RoleData.known`). */
const NEWER_PERMISSIONS: ReadonlySet<string> = new Set<Permission>(['manage_inventory'])

function saveRole(set: RecordSet, data: RoleData) {
  const name = validName(data.name, 'del rol')
  const permissions = [...new Set(data.permissions)]
  const unknown = permissions.find((p) => !isPermission(p))
  if (unknown) throw new EditError(`Permiso desconocido: ${unknown}`)

  const current = data.id ? set.get('roles', data.id) : undefined
  if (data.id && (!current || current.hidden === 1)) throw new EditError('Ese rol no existe')
  const active = data.active ?? (current ? current.active === 1 : true)
  if (current?.system === 1) {
    if (name !== current.name)
      throw new EditError('Los roles de fábrica no se renombran: crea uno nuevo')
    if (!active) throw new EditError('Los roles de fábrica no se archivan')
  }
  if (active) {
    const duplicate = set
      .active('roles')
      .filter((r) => r.hidden !== 1)
      .find(
        (r) =>
          r.id !== data.id &&
          String(r.name).toLocaleLowerCase('es') === name.toLocaleLowerCase('es'),
      )
    if (duplicate) throw new EditError(`Ya hay un rol que se llama «${duplicate.name}»`)
  }

  let roleId: string
  if (current) {
    roleId = String(current.id)
    if (!active && current.active === 1 && set.active('users').some((u) => u.role_id === roleId))
      throw new EditError('Ese rol tiene personas: pásalas a otro rol antes de archivarlo')
    set.update('roles', roleId, { name, active: active ? 1 : 0 })
  } else {
    roleId = newId()
    set.insert('roles', roleId, { name, system: 0, hidden: 0, system_key: null })
  }

  // A removed permission is archived; if it is given again, the same row is reactivated.
  const rows = set.all('role_permissions').filter((rp) => rp.role_id === roleId)
  for (const permission of PERMISSIONS) {
    const row = rows.find((rp) => rp.permission === permission)
    const wants = permissions.includes(permission)
    const seen = data.known?.includes(permission) ?? !NEWER_PERMISSIONS.has(permission)
    if (!wants && !seen) continue
    if (!row) {
      if (wants) set.insert('role_permissions', newId(), { role_id: roleId, permission })
    } else if (wants !== (row.active === 1)) {
      set.update('role_permissions', String(row.id), { active: wants ? 1 : 0 })
    }
  }
  requireEmail(
    set,
    set
      .active('users')
      .filter((u) => u.role_id === roleId)
      .map((u) => String(u.id)),
  )
  requireAdmin(set)
  return roleId
}

/** A new person, or the same one again if the save is repeated (`new_id`). */
function createStaffMember(
  set: RecordSet,
  ctx: EditContext,
  data: StaffMemberData,
  name: string,
  role: RecordRow,
): ReturnType<typeof outcome<StaffMemberResult>> {
  const effects = newEffects()
  if (data.new_id && set.kindOf(data.new_id)) {
    const existing = set.get('users', data.new_id)
    if (existing && existing.screen !== 1 && existing.name === name && existing.role_id === role.id)
      return outcome({ userId: data.new_id, pin: null, repeated: true }, effects)
    throw new EditError('Esa persona ya se guardó con otros datos: ábrela de nuevo para cambiarla')
  }
  const signInMethod = data.access ?? { type: 'pin' as const }
  if (signInMethod.type === 'password') throw new EditError(NO_NEW_USERNAMES)
  if (signInMethod.type === 'email' && !signInMethod.password)
    throw new EditError(TEMPORARY_PASSWORD)
  if (role.active !== 1) throw new EditError('Ese rol no existe o está archivado')

  const userId = data.new_id ?? newId()
  set.insert('users', userId, { name, role_id: String(role.id), screen: 0 })
  let pin: string | null = null
  if (signInMethod.type === 'email') {
    assignEmail(set, ctx, effects, userId, signInMethod.email, signInMethod.password as string)
    // A new person has no sessions to close.
    effects.closeSessions.delete(userId)
  } else {
    const free = freePin(set, ctx)
    pin = free.pin
    setCredential(set, userId, { pin_hash: free.verifier, pin_generated_at: ctx.now })
  }
  requireEmail(set, [userId])
  requireAdmin(set)
  return outcome({ userId, pin }, effects)
}

/**
 * Creates a person or changes their name, role, how they sign in or whether they are active. Gives
 * their id and the PIN if it is new or was regenerated. Changing the role or how they sign in
 * closes their sessions, so their device asks them to sign in again with the new one.
 */
function saveStaffMember(set: RecordSet, data: StaffMemberData, ctx: EditContext) {
  const name = validName(data.name, 'de la persona')
  const role = set.get('roles', data.role_id)
  if (!role || role.hidden === 1) throw new EditError('Ese rol no existe')

  const current = data.id ? set.get('users', data.id) : undefined
  if (data.id && (!current || current.screen === 1)) throw new EditError('Esa persona no existe')
  const active = data.active ?? (current ? current.active === 1 : true)
  if (active && role.active !== 1) throw new EditError('Ese rol está archivado')
  if (!current) return createStaffMember(set, ctx, data, name, role)

  const effects = newEffects()
  const userId = String(current.id)
  const changesRole = data.role_id !== current.role_id

  // How they sign in goes first: so when reactivating them, their email or username no longer
  // clashes with someone else's.
  let newPin: string | null = null
  const signInMethod = data.access
  if (signInMethod?.type === 'pin' && hasPassword(set, userId))
    newPin = removePassword(set, ctx, effects, userId)
  if (signInMethod?.type === 'email') {
    const currentEmail = emailOf(set, userId)
    const sameEmail = currentEmail !== null && normalizeEmail(signInMethod.email) === currentEmail
    if (!sameEmail) {
      if (!signInMethod.password) throw new EditError(TEMPORARY_PASSWORD)
      assignEmail(set, ctx, effects, userId, signInMethod.email, signInMethod.password)
    } else if (signInMethod.password) {
      // A new temporary password before the account went up.
      if (credentialOf(set, userId)?.account_link !== 'pending')
        throw new EditError(
          'Su cuenta ya está en Faro: para darle una contraseña temporal usa «Restablecer contraseña»',
        )
      assignEmail(set, ctx, effects, userId, currentEmail, signInMethod.password)
    }
  }
  if (signInMethod?.type === 'password') {
    const currentUser = usernameOf(set, userId)
    if (currentUser === null || signInMethod.user.trim().toLowerCase() !== currentUser)
      throw new EditError(NO_NEW_USERNAMES)
    if (signInMethod.password)
      setPassword(set, ctx, effects, userId, signInMethod.user, signInMethod.password)
  }

  // While they were archived, their PIN, email or username may have gone to someone else: the PIN
  // is swapped for a free one; the email or username must be changed by whoever reactivates them.
  if (active && current.active !== 1) {
    const own = credentialOf(set, userId)
    const clashes = (field: 'pin_hash' | 'username' | 'email') =>
      own?.[field] != null && currentCredentials(set, userId).some((c) => c[field] === own[field])
    if (clashes('email'))
      throw new EditError(
        `Su correo «${emailOf(set, userId)}» ya lo tiene otra persona: ponle otro, con una contraseña temporal`,
      )
    if (clashes('username'))
      throw new EditError(
        `Su usuario «${usernameOf(set, userId)}» ya lo tiene otra persona: ponle su correo, con una contraseña temporal`,
      )
    if (clashes('pin_hash')) newPin = regeneratePin(set, ctx, effects, userId)
  }

  set.update('users', userId, { name, role_id: data.role_id, active: active ? 1 : 0 })
  if (changesRole || !active) effects.closeSessions.add(userId)

  if (data.regenerate_pin && hasPassword(set, userId)) throw new EditError(NO_PIN)
  const pin = data.regenerate_pin ? regeneratePin(set, ctx, effects, userId) : newPin
  requireEmail(set, [userId])
  requireAdmin(set)
  return outcome<StaffMemberResult>({ userId, pin }, effects)
}

export const STAFF_OPERATIONS: Record<string, AnyOperation> = {
  'staff.role': operation({
    schema: RoleData,
    permission: () => 'manage_users',
    apply: (set, data) => ({ result: { id: saveRole(set, data) }, effects: {} }),
  }),
  'staff.person': operation({
    schema: StaffMemberData,
    permission: () => 'manage_users',
    apply: (set, data, ctx) => saveStaffMember(set, data, ctx),
  }),
}
