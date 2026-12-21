import { newId, type OrderEvent } from '@pos/core'
import { type LocalEvent, tableMarks } from '@pos/sync'
import fc from 'fast-check'
import { beforeAll, describe, expect, it } from 'vitest'
import { event } from '../../../packages/core/src/testing/factory'
import { type BootstrapPage, bootstrapEvents } from './bootstrap'
import { createWorld, type World } from './testing/world'

// What still stands from before the window comes down to a new register PC (pending from «Salón y
// cocina: cierre de pendientes de la Fase 1»): a reservation made days before, a dirty mark, and a
// product sold out last week, if nothing after took them off. The check: the floor a device folds
// from the downloaded events is the floor it folds from every event.

let m: World
beforeAll(async () => {
  m = await createWorld()
})

const WINDOW = '2026-10-20'
const day = (d: number) => {
  const date = `2026-10-${String(d).padStart(2, '0')}`
  return { business_day: date, received_at: `${date}T20:00:00.000Z` }
}

async function download(events: readonly OrderEvent[], limit = 1000) {
  const hub = await m.newHub()
  const numbered = events.map((e, i) => ({ ...e, sequence: i + 1 }))
  expect((await m.cloud.receiveEvents(hub.hub, numbered)).every((r) => r.status === 'saved')).toBe(
    true,
  )
  const got: OrderEvent[] = []
  let after = 0
  for (;;) {
    const page: BootstrapPage = await bootstrapEvents(m.sql, hub.hub, WINDOW, after, limit)
    got.push(...page.events)
    if (page.next_after === null) break
    after = page.next_after
  }
  return { all: numbered, got }
}

const locals = (events: readonly OrderEvent[]): LocalEvent[] =>
  [...events]
    .sort((a, b) => a.sequence - b.sequence)
    .map((e, position) => ({ event: e, status: 'confirmed', own: false, position }))

/** What is sold out, folded as the app does (`soldOutIds`). */
function soldOut(events: readonly OrderEvent[]) {
  const out = new Set<string>()
  for (const e of [...events].sort((a, b) => a.sequence - b.sequence)) {
    if (e.type !== 'ProductSoldOut' && e.type !== 'ProductAvailable') continue
    const key = `${e.data.product_id}:${e.data.variant_id ?? ''}`
    if (e.type === 'ProductSoldOut') out.add(key)
    else out.delete(key)
  }
  return [...out].sort()
}

const marks = (events: readonly OrderEvent[]) => [...tableMarks(locals(events))].sort()

const tableDay = (d: number) => ({ ...day(d), aggregate_type: 'table' as const })
const reserve = (table: string, d: number, note: string | null = 'Gómez 8 p. m.') =>
  event(table, 'TableReserved', { table_id: table, note }, { ...day(d), aggregate_type: 'table' })
const dirty = (table: string, d: number) =>
  event(table, 'TableMarkedDirty', { table_id: table }, { ...day(d), aggregate_type: 'table' })
const open = (table: string, d: number) =>
  event(newId(), 'OrderOpened', { channel: 'dine_in', table_id: table, guests: 2 }, day(d))
const soldOutEvent = (product: string, d: number, variant: string | null = null) =>
  event(
    product,
    'ProductSoldOut',
    { product_id: product, variant_id: variant },
    { ...day(d), aggregate_type: 'product' },
  )
const available = (product: string, d: number, variant: string | null = null) =>
  event(
    product,
    'ProductAvailable',
    { product_id: product, variant_id: variant },
    { ...day(d), aggregate_type: 'product' },
  )

describe('what stands from before the window comes down', () => {
  it('a reservation made days before, with nothing since, comes down and shows', async () => {
    const table = newId()
    const { all, got } = await download([reserve(table, 12), open(newId(), 20)])
    expect(marks(got)).toEqual([[table, { kind: 'reserved', note: 'Gómez 8 p. m.' }]])
    expect(marks(got)).toEqual(marks(all))
  })

  it('one that someone sat at, or that was canceled, does not come back', async () => {
    const [a, b] = [newId(), newId()]
    const order = open(a, 13)
    const { all, got } = await download([
      reserve(a, 12),
      order,
      event(order.aggregate_id, 'OrderCanceled', {}, { ...day(13), reason: 'se fueron' }),
      reserve(b, 12),
      event(
        b,
        'TableReservationCanceled',
        { table_id: b },
        { ...day(14), aggregate_type: 'table' },
      ),
    ])
    expect(marks(got)).toEqual([])
    expect(marks(all)).toEqual([])
    expect(got.some((e) => e.type === 'TableReserved')).toBe(false)
  })

  it('a dirty mark that a reservation replaced: only the reservation; a clean does not lift it', async () => {
    const table = newId()
    const { all, got } = await download([
      dirty(table, 10),
      reserve(table, 11, null),
      event(table, 'TableCleaned', { table_id: table }, { ...day(12), aggregate_type: 'table' }),
    ])
    expect(marks(got)).toEqual([[table, { kind: 'reserved', note: null }]])
    expect(marks(got)).toEqual(marks(all))
    expect(got.filter((e) => e.type === 'TableMarkedDirty')).toEqual([])
  })

  it('a product sold out last week comes down; one available again does not', async () => {
    const [a, b, c] = [newId(), newId(), newId()]
    const bottle = newId()
    const { all, got } = await download([
      soldOutEvent(a, 10),
      soldOutEvent(b, 10),
      available(b, 11),
      soldOutEvent(c, 10, bottle),
      soldOutEvent(c, 11),
      available(c, 12),
    ])
    expect(soldOut(got)).toEqual([`${a}:`, `${c}:${bottle}`].sort())
    expect(soldOut(got)).toEqual(soldOut(all))
  })

  it('a reservation the hub saved without applying it marked nothing and does not come down', async () => {
    const table = newId()
    const { got } = await download([{ ...reserve(table, 10), unapplied: true } as OrderEvent])
    expect(got).toEqual([])
  })

  it('property: the floor folded from the download is the floor folded from every event', async () => {
    const tables = [newId(), newId(), newId()]
    const products = [newId(), newId()]
    const op = fc.record({
      kind: fc.constantFrom(
        'reserve',
        'dirty',
        'clean',
        'cancel',
        'open',
        'merge',
        'soldOut',
        'available',
      ),
      table: fc.constantFrom(...tables),
      product: fc.constantFrom(...products),
      variant: fc.constantFrom(null, 'v'),
      day: fc.integer({ min: 1, max: 22 }),
    })
    const variant = newId()
    await fc.assert(
      fc.asyncProperty(
        fc.array(op, { maxLength: 25 }),
        fc.integer({ min: 1, max: 6 }),
        async (ops, limit) => {
          const sorted = [...ops].sort((x, y) => x.day - y.day)
          const events = sorted.map((o): OrderEvent => {
            const v = o.variant ? variant : null
            switch (o.kind) {
              case 'reserve':
                return reserve(o.table, o.day)
              case 'dirty':
                return dirty(o.table, o.day)
              case 'clean':
                return event(o.table, 'TableCleaned', { table_id: o.table }, tableDay(o.day))
              case 'cancel':
                return event(
                  o.table,
                  'TableReservationCanceled',
                  { table_id: o.table },
                  tableDay(o.day),
                )
              case 'open':
                return open(o.table, o.day)
              case 'merge':
                return event(newId(), 'TablesMerged', { table_ids: [o.table] }, day(o.day))
              case 'soldOut':
                return soldOutEvent(o.product, o.day, v)
              default:
                return available(o.product, o.day, v)
            }
          })
          const { all, got } = await download(events, limit)
          expect(marks(got)).toEqual(marks(all))
          expect(soldOut(got)).toEqual(soldOut(all))
        },
      ),
      { seed: 1412, numRuns: 40 },
    )
  }, 120_000)
})
