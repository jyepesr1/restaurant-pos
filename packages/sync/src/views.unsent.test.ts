import { type ApplicableEvent, type NewEvent, newId, type OrderEventType } from '@pos/core'
import { describe, expect, it } from 'vitest'
import type { LocalEvent, LocalState } from './device/store'
import { openOrders, tableStatus, unsentChangeCount, type VisibleOrder } from './views'

// What the floor shows for changes made after the first send (`ItemModifiedAfterSend`, a new order
// note) while they wait for «Enviar» (`ChangesSent`): how many there are and what the table shows.
// Built from the device's local events, as the screens do.

const TIME = '2026-10-24T15:00:00.000Z'
const KITCHEN = newId()
let sequence = 0
let position = 0

function local<T extends OrderEventType>(
  type: T,
  orderId: string,
  data: Extract<NewEvent, { type: T }>['data'],
  status: LocalState = 'confirmed',
  extras: Partial<NewEvent> = {},
): LocalEvent {
  const base = {
    id: newId(),
    type,
    schema_version: 1,
    aggregate_type: 'order',
    aggregate_id: orderId,
    related: [],
    data,
    session_id: null,
    user_id: newId(),
    device_id: newId(),
    authorization_id: null,
    reason: null,
    device_time: TIME,
    hub_estimated_time: TIME,
    base_sequence: 0,
    ...extras,
  }
  const accepted =
    status === 'confirmed'
      ? {
          sequence: ++sequence,
          received_at: TIME,
          business_day: '2026-10-24',
          assignments: {},
          affects: [],
          authorized_by_id: null,
        }
      : {}
  return {
    event: { ...base, ...accepted } as ApplicableEvent,
    status,
    own: true,
    position: ++position,
  }
}

const itemData = (fields: Record<string, unknown> = {}) => ({
  item_id: newId(),
  product_id: newId(),
  variant_id: null,
  name: 'Tagliata',
  unit_price: 40_000,
  tax_type: 'inc' as const,
  rate: 800,
  quantity: 1,
  guest: null,
  course: null,
  modifiers: [],
  notes: null,
  catalog_version: 1,
  price_channel_id: null,
  ...fields,
})

/** An order with two dishes already in the kitchen, and the helpers to change it. */
function inKitchen(tableId: string | null = newId()) {
  const order = newId()
  const a = itemData({ name: 'Tagliata', quantity: 2 })
  const b = itemData({ name: 'Risotto' })
  const events: LocalEvent[] = [
    local('OrderOpened', order, { channel: 'dine_in', table_id: tableId, guests: 2 }),
    local('ItemAdded', order, a),
    local('ItemAdded', order, b),
    local('ItemsSent', order, {
      tickets: [{ ticket_id: newId(), station_id: KITCHEN, item_ids: [a.item_id, b.item_id] }],
    }),
  ]
  const modify = (id: string, notes: string | null, status: LocalState = 'confirmed') =>
    local('ItemModifiedAfterSend', order, { item_id: id, ticket_id: newId(), notes }, status)
  const note = (notes: string | null, status: LocalState = 'confirmed') =>
    local('OrderNoteChanged', order, { notes }, status)
  const voidUnits = (id: string, quantity: number) =>
    local(
      'ItemVoided',
      order,
      { item_id: id, quantity, already_prepared: false, ticket_id: null },
      'confirmed',
      { reason: 'Se arrepintió' },
    )
  const send = (itemIds: string[], orderNote: boolean, status: LocalState = 'confirmed') =>
    local('ChangesSent', order, { item_ids: itemIds, order_note: orderNote }, status)
  const view = (...more: LocalEvent[]) => {
    const found = openOrders([...events, ...more]).find((p) => p.status.id === order)
    if (!found) throw new Error('order not open')
    return found
  }
  return { order, a: a.item_id, b: b.item_id, events, modify, note, voidUnits, send, view }
}

describe('unsentChangeCount', () => {
  it('a fresh order, or one with everything in the kitchen and nothing changed, has none', () => {
    const k = inKitchen()
    expect(unsentChangeCount(k.view().status)).toBe(0)
    const fresh = openOrders([
      local('OrderOpened', newId(), { channel: 'dine_in', table_id: null, guests: 1 }),
    ])
    expect(unsentChangeCount(fresh[0]?.status as VisibleOrder['status'])).toBe(0)
  })

  it('counts each changed dish once, however many times it was edited', () => {
    const k = inKitchen()
    const v = k.view(
      k.modify(k.a, 'sin sal'),
      k.modify(k.a, 'sin sal ni pimienta'),
      k.modify(k.b, 'aparte'),
    )
    expect(unsentChangeCount(v.status)).toBe(2)
  })

  it('the order note counts as one more, and removing it counts too', () => {
    const k = inKitchen()
    expect(unsentChangeCount(k.view(k.note('alérgico al maní')).status)).toBe(1)
    expect(unsentChangeCount(k.view(k.note('alérgico al maní'), k.modify(k.a, 'x')).status)).toBe(2)
    const sent = [k.note('cumpleaños'), k.send([], true)]
    expect(unsentChangeCount(k.view(...sent, k.note(null)).status)).toBe(1)
  })

  it('writing the note twice is still one change; writing the same one again adds none', () => {
    const k = inKitchen()
    expect(unsentChangeCount(k.view(k.note('uno'), k.note('dos')).status)).toBe(1)
    const sent = [k.note('igual'), k.send([], true)]
    expect(unsentChangeCount(k.view(...sent, k.note('igual')).status)).toBe(0)
  })

  it('a note on an order with nothing in the kitchen does not wait', () => {
    const order = newId()
    const a = itemData()
    const v = openOrders([
      local('OrderOpened', order, { channel: 'dine_in', table_id: newId(), guests: 1 }),
      local('ItemAdded', order, a),
      local('OrderNoteChanged', order, { notes: 'sin picante' }),
    ])[0]
    expect(unsentChangeCount(v?.status as VisibleOrder['status'])).toBe(0)
  })

  it('«Enviar» takes only what it names off the count', () => {
    const k = inKitchen()
    const changes = [k.modify(k.a, 'x'), k.modify(k.b, 'y'), k.note('z')]
    expect(unsentChangeCount(k.view(...changes, k.send([k.a], false)).status)).toBe(2)
    expect(unsentChangeCount(k.view(...changes, k.send([k.a, k.b], true)).status)).toBe(0)
  })

  it('a dish voided after changing no longer counts', () => {
    const k = inKitchen()
    const v = k.view(k.modify(k.b, 'x'), k.voidUnits(k.b, 1))
    expect(v.status.items[k.b]?.status).toBe('voided')
    expect(unsentChangeCount(v.status)).toBe(0)
  })

  it('a dish the kitchen already delivered no longer counts: there is nothing to tell the kitchen', () => {
    const k = inKitchen()
    // Created after the change: the hub numbers events in the order it accepts them.
    const serve = (...ids: string[]) => local('ItemServed', k.order, { item_ids: ids })
    const v = k.view(k.modify(k.a, 'x'), serve(k.a))
    expect(v.status.items[k.a]?.status).toBe('served')
    expect(unsentChangeCount(v.status)).toBe(0)
    // The other dish is still in the kitchen and keeps its change.
    expect(
      unsentChangeCount(k.view(k.modify(k.a, 'x'), k.modify(k.b, 'y'), serve(k.a)).status),
    ).toBe(1)
  })

  it('the order note stops waiting once everything was delivered', () => {
    const k = inKitchen()
    const serveAll = () => local('ItemServed', k.order, { item_ids: [k.a, k.b] })
    const v = k.view(k.note('x'), serveAll())
    // The note did wait (the dishes were in the kitchen) until they were delivered.
    expect(v.status.unsentNote).toBe(true)
    expect(unsentChangeCount(v.status)).toBe(0)
    expect(tableStatus([v])).toBe('served')
  })

  it('a dish with some units voided still counts; one with all its units voided does not', () => {
    const k = inKitchen()
    // `a` has 2 units: voiding 1 leaves it counted.
    expect(unsentChangeCount(k.view(k.modify(k.a, 'x'), k.voidUnits(k.a, 1)).status)).toBe(1)
    expect(unsentChangeCount(k.view(k.modify(k.a, 'x'), k.voidUnits(k.a, 2)).status)).toBe(0)
  })

  it('a «Enviar» of this device still pending already clears the count (persist, then show)', () => {
    const k = inKitchen()
    const v = k.view(k.modify(k.a, 'x'), k.send([k.a], false, 'pending'))
    expect(unsentChangeCount(v.status)).toBe(0)
    expect(v.pendingConfirmation).toBe(true)
    // The item shows as «sin confirmar» until the hub confirms the send.
    expect(v.itemsToConfirm.has(k.a)).toBe(true)
  })

  it('a pending change counts and marks its dish unconfirmed', () => {
    const k = inKitchen()
    const v = k.view(k.modify(k.a, 'x', 'pending'))
    expect(unsentChangeCount(v.status)).toBe(1)
    expect(v.itemsToConfirm.has(k.a)).toBe(true)
    expect(v.itemsToConfirm.has(k.b)).toBe(false)
  })

  it('a «Enviar» the hub rejected (another device sent it first) leaves the count as the hub has it', () => {
    const k = inKitchen()
    const rejected = k.send([k.a], false, 'rejected')
    // Rejected events do not count: the change still waits on this device's view.
    expect(unsentChangeCount(k.view(k.modify(k.a, 'x'), rejected).status)).toBe(1)
  })

  it('a change that the hub rejected is not counted', () => {
    const k = inKitchen()
    expect(unsentChangeCount(k.view(k.modify(k.a, 'x', 'rejected')).status)).toBe(0)
  })

  it('moving the dish to another table takes its change with it: the source no longer counts it', () => {
    const k = inKitchen()
    const target = newId()
    const open = local('OrderOpened', target, { channel: 'dine_in', table_id: newId(), guests: 1 })
    const change = k.modify(k.b, 'x')
    // Built in order: the hub numbers the events as it accepts them.
    const before = openOrders([...k.events, open, change]).find((p) => p.status.id === k.order)
    expect(unsentChangeCount(before?.status as VisibleOrder['status'])).toBe(1)
    const moved = before?.status.items[k.b]
    if (!moved) throw new Error('no item')
    const move = local(
      'ItemsMoved',
      k.order,
      {
        target_order_id: target,
        items: [
          {
            item: {
              item_id: moved.id,
              product_id: moved.productId,
              variant_id: moved.variantId,
              name: moved.name,
              unit_price: moved.unitPrice,
              tax_type: moved.taxType,
              rate: moved.rate,
              quantity: moved.quantity,
              guest: moved.guest,
              course: moved.course,
              modifiers: [],
              notes: moved.notes,
            },
            status: 'sent',
            voided_quantity: 0,
            added_by: moved.addedBy,
          },
        ],
      } as never,
      'confirmed',
      { related: [target] },
    )
    const orders = openOrders([...k.events, open, change, move])
    const source = orders.find((p) => p.status.id === k.order)
    const dest = orders.find((p) => p.status.id === target)
    // The move did happen: the dish is in the target and no longer in the source.
    expect(source?.status.items[k.b]).toBeUndefined()
    expect(dest?.status.items[k.b]).toBeDefined()
    expect(unsentChangeCount(source?.status as VisibleOrder['status'])).toBe(0)
    expect(unsentChangeCount(dest?.status as VisibleOrder['status'])).toBe(0)
  })
})

describe('tableStatus with changes waiting', () => {
  it('everything in the kitchen and nothing changed: «in_kitchen»', () => {
    expect(tableStatus([inKitchen().view()])).toBe('in_kitchen')
  })

  it('a changed dish makes the table «taking» again, even with everything already sent', () => {
    const k = inKitchen()
    expect(tableStatus([k.view(k.modify(k.a, 'sin sal'))])).toBe('taking')
  })

  it('so does the order note', () => {
    const k = inKitchen()
    expect(tableStatus([k.view(k.note('alérgico al maní'))])).toBe('taking')
  })

  it('«Enviar» sends it back to «in_kitchen»', () => {
    const k = inKitchen()
    expect(tableStatus([k.view(k.modify(k.a, 'x'), k.note('y'), k.send([k.a], true))])).toBe(
      'in_kitchen',
    )
  })

  it('waiting changes win over a dish that is ready: the waiter must finish what they started', () => {
    const k = inKitchen()
    const ready = local('ItemReady', k.order, { item_ids: [k.b] })
    expect(tableStatus([k.view(ready)])).toBe('ready')
    expect(tableStatus([k.view(ready, k.modify(k.a, 'x'))])).toBe('taking')
  })

  it('and over the check: a table that already asked for the pre-bill goes back to «taking»', () => {
    const k = inKitchen()
    const preBill = local('PreBillPrinted', k.order, { check_id: null, suggested_tip: 0 } as never)
    expect(tableStatus([k.view(preBill)])).toBe('check')
    expect(tableStatus([k.view(preBill, k.modify(k.a, 'x'))])).toBe('taking')
  })

  it('a table with two merged orders is «taking» if either has changes waiting', () => {
    const one = inKitchen()
    const two = inKitchen()
    expect(tableStatus([one.view(), two.view()])).toBe('in_kitchen')
    expect(tableStatus([one.view(), two.view(two.modify(two.a, 'x'))])).toBe('taking')
  })

  it('a rejected change does not light the table', () => {
    const k = inKitchen()
    expect(tableStatus([k.view(k.modify(k.a, 'x', 'rejected'))])).toBe('in_kitchen')
  })

  it('a dish changed and then voided does not leave the table «taking»', () => {
    const k = inKitchen()
    expect(tableStatus([k.view(k.modify(k.b, 'x'), k.voidUnits(k.b, 1))])).toBe('in_kitchen')
  })

  it('an order without products is «open», not «free»', () => {
    const v = openOrders([
      local('OrderOpened', newId(), { channel: 'dine_in', table_id: newId(), guests: 1 }),
    ])
    expect(tableStatus(v)).toBe('open')
  })
})
