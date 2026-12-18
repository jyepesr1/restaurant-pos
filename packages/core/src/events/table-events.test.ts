import { describe, expect, it } from 'vitest'
import { DEFAULT_ROLES, permissionFor } from '../access/permissions'
import { newId } from '../id'
import { rebuild } from '../order/apply'
import { event } from '../testing/factory'
import { aggregateOf, NewOrderEvent, TABLE_EVENT_TYPES, validateNewEvent } from './order'

// The table events (closing of phase 1): their aggregate, their permission, who may send them and
// that they never leak into an order's history.

const table = newId()
const asTable = (type: string, data: Record<string, unknown> = {}, extra = {}) => {
  const {
    sequence: _s,
    received_at: _r,
    business_day: _b,
    assignments: _a,
    ...e
  } = event(newId(), 'TicketReprinted', { ticket_id: newId() }) as unknown as Record<
    string,
    unknown
  >
  const { affects: _f, authorized_by_id: _z, ...rest } = e
  return {
    ...rest,
    type,
    aggregate_type: 'table',
    aggregate_id: table,
    related: [],
    data: { table_id: table, ...data },
    ...extra,
  }
}

describe('aggregate of the table events', () => {
  it('each of them belongs to the table aggregate and the order ones do not', () => {
    expect([...TABLE_EVENT_TYPES].sort()).toEqual([
      'TableCleaned',
      'TableMarkedDirty',
      'TableReservationCanceled',
      'TableReserved',
    ])
    for (const type of TABLE_EVENT_TYPES) expect(aggregateOf(type)).toBe('table')
    expect(aggregateOf('ItemSplit')).toBe('order')
    expect(aggregateOf('OrderOpened')).toBe('order')
    expect(aggregateOf('ProductSoldOut')).toBe('product')
  })
})

describe('permission of the table events', () => {
  it('all of them need take_order, and ItemSplit too', () => {
    for (const type of TABLE_EVENT_TYPES)
      expect(permissionFor(asTable(type, { note: null }) as never), type).toBe('take_order')
    expect(
      permissionFor(
        event(newId(), 'ItemSplit', { item_id: newId(), new_item_id: newId(), quantity: 1 }),
      ),
    ).toBe('take_order')
  })

  it('who has take_order may mark a table: waiter, cashier and supervisor yes; Reportes no', () => {
    const roles = Object.values(DEFAULT_ROLES)
    for (const name of ['Mesero', 'Cajero', 'Supervisor'])
      expect(roles.find((r) => r.name === name)?.permissions, name).toContain('take_order')
    expect(roles.find((r) => r.name === 'Reportes')?.permissions).not.toContain('take_order')
  })

  it('a kitchen screen (preparation and sold out only) cannot mark a table or split a line', () => {
    const kitchen = ['mark_preparation', 'mark_product_sold_out']
    for (const type of TABLE_EVENT_TYPES)
      expect(kitchen).not.toContain(permissionFor(asTable(type, { note: null }) as never))
  })
})

describe('validation of the table events', () => {
  it('a reservation note may be empty, null or have accents; the table id must be a ULID', () => {
    for (const note of [null, '', 'Ana, 8 p. m. — cumpleaños ñandú'])
      expect(validateNewEvent(asTable('TableReserved', { note })).ok, String(note)).toBe(true)
    for (const bad of ['mesa 5', '', 123])
      expect(
        validateNewEvent(asTable('TableMarkedDirty', { table_id: bad }, { aggregate_id: bad })).ok,
        String(bad),
      ).toBe(false)
  })

  it('the note is trimmed by the schema', () => {
    const parsed = NewOrderEvent.safeParse(asTable('TableReserved', { note: '  Ana  ' }))
    expect(parsed.success).toBe(true)
    if (parsed.success && parsed.data.type === 'TableReserved')
      expect((parsed.data.data as { note: string | null }).note).toBe('Ana')
  })

  it('a reservation without the note field is refused (it says «no note» with null)', () => {
    expect(validateNewEvent(asTable('TableReserved', { note: undefined })).ok).toBe(false)
  })

  it('extra data fields are refused', () => {
    expect(validateNewEvent(asTable('TableMarkedDirty', { order_id: newId() })).ok).toBe(false)
  })

  it('a table event with a reason or authorization is not required to carry one', () => {
    expect(validateNewEvent(asTable('TableCleaned')).ok).toBe(true)
  })
})

describe('an order rebuilt from events that include table events', () => {
  it('ignores them: same state with and without', () => {
    const order = newId()
    const opened = event(order, 'OrderOpened', { channel: 'dine_in', table_id: table, guests: 2 })
    const dirty = {
      ...event(order, 'OrderOpened', { channel: 'dine_in', table_id: table, guests: 2 }),
      type: 'TableMarkedDirty',
      aggregate_type: 'table',
      aggregate_id: table,
      data: { table_id: table },
    }
    expect(rebuild([opened, dirty as never], order)).toEqual(rebuild([opened], order))
  })
})
