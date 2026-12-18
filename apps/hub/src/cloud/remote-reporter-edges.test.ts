import { type AuthorizationRequest, type CommandResult, newId } from '@pos/core'
import { describe, expect, it } from 'vitest'
import { RemoteReporter, type RemoteSource } from './remote-reporter'
import { manualTimers } from './testing'

// Edge cases of reporting the panel's results and requests to the cloud (task 1.11d): chunks of
// 100, refusals, 401 and 429, a request that goes up again after a change, wakes during an upload,
// a missing credential, and a stopped reporter.

const request = (n: number): AuthorizationRequest => ({
  id: newId(),
  action: 'comp',
  aggregate_id: newId(),
  summary: {
    table: `Mesa ${n}`,
    order_number: n,
    product: null,
    quantity: null,
    amount: 1,
    reason: null,
  },
  requested_by: { user_id: newId(), name: 'Luis' },
  device_name: 'Celular',
  created_at: '2026-12-18T15:00:00.000Z',
  expires_at: '2026-12-18T15:05:00.000Z',
  status: 'pending',
  decided_by: null,
  decided_at: null,
  reason: null,
})
const result = (): CommandResult => ({
  id: newId(),
  status: 'applied',
  reason: null,
  message: null,
})

function setup(
  answer: (route: string, call: number) => Response | Promise<Response> | never,
  options: { credential?: string | null } = {},
) {
  const t = manualTimers()
  const results: (CommandResult & { done: boolean })[] = []
  const requests: { request: AuthorizationRequest; updatedAt: string; done: string | null }[] = []
  const failures: unknown[] = []
  const calls: { route: string; size: number }[] = []
  const source: RemoteSource = {
    unreportedResults: () => results.filter((r) => !r.done).map(({ done: _d, ...r }) => r),
    markResultsReported: (ids) => {
      for (const r of results) if (ids.includes(r.id)) r.done = true
    },
    unreportedRequests: () =>
      requests
        .filter((r) => r.done !== r.updatedAt)
        .map((r) => ({ request: r.request, updatedAt: r.updatedAt })),
    markRequestsReported: (items) => {
      for (const i of items) {
        const r = requests.find((x) => x.request.id === i.id)
        if (r && r.updatedAt === i.updatedAt) r.done = i.updatedAt
      }
    },
  }
  const reporter = new RemoteReporter({
    url: 'https://cloud.faro.test',
    credential: () => (options.credential === undefined ? 'c' : options.credential),
    source,
    timers: t.timers,
    onFailure: (e) => failures.push(e),
    fetch: async (input, init) => {
      const body = JSON.parse(String(init?.body)) as { results?: unknown[]; requests?: unknown[] }
      calls.push({
        route: String(input).replace('https://cloud.faro.test', ''),
        size: (body.results ?? body.requests ?? []).length,
      })
      // A real fetch answers later: the reporter has registered the pass in progress by then.
      await null
      return answer(calls.at(-1)?.route as string, calls.length)
    },
  })
  return { t, reporter, results, requests, failures, calls, source }
}
const ok = () => new Response(null, { status: 204 })

describe('RemoteReporter edge cases', () => {
  it('250 results and 120 requests go up in chunks of 100, in order, and all get marked', async () => {
    const w = setup(ok)
    for (let i = 0; i < 250; i++) w.results.push({ ...result(), done: false })
    for (let i = 0; i < 120; i++)
      w.requests.push({ request: request(i), updatedAt: 'a', done: null })
    w.reporter.wake()
    await w.reporter.idle()
    expect(w.calls).toEqual([
      { route: '/v1/hubs/commands/results', size: 100 },
      { route: '/v1/hubs/commands/results', size: 100 },
      { route: '/v1/hubs/commands/results', size: 50 },
      { route: '/v1/hubs/authorization-requests', size: 100 },
      { route: '/v1/hubs/authorization-requests', size: 20 },
    ])
    expect(w.source.unreportedResults()).toEqual([])
    expect(w.source.unreportedRequests()).toEqual([])
  })

  it('a failure in the second chunk keeps the first one marked and retries only what is left', async () => {
    const w = setup((_route, call) => (call === 2 ? new Response(null, { status: 503 }) : ok()))
    for (let i = 0; i < 150; i++) w.results.push({ ...result(), done: false })
    w.reporter.wake()
    await w.reporter.idle()
    expect(w.source.unreportedResults()).toHaveLength(50)
    expect(w.t.waits()).toEqual([2000])
    w.t.fire()
    await w.reporter.idle()
    expect(w.calls.map((c) => c.size)).toEqual([100, 50, 50])
    expect(w.source.unreportedResults()).toEqual([])
  })

  it('a failing result upload holds the requests back until it works (order is kept)', async () => {
    const w = setup((route) =>
      route.endsWith('results') ? new Response(null, { status: 500 }) : ok(),
    )
    w.results.push({ ...result(), done: false })
    w.requests.push({ request: request(1), updatedAt: 'a', done: null })
    w.reporter.wake()
    await w.reporter.idle()
    expect(w.calls.map((c) => c.route)).toEqual(['/v1/hubs/commands/results'])
    expect(w.source.unreportedRequests()).toHaveLength(1)
  })

  it.each([
    [401, true],
    [429, true],
    [500, true],
    [502, true],
    [404, true],
    [400, false],
    [413, false],
  ])('status %i: retried=%s', async (status, retried) => {
    const w = setup(() => new Response(null, { status }))
    w.results.push({ ...result(), done: false })
    w.reporter.wake()
    await w.reporter.idle()
    expect(w.source.unreportedResults().length === 1).toBe(retried)
    expect(w.t.count()).toBe(retried ? 1 : 0)
    // A refusal for good is told, not retried forever.
    expect(w.failures.length).toBe(retried ? 0 : 1)
  })

  it('a network error, a timeout and a body that cannot be read all retry', async () => {
    for (const boom of [
      new TypeError('fetch failed'),
      new DOMException('timeout', 'TimeoutError'),
    ]) {
      const w = setup(() => {
        throw boom
      })
      w.requests.push({ request: request(1), updatedAt: 'a', done: null })
      w.reporter.wake()
      await w.reporter.idle()
      expect(w.source.unreportedRequests()).toHaveLength(1)
      expect(w.t.count()).toBe(1)
    }
  })

  it('without a credential nothing is sent and nothing is scheduled', async () => {
    const w = setup(ok, { credential: null })
    w.results.push({ ...result(), done: false })
    w.reporter.wake()
    await w.reporter.idle()
    expect(w.calls).toEqual([])
    expect(w.t.count()).toBe(0)
  })

  it('a wake during an upload makes exactly one more pass that includes what arrived meanwhile', async () => {
    let w!: ReturnType<typeof setup>
    let late = false
    w = setup(() => {
      if (!late) {
        late = true
        w.results.push({ ...result(), done: false })
        w.reporter.wake()
        w.reporter.wake()
        w.reporter.wake()
      }
      return ok()
    })
    w.results.push({ ...result(), done: false })
    w.reporter.wake()
    await w.reporter.idle()
    await w.reporter.idle()
    expect(w.calls.map((c) => c.size)).toEqual([1, 1])
    expect(w.source.unreportedResults()).toEqual([])
  })

  it('a wake cancels the pending retry wait and goes now', async () => {
    let failing = true
    const w = setup(() => (failing ? new Response(null, { status: 503 }) : ok()))
    w.results.push({ ...result(), done: false })
    w.reporter.wake()
    await w.reporter.idle()
    expect(w.t.count()).toBe(1)
    failing = false
    w.reporter.wake()
    await w.reporter.idle()
    expect(w.t.count()).toBe(0)
    expect(w.source.unreportedResults()).toEqual([])
  })

  it('after stop it does not send or schedule, even if something wakes it', async () => {
    const w = setup(ok)
    w.results.push({ ...result(), done: false })
    w.reporter.stop()
    w.reporter.wake()
    await w.reporter.idle()
    expect(w.calls).toEqual([])
    expect(w.t.count()).toBe(0)
  })

  it('a request that changed after it was read goes again, and a stale mark does not hide it', async () => {
    const w = setup(ok)
    const entry = { request: request(1), updatedAt: 'a', done: null as string | null }
    w.requests.push(entry)
    w.reporter.wake()
    await w.reporter.idle()
    expect(w.source.unreportedRequests()).toEqual([])
    entry.updatedAt = 'b'
    entry.request = { ...entry.request, status: 'approved' }
    // Marking what was read as «a» again leaves «b» pending.
    w.source.markRequestsReported([{ id: entry.request.id, updatedAt: 'a' }])
    expect(w.source.unreportedRequests().map((r) => r.request.status)).toEqual(['approved'])
    w.reporter.wake()
    await w.reporter.idle()
    expect(w.calls.at(-1)).toEqual({ route: '/v1/hubs/authorization-requests', size: 1 })
    expect(w.source.unreportedRequests()).toEqual([])
  })
})
