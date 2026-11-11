import { newId, type OrderEvent } from '@pos/core'
import { kitchenTickets, type LocalEvent, openOrders } from '@pos/sync'
import { beforeEach, describe, expect, it } from 'vitest'
import {
  cashPaymentData,
  event,
  itemCopy,
  WAITER,
} from '../../../packages/core/src/testing/factory'
import { type LiveFloor, ticketJson } from './live'
import { panelRequest } from './testing/panel'
import { person, publish, signInAs } from './testing/session'
import { createWorld, type TestHub, type World } from './testing/world'

// Joining two checks (`OrdersMerged`, owner 10-nov-2026) on the owner's panel: the cloud rebuilds
// the floor from the uploaded events and must show what the register shows: the target with both
// notes and every dish, the source gone with all the tables of its group free, and the kitchen
// cards on the new table.

let m: World
let hub: TestHub
let cookie: string

const TODAY = '2026-10-26'
const at = (minute: number) => ({
  business_day: TODAY,
  received_at: `2026-10-26T14:${String(minute).padStart(2, '0')}:00.000Z`,
})

beforeEach(async () => {
  m = await createWorld()
  hub = await m.newHub()
  const owner = person(['remote_access', 'view_reports'], 'Dueña')
  await publish(m, hub, [owner])
  cookie = await signInAs(m, hub, owner)
})

const numbered = (events: readonly OrderEvent[]) =>
  events.map((e, i) => ({ ...e, sequence: i + 1 }))

async function upload(events: readonly OrderEvent[]) {
  const r = await m.cloud.receiveEvents(hub.hub, events)
  expect(r.every((x) => x.status === 'saved' || x.status === 'already_stored')).toBe(true)
}

function onDevice(events: readonly OrderEvent[]) {
  const locals: LocalEvent[] = [...events]
    .sort((a, b) => a.sequence - b.sequence)
    .map((e, position) => ({ event: e, status: 'confirmed', own: false, position }))
  const orders = openOrders(locals)
  return { orders, tickets: kitchenTickets(locals, orders) }
}

const floor = async () => {
  const r = await panelRequest(m, 'GET', '/v1/panel/floor', { cookie })
  expect(r.status).toBe(200)
  return (await r.json()) as LiveFloor
}
const summary = async () => {
  const r = await panelRequest(m, 'GET', '/v1/panel/summary', { cookie })
  expect(r.status).toBe(200)
  return (await r.json()) as {
    open: { orders: number; tables: number; guests: number; total: number }
  }
}

async function same(events: readonly OrderEvent[]) {
  const all = numbered(events)
  await upload(all)
  const body = await floor()
  const device = onDevice(all)
  expect(body.orders).toEqual(JSON.parse(JSON.stringify(device.orders.map((p) => p.status))))
  expect(body.tickets).toEqual(device.tickets.map(ticketJson))
  return { body, all }
}

const KITCHEN = newId()

/** Source on a group of two tables with a sent dish and an allergy; target on another table. */
function scenario(note: string | null = 'Mesa 5: alérgico al maní') {
  const [target, source] = [newId(), newId()]
  const [tableA, tableB, tableC] = [newId(), newId(), newId()]
  const pizza = itemCopy({ name: 'Pizza', unit_price: 30_000 })
  const pasta = itemCopy({ name: 'Pasta', unit_price: 25_000, quantity: 2 })
  const ticket = newId()
  const open = (order: string, table: string, guests: number, minute: number) =>
    event(order, 'OrderOpened', { channel: 'dine_in', table_id: table, guests }, at(minute))
  const base = [
    open(target, tableA, 2, 0),
    event(target, 'ItemAdded', pizza, at(1)),
    open(source, tableB, 4, 2),
    event(source, 'TablesMerged', { table_ids: [tableC] }, at(3)),
    event(source, 'ItemAdded', pasta, at(4)),
    event(source, 'OrderNoteChanged', { notes: 'alérgico al maní' }, at(5)),
    event(
      source,
      'ItemsSent',
      { tickets: [{ ticket_id: ticket, station_id: KITCHEN, item_ids: [pasta.item_id] }] },
      { ...at(6), assignments: { ticket_numbers: { [ticket]: 4 } } },
    ),
    event(source, 'ChangesSent', { item_ids: [], order_note: true }, at(7)),
  ]
  const join = event(
    target,
    'OrdersMerged',
    {
      source_order_id: source,
      items: [{ item: pasta, status: 'sent', voided_quantity: 0, added_by: WAITER }],
      order_note: note,
    },
    { related: [source], ...at(8) },
  )
  return { target, source, tableA, tableB, tableC, pizza, pasta, ticket, base, join }
}

describe('the owner sees a joined check', () => {
  it('only the target is open, with both notes and every dish; the kitchen card follows', async () => {
    const s = scenario()
    const { body } = await same([...s.base, s.join])
    expect(body.orders.map((o) => o.id)).toEqual([s.target])
    const joined = body.orders[0]
    expect(joined?.notes).toBe('Mesa 5: alérgico al maní')
    expect(Object.keys(joined?.items ?? {}).sort()).toEqual(
      [s.pizza.item_id, s.pasta.item_id].sort(),
    )
    expect(body.tickets.map((t) => [t.order_id, t.ticket_id, t.number])).toEqual([
      [s.target, s.ticket, 4],
    ])
  })

  it('«Mesas abiertas»: the tables of the source group are not counted, nor its guests', async () => {
    const s = scenario()
    await same(s.base)
    expect((await summary()).open).toMatchObject({ orders: 2, tables: 3, guests: 6 })
    await upload([{ ...s.join, sequence: s.base.length + 1 }])
    expect((await summary()).open).toEqual({
      orders: 1,
      tables: 1,
      guests: 2,
      total: 30_000 + 50_000,
    })
  })

  it('uploading in two batches, and the same batch again, gives the same floor', async () => {
    const s = scenario()
    const all = numbered([...s.base, s.join])
    await upload(all.slice(0, s.base.length))
    expect((await floor()).orders).toHaveLength(2)
    await upload(all.slice(s.base.length))
    await upload(all)
    const body = await floor()
    expect(body.orders.map((o) => o.id)).toEqual([s.target])
    expect(Object.keys(body.orders[0]?.items ?? {})).toHaveLength(2)
  })

  it('a join without the joined note (an old event) keeps the target note as it was', async () => {
    const s = scenario(null)
    const target = event(s.target, 'OrderNoteChanged', { notes: 'cumpleaños' }, at(2))
    const old = { ...s.join, data: { ...s.join.data } }
    delete (old.data as { order_note?: unknown }).order_note
    const { body } = await same([...s.base.slice(0, 2), target, ...s.base.slice(2), old])
    expect(body.orders.find((o) => o.id === s.target)?.notes).toBe('cumpleaños')
  })

  it('the joined check closed and paid leaves the floor; the source never comes back', async () => {
    const s = scenario()
    const close = [
      event(s.target, 'PaymentRecorded', cashPaymentData(80_000), at(9)),
      event(s.target, 'OrderClosed', {}, at(10)),
    ]
    const { body } = await same([...s.base, s.join, ...close])
    expect(body.orders).toEqual([])
    expect(body.tickets).toEqual([])
    expect((await summary()).open).toEqual({ orders: 0, tables: 0, guests: 0, total: 0 })
  })
})
