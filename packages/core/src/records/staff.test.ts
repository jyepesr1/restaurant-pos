import { describe, expect, it } from 'vitest'
import { newId } from '../id'
import type { RecordRow } from './entities'
import type { EditContext, Secrets } from './operation'
import { EditError, RecordSet } from './record-set'
import { normalizeUsername, STAFF_OPERATIONS, staffAdmins } from './staff'

// The staff and roles rules on records in memory (task 1.11b): the same ones the cloud and a hub
// without it run. The hub's tests (apps/hub/src/access/staff*.test.ts) cover them through SQLite.

const NOW = '2026-12-18T15:00:00.000Z'
const R = 'restaurant'

/** Fast secrets: the PINs come from a list, the verifiers are readable. */
function secrets(pins: string[] = ['4821', '5930', '6043', '7154']): Secrets {
  let i = 0
  return {
    newPin: () => pins[i++ % pins.length] as string,
    pinVerifier: (pin) => `pin:${pin}`,
    passwordHash: (password) => `hash:${password}`,
  }
}

const ctx = (s: Secrets = secrets()): EditContext => ({
  restaurantId: R,
  locationId: 'location',
  now: NOW,
  userId: null,
  secrets: s,
})

const ids = {
  admin: newId(),
  waiterRole: newId(),
  cashierRole: newId(),
  ana: newId(),
  luis: newId(),
  olga: newId(),
  old: newId(),
}

function world() {
  const set = new RecordSet()
  const role = (id: string, name: string, permissions: string[], extra: RecordRow = {}) => {
    set.load('roles', { id, name, active: 1, system: 1, hidden: 0, ...extra })
    for (const permission of permissions)
      set.load('role_permissions', { id: newId(), role_id: id, permission, active: 1 })
  }
  role(ids.admin, 'Administrador', ['manage_users', 'edit_catalog'])
  role(ids.waiterRole, 'Mesero', ['take_order'])
  role(ids.cashierRole, 'Cajero', ['record_payment', 'take_order'])
  const user = (id: string, name: string, roleId: string, created: string, extra: RecordRow = {}) =>
    set.load('users', {
      id,
      name,
      role_id: roleId,
      active: 1,
      screen: 0,
      created_at: created,
      ...extra,
    })
  const credential = (id: string, fields: RecordRow) =>
    set.load('user_credentials', {
      id,
      user_id: id,
      pin_hash: null,
      pin_generated_at: null,
      username: null,
      password_hash: null,
      password_changed_at: null,
      email: null,
      account_link: 'local',
      ...fields,
    })
  user(ids.ana, 'Ana', ids.admin, '2026-01-01')
  credential(ids.ana, { email: 'ana@spritz.test', account_link: 'linked' })
  user(ids.luis, 'Luis', ids.waiterRole, '2026-01-02')
  credential(ids.luis, { pin_hash: 'pin:4821', pin_generated_at: NOW })
  user(ids.olga, 'Olga', ids.waiterRole, '2026-01-03', { active: 0 })
  credential(ids.olga, { pin_hash: 'pin:1357', pin_generated_at: NOW })
  user(ids.old, 'Viejo', ids.waiterRole, '2026-01-04')
  credential(ids.old, { username: 'viejo', password_hash: 'hash:x', password_changed_at: NOW })
  return set
}

const role = STAFF_OPERATIONS['staff.role']
const person = STAFF_OPERATIONS['staff.person']
if (!role || !person) throw new Error('missing operations')

const saveRole = (set: RecordSet, data: unknown) => role.apply(set, role.schema.parse(data), ctx())
const savePerson = (set: RecordSet, data: unknown, s?: Secrets) =>
  person.apply(set, person.schema.parse(data), ctx(s))

describe('roles', () => {
  it('needs manage_users and creates a role with its permissions, archiving the removed ones', () => {
    expect(role.permission({})).toBe('manage_users')
    expect(person.permission({})).toBe('manage_users')
    const set = world()
    const { result } = saveRole(set, {
      name: ' Barra ',
      permissions: ['take_order', 'take_order', 'mark_preparation'],
    })
    const id = (result as { id: string }).id
    expect(set.get('roles', id)).toMatchObject({ name: 'Barra', system: 0, hidden: 0 })
    expect(set.active('role_permissions').filter((p) => p.role_id === id)).toHaveLength(2)
    saveRole(set, { id, name: 'Barra', permissions: ['take_order'] })
    const voidRow = set.all('role_permissions').find((p) => p.permission === 'mark_preparation')
    expect(voidRow?.active).toBe(0)
    // Given again, the same row comes back.
    saveRole(set, { id, name: 'Barra', permissions: ['take_order', 'mark_preparation'] })
    expect(set.all('role_permissions').filter((p) => p.role_id === id)).toHaveLength(2)
    expect(voidRow?.active).toBe(1)
    // Archived, and another one may take its name.
    saveRole(set, { id, name: 'Barra', permissions: [], active: false })
    expect(set.get('roles', id)?.active).toBe(0)
    expect(() => saveRole(set, { name: 'barra', permissions: [] })).not.toThrow()
  })

  it('a screen that does not know a permission leaves it as it was', () => {
    const set = world()
    const inventory = () =>
      set.active('role_permissions').filter((p) => p.permission === 'manage_inventory').length
    const save = (extra: object) =>
      saveRole(set, {
        id: ids.admin,
        name: 'Administrador',
        permissions: ['manage_users', 'edit_catalog'],
        ...extra,
      })
    save({ permissions: ['manage_users', 'edit_catalog', 'manage_inventory'] })
    expect(inventory()).toBe(1)
    // A register PC from before phase 2 saves the role without saying what it knows.
    save({})
    save({ known: ['manage_users', 'edit_catalog'] })
    expect(inventory()).toBe(1)
    // A screen that shows it takes it away.
    save({ known: ['manage_users', 'edit_catalog', 'manage_inventory'] })
    expect(inventory()).toBe(0)
  })

  it('refuses what would break the rules', () => {
    const set = world()
    const refuses = (data: unknown, message: RegExp) =>
      expect(() => saveRole(set, data)).toThrow(message)
    refuses({ name: ' ', permissions: [] }, /El nombre del rol debe tener entre 1 y 60/)
    refuses({ name: 'X', permissions: ['fly'] }, /Permiso desconocido: fly/)
    refuses({ id: newId(), name: 'X', permissions: [] }, /Ese rol no existe/)
    refuses({ id: ids.waiterRole, name: 'Meseros', permissions: [] }, /no se renombran/)
    refuses(
      { id: ids.waiterRole, name: 'Mesero', permissions: [], active: false },
      /no se archivan/,
    )
    refuses({ name: 'mesero', permissions: [] }, /Ya hay un rol que se llama «Mesero»/)
    // A custom role with people is not archived.
    const custom = (
      saveRole(set, { name: 'Caja 2', permissions: ['take_order'] }).result as {
        id: string
      }
    ).id
    savePerson(set, { name: 'Pía', role_id: custom })
    refuses({ id: custom, name: 'Caja 2', permissions: [], active: false }, /tiene personas/)
    // Someone with a PIN cannot get a permission that needs an email.
    refuses({ id: custom, name: 'Caja 2', permissions: ['record_payment'] }, /Pía entra con PIN/)
    // Nor can the last admin lose manage_users.
    refuses({ id: ids.admin, name: 'Administrador', permissions: [] }, /al menos una persona/)
    // A hidden role does not exist for the screen.
    set.load('roles', { id: 'hidden-role', name: 'Pantalla', active: 1, system: 1, hidden: 1 })
    refuses({ id: 'hidden-role', name: 'Pantalla', permissions: [] }, /Ese rol no existe/)
  })
})

describe('people', () => {
  it('a new waiter gets a free PIN; someone from the register, an email and a temporary password', () => {
    const set = world()
    // 4821 is Luis's: the next one is taken.
    const waiter = savePerson(set, { name: 'Bruno', role_id: ids.waiterRole })
    const bruno = waiter.result as { userId: string; pin: string }
    expect(bruno.pin).toBe('5930')
    expect(set.get('user_credentials', bruno.userId)).toMatchObject({
      pin_hash: 'pin:5930',
      account_link: 'local',
    })
    expect(waiter.effects).toEqual({})
    const cashier = savePerson(set, {
      new_id: newId(),
      name: 'Carla',
      role_id: ids.cashierRole,
      access: { type: 'email', email: ' Carla@Spritz.test ', password: 'clave-temporal-1' },
    })
    const carla = cashier.result as { userId: string; pin: null }
    expect(carla.pin).toBeNull()
    expect(set.get('user_credentials', carla.userId)).toMatchObject({
      email: 'carla@spritz.test',
      account_link: 'pending',
      pin_hash: null,
    })
    expect(cashier.effects).toEqual({
      accounts: [
        {
          userId: carla.userId,
          email: 'carla@spritz.test',
          name: 'Carla',
          verifier: 'hash:clave-temporal-1',
        },
      ],
    })
  })

  it('refuses a new person without a valid way in, an archived role or a taken email', () => {
    const set = world()
    const refuses = (data: unknown, message: RegExp) =>
      expect(() => savePerson(set, data)).toThrow(message)
    refuses({ name: '', role_id: ids.waiterRole }, /El nombre de la persona/)
    refuses({ name: 'X', role_id: newId() }, /Ese rol no existe/)
    refuses({ id: newId(), name: 'X', role_id: ids.waiterRole }, /Esa persona no existe/)
    refuses(
      { name: 'X', role_id: ids.waiterRole, access: { type: 'password', user: 'xx' } },
      /Ahora se entra con correo/,
    )
    refuses(
      { name: 'X', role_id: ids.cashierRole, access: { type: 'email', email: 'x@y.co' } },
      /Escribe una contraseña temporal/,
    )
    refuses(
      {
        name: 'X',
        role_id: ids.cashierRole,
        access: { type: 'email', email: 'ana@spritz.test', password: 'clave-temporal-1' },
      },
      /Ya hay alguien con el correo «ana@spritz.test»/,
    )
    refuses(
      {
        name: 'X',
        role_id: ids.cashierRole,
        access: { type: 'email', email: 'nope', password: 'clave-temporal-1' },
      },
      /Escribe un correo válido/,
    )
    refuses(
      {
        name: 'X',
        role_id: ids.cashierRole,
        access: { type: 'email', email: 'x@y.co', password: 'corta' },
      },
      /al menos 10 caracteres/,
    )
    refuses({ name: 'X', role_id: ids.cashierRole }, /X entra con PIN y su rol permite/)
    set.update('roles', ids.cashierRole, { active: 0 })
    refuses({ name: 'X', role_id: ids.cashierRole }, /Ese rol está archivado/)
    refuses(
      { name: 'X', role_id: ids.cashierRole, active: false },
      /Ese rol no existe o está archivado/,
    )
  })

  it('saving the same new person twice (`new_id`) gives one person; other data is refused', () => {
    const set = world()
    const id = newId()
    const first = savePerson(set, { new_id: id, name: 'Bruno', role_id: ids.waiterRole })
    expect(first.result).toMatchObject({ userId: id, pin: '5930' })
    const again = savePerson(set, { new_id: id, name: 'Bruno', role_id: ids.waiterRole })
    expect(again.result).toEqual({ userId: id, pin: null, repeated: true })
    expect(set.active('users').filter((u) => u.name === 'Bruno')).toHaveLength(1)
    expect(() => savePerson(set, { new_id: id, name: 'Otro', role_id: ids.waiterRole })).toThrow(
      /ya se guardó con otros datos/,
    )
    // An id of another kind of record is not a person.
    expect(() =>
      savePerson(set, { new_id: ids.waiterRole, name: 'Mesero', role_id: ids.waiterRole }),
    ).toThrow(/ya se guardó con otros datos/)
  })

  it('switches someone from PIN to email and back; a new role or archiving closes their sessions', () => {
    const set = world()
    const toEmail = savePerson(set, {
      id: ids.luis,
      name: 'Luis',
      role_id: ids.waiterRole,
      access: { type: 'email', email: 'luis@spritz.test', password: 'clave-temporal-1' },
    })
    expect(toEmail.effects.closeSessions).toEqual([ids.luis])
    expect(set.get('user_credentials', ids.luis)).toMatchObject({
      email: 'luis@spritz.test',
      pin_hash: null,
    })
    // The same email without a password changes nothing; with one, while pending, it is new.
    expect(
      savePerson(set, {
        id: ids.luis,
        name: 'Luis',
        role_id: ids.waiterRole,
        access: { type: 'email', email: 'LUIS@spritz.test' },
      }).effects,
    ).toEqual({})
    expect(
      savePerson(set, {
        id: ids.luis,
        name: 'Luis',
        role_id: ids.waiterRole,
        access: { type: 'email', email: 'luis@spritz.test', password: 'otra-temporal-2' },
      }).effects.accounts?.[0]?.verifier,
    ).toBe('hash:otra-temporal-2')
    // Once the account is in Faro, a temporary one goes through «Restablecer contraseña».
    set.update('user_credentials', ids.luis, { account_link: 'linked' })
    expect(() =>
      savePerson(set, {
        id: ids.luis,
        name: 'Luis',
        role_id: ids.waiterRole,
        access: { type: 'email', email: 'luis@spritz.test', password: 'otra-temporal-3' },
      }),
    ).toThrow(/Restablecer contraseña/)
    expect(() =>
      savePerson(set, {
        id: ids.luis,
        name: 'Luis',
        role_id: ids.waiterRole,
        access: { type: 'email', email: 'nuevo@spritz.test' },
      }),
    ).toThrow(/Escribe una contraseña temporal/)
    expect(() =>
      savePerson(set, {
        id: ids.luis,
        name: 'Luis',
        role_id: ids.waiterRole,
        regenerate_pin: true,
      }),
    ).toThrow(/no tiene PIN/)
    // Back to a PIN.
    const back = savePerson(set, {
      id: ids.luis,
      name: 'Luis',
      role_id: ids.waiterRole,
      access: { type: 'pin' },
    })
    expect(back.result).toMatchObject({ pin: '4821' })
    expect(set.get('user_credentials', ids.luis)).toMatchObject({
      email: null,
      account_link: 'local',
      pin_hash: 'pin:4821',
      password_changed_at: NOW,
    })
    const promoted = savePerson(set, {
      id: ids.luis,
      name: 'Luis',
      role_id: ids.admin,
      access: { type: 'email', email: 'luis@spritz.test', password: 'clave-temporal-1' },
    })
    expect(promoted.effects.closeSessions).toEqual([ids.luis])
    const archived = savePerson(set, {
      id: ids.luis,
      name: 'Luis',
      role_id: ids.admin,
      active: false,
    })
    expect(archived.effects.closeSessions).toEqual([ids.luis])
    expect(set.get('users', ids.luis)?.active).toBe(0)
  })

  it('a new PIN on request; a username from before is kept, or its password changes', () => {
    const set = world()
    const regenerated = savePerson(set, {
      id: ids.luis,
      name: 'Luis',
      role_id: ids.waiterRole,
      regenerate_pin: true,
    })
    expect(regenerated.result).toMatchObject({ pin: '5930' })
    expect(regenerated.effects.closeSessions).toEqual([ids.luis])
    const same = { id: ids.old, name: 'Viejo', role_id: ids.waiterRole }
    expect(
      savePerson(set, { ...same, access: { type: 'password', user: ' Viejo ' } }).effects,
    ).toEqual({})
    savePerson(set, {
      ...same,
      access: { type: 'password', user: 'viejo', password: 'clave-nueva-10' },
    })
    expect(set.get('user_credentials', ids.old)).toMatchObject({
      username: 'viejo',
      password_hash: 'hash:clave-nueva-10',
    })
    expect(() => savePerson(set, { ...same, access: { type: 'password', user: 'otro' } })).toThrow(
      /Ahora se entra con correo/,
    )
    expect(() =>
      savePerson(set, {
        id: ids.luis,
        name: 'Luis',
        role_id: ids.waiterRole,
        access: { type: 'password', user: 'luis' },
      }),
    ).toThrow(/Ahora se entra con correo/)
    expect(() =>
      savePerson(set, { ...same, access: { type: 'password', user: 'viejo', password: 'corta' } }),
    ).toThrow(/al menos 10 caracteres/)
    // Someone without a credential (from before) gets one with their email.
    const lost = newId()
    set.load('users', { id: lost, name: 'Sin', role_id: ids.waiterRole, active: 1, screen: 0 })
    savePerson(set, {
      id: lost,
      name: 'Sin',
      role_id: ids.waiterRole,
      access: { type: 'email', email: 'sin@spritz.test', password: 'clave-temporal-1' },
    })
    expect(set.get('user_credentials', lost)).toMatchObject({ email: 'sin@spritz.test' })
    const none = newId()
    set.load('users', { id: none, name: 'Nadie', role_id: ids.waiterRole, active: 1, screen: 0 })
    expect(() =>
      savePerson(set, { id: none, name: 'Nadie', role_id: ids.waiterRole, regenerate_pin: true }),
    ).toThrow(/no tiene credencial/)
  })

  it('reactivating: a PIN taken meanwhile is swapped; a taken email or username must change', () => {
    const set = world()
    // Bruno got Olga's PIN while she was archived.
    savePerson(set, { name: 'Bruno', role_id: ids.waiterRole }, secrets(['1357']))
    const back = savePerson(set, {
      id: ids.olga,
      name: 'Olga',
      role_id: ids.waiterRole,
      active: true,
    })
    expect(back.result).toMatchObject({ pin: '5930' })
    expect(set.get('users', ids.olga)?.active).toBe(1)
    expect(set.get('user_credentials', ids.olga)?.pin_hash).not.toBe('pin:1357')

    const emailClash = world()
    emailClash.update('user_credentials', ids.olga, {
      pin_hash: null,
      pin_generated_at: null,
      email: 'ana@spritz.test',
      account_link: 'linked',
    })
    expect(() =>
      savePerson(emailClash, { id: ids.olga, name: 'Olga', role_id: ids.waiterRole, active: true }),
    ).toThrow(/Su correo «ana@spritz.test» ya lo tiene otra persona/)
    const userClash = world()
    userClash.update('user_credentials', ids.olga, {
      pin_hash: null,
      pin_generated_at: null,
      username: 'viejo',
    })
    expect(() =>
      savePerson(userClash, { id: ids.olga, name: 'Olga', role_id: ids.waiterRole, active: true }),
    ).toThrow(/Su usuario «viejo» ya lo tiene otra persona/)
  })

  it('no free PIN left after 500 tries; the last admin is not archived nor moved to a PIN', () => {
    const set = world()
    expect(() =>
      savePerson(set, { name: 'Bruno', role_id: ids.waiterRole }, secrets(['4821'])),
    ).toThrow(/No quedan PIN libres/)
    expect(() =>
      savePerson(set, { id: ids.ana, name: 'Ana', role_id: ids.admin, active: false }),
    ).toThrow(/al menos una persona/)
    expect(() =>
      savePerson(set, { id: ids.ana, name: 'Ana', role_id: ids.admin, access: { type: 'pin' } }),
    ).toThrow(EditError)
    expect(() => savePerson(set, { id: ids.ana, name: 'Ana', role_id: ids.waiterRole })).toThrow(
      /al menos una persona/,
    )
  })
})

describe('admins and usernames', () => {
  it('counts the active, unblocked people with email or username who manage staff, oldest first', () => {
    const set = world()
    expect(staffAdmins(set)).toEqual([ids.ana])
    set.update('users', ids.old, { role_id: ids.admin })
    expect(staffAdmins(set)).toEqual([ids.ana, ids.old])
    set.load('users', { ...set.get('users', ids.ana), blocked_at: NOW })
    expect(staffAdmins(set)).toEqual([ids.old])
    set.update('roles', ids.admin, { active: 0 })
    expect(staffAdmins(set)).toEqual([])
    // Same creation time: by id.
    const twins = world()
    twins.update('users', ids.old, { role_id: ids.admin, created_at: '2026-01-01' })
    expect(staffAdmins(twins)).toEqual([ids.ana, ids.old].sort())
  })

  it('normalizes a username from before', () => {
    expect(normalizeUsername(' Pérez.J ')).toBe('perez.j')
    expect(normalizeUsername('ab')).toBeNull()
    expect(normalizeUsername('con espacio')).toBeNull()
  })
})
