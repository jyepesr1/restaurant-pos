import { type OrderEvent, report, summaryReport } from '@pos/core'
import { closingJson, MemoryStore, ordersOf, reportData } from '@pos/sync'
import fc from 'fast-check'
import { beforeAll, describe, expect, it } from 'vitest'
import { DAYS } from '../../../packages/sync/src/testing/histories'
import { reportStory, storyEvents } from '../../../packages/sync/src/testing/report-stories'
import { inRestaurant } from './cloud'
import { type ReportConfig, saveDays, summarizePeriod } from './report-days'
import { locationScopes, tipPoolBefore } from './reports'
import { createWorld, type TestHub, type World } from './testing/world'

// The business days' summaries kept in the cloud (task 1.11c-3) as the hub uploads: after each
// batch, the period's report from the stored summaries (computed a few days at a time, as the
// panel does) is exactly the hub's report over what was uploaded so far. The stories have events of
// earlier days arriving later, reopenings, voids and refunds on another day and register closes
// that read a shift's charges, so a summary computed before a batch must be computed again when
// one of its events or of its orders and shifts arrives.

let m: World
beforeAll(async () => {
  m = await createWorld()
})

/** The panel's read: until every day is ready (the budget makes it several requests). */
async function cloudReport(hub: TestHub, from: string, until: string, config: ReportConfig) {
  for (let request = 1; request <= 20; request++) {
    const answer = await inRestaurant(
      m.sql,
      hub.restaurantId,
      async (tx) => {
        const { all } = await locationScopes(tx, hub.restaurantId, hub.hub.locationId)
        const period = await summarizePeriod(tx, all, hub.hub.locationId, from, until, config, {
          budget: { days: 2, ms: 60_000 },
        })
        // The tip pool's balance before the period, as the panel adds it («Caja y dinero»).
        return { ...period, tipPoolOpening: await tipPoolBefore(tx, all, from) }
      },
      { readOnly: true },
    )
    await inRestaurant(m.sql, hub.restaurantId, (tx) =>
      saveDays(tx, hub.restaurantId, hub.hub.locationId, answer.computed, m.clock.now),
    )
    if (answer.status === 'ready') return { ...answer, requests: request }
  }
  throw new Error('The period was never ready')
}

function hubReport(events: readonly OrderEvent[], from: string, until: string, c: ReportConfig) {
  const store = new MemoryStore()
  for (const e of events) store.saveEvent(e, e.id, ordersOf(e))
  const data = reportData(store, from, until)
  return {
    report: report({ ...data, config: c }),
    closings: data.registerClosings.map(closingJson),
  }
}

const run = fc.record({
  story: reportStory,
  /** Where the uploads are cut (positions): one batch after another, in the hub's order. */
  cuts: fc.array(fc.nat(400), { minLength: 1, maxLength: 4 }),
  /** The configuration changes in the middle: what was computed with the other one is redone. */
  switchConfig: fc.boolean(),
})

describe('report_days: the stored summaries follow the uploads (task 1.11c-3)', () => {
  it('after each batch, the period is the hub’s report over what was uploaded', async () => {
    let checks = 0
    let recomputed = 0
    await fc.assert(
      fc.asyncProperty(run, async ({ story, cuts, switchConfig }) => {
        const events = storyEvents(story)
        const hub = await m.newHub()
        const first: ReportConfig = {
          sales_by_waiter: story.byWaiter,
          rounding_mode: story.mode,
        }
        const other: ReportConfig = {
          sales_by_waiter: first.sales_by_waiter === 'added_by' ? 'assigned_waiter' : 'added_by',
          rounding_mode: first.rounding_mode,
        }
        const ends = [...new Set([...cuts.map((c) => c % (events.length + 1)), events.length])]
          .filter((c) => c > 0)
          .sort((a, b) => a - b)
        let sent = 0
        for (const [n, end] of ends.entries()) {
          const results = await m.cloud.receiveEvents(hub.hub, events.slice(sent, end))
          expect(results.every((r) => r.status === 'saved')).toBe(true)
          sent = end
          const config = switchConfig && n % 2 === 1 ? other : first
          for (const [from, until] of [
            [DAYS[0], DAYS[2]],
            [DAYS[1], DAYS[1]],
          ] as const) {
            const cloud = await cloudReport(hub, from, until, config)
            const expected = hubReport(events.slice(0, sent), from, until, config)
            expect(summaryReport(cloud.summary.report, from, until, cloud.tipPoolOpening)).toEqual(
              expected.report,
            )
            expect(cloud.summary.closings.map((c) => c.closing)).toEqual(
              JSON.parse(JSON.stringify(expected.closings)),
            )
            if (cloud.requests > 1) recomputed++
            checks++
          }
          // Nothing new: the next read computes nothing.
          const again = await cloudReport(hub, DAYS[0], DAYS[2], config)
          expect(again.computed).toEqual([])
        }
      }),
      { seed: 20_261_220, numRuns: 25 },
    )
    expect(checks).toBeGreaterThan(50)
    // The budget did make reads come in several requests.
    expect(recomputed).toBeGreaterThan(5)
  }, 600_000)
})
