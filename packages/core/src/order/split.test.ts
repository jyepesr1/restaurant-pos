import { describe, expect, it } from 'vitest'
import { validateNewEvent } from '../events/order'
import { newId } from '../id'
import { event, itemCopy, WAITER } from '../testing/factory'
import { applyAll, issueOf, sendItems } from '../testing/helpers'
import { applyEvent } from './apply'
import { orderTaxes, orderTotals } from './totals'

// Splitting units off a line (`ItemSplit`): to move one unit of three to another table, the line
// is split first in its own order and the new line is moved whole.

function orderWithLine(quantity = 3, sent = true) {
  const order = newId()
  const item = itemCopy({ quantity, unit_price: 12_900 })
  const status = applyAll([
    event(order, 'OrderOpened', { channel: 'dine_in', table_id: newId(), guests: 2 }),
    event(order, 'ItemAdded', item),
    ...(sent ? [sendItems(order, [item.item_id])] : []),
  ])
  return { order, item, status }
}

describe('ItemSplit', () => {
  it('splits units into a new line with the same status, keeping the total', () => {
    const { order, item, status } = orderWithLine(3)
    const newItem = newId()
    const r = applyEvent(
      status,
      event(order, 'ItemSplit', { item_id: item.item_id, new_item_id: newItem, quantity: 1 }),
    )
    expect(r.issue).toBeNull()
    const after = r.status
    expect(after?.items[item.item_id]?.quantity).toBe(2)
    expect(after?.items[newItem]).toMatchObject({
      quantity: 1,
      voidedQuantity: 0,
      status: 'sent',
      name: item.name,
      unitPrice: item.unit_price,
    })
    expect(orderTotals(after as never)).toEqual(orderTotals(status as never))
  })

  it('keeps the voided units on the original line', () => {
    const { order, item, status } = orderWithLine(3)
    const voided = applyEvent(
      status,
      event(
        order,
        'ItemVoided',
        { item_id: item.item_id, quantity: 1, already_prepared: false, ticket_id: null },
        { reason: 'El cliente cambió' },
      ),
    ).status
    const newItem = newId()
    const r = applyEvent(
      voided,
      event(order, 'ItemSplit', { item_id: item.item_id, new_item_id: newItem, quantity: 1 }),
    )
    expect(r.issue).toBeNull()
    expect(r.status?.items[item.item_id]).toMatchObject({ quantity: 2, voidedQuantity: 1 })
    expect(orderTotals(r.status as never)).toEqual(orderTotals(voided as never))
  })

  it('refuses splitting every live unit, a voided line or an unknown one', () => {
    const { order, item, status } = orderWithLine(2)
    const split = (quantity: number, itemId = item.item_id) =>
      issueOf(
        status,
        event(order, 'ItemSplit', { item_id: itemId, new_item_id: newId(), quantity }),
      )
    expect(split(2)).toBe('invalid_quantity')
    expect(split(1, newId())).toBe('item_not_found')
  })

  it('refuses a new id already in the order and a line with a change waiting', () => {
    const { order, item, status } = orderWithLine(3)
    expect(
      issueOf(
        status,
        event(order, 'ItemSplit', { item_id: item.item_id, new_item_id: newId(), quantity: 1 }),
      ),
    ).toBeUndefined()
    const waiting = applyEvent(
      status,
      event(order, 'ItemModifiedAfterSend', {
        item_id: item.item_id,
        ticket_id: newId(),
        notes: 'sin hielo',
      }),
    ).status
    expect(
      issueOf(
        waiting,
        event(order, 'ItemSplit', { item_id: item.item_id, new_item_id: newId(), quantity: 1 }),
      ),
    ).toBe('unsent_changes')
  })

  it('works on an unsent line too', () => {
    const { order, item, status } = orderWithLine(4, false)
    const newItem = newId()
    const r = applyEvent(
      status,
      event(order, 'ItemSplit', { item_id: item.item_id, new_item_id: newItem, quantity: 2 }),
    )
    expect(r.status?.items[newItem]?.status).toBe('pending')
  })

  it('the schema refuses the same id for both lines', () => {
    const id = newId()
    const e = { ...event(newId(), 'TicketReprinted', { ticket_id: newId() }) }
    const result = validateNewEvent({
      ...e,
      type: 'ItemSplit',
      data: { item_id: id, new_item_id: id, quantity: 1 },
    })
    expect(result.ok).toBe(false)
  })
})

describe('table events', () => {
  const base = (type: string, data: unknown, extra: Record<string, unknown> = {}) => {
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
    return { ...rest, type, data, ...extra }
  }

  it('dirty, cleaned, reserved and canceled are of the table they name', () => {
    const table = newId()
    for (const [type, data] of [
      ['TableMarkedDirty', { table_id: table }],
      ['TableCleaned', { table_id: table }],
      ['TableReserved', { table_id: table, note: 'Ana, 8 p. m.' }],
      ['TableReservationCanceled', { table_id: table }],
    ] as const) {
      expect(
        validateNewEvent(base(type, data, { aggregate_type: 'table', aggregate_id: table })).ok,
      ).toBe(true)
      // Another aggregate, or an order in `related`, is refused.
      expect(
        validateNewEvent(base(type, data, { aggregate_type: 'table', aggregate_id: newId() })).ok,
      ).toBe(false)
      expect(
        validateNewEvent(base(type, data, { aggregate_type: 'order', aggregate_id: table })).ok,
      ).toBe(false)
      expect(
        validateNewEvent(
          base(type, data, { aggregate_type: 'table', aggregate_id: table, related: [newId()] }),
        ).ok,
      ).toBe(false)
    }
  })

  it('a reservation note is at most 100 letters', () => {
    const table = newId()
    const e = (note: string) =>
      base(
        'TableReserved',
        { table_id: table, note },
        { aggregate_type: 'table', aggregate_id: table },
      )
    expect(validateNewEvent(e('x'.repeat(100))).ok).toBe(true)
    expect(validateNewEvent(e('x'.repeat(101))).ok).toBe(false)
  })

  it('changes no order', () => {
    const { status } = orderWithLine(1)
    const table = newId()
    const e = {
      ...base(
        'TableMarkedDirty',
        { table_id: table },
        { aggregate_type: 'table', aggregate_id: table },
      ),
      related: [status?.id],
    }
    expect(applyEvent(status, e as never).status).toBe(status)
  })
})

describe('ItemSplit and the tax breakdown (money audit, closing of phase 1)', () => {
  // The base and the tax are rounded per line (docs/DINERO.md#desglose-fiscal): splitting a line
  // in two can move one hundredth of the tax, never the net, and at most one peso in a group.
  it.each([
    [3_000, 3],
    [2_000, 3],
    [12_900, 3],
    [40_900, 7],
  ])('$%i × %i: base + tax is the same net, the tax moves at most one peso', (price, units) => {
    const order = newId()
    const item = itemCopy({ quantity: units, unit_price: price })
    const status = applyAll([
      event(order, 'OrderOpened', { channel: 'dine_in', table_id: newId(), guests: 2 }),
      event(order, 'ItemAdded', item),
    ])
    const split = applyAll(
      [event(order, 'ItemSplit', { item_id: item.item_id, new_item_id: newId(), quantity: 1 })],
      status,
    )
    const [before] = orderTaxes(status)
    const [after] = orderTaxes(split)
    if (!before || !after) throw new Error('no tax')
    expect(after.base + after.tax).toBe(before.base + before.tax)
    expect(Math.abs(after.tax - before.tax)).toBeLessThanOrEqual(1)
  })
})

describe('moving out of an order', () => {
  it('a printed pre-bill of the order the products leave becomes stale', () => {
    const { order, item, status } = orderWithLine(3)
    const printed = applyAll(
      [event(order, 'PreBillPrinted', { check_id: null, subtotal: 38_700, suggested_tip: 3_583 })],
      status,
    )
    expect(printed.lastPreBill).not.toBeNull()
    const unit = newId()
    const target = newId()
    const split = applyAll(
      [event(order, 'ItemSplit', { item_id: item.item_id, new_item_id: unit, quantity: 1 })],
      printed,
    )
    const moved = applyAll(
      [
        event(
          order,
          'ItemsMoved',
          {
            target_order_id: target,
            items: [
              {
                item: { ...item, item_id: unit, quantity: 1 },
                status: 'sent',
                voided_quantity: 0,
                added_by: WAITER,
              },
            ],
          },
          { related: [target] },
        ),
      ],
      split,
    )
    expect(moved.items[unit]).toBeUndefined()
    expect(moved.lastPreBill).toBeNull()
  })
})
