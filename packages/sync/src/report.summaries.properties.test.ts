import { newId, type OrderEvent, report, summarize, summaryReport, sumSummaries } from '@pos/core'
import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { SHIFT } from '../../core/src/testing/factory'
import { actionArb } from '../../core/src/testing/simulator'
import { closingJson, periodSummary, reportData, sumPeriodSummaries } from './hub/report'
import { MemoryStore } from './hub/store'
import { buildHistory, DAYS, type HistoryPlan, load } from './testing/histories'

// Task 1.11c-3 (docs/KPIS.md#sumar-períodos): the cloud keeps a summary per business day and adds
// them up for any period. Summing the days' summaries must give EXACTLY what the report computed
// from the events of the whole period gives: every figure, the averages, the taxes (rounded once),
// the order of each list and the register closes. Random histories from the reducer simulator, with
// reopenings on other days, payments voided and refunded on another day, register shifts, events
// the hub saved without applying them (1.7b) and both configurations.

const CONFIG = { seed: 20_261_218, numRuns: 500 }

const side = fc.constantFrom<0 | 1>(0, 1)
/**
 * The simulator's actions with more paying in full, closing and reopening, so that most histories
 * have closed tables on several days (the simulator alone rarely closes one).
 */
const richAction = fc.oneof(
  { arbitrary: actionArb, weight: 6 },
  // A payment of the whole balance, cash or card (c % 5 = 0: all that is left).
  {
    arbitrary: fc.record({
      type: fc.constant(13),
      p: side,
      a: fc.constantFrom(0, 3, 4, 5),
      b: fc.nat(999),
      c: fc.constantFrom(0, 5, 10),
    }),
    weight: 3,
  },
  // Send everything pending, and void a unit of something sent.
  {
    arbitrary: fc.record({
      type: fc.constant(1),
      p: side,
      a: fc.nat(9),
      b: fc.constant(0),
      c: fc.nat(9),
    }),
    weight: 2,
  },
  {
    arbitrary: fc.record({
      type: fc.constant(4),
      p: side,
      a: fc.nat(9),
      b: fc.nat(9),
      c: fc.nat(9),
    }),
    weight: 2,
  },
  {
    arbitrary: fc.record({
      type: fc.constant(16),
      p: side,
      a: fc.nat(9),
      b: fc.nat(9),
      c: fc.nat(9),
    }),
    weight: 2,
  },
  {
    arbitrary: fc.record({
      type: fc.constant(17),
      p: side,
      a: fc.nat(9),
      b: fc.nat(9),
      c: fc.nat(9),
    }),
    weight: 1,
  },
)
const plan = fc.record<HistoryPlan>(
  {
    actions: fc.array(richAction, { minLength: 10, maxLength: 80, size: 'max' }),
    days: fc.array(fc.nat(2), { minLength: 1, maxLength: 150 }),
    closes: fc.tuple(fc.boolean(), fc.boolean()),
    tips: fc.tuple(fc.constantFrom(0, 1_000), fc.constantFrom(0, 2_500)),
    cuts: fc.tuple(fc.nat(60), fc.nat(60)).map(([a, b]) => [Math.min(a, b), Math.max(a, b)]),
  },
  { requiredKeys: ['actions', 'days', 'closes', 'tips'] },
)
const story = fc.record({
  /** Several independent histories in one location, their events interleaved. */
  plans: fc.array(plan, { minLength: 3, maxLength: 6 }),
  /** Which history goes next when interleaving (by position). */
  interleave: fc.array(fc.nat(5), { minLength: 1, maxLength: 80 }),
  /** Which events the hub saved without applying (by position; only the kinds it marks). */
  unapplied: fc.array(fc.nat(200), { maxLength: 6 }),
  /** Who added each item (by position): three waiters, so the attribution matters. */
  waiters: fc.array(fc.nat(2), { minLength: 1, maxLength: 50 }),
  mode: fc.constantFrom('half_up' as const, 'half_even' as const),
  byWaiter: fc.constantFrom('added_by' as const, 'assigned_waiter' as const),
  from: fc.nat(2),
  length: fc.nat(2),
  /** The order in which the days are summed: any. */
  shuffle: fc.array(fc.nat(10), { minLength: 3, maxLength: 3 }),
})

const MARKABLE = [
  'PaymentRecorded',
  'PaymentVoided',
  'RefundRecorded',
  'ItemVoided',
  'OrderCanceled',
  'OrderClosed',
]
const WAITERS = [newId(), newId(), newId()]

function eventsOf(s: {
  plans: HistoryPlan[]
  interleave: number[]
  unapplied: number[]
  waiters: number[]
}): OrderEvent[] {
  // The simulator's first shift has the same id in every history: each one gets its own.
  const lists = s.plans.map(
    (p) =>
      JSON.parse(JSON.stringify(buildHistory(p).events).replaceAll(SHIFT, newId())) as OrderEvent[],
  )
  // Interleaved as the hub would receive them, each history in its own order; then numbered.
  const all: OrderEvent[] = []
  for (let i = 0; lists.some((l) => l.length > 0); i++) {
    const open = lists.filter((l) => l.length > 0)
    const next = open[(s.interleave[i % s.interleave.length] ?? 0) % open.length] as OrderEvent[]
    all.push(next.shift() as OrderEvent)
  }
  const events = all.map((e, i) => ({ ...e, sequence: i + 1 }))
  const markable = events.filter((e) => MARKABLE.includes(e.type))
  const marked = new Set(s.unapplied.map((n) => markable[n % Math.max(1, markable.length)]?.id))
  return events.map((e, i) => {
    let x = e
    if (marked.has(e.id)) x = { ...x, unapplied: true } as OrderEvent
    if (x.type === 'ItemAdded')
      x = {
        ...x,
        user_id: WAITERS[s.waiters[i % s.waiters.length] ?? 0] as string,
      } as OrderEvent
    return x
  })
}

const days = (from: string, until: string) => DAYS.filter((d) => d >= from && d <= until)

describe('summing the business days gives the report of the whole period (task 1.11c-3)', () => {
  it('every figure, list and order is the same as the report over the events', () => {
    /** That the histories do reach what matters (not only empty days). */
    const seen: Record<string, number> = {
      sales: 0,
      days: 0,
      reopened: 0,
      voids: 0,
      unapplied: 0,
      products: 0,
      methods: 0,
    }
    fc.assert(
      fc.property(story, (s) => {
        const events = eventsOf(s)
        const store = new MemoryStore()
        load(store, events)
        const from = DAYS[Math.min(s.from, 2)] as string
        const until = DAYS[Math.min(s.from + s.length, 2)] as string
        const config = { sales_by_waiter: s.byWaiter, rounding_mode: s.mode }

        const whole = report({ ...reportData(store, from, until), config })
        // Each day on its own, kept as JSON (as the cloud keeps it) and summed in any order.
        const perDay = days(from, until).map((d) =>
          JSON.parse(JSON.stringify(summarize({ ...reportData(store, d, d), config }))),
        )
        const order = perDay
          .map((summary, i) => ({ summary, key: s.shuffle[i] ?? 0 }))
          .sort((a, b) => a.key - b.key)
          .map((x) => x.summary)
        const summed = summaryReport(sumSummaries(order, config), from, until)
        expect(summed).toEqual(whole)
        if (whole.sales.net !== 0) seen.sales++
        if (perDay.filter((d) => d.sales.net !== 0).length > 1) seen.days++
        if (perDay.some((d) => d.sales.checks === 0 && d.sales.net !== 0)) seen.reopened++
        if (whole.voids.length > 0) seen.voids++
        if (whole.unapplied.length > 0) seen.unapplied++
        if (whole.byProduct.length > 2) seen.products++
        if (whole.byMethod.length > 1) seen.methods++
        // One day on its own is the day's report.
        for (const d of days(from, until))
          expect(summaryReport(sumSummaries([perDay[days(from, until).indexOf(d)]]), d, d)).toEqual(
            report({ ...reportData(store, d, d), config }),
          )
      }),
      CONFIG,
    )
    for (const [what, n] of Object.entries(seen)) expect(n, what).toBeGreaterThan(10)
  })

  it('the register closes of the period come in the same order, and the summary of a period is the sum of its days', () => {
    fc.assert(
      fc.property(story, (s) => {
        const events = eventsOf(s)
        const store = new MemoryStore()
        load(store, events)
        const from = DAYS[0]
        const until = DAYS[2]
        const config = { sales_by_waiter: s.byWaiter, rounding_mode: s.mode }
        const data = reportData(store, from, until)
        const summed = sumPeriodSummaries(
          [...DAYS]
            .reverse()
            .map((d) => JSON.parse(JSON.stringify(periodSummary(reportData(store, d, d), config)))),
          config,
        )
        expect(summed.closings.map((c) => c.closing)).toEqual(
          JSON.parse(JSON.stringify(data.registerClosings.map(closingJson))),
        )
        // Summing the days once or in two steps (two days, then the third) is the same.
        const twoSteps = sumPeriodSummaries(
          [
            sumPeriodSummaries(
              [DAYS[0], DAYS[1]].map((d) => periodSummary(reportData(store, d, d), config)),
              config,
            ),
            periodSummary(reportData(store, DAYS[2], DAYS[2]), config),
          ],
          config,
        )
        expect(summaryReport(twoSteps.report, from, until)).toEqual(
          summaryReport(summed.report, from, until),
        )
        expect(summaryReport(summed.report, from, until)).toEqual(report({ ...data, config }))
      }),
      { ...CONFIG, seed: 20_261_219 },
    )
  })

  it('summaries computed with another configuration are not summed', () => {
    const store = new MemoryStore()
    const a = summarize({
      ...reportData(store, DAYS[0], DAYS[0]),
      config: { sales_by_waiter: 'added_by', rounding_mode: 'half_up' },
    })
    const b = summarize({
      ...reportData(store, DAYS[1], DAYS[1]),
      config: { sales_by_waiter: 'assigned_waiter', rounding_mode: 'half_up' },
    })
    expect(() => sumSummaries([a, b])).toThrow(/otra configuración/)
    expect(() => sumSummaries([])).toThrow(/configuración/)
    expect(summaryReport(sumSummaries([], a.config), DAYS[0], DAYS[2]).sales.net).toBe(0)
  })
})
