import v8 from 'node:v8'
import vm from 'node:vm'
import { newId, type OrderEvent } from '@pos/core'
import { describe, expect, it } from 'vitest'
import { cashPaymentData, event, itemCopy } from '../../../packages/core/src/testing/factory'
import { inRestaurant } from './cloud'
import { addDays } from './panel'
import { type ReportConfig, saveDays, summarizePeriod } from './report-days'
import { CloudStore, loadAggregates, loadPeriod, locationScopes, PERIOD_TYPES } from './reports'
import { createWorld } from './testing/world'

// Volume of the reports of any period (task 1.11c-3): what a Worker (128 MB, limited CPU) does with
// months of data at the pilot's volume (~1,500 events a day, 80 products, voids and discounts).
// - Computing the days' summaries: one request computes at most the budget (62 days, 8 s), a week
//   of events loaded at a time: the memory is a week's events, never the whole period.
// - Summing a year of stored summaries: read a month at a time, so the memory is a month's
//   summaries and the running sum.
// It prints the times, the memory and the size of a day's summary; it fails only far from normal.

const DAYS = 62
const ORDERS_PER_DAY = 214
const PRODUCTS = Array.from({ length: 80 }, (_, i) => ({
  product_id: newId(),
  name: `Producto ${i + 1}`,
  unit_price: 9_900 + i * 700,
}))
const CONFIG: ReportConfig = { sales_by_waiter: 'added_by', rounding_mode: 'half_up' }
const CASHIER = newId()
const WAITERS = [newId(), newId(), newId(), newId()]
const MB = 1024 * 1024

function history(): OrderEvent[] {
  const events: OrderEvent[] = []
  let sequence = 0
  const push = (e: OrderEvent, day: string, minute: number) => {
    sequence += 1
    const at = new Date(Date.parse(`${day}T17:00:00.000Z`) + minute * 60_000).toISOString()
    events.push({ ...e, sequence, business_day: day, received_at: at })
  }
  const register = newId()
  for (let d = 0; d < DAYS; d++) {
    const day = new Date(Date.UTC(2026, 6, 1 + d)).toISOString().slice(0, 10)
    const shift = newId()
    const shiftEvent = (type: string, data: unknown) =>
      ({
        id: newId(),
        type,
        schema_version: 1,
        aggregate_type: 'register_shift',
        aggregate_id: shift,
        related: [],
        data,
        session_id: null,
        user_id: CASHIER,
        device_id: register,
        authorization_id: null,
        reason: null,
        device_time: `${day}T17:00:00.000Z`,
        hub_estimated_time: `${day}T17:00:00.000Z`,
        base_sequence: 0,
        assignments: {},
        affects: [],
        authorized_by_id: null,
      }) as unknown as OrderEvent
    push(shiftEvent('ShiftOpened', { register_id: register, base: 100_000 }), day, 0)
    for (let o = 0; o < ORDERS_PER_DAY; o++) {
      const order = newId()
      const waiter = WAITERS[o % WAITERS.length] as string
      const items = [0, 1, 2].map((k) => {
        const p = PRODUCTS[(o * 7 + k * 13 + d) % PRODUCTS.length] as (typeof PRODUCTS)[number]
        return itemCopy({ product_id: p.product_id, name: p.name, unit_price: p.unit_price })
      })
      push(
        event(order, 'OrderOpened', { channel: 'dine_in', table_id: newId(), guests: 2 }),
        day,
        o,
      )
      for (const item of items)
        push({ ...event(order, 'ItemAdded', item), user_id: waiter }, day, o)
      push(
        event(order, 'ItemsSent', {
          tickets: [
            { ticket_id: newId(), station_id: newId(), item_ids: items.map((i) => i.item_id) },
          ],
        }),
        day,
        o,
      )
      let total = items.reduce((a, i) => a + i.unit_price, 0)
      // One table in twenty voids a product already sent.
      if (o % 20 === 0) {
        const voided = items[0] as (typeof items)[number]
        push(
          event(
            order,
            'ItemVoided',
            { item_id: voided.item_id, quantity: 1, already_prepared: true, ticket_id: null },
            { reason: 'Se equivocó de plato' },
          ),
          day,
          o,
        )
        total -= voided.unit_price
      }
      push(
        event(order, 'PaymentRecorded', cashPaymentData(total, { register_shift_id: shift })),
        day,
        o + 1,
      )
      push(event(order, 'OrderClosed', {}), day, o + 1)
    }
    const cashCount = newId()
    push(
      shiftEvent('CashCountRecorded', {
        cash_count_id: cashCount,
        tally: [{ value: 1_000, quantity: 100 }],
        counted_cash: 100_000,
      }),
      day,
      300,
    )
    push(
      shiftEvent('ShiftClosed', {
        cash_count_id: cashCount,
        expected_cash: 100_000,
        counted_cash: 100_000,
        variance: 0,
        justification: null,
        other_methods: [],
      }),
      day,
      301,
    )
  }
  return events
}

// The live memory, not what is waiting to be collected: a full collection before each sample.
v8.setFlagsFromString('--expose_gc')
const gc = vm.runInNewContext('gc') as () => void
const heap = () => {
  gc()
  return process.memoryUsage().heapUsed
}

describe('volume of the reports of any period', () => {
  it('two months computed within the budget, and a year of summaries summed a month at a time', {
    timeout: 900_000,
  }, async () => {
    const m = await createWorld()
    const hub = await m.newHub()
    const events = history()
    for (let i = 0; i < events.length; i += 500) {
      const r = await m.cloud.receiveEvents(hub.hub, events.slice(i, i + 500))
      expect(r.every((x) => x.status === 'saved')).toBe(true)
    }
    const from = events[0]?.business_day as string
    const until = events.at(-1)?.business_day as string
    const location = hub.hub.locationId

    /** One request as the panel's: the read (and what it computes), then saving it. */
    const request = async (a: string, b: string) => {
      const started = performance.now()
      const answer = await inRestaurant(
        m.sql,
        hub.restaurantId,
        async (tx) => {
          const { all } = await locationScopes(tx, hub.restaurantId, location)
          return summarizePeriod(tx, all, location, a, b, CONFIG, {
            detail: false,
            budget: { days: DAYS, ms: 600_000 },
          })
        },
        { readOnly: true },
      )
      const ms = performance.now() - started
      await inRestaurant(m.sql, hub.restaurantId, (tx) =>
        saveDays(tx, hub.restaurantId, location, answer.computed, m.clock.now),
      )
      return { answer, ms }
    }

    /** The live memory of what one step keeps at once (after a full collection). */
    const held = async (load: () => Promise<unknown>) => {
      const before = heap()
      const kept = await load()
      const mb = (heap() - before) / MB
      expect(kept).toBeTruthy()
      return mb
    }
    // What computing keeps at once: a week of events and the orders and shifts they touch.
    const week = await held(() =>
      inRestaurant(m.sql, hub.restaurantId, async (tx) => {
        const { all } = await locationScopes(tx, hub.restaurantId, location)
        const store = new CloudStore()
        await loadPeriod(tx, all, store, PERIOD_TYPES, from, addDays(from, 6))
        await loadAggregates(tx, all, store, store.allAggregates())
        return store
      }),
    )

    // 1. Computing: the whole two months, as the first request after uploading them.
    const computing = await request(from, until)
    expect(computing.answer.computed).toHaveLength(DAYS)
    const perDay = computing.ms / DAYS
    // 2. Read again, everything stored.
    const stored = await request(from, until)
    expect(stored.answer.computed).toHaveLength(0)
    const dayBytes = (
      await m.db.query<{ b: number }>(
        `SELECT avg(pg_column_size(summary) )::int AS b, avg(length(summary::text))::int AS t
         FROM report_days WHERE restaurant_id = $1`,
        [hub.restaurantId],
      )
    ).rows[0] as unknown as { b: number; t: number }

    // 3. A year: the stored days copied to the rest of the year (as the owner).
    await m.owner.query(
      `INSERT INTO report_days (restaurant_id, location_id, business_day, version, computed_version,
                                summary_format, summary, computed_at)
       SELECT r.restaurant_id, r.location_id, r.business_day + (k * ${DAYS}), 1, 1,
              r.summary_format, r.summary, r.computed_at
       FROM report_days r CROSS JOIN generate_series(1, 5) AS k
       WHERE r.restaurant_id = $1`,
      [hub.restaurantId],
    )
    const yearUntil = new Date(Date.parse(`${from}T00:00:00Z`) + (DAYS * 6 - 1) * 86_400_000)
      .toISOString()
      .slice(0, 10)
    const year = await request(from, yearUntil)
    if (year.answer.status !== 'ready') throw new Error('not ready')
    expect(year.answer.byDay).toHaveLength(DAYS * 6)
    expect(year.answer.summary.report.sales.net).toBe(
      (stored.answer.status === 'ready' ? stored.answer.summary.report.sales.net : 0) * 6,
    )
    // What summing keeps at once: a month of stored summaries.
    const month = await held(() =>
      m.db.query('SELECT summary FROM report_days WHERE restaurant_id = $1 LIMIT 31', [
        hub.restaurantId,
      ]),
    )

    console.log(
      [
        `${DAYS} días, ${events.length} eventos (${Math.round(events.length / DAYS)} por día).`,
        `Calcular los ${DAYS} días: ${Math.round(computing.ms)} ms (${Math.round(perDay)} ms por día); una semana de eventos cargada ocupa ${week.toFixed(1)} MB.`,
        `Resumen de un día: ${(dayBytes.t / 1024).toFixed(1)} KB de JSON (${(dayBytes.b / 1024).toFixed(1)} KB en Postgres); un mes de resúmenes ocupa ${month.toFixed(1)} MB.`,
        `Sumar ${DAYS} días guardados: ${Math.round(stored.ms)} ms.`,
        `Sumar ${DAYS * 6} días guardados (un año): ${Math.round(year.ms)} ms.`,
      ].join('\n'),
    )
    // Far from a Worker's 128 MB: a week of events and a month of summaries at a time.
    expect(week).toBeLessThan(60)
    expect(month).toBeLessThan(10)
    // The default budget (8 s) holds weeks of days, not one.
    expect(perDay).toBeLessThan(1_000)
  })
})
