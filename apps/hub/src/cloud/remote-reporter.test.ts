import { type AuthorizationRequest, type CommandResult, newId } from '@pos/core'
import { describe, expect, it } from 'vitest'
import { RemoteReporter, type RemoteSource } from './remote-reporter'
import { manualTimers } from './testing'

// How the results of the panel's commands and the remote authorization requests go up (task
// 1.11d): marked only once the cloud took them, retried without internet, and a request that
// changed during the upload goes again.

function source() {
  const results: (CommandResult & { reported: boolean })[] = []
  const requests: { request: AuthorizationRequest; updatedAt: string; reported: string | null }[] =
    []
  const s: RemoteSource = {
    unreportedResults: () =>
      results.filter((r) => !r.reported).map(({ reported: _r, ...rest }) => rest),
    markResultsReported: (ids) => {
      for (const r of results) if (ids.includes(r.id)) r.reported = true
    },
    unreportedRequests: () =>
      requests
        .filter((r) => r.reported !== r.updatedAt)
        .map((r) => ({ request: r.request, updatedAt: r.updatedAt })),
    markRequestsReported: (items) => {
      for (const i of items) {
        const r = requests.find((x) => x.request.id === i.id)
        if (r && r.updatedAt === i.updatedAt) r.reported = i.updatedAt
      }
    },
  }
  return { s, results, requests }
}

const request = (): AuthorizationRequest => ({
  id: newId(),
  action: 'cancel_order',
  aggregate_id: newId(),
  summary: {
    table: 'Mesa 1',
    order_number: 1,
    product: null,
    quantity: null,
    amount: 50_000,
    reason: 'x',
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

function reporter(first: () => Response | Promise<Response>) {
  const t = manualTimers()
  const src = source()
  const calls: { route: string; body: unknown; auth: string | null }[] = []
  const failures: unknown[] = []
  let answer: (body: unknown) => Response | Promise<Response> = () => first()
  const r = new RemoteReporter({
    url: 'https://cloud.faro.test',
    credential: () => 'credencial',
    source: src.s,
    timers: t.timers,
    onFailure: (e) => failures.push(e),
    fetch: async (input, init) => {
      const body = JSON.parse(String(init?.body))
      calls.push({
        route: String(input).replace('https://cloud.faro.test', ''),
        body,
        auth: new Headers(init?.headers).get('authorization'),
      })
      return answer(body)
    },
  })
  const setAnswer = (a: typeof answer) => {
    answer = a
  }
  return { t, r, calls, failures, setAnswer, ...src }
}

const result = (): CommandResult => ({
  id: newId(),
  status: 'applied',
  reason: null,
  message: 'Agotado',
})

describe('RemoteReporter', () => {
  it('uploads results and requests, and marks them once the cloud took them', async () => {
    const w = reporter(() => new Response(null, { status: 204 }))
    w.results.push({
      id: newId(),
      status: 'applied',
      reason: null,
      message: 'Agotado',
      reported: false,
    })
    const req = request()
    w.requests.push({ request: req, updatedAt: 'a', reported: null })
    w.r.wake()
    await w.r.idle()
    expect(w.calls.map((c) => c.route)).toEqual([
      '/v1/hubs/commands/results',
      '/v1/hubs/authorization-requests',
    ])
    expect(w.calls[0]?.auth).toBe('Bearer credencial')
    expect(w.calls[1]?.body).toEqual({ requests: [req] })
    expect(w.s.unreportedResults()).toEqual([])
    expect(w.s.unreportedRequests()).toEqual([])
  })

  it('without internet it waits and tries again; nothing is lost', async () => {
    let fail = true
    const w = reporter(() => {
      if (fail) throw new TypeError('fetch failed')
      return new Response(null, { status: 204 })
    })
    w.results.push({
      id: newId(),
      status: 'rejected',
      reason: 'expired',
      message: null,
      reported: false,
    })
    w.r.wake()
    await w.r.idle()
    expect(w.s.unreportedResults()).toHaveLength(1)
    expect(w.t.waits()).toEqual([2000])
    fail = false
    w.t.fire()
    await w.r.idle()
    expect(w.s.unreportedResults()).toEqual([])
  })

  it('a server error retries with a growing wait', async () => {
    const w = reporter(() => new Response(null, { status: 503 }))
    w.requests.push({ request: request(), updatedAt: 'a', reported: null })
    const seen: number[] = []
    for (let i = 0; i < 3; i++) {
      w.r.wake()
      await w.r.idle()
      seen.push(...w.t.waits())
    }
    expect(seen).toEqual([2000, 5000, 15_000])
  })

  it('a request that changed while uploading goes again', async () => {
    const w = reporter(() => new Response(null, { status: 204 }))
    const entry = { request: request(), updatedAt: 'a', reported: null as string | null }
    w.requests.push(entry)
    const original = w.s.markRequestsReported
    w.s.markRequestsReported = (items) => {
      // The waiter canceled it while the upload was on its way.
      entry.updatedAt = 'b'
      entry.request = { ...entry.request, status: 'canceled' }
      original(items)
    }
    w.r.wake()
    await w.r.idle()
    // The same upload goes on until nothing is left: the canceled one went right after.
    const sent = w.calls
      .filter((c) => c.route === '/v1/hubs/authorization-requests')
      .map((c) => (c.body as { requests: AuthorizationRequest[] }).requests[0]?.status)
    expect(sent).toEqual(['pending', 'canceled'])
    expect(w.s.unreportedRequests()).toEqual([])
  })

  it('a backlog larger than one read goes in several reads, in the same upload', async () => {
    const w = reporter(() => new Response(null, { status: 204 }))
    for (let i = 0; i < 250; i++) w.results.push({ ...result(), reported: false })
    // The source gives at most 100 at a time, as the hub gives 500.
    const all = w.s.unreportedResults
    w.s.unreportedResults = () => all().slice(0, 100)
    w.r.wake()
    await w.r.idle()
    expect(w.s.unreportedResults()).toEqual([])
    expect(w.calls.filter((c) => c.route === '/v1/hubs/commands/results')).toHaveLength(3)
  })

  it('one record the cloud refuses does not take the good ones with it', async () => {
    let bad = ''
    const w = reporter(() => new Response(null, { status: 204 }))
    w.setAnswer((body) => {
      const ids = ((body as { results: CommandResult[] }).results ?? []).map((r) => r.id)
      return new Response(null, { status: ids.includes(bad) ? 400 : 204 })
    })
    for (let i = 0; i < 4; i++) w.results.push({ ...result(), reported: false })
    bad = (w.results[2] as CommandResult).id
    w.r.wake()
    await w.r.idle()
    expect(w.s.unreportedResults()).toEqual([])
    expect(w.failures.length).toBeGreaterThan(0)
  })

  it('what does not pass the shared schema is never sent', async () => {
    const w = reporter(() => new Response(null, { status: 204 }))
    w.results.push({ ...result(), id: 'no', reported: false })
    w.r.wake()
    await w.r.idle()
    expect(w.calls).toHaveLength(0)
    expect(w.s.unreportedResults()).toEqual([])
  })
})
