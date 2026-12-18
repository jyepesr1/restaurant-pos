import { summaryReport } from '@pos/core'
import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { periodSummary, reportData, sumPeriodSummaries } from './hub/report'
import { MemoryStore } from './hub/store'
import { DAYS, load } from './testing/histories'
import { storyEvents as eventsOf, reportStory as story } from './testing/report-stories'

// Edges of summing the business days' summaries (task 1.11c-3): the inputs are the cloud's stored
// rows and must come out of a sum untouched, summing in steps equals summing at once, and the empty
// and repeated cases.

const CONFIG = { seed: 20_261_220, numRuns: 150 }

describe('summing never changes what it adds', () => {
  it('the inputs are the same after the sum, however many times and in whatever grouping', () => {
    fc.assert(
      fc.property(story, (s) => {
        const store = new MemoryStore()
        load(store, eventsOf(s))
        const config = { sales_by_waiter: s.byWaiter, rounding_mode: s.mode }
        const parts = DAYS.map((d) => periodSummary(reportData(store, d, d), config))
        const before = JSON.stringify(parts)
        const once = sumPeriodSummaries(parts, config)
        const twice = sumPeriodSummaries([...parts].reverse(), config)
        expect(JSON.stringify(parts)).toBe(before)
        // A sum of a sum (what the cloud does page by page) is the same figures.
        const stepwise = DAYS.reduce(
          (sum, _d, i) => sumPeriodSummaries([sum, parts[i] as (typeof parts)[number]], config),
          sumPeriodSummaries([], config),
        )
        expect(JSON.stringify(parts)).toBe(before)
        const range = [DAYS[0], DAYS[2]] as const
        expect(summaryReport(stepwise.report, ...range)).toEqual(
          summaryReport(once.report, ...range),
        )
        expect(summaryReport(twice.report, ...range)).toEqual(summaryReport(once.report, ...range))
        expect(stepwise.closings).toEqual(once.closings)
        // The result shares nothing with the inputs: changing it leaves them alone.
        once.report.sales.net += 1
        once.closings.length = 0
        expect(JSON.stringify(parts)).toBe(before)
      }),
      CONFIG,
    )
  })
})

describe('the empty cases', () => {
  const store = new MemoryStore()
  const config = { sales_by_waiter: 'added_by', rounding_mode: 'half_up' } as const

  it('a day without events summarises to zeros, sums to zeros, and a JSON round trip changes nothing', () => {
    const day = periodSummary(reportData(store, DAYS[0], DAYS[0]), config)
    const copy = JSON.parse(JSON.stringify(day))
    expect(copy).toEqual(day)
    expect(day.closings).toEqual([])
    const sum = sumPeriodSummaries([day, copy], config)
    expect(summaryReport(sum.report, DAYS[0], DAYS[1])).toEqual(
      summaryReport(sumPeriodSummaries([], config).report, DAYS[0], DAYS[1]),
    )
    expect(sum.report.sales.net).toBe(0)
  })

  it('the configuration given decides what the empty sum carries', () => {
    const other = { sales_by_waiter: 'assigned_waiter', rounding_mode: 'half_even' } as const
    expect(sumPeriodSummaries([], other).report.config).toEqual(other)
  })
})
