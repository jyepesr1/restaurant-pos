import { newId, type OrderEvent } from '@pos/core'
import fc from 'fast-check'
import { beforeAll, describe, expect, it } from 'vitest'
import { event, itemCopy } from '../../../packages/core/src/testing/factory'
import { DAYS } from '../../../packages/sync/src/testing/histories'
import { reportStory, storyEvents } from '../../../packages/sync/src/testing/report-stories'
import { type BootstrapPage, bootstrapEvents } from './bootstrap'
import { type AuthenticatedHub, aggregatesOf, inRestaurant } from './cloud'
import { openOrderEvents, orderClosure } from './live'
import { openShiftIds } from './register'
import { bySequence, locationScopes, scopeFilter } from './reports'
import type { Sql } from './sql'
import { createWorld, secondActiveHub, type World } from './testing/world'

// A new register PC's download (task 1.12) paged in SQL (pending item of 1.12, done in 1.11c-3):
// every page is the same as the previous code's, which computed the whole set in memory on each
// page. The reference below is that code, as it was.

const BEGINNING = '2000-01-01'

async function referenceBootstrap(
  sql: Sql,
  hub: AuthenticatedHub,
  fromDay: string,
  after: number,
  limit: number,
): Promise<BootstrapPage> {
  return inRestaurant(
    sql,
    hub.restaurantId,
    async (tx) => {
      const { live } = await locationScopes(tx, hub.restaurantId, hub.locationId)
      if (live.hubIds.length === 0) return { events: [], history_from: fromDay, next_after: null }
      const found = new Map<string, OrderEvent>()
      for (const e of (await openOrderEvents(tx, live, BEGINNING)).events) found.set(e.id, e)
      // The open shifts take the day back to when each one was opened.
      const shifts = await openShiftIds(tx, live, BEGINNING)
      const openingDay = async (ids: readonly string[]) => {
        if (ids.length === 0) return null
        const [row] = await tx.query<{ day: unknown }>(
          `SELECT min(business_day)::text AS day FROM events
           WHERE restaurant_id = $1 AND type = 'ShiftOpened' AND aggregate_id = ANY($2::text[])`,
          [hub.restaurantId, ids],
        )
        return typeof row?.day === 'string' ? row.day : null
      }
      const f = scopeFilter(live, 4)
      const windowFrom = async (day: string) =>
        (
          await tx.query<{ content: unknown }>(
            `SELECT e.content FROM events e
             WHERE e.restaurant_id = $1 AND e.hub_id = ANY($2::text[]) AND e.business_day >= $3::date${f.sql}`,
            [hub.restaurantId, live.hubIds, day, ...f.params],
          )
        ).map((r) => r.content as OrderEvent)
      // The window goes back until every shift it touches is whole (a few rounds at most).
      let from = fromDay
      const opened = await openingDay(shifts)
      if (opened && opened < from) from = opened
      let window = await windowFrom(from)
      for (let round = 0; round < 10; round++) {
        const touched = new Set<string>()
        for (const e of window) {
          if (e.aggregate_type === 'register_shift') touched.add(e.aggregate_id)
          const shift = (e.data as { register_shift_id?: unknown }).register_shift_id
          if (typeof shift === 'string') touched.add(shift)
        }
        const earliest = await openingDay([...touched])
        if (!earliest || earliest >= from) break
        from = earliest
        window = await windowFrom(from)
      }
      for (const e of window) found.set(e.id, e)
      // Every order the window touches, whole.
      const orders = new Set<string>()
      for (const e of window)
        if (e.aggregate_type === 'order') for (const id of aggregatesOf(e)) orders.add(id)
      for (const e of (await orderClosure(tx, live, [...orders])).events) found.set(e.id, e)
      const all = [...found.values()].filter((e) => e.sequence > after).sort(bySequence)
      const events = all.slice(0, limit)
      const last = events.at(-1)
      return {
        events,
        history_from: from,
        next_after: all.length > limit && last ? last.sequence : null,
      }
    },
    { readOnly: true },
  )
}

let m: World
beforeAll(async () => {
  m = await createWorld()
})

async function pages(
  next: (after: number) => Promise<BootstrapPage>,
): Promise<{ events: OrderEvent[]; from: string; pages: number }> {
  const events: OrderEvent[] = []
  let after = 0
  let from = ''
  let n = 0
  for (;;) {
    const page = await next(after)
    n++
    events.push(...page.events)
    from = page.history_from
    if (page.next_after === null) break
    after = page.next_after
  }
  return { events, from, pages: n }
}

describe('the download of a new register PC, paged in SQL', () => {
  it('an open order brings the order merged into it, from before the window', async () => {
    const hub = await m.newHub()
    const early = { business_day: '2026-10-01', received_at: '2026-10-01T20:00:00.000Z' }
    const source = newId()
    const target = newId()
    const copy = itemCopy()
    const list = [
      event(source, 'OrderOpened', { channel: 'dine_in', table_id: newId(), guests: 2 }, early),
      event(source, 'ItemAdded', copy, early),
      event(target, 'OrderOpened', { channel: 'dine_in', table_id: newId(), guests: 2 }, early),
      event(
        target,
        'OrdersMerged',
        {
          source_order_id: source,
          items: [
            {
              item: copy,
              status: 'pending',
              voided_quantity: 0,
              added_by: newId(),
            },
          ],
        },
        { ...early, related: [source] },
      ),
      // Something of another order in the window, so the window is not empty.
      event(
        newId(),
        'OrderOpened',
        { channel: 'dine_in', table_id: newId(), guests: 1 },
        {
          business_day: '2026-10-20',
          received_at: '2026-10-20T20:00:00.000Z',
        },
      ),
    ].map((e, i) => ({ ...e, sequence: i + 1 }))
    expect((await m.cloud.receiveEvents(hub.hub, list)).every((r) => r.status === 'saved')).toBe(
      true,
    )
    for (const limit of [1, 2, 1000]) {
      const now = await pages((after) =>
        bootstrapEvents(m.sql, hub.hub, '2026-10-20', after, limit),
      )
      const before = await pages((after) =>
        referenceBootstrap(m.sql, hub.hub, '2026-10-20', after, limit),
      )
      expect(now.events.map((e) => e.id)).toEqual(before.events.map((e) => e.id))
      expect(now.events).toHaveLength(list.length)
      expect(now.pages).toBe(before.pages)
    }
  })

  it('two different events with the same sequence: an error, never a page that skips one', async () => {
    const first = await m.newHub()
    const day = { business_day: '2026-10-20', received_at: '2026-10-20T20:00:00.000Z' }
    const open = (n: number) => ({
      ...event(newId(), 'OrderOpened', { channel: 'dine_in', table_id: newId(), guests: n }, day),
      sequence: 1,
    })
    expect((await m.cloud.receiveEvents(first.hub, [open(1)]))[0]?.status).toBe('saved')
    // Another PC of the same location (legacy data, two active) that numbers from 1 again.
    const { hub: second } = await secondActiveHub(m, first, { name: 'Otra caja' })
    expect((await m.cloud.receiveEvents(second, [open(2)]))[0]?.status).toBe('saved')
    for (const limit of [1, 1000])
      await expect(bootstrapEvents(m.sql, first.hub, '2026-10-20', 0, limit)).rejects.toThrow(
        /misma secuencia 1/,
      )
  })

  it('gives the same events, pages and first day as computing the whole set each page', async () => {
    await fc.assert(
      fc.asyncProperty(
        reportStory,
        fc.constantFrom(...DAYS, '2026-10-26', '2026-10-26', '2026-10-26'),
        fc.integer({ min: 1, max: 40 }),
        async (story, fromDay, limit) => {
          const events = storyEvents(story)
          const hub = await m.newHub()
          expect(
            (await m.cloud.receiveEvents(hub.hub, events)).every((r) => r.status === 'saved'),
          ).toBe(true)
          const now = await pages((after) => bootstrapEvents(m.sql, hub.hub, fromDay, after, limit))
          const before = await pages((after) =>
            referenceBootstrap(m.sql, hub.hub, fromDay, after, limit),
          )
          expect(now.from).toBe(before.from)
          expect(now.events.map((e) => e.id)).toEqual(before.events.map((e) => e.id))
          expect(now.pages).toBe(before.pages)
        },
      ),
      { seed: 20_261_221, numRuns: 60 },
    )
  }, 600_000)
})
