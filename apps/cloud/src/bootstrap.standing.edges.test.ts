import { newId, type OrderEvent } from '@pos/core'
import { beforeAll, describe, expect, it } from 'vitest'
import { event } from '../../../packages/core/src/testing/factory'
import { type BootstrapPage, bootstrapEvents } from './bootstrap'
import { createWorld, type World } from './testing/world'

// Edges of what still stands from before the window (`standingEvents`): moves and merges that take
// a table's mark off, isolation between restaurants and locations (row-level security), paging with
// the recent events, and no duplicates.

let m: World
beforeAll(async () => {
  m = await createWorld()
})

const WINDOW = '2026-10-20'
const day = (d: number) => {
  const date = `2026-10-${String(d).padStart(2, '0')}`
  return { business_day: date, received_at: `${date}T20:00:00.000Z` }
}
const tableEvent = (table: string, type: 'TableReserved' | 'TableMarkedDirty', d: number) =>
  event(
    table,
    type,
    type === 'TableReserved' ? { table_id: table, note: null } : { table_id: table },
    { ...day(d), aggregate_type: 'table' },
  )
const soldOut = (product: string, d: number) =>
  event(
    product,
    'ProductSoldOut',
    { product_id: product, variant_id: null },
    { ...day(d), aggregate_type: 'product' },
  )
const opened = (table: string, d: number) =>
  event(newId(), 'OrderOpened', { channel: 'dine_in', table_id: table, guests: 2 }, day(d))

type Hub = Awaited<ReturnType<World['newHub']>>
async function upload(hub: Hub, events: readonly OrderEvent[]) {
  const numbered = events.map((e, i) => ({ ...e, sequence: i + 1 }))
  const r = await m.cloud.receiveEvents(hub.hub, numbered)
  expect(r.every((x) => x.status === 'saved')).toBe(true)
  return numbered
}
async function pages(hub: Hub, limit = 1000) {
  const got: OrderEvent[] = []
  let after = 0
  for (;;) {
    const page: BootstrapPage = await bootstrapEvents(m.sql, hub.hub, WINDOW, after, limit)
    got.push(...page.events)
    if (page.next_after === null) break
    after = page.next_after
  }
  return got
}
const ids = (es: readonly OrderEvent[]) => es.map((e) => e.id)

describe('standing events: what takes a mark off', () => {
  it('an order moved to the table, or a merge that includes it, takes the reservation off', async () => {
    const [moved, merged, other, kept] = [newId(), newId(), newId(), newId()]
    const hub = await m.newHub()
    const order = opened(other, 13)
    await upload(hub, [
      tableEvent(moved, 'TableReserved', 10),
      tableEvent(merged, 'TableReserved', 10),
      tableEvent(kept, 'TableReserved', 10),
      order,
      event(order.aggregate_id, 'OrderMovedTable', { target_table_id: moved }, day(14)),
      event(order.aggregate_id, 'TablesMerged', { table_ids: [merged, other] }, day(14)),
    ])
    const got = await pages(hub)
    const reserved = got.filter((e) => e.type === 'TableReserved').map((e) => e.aggregate_id)
    expect(reserved).toEqual([kept])
  })

  it('an event after a reservation on ANOTHER table takes nothing off', async () => {
    const [a, b] = [newId(), newId()]
    const hub = await m.newHub()
    await upload(hub, [tableEvent(a, 'TableReserved', 10), opened(b, 15)])
    const got = await pages(hub)
    expect(got.filter((e) => e.type === 'TableReserved')).toHaveLength(1)
  })

  it('an order opened BEFORE the reservation does not take it off', async () => {
    const a = newId()
    const hub = await m.newHub()
    await upload(hub, [opened(a, 9), tableEvent(a, 'TableReserved', 10)])
    const got = await pages(hub)
    expect(got.filter((e) => e.type === 'TableReserved')).toHaveLength(1)
  })

  it('two reservations of the same table: only the last one comes down', async () => {
    const a = newId()
    const hub = await m.newHub()
    const [first, second] = await upload(hub, [
      tableEvent(a, 'TableReserved', 10),
      tableEvent(a, 'TableReserved', 11),
    ])
    const got = await pages(hub)
    expect(ids(got.filter((e) => e.type === 'TableReserved'))).toEqual([second?.id])
    expect(ids(got)).not.toContain(first?.id)
  })
})

describe('standing events: isolation', () => {
  it('another restaurant with the same table and product ids brings nothing into this download', async () => {
    const table = newId()
    const product = newId()
    const mine = await m.newHub()
    const theirs = await m.newHub()
    await upload(mine, [])
    await upload(theirs, [tableEvent(table, 'TableReserved', 10), soldOut(product, 10)])
    expect(await pages(mine)).toEqual([])
    expect(await pages(theirs)).toHaveLength(2)
  })

  it("a table sat at in another restaurant does not take off this one's reservation", async () => {
    const table = newId()
    const mine = await m.newHub()
    const theirs = await m.newHub()
    await upload(mine, [tableEvent(table, 'TableReserved', 10)])
    await upload(theirs, [opened(table, 15)])
    expect((await pages(mine)).map((e) => e.type)).toEqual(['TableReserved'])
  })

  it('another location of the same restaurant: its marks stay its own', async () => {
    const restaurant = newId()
    const table = newId()
    const here = await m.newHub(restaurant)
    const there = await m.newHub(restaurant)
    await upload(there, [tableEvent(table, 'TableReserved', 10), soldOut(newId(), 10)])
    expect(await pages(here)).toEqual([])
    // And a sit-down there does not take the reservation off here.
    await upload(here, [tableEvent(table, 'TableReserved', 11)])
    await m.cloud.receiveEvents(
      there.hub,
      [opened(table, 16)].map((e, i) => ({ ...e, sequence: 100 + i })),
    )
    expect((await pages(here)).filter((e) => e.type === 'TableReserved')).toHaveLength(1)
  })
})

describe('standing events: paging and duplicates', () => {
  it('standing events plus recent ones, in pages of 1: nothing twice, nothing missing, in order', async () => {
    const [t1, t2] = [newId(), newId()]
    const p = newId()
    const hub = await m.newHub()
    const sent = await upload(hub, [
      tableEvent(t1, 'TableReserved', 10),
      soldOut(p, 11),
      opened(newId(), 20),
      tableEvent(t2, 'TableReserved', 21),
      opened(newId(), 22),
    ])
    const got = await pages(hub, 1)
    expect(new Set(ids(got)).size).toBe(got.length)
    expect(ids(got)).toEqual(ids(sent))
    expect(await pages(hub, 1000)).toEqual(got)
  })

  it('a standing event inside the window is not repeated', async () => {
    const t = newId()
    const hub = await m.newHub()
    const [e] = await upload(hub, [tableEvent(t, 'TableReserved', 22)])
    expect(ids(await pages(hub))).toEqual([e?.id])
  })

  it('a hub without events gets nothing', async () => {
    const hub = await m.newHub()
    expect(await pages(hub)).toEqual([])
  })
})
