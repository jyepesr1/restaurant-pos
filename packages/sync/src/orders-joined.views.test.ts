import { type ApplicableEvent, type NewEvent, newId, type OrderEventType } from '@pos/core'
import { describe, expect, it } from 'vitest'
import type { LocalEvent, LocalState } from './device/store'
import { kitchenTickets, occupiesTable, openOrders, tableStatus } from './views'

// What the floor and the kitchen screen show after joining two checks (`OrdersMerged`, owner
// 10-nov-2026): nothing is printed, so the kitchen screen is the only place the dishes go to the
// new table. Built from the device's local events, as the screens do.

const TIME = '2026-10-24T15:00:00.000Z'
const KITCHEN = newId()
const BAR = newId()
const WAITER = newId()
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
    user_id: WAITER,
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

const dish = (name: string, fields: Record<string, unknown> = {}) => ({
  item_id: newId(),
  product_id: newId(),
  variant_id: null,
  name,
  unit_price: 20_000,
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
type Dish = ReturnType<typeof dish>

const tickets = (order: string, groups: [string, Dish[]][]) =>
  local('ItemsSent', order, {
    tickets: groups.map(([station, items]) => ({
      ticket_id: newId(),
      station_id: station,
      item_ids: items.map((i) => i.item_id),
    })),
  })

const asMoved = (d: Dish, status: 'sent' | 'pending' | 'ready' | 'served' = 'sent') => ({
  item: d,
  status,
  voided_quantity: 0,
  added_by: WAITER,
})

/** Table A (target) and table B (source, two tickets: kitchen and bar), joined at the end. */
function scenario() {
  const [target, source] = [newId(), newId()]
  const [tableA, tableB, tableC] = [newId(), newId(), newId()]
  const pizza = dish('Pizza')
  const pasta = dish('Pasta')
  const spritz = dish('Spritz', { quantity: 2 })
  const salad = dish('Ensalada')
  const base = [
    local('OrderOpened', target, { channel: 'dine_in', table_id: tableA, guests: 2 }),
    local('ItemAdded', target, pizza),
    local('OrderOpened', source, { channel: 'dine_in', table_id: tableB, guests: 3 }),
    local('TablesMerged', source, { table_ids: [tableC] }),
    local('ItemAdded', source, pasta),
    local('ItemAdded', source, spritz),
    local('ItemAdded', source, salad),
  ]
  const sentTarget = tickets(target, [[KITCHEN, [pizza]]])
  const sentSource = tickets(source, [
    [KITCHEN, [pasta]],
    [BAR, [spritz]],
  ])
  const events = [...base, sentTarget, sentSource]
  const join = (status: LocalState = 'confirmed', items = [pasta, spritz, salad]) =>
    local(
      'OrdersMerged',
      target,
      {
        source_order_id: source,
        items: items.map((d) => asMoved(d, d === salad ? 'pending' : 'sent')),
        order_note: null,
      },
      status,
      { related: [source] },
    )
  return { target, source, tableA, tableB, tableC, pizza, pasta, spritz, salad, events, join }
}

describe('the floor after joining', () => {
  it('the source leaves the open orders; every table of its group is free', () => {
    const s = scenario()
    // The salad was never sent: with it pending, the reducer wants the source clean of «Enviar»
    // only for changes after the first send, so a pending dish passes.
    const orders = openOrders([...s.events, s.join()])
    expect(orders.map((o) => o.status.id)).toEqual([s.target])
    const [only] = orders
    expect(occupiesTable(only?.status as never)).toBe(true)
    expect(only?.status.tableId).toBe(s.tableA)
    // The source's group is not on the target.
    expect(only?.status.mergedTables).toEqual([])
  })

  it('the target table is «taking» while the source salad is pending, then «in_kitchen»', () => {
    const s = scenario()
    const orders = openOrders([...s.events, s.join()])
    expect(tableStatus(orders)).toBe('taking')
    const joined = s.join()
    const sent = tickets(s.target, [[KITCHEN, [s.salad]]])
    expect(tableStatus(openOrders([...s.events, joined, sent]))).toBe('in_kitchen')
  })

  it('a join the hub has not confirmed yet already shows, marked as unconfirmed', () => {
    const s = scenario()
    const orders = openOrders([...s.events, s.join('pending')])
    expect(orders.map((o) => o.status.id)).toEqual([s.target])
    expect(orders[0]?.pendingConfirmation).toBe(true)
  })

  it('a join the hub rejected leaves both tables as they were', () => {
    const s = scenario()
    const orders = openOrders([...s.events, s.join('rejected')])
    expect(orders.map((o) => o.status.id).sort()).toEqual([s.source, s.target].sort())
  })

  it('the confirmed events in any order show the same floor', () => {
    const s = scenario()
    const all = [...s.events, s.join()]
    const shuffled = [...all].reverse()
    const names = (list: LocalEvent[]) =>
      openOrders(list).map((o) => [o.status.id, Object.keys(o.status.items).length])
    expect(names(shuffled)).toEqual(names(all))
  })
})

describe('the kitchen screen after joining', () => {
  it('cards of the source follow its dishes to the target table, one per ticket', () => {
    const s = scenario()
    const events = [...s.events, s.join()]
    const cards = kitchenTickets(events, openOrders(events))
    const forSource = cards.filter((c) => c.items.some((i) => i.id !== s.pizza.item_id))
    expect(cards).toHaveLength(3)
    expect(forSource).toHaveLength(2)
    for (const c of cards) expect(c.order.status.id).toBe(s.target)
    // Two tickets of the source stay two cards (kitchen and bar), each with its own key.
    expect(new Set(cards.map((c) => c.key)).size).toBe(3)
    expect(cards.map((c) => c.stationId).sort()).toEqual([KITCHEN, KITCHEN, BAR].sort())
  })

  it('a card sent before the join has no duplicate after it, and the pending dish is on no card', () => {
    const s = scenario()
    const events = [...s.events, s.join()]
    const dishes = kitchenTickets(events, openOrders(events)).flatMap((c) =>
      c.items.map((i) => i.id),
    )
    expect(dishes.sort()).toEqual([s.pizza.item_id, s.pasta.item_id, s.spritz.item_id].sort())
    expect(dishes).not.toContain(s.salad.item_id)
  })

  it('a dish that was ready arrives ready: the card is ready to take', () => {
    const s = scenario()
    const ready = local('ItemReady', s.source, { item_ids: [s.pasta.item_id] })
    const joined = local(
      'OrdersMerged',
      s.target,
      {
        source_order_id: s.source,
        items: [asMoved(s.pasta, 'ready'), asMoved(s.spritz, 'sent'), asMoved(s.salad, 'pending')],
        order_note: null,
      },
      'confirmed',
      { related: [s.source] },
    )
    const events = [...s.events, ready, joined]
    const cards = kitchenTickets(events, openOrders(events))
    const pasta = cards.find((c) => c.items.some((i) => i.id === s.pasta.item_id))
    expect(pasta?.list).toBe(true)
    expect(pasta?.order.status.id).toBe(s.target)
  })

  it('what was served before the join does not come back to the kitchen screen', () => {
    const s = scenario()
    const served = local('ItemServed', s.source, { item_ids: [s.pasta.item_id] })
    const joined = local(
      'OrdersMerged',
      s.target,
      {
        source_order_id: s.source,
        items: [asMoved(s.pasta, 'served'), asMoved(s.spritz), asMoved(s.salad, 'pending')],
        order_note: null,
      },
      'confirmed',
      { related: [s.source] },
    )
    const events = [...s.events, served, joined]
    const dishes = kitchenTickets(events, openOrders(events)).flatMap((c) =>
      c.items.map((i) => i.id),
    )
    expect(dishes).not.toContain(s.pasta.item_id)
    expect(dishes).toContain(s.spritz.item_id)
  })

  it('a dish voided after the join leaves its card; a card with nothing left disappears', () => {
    const s = scenario()
    const joined = s.join()
    const voidIt = (id: string, quantity: number) =>
      local(
        'ItemVoided',
        s.target,
        { item_id: id, quantity, already_prepared: false, ticket_id: null },
        'confirmed',
        { reason: 'Se arrepintió' },
      )
    const all = [...s.events, joined, voidIt(s.pasta.item_id, 1), voidIt(s.spritz.item_id, 1)]
    const cards = kitchenTickets(all, openOrders(all))
    const dishes = cards.flatMap((c) => c.items.map((i) => [i.id, i.quantity - i.voidedQuantity]))
    expect(dishes.find(([id]) => id === s.pasta.item_id)).toBeUndefined()
    expect(dishes.find(([id]) => id === s.spritz.item_id)).toEqual([s.spritz.item_id, 1])
  })

  it('the joined order note is read by the screen from the target order', () => {
    const s = scenario()
    const joined = local(
      'OrdersMerged',
      s.target,
      {
        source_order_id: s.source,
        items: [asMoved(s.pasta), asMoved(s.spritz), asMoved(s.salad, 'pending')],
        order_note: 'Mesa 5: alérgico al maní',
      },
      'confirmed',
      { related: [s.source] },
    )
    const events = [...s.events, joined]
    const orders = openOrders(events)
    const cards = kitchenTickets(events, orders)
    expect(cards.every((c) => c.order.status.kitchenNote === 'Mesa 5: alérgico al maní')).toBe(true)
    expect(orders[0]?.status.unsentNote).toBe(false)
  })
})
