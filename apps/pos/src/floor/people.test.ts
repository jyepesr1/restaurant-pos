import { describe, expect, it } from 'vitest'
import {
  accountState,
  adminStaff,
  asksEmail,
  authorizes,
  draftOf,
  issuesOf,
  newEmail,
  PASSWORD_MIN_LENGTH,
  PERMISSION_GROUPS,
  roleName,
  roleSummary,
  type StaffMember,
  type StaffRole,
  staffMemberData,
  temporaryPassword,
  withoutEmail,
} from './people'

// The logic of the staff and roles screen (task 1.3b, ADR-019): waiters and supervisors sign in
// with a PIN, everyone else with the email of their Faro account and a temporary password.

const person = (p: Partial<StaffMember> & Pick<StaffMember, 'id' | 'name' | 'roleId'>) =>
  ({
    active: true,
    user: null,
    email: null,
    account: 'local',
    mustChangePassword: false,
    onlyThisPc: false,
    blocked: null,
    ...p,
  }) satisfies StaffMember

const ana = person({ id: 'A', name: 'Ana', roleId: 'MESERO' })
const carla = person({
  id: 'C',
  name: 'Carla',
  roleId: 'CAJERO',
  email: 'carla@spritz.co',
  account: 'linked',
})
/** From before ADR-019: a username and no email. */
const gloria = person({ id: 'G', name: 'Gloria', roleId: 'ADMIN', user: 'gloria' })

const role = (p: Partial<StaffRole> & Pick<StaffRole, 'id' | 'permissions'>): StaffRole => ({
  name: p.id,
  system: true,
  active: true,
  people: 1,
  ...p,
})
const cashier = role({
  id: 'CAJERO',
  name: 'Cajero',
  permissions: ['take_order', 'record_payment'],
})
const waiter = role({ id: 'MESERO', name: 'Mesero', permissions: ['take_order'] })
const supervisor = role({
  id: 'SUPERVISOR',
  name: 'Supervisor',
  permissions: ['take_order', 'void_sent_item', 'apply_discount', 'comp'],
})
const admin = role({ id: 'ADMIN', name: 'Administrador', permissions: ['manage_users'] })

describe('a person draft', () => {
  it('a new one signs in with a PIN and the suggested role; an existing one, as it is', () => {
    expect(draftOf(null, 'MESERO')).toEqual({
      name: '',
      roleId: 'MESERO',
      signInMethod: 'pin',
      email: '',
      user: '',
      password: '',
    })
    expect(draftOf(carla, 'MESERO')).toMatchObject({
      id: 'C',
      signInMethod: 'email',
      email: 'carla@spritz.co',
      password: '',
    })
    expect(draftOf(gloria, 'MESERO')).toMatchObject({ signInMethod: 'username', user: 'gloria' })
  })

  it('a temporary password: 14 characters to dictate, without letters that look alike', () => {
    for (let i = 0; i < 50; i++) {
      const p = temporaryPassword()
      expect(p).toMatch(/^[a-hjkmnp-z2-9]{4}-[a-hjkmnp-z2-9]{4}-[a-hjkmnp-z2-9]{4}$/)
      expect(p.length).toBeGreaterThanOrEqual(PASSWORD_MIN_LENGTH)
    }
    expect(temporaryPassword()).not.toBe(temporaryPassword())
  })

  it('the temporary password does not lean towards any letter: biased bytes are skipped', () => {
    // 248 and above would favor the first letters (256 is not a multiple of 31): they are skipped.
    let call = 0
    const random = (n: number) => {
      const first = call++ === 0
      return Uint8Array.from({ length: n }, (_, i) => (first && i < 8 ? 255 : i))
    }
    expect(temporaryPassword(random)).toBe('jkmn-pqrs-abcd')
  })
})

describe('what is missing to save', () => {
  const people = [ana, carla]
  const withEmail = {
    ...draftOf(null, 'CAJERO'),
    name: 'Luis',
    signInMethod: 'email' as const,
    email: 'luis@spritz.co',
    password: 'kfx7-m2pq-9trw',
  }

  it('name and, with email, a valid and free email and a temporary password of at least 10', () => {
    const b = { ...draftOf(null, 'MESERO'), name: 'Luis' }
    expect(issuesOf(b, null, people)).toEqual([])
    expect(issuesOf({ ...b, name: ' ' }, null, people)).toEqual(['Escribe el nombre'])

    expect(issuesOf(withEmail, null, people)).toEqual([])
    expect(issuesOf({ ...withEmail, password: '' }, null, people)).toEqual([
      'Escribe una contraseña temporal',
    ])
    expect(issuesOf({ ...withEmail, password: 'corta-123' }, null, people)).toEqual([
      'La contraseña temporal debe tener al menos 10 caracteres',
    ])
    expect(issuesOf({ ...withEmail, email: '' }, null, people)).toEqual(['Escribe su correo'])
    expect(issuesOf({ ...withEmail, email: 'luis@' }, null, people)).toEqual([
      'Revisa el correo: debe ser como nombre@turestaurante.co',
    ])
    expect(issuesOf({ ...withEmail, email: ' CARLA@Spritz.co ' }, null, people)).toEqual([
      'Ya hay alguien con el correo «carla@spritz.co»',
    ])
  })

  it('someone who already has their email does not need a temporary password; a new email does', () => {
    const b = draftOf(carla, 'MESERO')
    expect(newEmail(b, carla)).toBe(false)
    expect(issuesOf(b, carla, [ana, carla])).toEqual([])
    expect(issuesOf({ ...b, email: 'CARLA@spritz.co' }, carla, [ana, carla])).toEqual([])
    const other = { ...b, email: 'carla.r@spritz.co' }
    expect(newEmail(other, carla)).toBe(true)
    expect(issuesOf(other, carla, [ana, carla])).toEqual(['Escribe una contraseña temporal'])
  })

  it('the email of someone archived is free', () => {
    expect(
      issuesOf({ ...withEmail, email: 'carla@spritz.co' }, null, [{ ...carla, active: false }]),
    ).toEqual([])
  })

  it('nobody new gets a username: only whoever had one keeps it', () => {
    const kept = draftOf(gloria, 'MESERO')
    expect(issuesOf(kept, gloria, [gloria], [admin])).toEqual([])
    expect(
      issuesOf({ ...draftOf(null, 'MESERO'), name: 'X', signInMethod: 'username' }, null, []),
    ).toEqual(['Ahora se entra con correo: ponle su correo'])
  })
})

describe('roles: who signs in with email, who authorizes with a PIN', () => {
  it('with a role that takes payments you cannot sign in with a PIN', () => {
    expect(asksEmail(cashier)).toBe(true)
    expect(asksEmail(waiter)).toBe(false)
    expect(asksEmail(supervisor)).toBe(false)
    const b = { ...draftOf(null, 'CAJERO'), name: 'Pía' }
    expect(issuesOf(b, null, [], [cashier, waiter])).toEqual(['Con ese rol se entra con correo'])
    expect(issuesOf({ ...b, roleId: 'MESERO' }, null, [], [cashier, waiter])).toEqual([])
  })

  it('only the supervisor authorizes: a waiter does not', () => {
    expect(authorizes(supervisor)).toBe(true)
    expect(authorizes(waiter)).toBe(false)
  })

  it('the admin from before is shown as «Administrador del sistema»', () => {
    expect(roleName('Administrador')).toBe('Administrador del sistema')
    expect(roleName('Administrador del sistema')).toBe('Administrador del sistema')
    expect(roleName('Cajero')).toBe('Cajero')
  })

  it('counts who can administer: active, with email or a username, and with the permission', () => {
    const people: StaffMember[] = [
      person({ id: '1', name: 'A', roleId: 'ADMIN', email: 'a@x.co' }),
      person({ id: '2', name: 'B', roleId: 'ADMIN', active: false, email: 'b@x.co' }),
      person({ id: '3', name: 'C', roleId: 'ADMIN' }),
      person({ id: '4', name: 'D', roleId: 'CAJERO', email: 'd@x.co' }),
      person({ id: '5', name: 'E', roleId: 'ADMIN', user: 'e' }),
    ]
    expect(adminStaff({ roles: [admin, cashier], people }).map((p) => p.id)).toEqual(['1', '5'])
  })

  it('who is still missing an email: a username from before, or a role that asks for one', () => {
    const people: StaffMember[] = [
      ana,
      carla,
      gloria,
      { ...gloria, id: 'G2', active: false },
      person({ id: 'P', name: 'Pía', roleId: 'CAJERO' }),
    ]
    expect(withoutEmail({ roles: [cashier, waiter, admin], people }).map((p) => p.id)).toEqual([
      'G',
      'P',
    ])
  })

  it('groups what a PIN authorizes, and says the system administration signs in with email', () => {
    const names = PERMISSION_GROUPS.map((g) => g.group)
    expect(names).toContain('Autorizar en el salón con PIN')
    expect(names).toContain('Administración del sistema (entra con correo)')
    expect(names).not.toContain('Administración')
    const authorize = PERMISSION_GROUPS.find((g) => g.group === 'Autorizar en el salón con PIN')
    expect(authorize?.permissions.map((p) => p.permission).sort()).toEqual([
      'apply_discount',
      'cancel_order',
      'comp',
      'reassign_table',
      'void_sent_item',
    ])
    // Each permission appears once.
    const all = PERMISSION_GROUPS.flatMap((g) => g.permissions.map((p) => p.permission))
    expect(new Set(all).size).toBe(all.length)
  })
})

describe('the state of the account', () => {
  it('says it clearly for each case; nothing for whoever signs in with a PIN', () => {
    expect(accountState(ana)).toBeNull()
    expect(accountState(gloria)?.label).toBe('Falta su correo')
    // Three visible labels (review 1.15, UX 4); the why goes in the detail.
    expect(accountState(carla)).toMatchObject({ label: 'Lista', tone: 'free', icon: 'check' })
    expect(accountState({ ...carla, account: 'pending' })).toMatchObject({
      label: 'Sin internet: vale solo en esta caja',
      tone: 'neutral',
    })
    expect(accountState({ ...carla, account: 'pending' })?.detail).toMatch(
      /Su cuenta de Faro se crea/,
    )
    expect(accountState({ ...carla, account: 'needs_confirmation' })).toMatchObject({
      label: 'Debe cambiar su contraseña',
      tone: 'progress',
    })
    expect(accountState({ ...carla, account: 'needs_confirmation' })?.detail).toMatch(
      /ya tiene cuenta en Faro.*contraseña de Faro/,
    )
    expect(accountState({ ...carla, account: 'local' })?.label).toBe(
      'Sin internet: vale solo en esta caja',
    )
    expect(accountState({ ...carla, mustChangePassword: true })?.label).toBe(
      'Debe cambiar su contraseña',
    )
    expect(accountState({ ...carla, onlyThisPc: true })).toMatchObject({
      label: 'Sin internet: vale solo en esta caja',
      tone: 'neutral',
    })
  })

  it('only three labels for an account with email, never the jargon of before', () => {
    const labels = new Set(
      (['pending', 'needs_confirmation', 'linked', 'local'] as const).flatMap((account) =>
        [false, true].flatMap((mustChangePassword) =>
          [false, true].map(
            (onlyThisPc) =>
              accountState({ ...carla, account, mustChangePassword, onlyThisPc })?.label,
          ),
        ),
      ),
    )
    expect([...labels].sort()).toEqual(
      ['Debe cambiar su contraseña', 'Lista', 'Sin internet: vale solo en esta caja'].sort(),
    )
    for (const account of ['pending', 'needs_confirmation', 'linked', 'local'] as const) {
      const detail = accountState({ ...carla, account })?.detail ?? ''
      expect(detail).not.toMatch(/ligad|Por confirmar|PC de caja/)
    }
  })
})

describe('what goes to the hub', () => {
  it('with a PIN, or with the normalized email and the temporary password only for a new one', () => {
    expect(staffMemberData({ ...draftOf(null, 'MESERO'), name: ' Luis ' })).toEqual({
      name: 'Luis',
      role_id: 'MESERO',
      access: { type: 'pin' },
    })
    expect(
      staffMemberData(
        {
          ...draftOf(null, 'CAJERO'),
          name: 'Luis',
          signInMethod: 'email',
          email: ' Luis@Spritz.CO ',
          password: 'kfx7-m2pq-9trw',
        },
        {},
        null,
      ),
    ).toEqual({
      name: 'Luis',
      role_id: 'CAJERO',
      access: { type: 'email', email: 'luis@spritz.co', password: 'kfx7-m2pq-9trw' },
    })
    // Same email: no password goes, even if one was left typed.
    expect(
      staffMemberData(
        { ...draftOf(carla, 'X'), password: 'quedo-escrita' },
        { active: false },
        carla,
      ),
    ).toEqual({
      id: 'C',
      name: 'Carla',
      role_id: 'CAJERO',
      access: { type: 'email', email: 'carla@spritz.co' },
      active: false,
    })
  })

  it('a username from before goes as it is, and a PIN can be regenerated', () => {
    expect(staffMemberData(draftOf(gloria, 'X'), {}, gloria).access).toEqual({
      type: 'password',
      user: 'gloria',
    })
    expect(staffMemberData(draftOf(ana, 'X'), { regeneratePin: true }, ana)).toEqual({
      id: 'A',
      name: 'Ana',
      role_id: 'MESERO',
      access: { type: 'pin' },
      regenerate_pin: true,
    })
  })

  it('summarizes a role with its people and permissions', () => {
    const r = { ...waiter, name: 'Barra', system: false, permissions: ['a'], people: 3 }
    expect(roleSummary(r)).toBe('3 personas · 1 permiso')
    expect(roleSummary({ ...r, people: 1, permissions: [] })).toBe('1 persona · 0 permisos')
  })
})
