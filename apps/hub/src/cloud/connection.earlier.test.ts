import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { setupAccess } from '../access/setup'
import { CloudConnection, EARLIER_GAP_MS, EARLIER_ROUNDS } from './connection'
import { saveLink } from './link'
import { jsonResponse, manualTimers } from './testing'

// The days before this PC's history, asked to the cloud (task 1.11c-3): every answer the cloud (or
// the network) could give, including the odd ones, against a scripted cloud. The real cloud is in
// `cloud.integration.test.ts`.

const folders: string[] = []
afterEach(() => {
  vi.useRealTimers()
  for (const c of folders.splice(0)) rmSync(c, { recursive: true, force: true })
})

type Answer = Response | Error | (() => Response)

function setup(credential: string | null = 'credencial') {
  const m = setupAccess()
  const dir = mkdtempSync(join(tmpdir(), 'hub-earlier-'))
  folders.push(dir)
  if (credential !== null)
    saveLink(dir, { hubId: 'H'.repeat(26), credential, registeredAt: '2026-10-29T15:00:00.000Z' })
  const calls: { url: string; authorization: string | null }[] = []
  const answers: Answer[] = []
  const fetchCloud: typeof fetch = async (input, init) => {
    calls.push({
      url: String(input),
      authorization: new Headers(init?.headers).get('authorization'),
    })
    const next = answers.shift() ?? jsonResponse({ error: 'unexpected' }, 500)
    if (next instanceof Error) throw next
    return typeof next === 'function' ? next() : next
  }
  const connection = new CloudConnection({
    db: m.db,
    restaurantId: m.restaurantId,
    dataDir: dir,
    instance: 'instancia-de-prueba',
    url: 'https://cloud.faro.test',
    fetch: fetchCloud,
    clock: () => new Date('2026-10-29T15:00:00.000Z'),
    uploader: { timers: manualTimers().timers },
  })
  return { calls, answers, connection }
}

const SUMMARY = { report: { sales: { net: 1 } }, closings: [] }
const CONFIG = { sales_by_waiter: 'added_by', rounding_mode: 'half_up' }
const ready = () => jsonResponse({ config: CONFIG, summary: SUMMARY }, 200)
const preparing = (ready: unknown = 1, total: unknown = 9) =>
  jsonResponse({ preparing: { ready, total } }, 202)

/** Asks, moving the pause between rounds by hand (no real waiting). */
async function ask(h: ReturnType<typeof setup>) {
  vi.useFakeTimers({ toFake: ['setTimeout'] })
  const answer = h.connection.earlierReport('2026-01-01', '2026-01-31')
  await vi.advanceTimersByTimeAsync(EARLIER_GAP_MS * EARLIER_ROUNDS)
  return answer
}

describe('what it sends', () => {
  it('the dates in the address, the credential as a bearer, and one call when the cloud answers', async () => {
    const h = setup()
    h.answers.push(ready())
    expect(await ask(h)).toMatchObject({ status: 'ready', config: CONFIG })
    expect(h.calls).toEqual([
      {
        url: 'https://cloud.faro.test/v1/hubs/report-summary?from=2026-01-01&until=2026-01-31',
        authorization: 'Bearer credencial',
      },
    ])
  })

  it('without a credential (never connected) it does not call anyone', async () => {
    const h = setup(null)
    expect(await ask(h)).toBeNull()
    expect(h.calls).toEqual([])
  })
})

describe('answers it cannot use', () => {
  const bad: [string, () => Response][] = [
    ['a server error', () => jsonResponse({ error: 'boom' }, 500)],
    ['unauthorized (revoked on the cloud)', () => jsonResponse({ error: 'unauthorized' }, 401)],
    ['forbidden', () => jsonResponse({ error: 'x' }, 403)],
    ['not found (an older cloud without the route)', () => jsonResponse({ error: 'x' }, 404)],
    ['a bad request', () => jsonResponse({ error: 'invalid_data' }, 400)],
    ['an empty 200', () => new Response('', { status: 200 })],
    ['a 200 that is not JSON', () => new Response('<html>', { status: 200 })],
    ['a 200 with null', () => jsonResponse(null, 200)],
    ['a 200 with an empty object', () => jsonResponse({}, 200)],
    ['a 200 without the summary', () => jsonResponse({ config: CONFIG }, 200)],
    ['a summary without its report', () => jsonResponse({ config: CONFIG, summary: {} }, 200)],
    [
      'a summary whose closings are not a list',
      () => jsonResponse({ config: CONFIG, summary: { report: {}, closings: {} } }, 200),
    ],
    ['a 200 without the configuration', () => jsonResponse({ summary: SUMMARY }, 200)],
    [
      'a configuration of other types',
      () =>
        jsonResponse(
          { config: { sales_by_waiter: 1, rounding_mode: null }, summary: SUMMARY },
          200,
        ),
    ],
    ['a configuration that is null', () => jsonResponse({ config: null, summary: SUMMARY }, 200)],
  ]
  for (const [name, answer] of bad)
    it(`${name}: nothing, after one call`, async () => {
      const h = setup()
      h.answers.push(answer())
      expect(await ask(h)).toBeNull()
      expect(h.calls).toHaveLength(1)
    })

  it('no internet, a timeout or a cut connection: nothing, after one call', async () => {
    for (const error of [
      new TypeError('fetch failed'),
      new DOMException('The operation timed out', 'TimeoutError'),
      new DOMException('aborted', 'AbortError'),
    ]) {
      const h = setup()
      h.answers.push(error)
      expect(await ask(h)).toBeNull()
      expect(h.calls).toHaveLength(1)
    }
  })
})

describe('while the cloud adds the days up', () => {
  it('waits between rounds: the next call does not happen before the pause', async () => {
    const h = setup()
    h.answers.push(preparing(), ready())
    vi.useFakeTimers({ toFake: ['setTimeout'] })
    const answer = h.connection.earlierReport('2026-01-01', '2026-01-31')
    await vi.advanceTimersByTimeAsync(EARLIER_GAP_MS - 1)
    expect(h.calls).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(await answer).toMatchObject({ status: 'ready' })
    expect(h.calls).toHaveLength(2)
  })

  it('«preparing» the last round gives the progress; ready on the last round is ready', async () => {
    const a = setup()
    a.answers.push(preparing(1, 9), preparing(4, 9), preparing(7, 9))
    expect(await ask(a)).toEqual({ status: 'preparing', ready: 7, total: 9 })
    expect(a.calls).toHaveLength(EARLIER_ROUNDS)
    const b = setup()
    b.answers.push(preparing(), preparing(), ready())
    expect(await ask(b)).toMatchObject({ status: 'ready' })
  })

  it('progress with garbage numbers is zero, not NaN', async () => {
    const h = setup()
    h.answers.push(preparing('x', null), preparing(undefined, {}), preparing('y', []))
    expect(await ask(h)).toEqual({ status: 'preparing', ready: 0, total: 0 })
  })

  it('a 202 without a body is still «preparing»', async () => {
    const h = setup()
    h.answers.push(
      new Response('', { status: 202 }),
      new Response('', { status: 202 }),
      new Response('', { status: 202 }),
    )
    expect(await ask(h)).toEqual({ status: 'preparing', ready: 0, total: 0 })
  })

  it('the network drops or the cloud fails halfway: nothing, not the old progress', async () => {
    const dropped = setup()
    dropped.answers.push(preparing(), new TypeError('fetch failed'))
    expect(await ask(dropped)).toBeNull()
    expect(dropped.calls).toHaveLength(2)
    const failed = setup()
    failed.answers.push(preparing(), jsonResponse({ error: 'boom' }, 503))
    expect(await ask(failed)).toBeNull()
    const revoked = setup()
    revoked.answers.push(preparing(), preparing(), jsonResponse({ error: 'unauthorized' }, 401))
    expect(await ask(revoked)).toBeNull()
  })
})
