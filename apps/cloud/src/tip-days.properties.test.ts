import { type ApplicableEvent, type OrderEvent, tipDays } from '@pos/core'
import fc from 'fast-check'
import { beforeAll, describe, expect, it } from 'vitest'
import { DAYS } from '../../../packages/sync/src/testing/histories'
import { reportStory, storyEvents } from '../../../packages/sync/src/testing/report-stories'
import { handle } from './api'
import { inRestaurant } from './cloud'
import { locationScopes, tipDaysBefore, tipPoolBefore } from './reports'
import { ADMIN, createWorld, type TestHub, type World } from './testing/world'

// What a new register PC starts its tip pool with (closing of the Phase 1 money items): the cloud
// folds the pool's days before the PC's history in the Worker with the same `tipDays` of @pos/core,
// over the few fields it reads. On random stories (several histories interleaved, voids and refunds
// on other days, payouts and what the hub did not apply), the days add up to the balance that
// Postgres computes (`tipPoolBefore`) and are the same as `tipDays` over every event.

let m: World
beforeAll(async () => {
  m = await createWorld()
})

const read = (hub: TestHub, day: string) =>
  inRestaurant(
    m.sql,
    hub.restaurantId,
    async (tx) => {
      const { live, all } = await locationScopes(tx, hub.restaurantId, hub.hub.locationId)
      return {
        days: await tipDaysBefore(tx, live, day),
        balance: await tipPoolBefore(tx, all, day),
      }
    },
    { readOnly: true },
  )

const sum = (days: Record<string, number>) => Object.values(days).reduce((a, b) => a + b, 0)
const AFTER = '2026-10-26'

describe('tipDaysBefore: the tip pool days a new register PC brings', () => {
  it('a location without hubs has none', async () => {
    const hub = await m.newHub()
    expect((await read(hub, AFTER)).days).toEqual({})
  })

  it('add up to the balance before the day and are those of @pos/core (property)', async () => {
    let checks = 0
    let withTips = 0
    await fc.assert(
      fc.asyncProperty(reportStory, async (story) => {
        const events = storyEvents(story)
        const hub = await m.newHub()
        const results = await m.cloud.receiveEvents(hub.hub, events)
        expect(results.every((r) => r.status === 'saved')).toBe(true)
        for (const day of [...DAYS, AFTER]) {
          const { days, balance } = await read(hub, day)
          expect(sum(days)).toBe(balance)
          const expected = tipDays(events as readonly OrderEvent[] as ApplicableEvent[], {
            before: day,
          })
          expect(days).toEqual(Object.fromEntries(expected))
          checks++
          if (Object.keys(days).length > 0) withTips++
        }
      }),
      { seed: 20_261_218, numRuns: 25 },
    )
    expect(checks).toBe(100)
    // The stories do bring tips and payouts to several days.
    expect(withTips).toBeGreaterThan(30)
  }, 300_000)
})

describe('GET /v1/hubs/tip-pool', () => {
  const ask = (query: string, credential?: string) =>
    handle(
      new Request(`https://cloud.faro.test/v1/hubs/tip-pool${query}`, {
        headers: credential ? { authorization: `Bearer ${credential}` } : {},
      }),
      { sql: m.sql, adminToken: ADMIN, clock: () => m.clock.now },
    )

  it('a registered hub gets its location’s days before that day; without a day, 400', async () => {
    const hub = await m.newHub()
    const ok = await ask(`?before=${AFTER}`, hub.credential)
    expect(ok.status).toBe(200)
    expect(await ok.json()).toEqual({ days: {} })
    expect((await ask('', hub.credential)).status).toBe(400)
    expect((await ask('?before=2026-13-40', hub.credential)).status).toBe(400)
  })

  it('without the hub’s credential, nothing', async () => {
    expect((await ask(`?before=${AFTER}`)).status).toBe(401)
    expect((await ask(`?before=${AFTER}`, 'not-a-credential')).status).toBe(401)
  })
})
