import { report, summarize, summaryReport, sumSummaries } from '@pos/core'
import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import {
  closingJson,
  periodSummary,
  reportData,
  sumPeriodSummaries,
  tipPoolBefore,
} from './hub/report'
import { MemoryStore } from './hub/store'
import { DAYS, load } from './testing/histories'
import { storyEvents as eventsOf, reportStory as story } from './testing/report-stories'

// Task 1.11c-3 (docs/KPIS.md#sumar-períodos): the cloud keeps a summary per business day and adds
// them up for any period. Summing the days' summaries must give EXACTLY what the report computed
// from the events of the whole period gives: every figure, the averages, the taxes (rounded once),
// the order of each list and the register closes. Random histories from the reducer simulator, with
// reopenings on other days, payments voided and refunded on another day, register shifts, events
// the hub saved without applying them (1.7b) and both configurations.

const CONFIG = { seed: 20_261_218, numRuns: 500 }

const days = (from: string, until: string) => DAYS.filter((d) => d >= from && d <= until)

describe('summing the business days gives the report of the whole period (task 1.11c-3)', () => {
  it('every figure, list and order is the same as the report over the events', () => {
    /** That the histories do reach what matters (not only empty days). */
    const seen = {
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
        // The tip pool's opening is not a sum of days: it goes in at the end (as `report` does).
        const opening = tipPoolBefore(store, from)
        const summed = summaryReport(sumSummaries(order, config), from, until, opening)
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
          expect(
            summaryReport(
              sumSummaries([perDay[days(from, until).indexOf(d)]]),
              d,
              d,
              tipPoolBefore(store, d),
            ),
          ).toEqual(report({ ...reportData(store, d, d), config }))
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
