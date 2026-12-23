import { describe, expect, it } from 'vitest'
import { ORDER_EVENT_TYPES } from '../events/order'
import { event } from '../testing/factory'
import {
  AUTHORIZABLE_PERMISSIONS,
  CONFIG_PERMISSIONS,
  DEFAULT_ROLES,
  EMAIL_PERMISSIONS,
  isEmail,
  isPermission,
  isValidPassword,
  normalizeEmail,
  ONLY_FROM_REGISTER,
  PERMISSION_DESCRIPTIONS,
  PERMISSIONS,
  permissionFor,
} from './permissions'

describe('permissions', () => {
  it('recognizes only the fixed keys', () => {
    expect(isPermission('take_order')).toBe(true)
    expect(isPermission('delete_all')).toBe(false)
    expect(isPermission(3)).toBe(false)
  })

  it('the default roles follow the matrix in MODELO_DATOS.md (ADR-013)', () => {
    const has = (role: keyof typeof DEFAULT_ROLES, permission: string) =>
      (DEFAULT_ROLES[role].permissions as readonly string[]).includes(permission)

    expect(has('admin', 'manage_devices')).toBe(true)
    expect(has('admin', 'manage_users')).toBe(true)
    expect(has('cashier', 'manage_users')).toBe(false)
    expect(has('cashier', 'void_sent_item')).toBe(true)
    expect(has('waiter', 'void_sent_item')).toBe(false)
    expect(has('waiter', 'record_payment')).toBe(false)
    expect(has('cashier', 'close_table')).toBe(true)
    expect(has('cashier', 'void_payment')).toBe(false)
    // ADR-019: Reportes (the accountant) enters the panel by default.
    expect(DEFAULT_ROLES.reports.permissions).toEqual(['view_reports', 'remote_access'])
    for (const role of Object.values(DEFAULT_ROLES))
      for (const permission of role.permissions) expect(PERMISSIONS).toContain(permission)
  })

  it('entering from outside the restaurant (ADR-017, ADR-019): the admin and Reportes by default, with email', () => {
    expect(PERMISSIONS).toContain('remote_access')
    expect(DEFAULT_ROLES.admin.permissions).toContain('remote_access')
    expect(DEFAULT_ROLES.reports.permissions).toContain('remote_access')
    expect(EMAIL_PERMISSIONS.has('remote_access')).toBe(true)
    for (const role of ['cashier', 'supervisor', 'waiter'] as const)
      expect(DEFAULT_ROLES[role].permissions).not.toContain('remote_access')
    const described = PERMISSION_DESCRIPTIONS.flatMap((g) => g.permissions).find(
      (p) => p.permission === 'remote_access',
    )
    expect(described?.name).toBe('Entrar desde fuera del local')
  })

  it('ADR-019: the system admin configures, the supervisor authorizes with PIN and configures nothing', () => {
    expect(DEFAULT_ROLES.admin.name).toBe('Administrador del sistema')
    expect(DEFAULT_ROLES.supervisor.name).toBe('Supervisor')
    // The supervisor signs in with PIN: none of their permissions needs an email.
    for (const p of DEFAULT_ROLES.supervisor.permissions)
      expect(EMAIL_PERMISSIONS.has(p)).toBe(false)
    for (const p of AUTHORIZABLE_PERMISSIONS)
      expect(DEFAULT_ROLES.supervisor.permissions).toContain(p)
    expect([...AUTHORIZABLE_PERMISSIONS].sort()).toEqual(
      ['apply_discount', 'cancel_order', 'comp', 'reassign_table', 'void_sent_item'].sort(),
    )
    // Without a supervisor, the cashier does it from the register with their own session.
    for (const p of AUTHORIZABLE_PERMISSIONS) expect(DEFAULT_ROLES.cashier.permissions).toContain(p)
    // Configuring needs an email; authorizing does not.
    for (const p of CONFIG_PERMISSIONS) expect(EMAIL_PERMISSIONS.has(p)).toBe(true)
    for (const p of AUTHORIZABLE_PERMISSIONS) expect(EMAIL_PERMISSIONS.has(p)).toBe(false)
  })

  it('emails are stored trimmed and lowercase; anything else is not an email', () => {
    expect(normalizeEmail('  Ana.Gomez@Spritz.CO ')).toBe('ana.gomez@spritz.co')
    expect(normalizeEmail('caja@turestaurante.co')).toBe('caja@turestaurante.co')
    for (const bad of ['', 'ana', 'ana@', '@x.co', 'ana@x', 'a b@x.co', `${'a'.repeat(250)}@x.co`])
      expect(normalizeEmail(bad)).toBeNull()
    expect(isEmail('ana@x.co')).toBe(true)
    expect(isEmail('Ana@x.co')).toBe(false)
    expect(isEmail(3)).toBe(false)
  })

  it('a password has at least 10 characters (ADR-019), counted as stored', () => {
    expect(isValidPassword('123456789')).toBe(false)
    expect(isValidPassword('1234567890')).toBe(true)
    expect(isValidPassword('ñandú-ñandú'.normalize('NFD'))).toBe(true)
    expect(isValidPassword('x'.repeat(201))).toBe(false)
  })

  it('the roles screen describes each permission exactly once', () => {
    const described = PERMISSION_DESCRIPTIONS.flatMap((g) => g.permissions.map((p) => p.permission))
    expect([...described].sort()).toEqual([...PERMISSIONS].sort())
  })

  it('each event type has its permission; a comp requires its own', () => {
    const order = event('01JB0000000000000000000000', 'OrderOpened', {
      channel: 'dine_in',
      table_id: null,
      guests: 2,
    })
    expect(permissionFor(order)).toBe('take_order')
    const voided = { ...order, type: 'ItemVoided' } as unknown as Parameters<
      typeof permissionFor
    >[0]
    expect(permissionFor(voided)).toBe('void_sent_item')

    const discount = (rule: string) =>
      ({ ...order, type: 'DiscountApplied', data: { rule } }) as unknown as Parameters<
        typeof permissionFor
      >[0]
    expect(permissionFor(discount('comp'))).toBe('comp')
    expect(permissionFor(discount('percent'))).toBe('apply_discount')

    const rescue = { ...order, type: 'RescueOrderCreated' } as unknown as Parameters<
      typeof permissionFor
    >[0]
    expect(permissionFor(rescue)).toBeNull()
    for (const type of ORDER_EVENT_TYPES) {
      const p = permissionFor({ ...order, type } as unknown as Parameters<typeof permissionFor>[0])
      expect(p === null || isPermission(p)).toBe(true)
    }
  })

  it('payments and closes only from the register', () => {
    expect([...ONLY_FROM_REGISTER].sort()).toEqual(
      [
        'PaymentVoided',
        'PaymentRecorded',
        'OrderClosed',
        'RefundRecorded',
        'ShiftOpened',
        'ShiftRegisterChanged',
        'CashMovementRecorded',
        'CashMovementVoided',
        'CashDrawerOpened',
        'CashCountRecorded',
        'ShiftClosed',
      ].sort(),
    )
  })

  it('lowering the modifier price of a sent item requires a void; raising it does not', () => {
    const itemId = '01JB0000000000000000000009'
    const change = (prices: number[]) =>
      ({
        ...event('01JB0000000000000000000000', 'OrderOpened', {
          channel: 'dine_in',
          table_id: null,
          guests: 2,
        }),
        type: 'ItemModifiedAfterSend',
        data: {
          item_id: itemId,
          ticket_id: '01JB0000000000000000000008',
          modifiers: prices.map((extra_price, i) => ({
            modifier_id: `01JB000000000000000000000${i}`,
            name: 'Extra',
            extra_price,
          })),
        },
      }) as unknown as Parameters<typeof permissionFor>[0]
    const order = {
      items: {
        [itemId]: { modifiers: [{ modifierId: 'x', name: 'Extra', extraPrice: 3000 }] },
      },
    } as unknown as Parameters<typeof permissionFor>[1]

    expect(permissionFor(change([]), order)).toBe('void_sent_item')
    expect(permissionFor(change([3000]), order)).toBe('take_order')
    expect(permissionFor(change([5000]), order)).toBe('take_order')
    expect(permissionFor(change([]), null)).toBe('take_order')
  })

  it('whoever takes orders frees a table whose order has no products; with any, even voided, it asks', () => {
    const cancel = { type: 'OrderCanceled', data: {} } as unknown as Parameters<
      typeof permissionFor
    >[0]
    const order = (items: object) => ({ items }) as unknown as Parameters<typeof permissionFor>[1]
    expect(permissionFor(cancel, order({}))).toBe('take_order')
    expect(permissionFor(cancel, order({ x: { status: 'voided' } }))).toBe('cancel_order')
    expect(permissionFor(cancel, null)).toBe('cancel_order')
  })
})
