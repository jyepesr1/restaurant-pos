import {
  AUTHORIZABLE_PERMISSIONS,
  EMAIL_PERMISSIONS,
  isValidPassword,
  normalizeEmail,
  PASSWORD_MIN_LENGTH,
  PERMISSION_DESCRIPTIONS,
  type Permission,
} from '@pos/core'
import type { IconName } from '../ui/icons'
import type { Tone } from '../ui/Label'
import type { Staff } from './engine'

// Logic of the staff and roles screen (task 1.3b, ADR-019), without React: a person's draft, what it
// is missing to be saved and what is sent to the hub. Waiters and supervisors sign in with their
// PIN; everyone else with the email of their Faro account. The hub checks everything again.

export { PASSWORD_MIN_LENGTH }

export type StaffMember = Staff['people'][number]
export type StaffRole = Staff['roles'][number]
export type StaffDevice = Staff['devices'][number]

/** Whether that role signs in with email (it charges, runs the register, configures or reports). */
export const asksEmail = (role: StaffRole | undefined) =>
  role?.permissions.some((p) => EMAIL_PERMISSIONS.has(p as Permission)) ?? false

/** Whether that role authorizes voids, discounts and comps (with a PIN: the supervisor). */
export const authorizes = (role: StaffRole | undefined) =>
  role?.permissions.some((p) => AUTHORIZABLE_PERMISSIONS.has(p as Permission)) ?? false

/**
 * The name a role is shown with. The built-in admin is the «Administrador del sistema» (ADR-019);
 * a hub from before still calls it «Administrador».
 */
export const roleName = (name: string) =>
  name === 'Administrador' ? 'Administrador del sistema' : name

/** Those who, active and with an email (or a username from before), can manage staff. */
export const adminStaff = (data: Pick<Staff, 'roles' | 'people'>) =>
  data.people.filter(
    (p) =>
      p.active &&
      (p.email !== null || p.user !== null) &&
      data.roles.find((r) => r.id === p.roleId)?.permissions.includes('manage_users'),
  )

/**
 * The active people who still have no email: with their username from before (the register keeps
 * accepting it while there are any), or with a role that asks for an email and no way to sign in.
 */
export const withoutEmail = (data: Pick<Staff, 'roles' | 'people'>) =>
  data.people.filter(
    (p) =>
      p.active &&
      p.email === null &&
      (p.user !== null || asksEmail(data.roles.find((r) => r.id === p.roleId))),
  )

export interface StaffMemberDraft {
  id?: string
  name: string
  roleId: string
  /**
   * With PIN (waiters and supervisors) or with the email of their Faro account (everyone else).
   * `username` keeps a username from before ADR-019 as it is: nobody new gets one.
   */
  signInMethod: 'pin' | 'email' | 'username'
  email: string
  /** The username from before, read-only. */
  user: string
  /** The temporary password, only for a new email (the person changes it when signing in). */
  password: string
}

/** The draft to edit someone, or an empty one with the suggested role. */
export function draftOf(person: StaffMember | null, suggestedRole: string): StaffMemberDraft {
  if (!person)
    return {
      name: '',
      roleId: suggestedRole,
      signInMethod: 'pin',
      email: '',
      user: '',
      password: '',
    }
  return {
    id: person.id,
    name: person.name,
    roleId: person.roleId,
    signInMethod: person.email ? 'email' : person.user ? 'username' : 'pin',
    email: person.email ?? '',
    user: person.user ?? '',
    password: '',
  }
}

/** Whether saving gives the person an email they did not have: then a temporary password goes. */
export function newEmail(b: StaffMemberDraft, original: StaffMember | null): boolean {
  if (b.signInMethod !== 'email') return false
  const email = normalizeEmail(b.email) ?? b.email.trim().toLowerCase()
  return original?.email !== email
}

const ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789'

/**
 * A temporary password to dictate or write down: three groups of four, without letters that look
 * alike (l, i, o, 0, 1). «kfx7-m2pq-9trw»: 14 characters, more than the minimum.
 */
export function temporaryPassword(
  random: (count: number) => Uint8Array = (n) => crypto.getRandomValues(new Uint8Array(n)),
): string {
  const letters: string[] = []
  // Only bytes below the largest multiple of the alphabet: every letter equally likely.
  const limit = 256 - (256 % ALPHABET.length)
  while (letters.length < 12) {
    for (const byte of random(16)) {
      if (byte < limit && letters.length < 12) letters.push(ALPHABET[byte % ALPHABET.length] ?? '')
    }
  }
  return [letters.slice(0, 4), letters.slice(4, 8), letters.slice(8)]
    .map((g) => g.join(''))
    .join('-')
}

/** What is missing or invalid, in the order shown on screen. Empty: it can be saved. */
export function issuesOf(
  b: StaffMemberDraft,
  original: StaffMember | null,
  people: readonly StaffMember[],
  roles: readonly StaffRole[] = [],
): string[] {
  const issues: string[] = []
  if (!b.name.trim()) issues.push('Escribe el nombre')
  if (!b.roleId) issues.push('Elige el rol')
  else if (b.signInMethod === 'pin' && asksEmail(roles.find((r) => r.id === b.roleId)))
    issues.push('Con ese rol se entra con correo')
  if (b.signInMethod === 'email') {
    const email = normalizeEmail(b.email)
    if (!b.email.trim()) issues.push('Escribe su correo')
    else if (!email) issues.push('Revisa el correo: debe ser como nombre@turestaurante.co')
    else if (people.some((p) => p.active && p.id !== b.id && p.email === email))
      issues.push(`Ya hay alguien con el correo «${email}»`)
    if (newEmail(b, original)) {
      if (b.password.length === 0) issues.push('Escribe una contraseña temporal')
      else if (!isValidPassword(b.password))
        issues.push(`La contraseña temporal debe tener al menos ${PASSWORD_MIN_LENGTH} caracteres`)
    }
  }
  if (b.signInMethod === 'username' && !original?.user)
    issues.push('Ahora se entra con correo: ponle su correo')
  return issues
}

/** What goes to the hub (`POST /api/staff/people`). */
export function staffMemberData(
  b: StaffMemberDraft,
  extras: { active?: boolean; regeneratePin?: boolean } = {},
  original: StaffMember | null = null,
) {
  const email = normalizeEmail(b.email) ?? b.email.trim()
  return {
    ...(b.id ? { id: b.id } : {}),
    name: b.name.trim(),
    role_id: b.roleId,
    access:
      b.signInMethod === 'pin'
        ? ({ type: 'pin' } as const)
        : b.signInMethod === 'email'
          ? {
              type: 'email' as const,
              email,
              // Only with a new email: a temporary one for an account already in Faro goes through
              // «Restablecer contraseña».
              ...(newEmail(b, original) && b.password ? { password: b.password } : {}),
            }
          : { type: 'password' as const, user: b.user },
    ...(extras.active === undefined ? {} : { active: extras.active }),
    ...(extras.regeneratePin ? { regenerate_pin: true } : {}),
  }
}

/**
 * How a person's Faro account stands (ADR-019), in one of three visible labels (review 1.15, UX
 * 4): «Lista», «Debe cambiar su contraseña» and «Sin internet: vale solo en esta caja»; the why
 * goes in `detail`, behind «Ver por qué». Null for whoever signs in with a PIN.
 */
export interface AccountState {
  label: string
  detail: string
  tone: Tone
  icon: IconName
}

export const ACCOUNT_READY = 'Lista'
export const ACCOUNT_MUST_CHANGE = 'Debe cambiar su contraseña'
export const ACCOUNT_ONLY_HERE = 'Sin internet: vale solo en esta caja'

const mustChange = (detail: string): AccountState => ({
  label: ACCOUNT_MUST_CHANGE,
  detail,
  tone: 'progress',
  icon: 'key',
})
const onlyHere = (detail: string): AccountState => ({
  label: ACCOUNT_ONLY_HERE,
  detail,
  tone: 'neutral',
  icon: 'cloudOff',
})

export function accountState(p: StaffMember): AccountState | null {
  if (p.email === null)
    return p.user === null
      ? null
      : {
          label: 'Falta su correo',
          detail: `Todavía entra con su usuario de antes («${p.user}»). Ponle su correo: es la misma cuenta de Faro de la caja y el panel.`,
          tone: 'progress',
          icon: 'warning',
        }
  if (p.onlyThisPc)
    return onlyHere(
      'Le diste una contraseña temporal sin internet: sirve solo en esta caja. Cuando vuelva la conexión vale su contraseña de Faro.',
    )
  switch (p.account) {
    case 'pending':
      return onlyHere(
        'Su cuenta de Faro se crea cuando la caja tenga internet. Mientras tanto entra en esta caja con la contraseña temporal.',
      )
    case 'needs_confirmation':
      return mustChange(
        'Ese correo ya tiene cuenta en Faro. Mientras tanto entra en esta caja con la contraseña temporal; para usar su cuenta en todas partes debe entrar una vez aquí con su contraseña de Faro.',
      )
    case 'linked':
      return p.mustChangePassword
        ? mustChange(
            'Tiene una contraseña temporal. Al entrar con ella escoge una suya, que sirve en la caja y en el panel.',
          )
        : {
            label: ACCOUNT_READY,
            detail:
              'Entra con su cuenta de Faro: el mismo correo y la misma contraseña en la caja y en el panel.',
            tone: 'free',
            icon: 'check',
          }
    default:
      return onlyHere(
        'Esta caja no está conectada a la nube: su contraseña vale solo aquí hasta que se conecte.',
      )
  }
}

/** A group of permissions on the role screen, with what it means for signing in. */
export interface PermissionGroup {
  group: string
  note?: string
  permissions: readonly { permission: Permission; name: string }[]
}

/**
 * The permissions as the role screen groups them (ADR-019): what a supervisor authorizes with their
 * PIN goes together, and administering the system says that it is done with an email.
 */
export const PERMISSION_GROUPS: readonly PermissionGroup[] = PERMISSION_DESCRIPTIONS.flatMap(
  (g): PermissionGroup[] => {
    const rest = g.permissions.filter((p) => !AUTHORIZABLE_PERMISSIONS.has(p.permission))
    const own: PermissionGroup =
      g.group === 'Administración'
        ? {
            group: 'Administración del sistema (entra con correo)',
            note: 'Configurar el restaurante: quien tiene uno de estos permisos entra con su correo y no tiene PIN.',
            permissions: rest,
          }
        : { group: g.group, permissions: rest }
    if (g.group !== 'Pedidos') return [own]
    return [
      own,
      {
        group: 'Autorizar en el salón con PIN',
        note: 'Quien entra con PIN y tiene estos permisos (el supervisor) los aprueba con su PIN en el celular de un mesero. Quien entra con correo los usa desde su propia sesión.',
        permissions: PERMISSION_DESCRIPTIONS.flatMap((d) => d.permissions).filter((p) =>
          AUTHORIZABLE_PERMISSIONS.has(p.permission),
        ),
      },
    ]
  },
).filter((g) => g.permissions.length > 0)

/** «3 personas · 12 permisos». */
export function roleSummary(role: StaffRole): string {
  const people = `${role.people} ${role.people === 1 ? 'persona' : 'personas'}`
  const permissions = `${role.permissions.length} ${role.permissions.length === 1 ? 'permiso' : 'permisos'}`
  return `${people} · ${permissions}`
}
