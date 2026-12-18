import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  MAX_PREPARING_ROUNDS,
  OFFLINE,
  PanelError,
  PREPARING_GAP_MS,
  panelApi,
  SESSION_CLOSED,
  TAKING_LONG,
} from './api'
import { periodReportOf } from './testing'

// The owner's long reports (task 1.11c-3), the edges of asking again while the cloud adds the days
// up: the connection dropping or the session ending in the middle, the person changing the period,
// and answers that are not what the cloud says.

const json = (status: number, body: unknown) =>
  new Response(body === undefined ? null : JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })

type Step = Response | Error | (() => Response | Error)

function cloud(script: Step[]) {
  let n = 0
  const calls: string[] = []
  const fetch = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
    calls.push(String(input))
    const next = script[Math.min(n, script.length - 1)]
    n += 1
    const reply = typeof next === 'function' ? next() : next
    if (reply instanceof Error) throw reply
    return (reply as Response).clone()
  })
  return { fetch: fetch as unknown as typeof globalThis.fetch, calls, spy: fetch }
}

const PERIOD = { from: '2026-01-01', until: '2026-10-27' }
const preparing = (ready: number, total = 300) => json(202, { preparing: { ready, total } })

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

/** Runs the timers (the gap between questions) while the answer settles. */
async function settle<T>(promise: Promise<T>) {
  const result = promise.then(
    (value) => ({ value }) as const,
    (error: unknown) => ({ error }) as const,
  )
  await vi.runAllTimersAsync()
  return result
}

describe('asking again', () => {
  it('waits the gap between questions, not more questions at once', async () => {
    const c = cloud([preparing(1), json(200, periodReportOf())])
    const answer = panelApi({ fetch: c.fetch }).reports(PERIOD)
    await vi.advanceTimersByTimeAsync(PREPARING_GAP_MS - 1)
    expect(c.calls).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1)
    await answer
    expect(c.calls).toHaveLength(2)
  })

  it('every question is the same period, with the long wait for the cloud’s answer', async () => {
    const c = cloud([preparing(1), preparing(2), json(200, periodReportOf())])
    const timeouts: AbortSignal[] = []
    c.spy.mockImplementation(async (input, init) => {
      if (init?.signal) timeouts.push(init.signal)
      c.calls.push(String(input))
      const n = c.calls.length
      return n < 3 ? preparing(n) : json(200, periodReportOf())
    })
    await settle(panelApi({ fetch: c.fetch }).reports(PERIOD))
    expect(new Set(c.calls)).toEqual(
      new Set(['/v1/panel/reports?from=2026-01-01&until=2026-10-27']),
    )
    expect(timeouts).toHaveLength(3)
    expect(timeouts.every((s) => !s.aborted)).toBe(true)
  })

  it('the connection drops in the middle: «sin conexión», not the old progress, and it stops asking', async () => {
    const c = cloud([preparing(1), new TypeError('fetch failed')])
    const progress: number[] = []
    const r = await settle(
      panelApi({ fetch: c.fetch }).reports(PERIOD, { onProgress: (p) => progress.push(p.ready) }),
    )
    expect(r).toMatchObject({ error: expect.any(PanelError) })
    expect((r as { error: PanelError }).error.message).toBe(OFFLINE)
    expect((r as { error: PanelError }).error.kind).toBe('offline')
    expect(progress).toEqual([1])
    expect(c.calls).toHaveLength(2)
  })

  it('the session ends in the middle (401): the panel is told once and the error is the closed session', async () => {
    const c = cloud([preparing(1), json(401, { error: 'unauthorized' })])
    const onUnauthorized = vi.fn()
    const r = await settle(panelApi({ fetch: c.fetch, onUnauthorized }).reports(PERIOD))
    expect((r as { error: PanelError }).error.message).toBe(SESSION_CLOSED)
    expect(onUnauthorized).toHaveBeenCalledTimes(1)
    expect(c.calls).toHaveLength(2)
  })

  it('losing the permission in the middle (403) is its own message and does not end the session', async () => {
    const c = cloud([preparing(1), json(403, { error: 'forbidden' })])
    const onUnauthorized = vi.fn()
    const r = await settle(panelApi({ fetch: c.fetch, onUnauthorized }).reports(PERIOD))
    expect((r as { error: PanelError }).error).toBeInstanceOf(PanelError)
    expect((r as { error: PanelError }).error.message).not.toBe(SESSION_CLOSED)
    expect(onUnauthorized).not.toHaveBeenCalled()
  })

  it('a server error in the middle (500) stops it with a message, and the next call can start again', async () => {
    const c = cloud([preparing(1), json(500, { error: 'boom' })])
    const api = panelApi({ fetch: c.fetch })
    const r = await settle(api.reports(PERIOD))
    expect((r as { error: PanelError }).error).toBeInstanceOf(PanelError)
    expect(c.calls).toHaveLength(2)
    const again = cloud([json(200, periodReportOf())])
    const ok = await settle(panelApi({ fetch: again.fetch }).reports(PERIOD))
    expect((ok as { value: unknown }).value).toEqual(periodReportOf())
  })
})

describe('the person changes the period while it is asking', () => {
  it('after the answer that finds it old it asks no more, and the old answer is not given as the new one', async () => {
    const c = cloud([preparing(1), preparing(2), preparing(3), json(200, periodReportOf())])
    let asked = 0
    const r = await settle(
      panelApi({ fetch: c.fetch }).reports(PERIOD, {
        onProgress: () => {
          asked += 1
        },
        stale: () => asked >= 2,
      }),
    )
    expect((r as { error: PanelError }).error.message).toBe(TAKING_LONG)
    expect(c.calls).toHaveLength(2)
  })

  it('a stale request that finishes anyway (the report arrived) still returns it: the screen decides', async () => {
    const c = cloud([json(200, periodReportOf())])
    const r = await settle(panelApi({ fetch: c.fetch }).reports(PERIOD, { stale: () => true }))
    expect((r as { value: unknown }).value).toEqual(periodReportOf())
  })

  it('two periods asked together do not share progress', async () => {
    const calls: string[] = []
    const fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      calls.push(url)
      const count = calls.filter((x) => x === url).length
      return url.includes('2026-01-01') ? preparing(count) : json(200, periodReportOf())
    }) as unknown as typeof globalThis.fetch
    const api = panelApi({ fetch })
    const long: number[] = []
    const short: number[] = []
    const a = api.reports(PERIOD, {
      onProgress: (p) => long.push(p.ready),
      stale: () => long.length >= 2,
    })
    const b = api.reports(
      { from: '2026-10-01', until: '2026-10-27' },
      { onProgress: (p) => short.push(p.ready) },
    )
    const [ra, rb] = await Promise.all([settle(a), settle(b)])
    expect(long).toEqual([1, 2])
    expect(short).toEqual([])
    expect((rb as { value: unknown }).value).toEqual(periodReportOf())
    expect((ra as { error: PanelError }).error.message).toBe(TAKING_LONG)
  })
})

describe('answers that are not the cloud’s', () => {
  it('a 202 without a body (a proxy) is «sin conexión», not an endless wait', async () => {
    const c = cloud([new Response(null, { status: 202 })])
    const r = await settle(panelApi({ fetch: c.fetch }).reports(PERIOD))
    expect((r as { error: PanelError }).error.message).toBe(OFFLINE)
    expect(c.calls).toHaveLength(1)
  })

  it('a 202 whose progress is garbage keeps asking and tells the screen nothing wrong', async () => {
    const c = cloud([
      json(202, { preparing: { ready: 'x', total: null } }),
      json(200, periodReportOf()),
    ])
    const seen: unknown[] = []
    const r = await settle(
      panelApi({ fetch: c.fetch }).reports(PERIOD, { onProgress: (p) => seen.push(p) }),
    )
    expect((r as { value: unknown }).value).toEqual(periodReportOf())
    expect(seen).toHaveLength(1)
  })

  it('exactly the maximum number of «preparing» answers in a row, then the next one decides', async () => {
    const script = [
      ...Array.from({ length: MAX_PREPARING_ROUNDS - 1 }, (_, i) => preparing(i)),
      json(200, periodReportOf()),
    ]
    const c = cloud(script)
    const r = await settle(panelApi({ fetch: c.fetch }).reports(PERIOD))
    expect((r as { value: unknown }).value).toEqual(periodReportOf())
    const tooLong = cloud(Array.from({ length: MAX_PREPARING_ROUNDS + 1 }, (_, i) => preparing(i)))
    const gaveUp = await settle(panelApi({ fetch: tooLong.fetch }).reports(PERIOD))
    expect((gaveUp as { error: PanelError }).error.message).toBe(TAKING_LONG)
    expect(tooLong.calls).toHaveLength(MAX_PREPARING_ROUNDS)
  })
})
