import { describe, expect, it } from 'vitest'
import { validateNewEvent } from '../events/order'
import { newId } from '../id'
import { event, itemCopy } from '../testing/factory'
import { applyAll, issueOf, sendItems } from '../testing/helpers'
import { applyEvent } from './apply'
import { orderTotals } from './totals'

// Edges of `ItemSplit` and of the table events in the reducer (closing of phase 1).

function orderWithLine(quantity = 4, sent = true) {
  const order = newId()
  const item = itemCopy({ quantity, unit_price: 12_900, notes: 'sin sal' })
  const status = applyAll([
    event(order, 'OrderOpened', { channel: 'dine_in', table_id: newId(), guests: 2 }),
    event(order, 'ItemAdded', item),
    ...(sent ? [sendItems(order, [item.item_id])] : []),
  ])
  return { order, item, status }
}
const split = (order: string, item: string, quantity: number, newItem = newId()) =>
  event(order, 'ItemSplit', { item_id: item, new_item_id: newItem, quantity })

describe('ItemSplit: what the new line copies', () => {
  it('copies name, price, tax, notes and kitchen status, with its own id and a later position', () => {
    const { order, item, status } = orderWithLine(4)
    const fresh = newId()
    const r = applyEvent(status, split(order, item.item_id, 3, fresh))
    const before = status?.items[item.item_id]
    const copy = r.status?.items[fresh]
    expect(copy).toMatchObject({
      id: fresh,
      quantity: 3,
      voidedQuantity: 0,
      name: before?.name,
      unitPrice: before?.unitPrice,
      rate: before?.rate,
      taxType: before?.taxType,
      notes: 'sin sal',
      status: 'sent',
    })
    expect(copy?.position).toBeGreaterThan(before?.position ?? Infinity)
    expect(r.status?.items[item.item_id]?.quantity).toBe(1)
    // The original is not touched otherwise.
    expect(r.status?.items[item.item_id]).toMatchObject({ notes: 'sin sal', status: 'sent' })
  })

  it('does not share the modifiers array with the original (a later change on one is not on both)', () => {
    const order = newId()
    const item = itemCopy({
      quantity: 2,
      modifiers: [{ modifier_id: newId(), name: 'Extra queso', extra_price: 2_000 }],
    })
    const status = applyAll([
      event(order, 'OrderOpened', { channel: 'dine_in', table_id: newId(), guests: 1 }),
      event(order, 'ItemAdded', item),
    ])
    const fresh = newId()
    const r = applyEvent(status, split(order, item.item_id, 1, fresh)).status
    const a = r?.items[item.item_id]
    const b = r?.items[fresh]
    expect(a?.modifiers).toEqual(b?.modifiers)
    expect(a?.modifiers).not.toBe(b?.modifiers)
    expect(orderTotals(r as never).net).toBe(orderTotals(status as never).net)
  })

  it('the input state is not mutated', () => {
    const { order, item, status } = orderWithLine(3)
    const snapshot = JSON.stringify(status)
    applyEvent(status, split(order, item.item_id, 1))
    expect(JSON.stringify(status)).toBe(snapshot)
  })

  it('a unit in preparation or ready keeps that status on the new line', () => {
    const { order, item, status } = orderWithLine(3)
    const ready = applyAll(
      [
        event(order, 'ItemInPreparation', { item_ids: [item.item_id] }),
        event(order, 'ItemReady', { item_ids: [item.item_id] }),
      ],
      status,
    )
    const fresh = newId()
    const r = applyEvent(ready, split(order, item.item_id, 1, fresh)).status
    expect(r?.items[fresh]?.status).toBe('ready')
  })
})

describe('ItemSplit: what stops it', () => {
  it('a line with a discount: «Primero retira el descuento»', () => {
    const { order, item, status } = orderWithLine(4, false)
    const discounted = applyAll(
      [
        event(
          order,
          'DiscountApplied',
          {
            discount_id: newId(),
            scope: 'item',
            rule: 'percent',
            value: 1000,
            unit_count: null,
            amounts: [{ item_id: item.item_id, amount: 5_160 }],
          },
          { reason: 'Cliente frecuente' },
        ),
      ],
      status,
    )
    expect(issueOf(discounted, split(order, item.item_id, 1))).toBe('has_discounts')
  })

  it('an order whose check is divided: «Primero deshaz la división»', () => {
    const { order, item, status } = orderWithLine(4, false)
    const checks = [0, 1].map((i) => ({
      check_id: newId(),
      name: `Parte ${i + 1}`,
      amount: 25_800,
      suggested_tip: 0,
      items: [],
    }))
    const divided = applyAll([event(order, 'CheckSplit', { checks })], status)
    expect(issueOf(divided, split(order, item.item_id, 1))).toBe('order_split')
    const undone = applyAll([event(order, 'SplitUndone', {})], divided)
    expect(issueOf(undone, split(order, item.item_id, 1))).toBeUndefined()
  })

  it('a closed or canceled order does not split', () => {
    const { order, item, status } = orderWithLine(4, false)
    const canceled = applyAll([event(order, 'OrderCanceled', {}, { reason: 'Error' })], status)
    expect(issueOf(canceled, split(order, item.item_id, 1))).toBe('order_closed')
  })

  it('a split without an order yet is refused, not a crash', () => {
    const { order, item } = orderWithLine(4)
    expect(applyEvent(null, split(order, item.item_id, 1)).issue).not.toBeNull()
  })

  it('splitting after the units were voided leaves at least one live unit', () => {
    const { order, item, status } = orderWithLine(4)
    const voided = applyAll(
      [
        event(
          order,
          'ItemVoided',
          { item_id: item.item_id, quantity: 2, already_prepared: false, ticket_id: null },
          { reason: 'El cliente cambió' },
        ),
      ],
      status,
    )
    // 4 ordered, 2 voided: 2 live. Splitting 1 is fine, 2 would leave the original with none.
    expect(issueOf(voided, split(order, item.item_id, 1))).toBeUndefined()
    expect(issueOf(voided, split(order, item.item_id, 2))).toBe('invalid_quantity')
  })

  it('splitting the same line twice in a row works until one live unit is left', () => {
    const { order, item, status } = orderWithLine(3)
    const once = applyAll([split(order, item.item_id, 1)], status)
    const twice = applyAll([split(order, item.item_id, 1)], once)
    expect(twice.items[item.item_id]?.quantity).toBe(1)
    expect(issueOf(twice, split(order, item.item_id, 1))).toBe('invalid_quantity')
    expect(Object.keys(twice.items)).toHaveLength(3)
    expect(orderTotals(twice as never).net).toBe(orderTotals(status as never).net)
  })

  it('applying the same event twice does nothing the second time (duplicates)', () => {
    const { order, item, status } = orderWithLine(3)
    const e = split(order, item.item_id, 1)
    const once = applyEvent(status, e).status
    const again = applyEvent(once, e)
    expect(again.status?.items[item.item_id]?.quantity).toBe(2)
    expect(Object.keys(again.status?.items ?? {})).toHaveLength(2)
  })
})

describe('ItemSplit: schema', () => {
  const base = () => ({
    ...event(newId(), 'TicketReprinted', { ticket_id: newId() }),
    type: 'ItemSplit',
  })
  it.each([0, -1, 1.5, 1001, Number.NaN, '2'])('quantity %s is refused', (quantity) => {
    expect(
      validateNewEvent({ ...base(), data: { item_id: newId(), new_item_id: newId(), quantity } })
        .ok,
    ).toBe(false)
  })
  it('extra fields and missing ids are refused', () => {
    expect(validateNewEvent({ ...base(), data: { item_id: newId(), quantity: 1 } }).ok).toBe(false)
    expect(
      validateNewEvent({
        ...base(),
        data: { item_id: newId(), new_item_id: newId(), quantity: 1, price: 1 },
      }).ok,
    ).toBe(false)
  })
})

describe('table events in the order reducer', () => {
  it('never change an order: the state comes back as it was, with a «not an order event» issue', () => {
    const { order, status } = orderWithLine(1)
    const table = newId()
    for (const aggregate of [table, order])
      for (const type of [
        'TableMarkedDirty',
        'TableCleaned',
        'TableReserved',
        'TableReservationCanceled',
      ] as const) {
        const e = {
          ...event(order, 'TicketReprinted', { ticket_id: newId() }),
          type,
          aggregate_type: 'table',
          aggregate_id: aggregate,
          related: [],
          data: { table_id: table, note: null },
        }
        const r = applyEvent(status, e as never)
        expect(r.status, type).toBe(status)
        expect(r.issue?.type, type).toMatch(/^(foreign_event|not_in_order)$/)
        expect(applyEvent(null, e as never).status, type).toBeNull()
      }
  })
})
