import { type AuthorizationRequest, newId, SignInFailure } from '@pos/core'
import { describe, expect, it } from 'vitest'
import { setupAccess } from '../access/setup'
import { RemoteReporter, type RemoteSource } from './remote-reporter'
import { SIGN_IN_FAILURES_REPORTED, SqliteSignInFailures } from './sign-in-failures'
import { flush, manualTimers } from './testing'

// The failed sign-ins of this PC go up to the cloud for the owner's panel (cierre de pendientes
// de la Fase 1): read from `sign_in_failures` after a rowid cursor that only moves once the cloud
// took them, in chunks that split when the cloud refuses one, and retried without internet.

const empty: RemoteSource = {
  unreportedResults: () => [],
  markResultsReported: () => {},
  unreportedRequests: () => [],
  markRequestsReported: () => {},
}

/** An access with `n` wrong PINs recorded and the source over its database. */
function withFailures(n: number) {
  const m = setupAccess()
  const { connection } = m.pair('waiter', 'Celular de Ana')
  for (let i = 0; i < n; i++) {
    m.access.startSession(connection, '0000')
    // Past the wait, so each one is tried (and recorded).
    m.advance(10 * 60_000)
  }
  return { m, source: new SqliteSignInFailures(m.db, m.restaurantId) }
}

const cursor = (m: ReturnType<typeof setupAccess>) =>
  Number(
    m.db
      .prepare('SELECT value FROM counters WHERE restaurant_id = ? AND name = ?')
      .get(m.restaurantId, SIGN_IN_FAILURES_REPORTED)?.value ?? 0,
  )

function reporter(
  source: SqliteSignInFailures,
  answer: (body: { failures: SignInFailure[] }) => Response | Error,
) {
  const t = manualTimers()
  const calls: { route: string; failures: SignInFailure[] }[] = []
  const failures: unknown[] = []
  const r = new RemoteReporter({
    url: 'https://cloud.faro.test',
    credential: () => 'credencial',
    source: empty,
    signInFailures: source,
    timers: t.timers,
    onFailure: (e) => failures.push(e),
    fetch: async (input, init) => {
      const body = JSON.parse(String(init?.body)) as { failures: SignInFailure[] }
      calls.push({ route: String(input).replace('https://cloud.faro.test', ''), ...body })
      const a = answer(body)
      if (a instanceof Error) throw a
      return a
    },
  })
  return { r, t, calls, failures }
}

describe('failed sign-ins to the cloud', () => {
  it('reads them in order with what the panel needs, never what was typed, and passes the schema', () => {
    const { source } = withFailures(2)
    const pending = source.unreportedSignInFailures(10)
    expect(pending).toHaveLength(2)
    expect(pending[0]?.rowid ?? 0).toBeLessThan(pending[1]?.rowid ?? 0)
    for (const p of pending) {
      expect(SignInFailure.safeParse(p.failure).success).toBe(true)
      expect(p.failure).toMatchObject({
        kind: 'pin',
        label: 'PIN que no es de nadie',
        user_id: null,
        device_name: 'Celular de Ana',
      })
      // Without the ids: a ULID can hold «0000» by chance, and the PIN typed was that.
      const told = { ...p.failure, id: undefined, device_id: undefined }
      expect(JSON.stringify(told)).not.toContain('0000')
    }
  })

  it('the cursor only moves forward and only once the cloud took them', async () => {
    const { m, source } = withFailures(3)
    let up = false
    const { r, t, calls } = reporter(source, () =>
      up ? new Response(null, { status: 204 }) : new Error('sin internet'),
    )
    r.wake()
    await r.idle()
    expect(calls).toHaveLength(1)
    expect(cursor(m)).toBe(0)
    // It tries again by itself.
    expect(t.count()).toBe(1)
    up = true
    t.fire()
    await flush()
    await r.idle()
    expect(calls.at(-1)?.route).toBe('/v1/hubs/sign-in-failures')
    expect(calls.at(-1)?.failures).toHaveLength(3)
    const last = Math.max(...source.unreportedSignInFailures(10).map((p) => p.rowid), 0)
    expect(last).toBe(0)
    expect(cursor(m)).toBeGreaterThan(0)
    // Marking an older row does not take it back.
    const before = cursor(m)
    source.markSignInFailuresReported(1)
    expect(cursor(m)).toBe(before)
    // Nothing new: nothing goes.
    const n = calls.length
    r.wake()
    await r.idle()
    expect(calls).toHaveLength(n)
  })

  it('their route failing does not hold up the authorization requests (someone is waiting)', async () => {
    const { source } = withFailures(2)
    const t = manualTimers()
    const routes: string[] = []
    const reported: string[] = []
    const id = newId()
    const request: AuthorizationRequest = {
      id,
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
    }
    const r = new RemoteReporter({
      url: 'https://cloud.faro.test',
      credential: () => 'credencial',
      source: {
        ...empty,
        unreportedRequests: () =>
          reported.length === 0
            ? ([{ request, updatedAt: '2026-10-26T15:00:00.000Z' }] as never)
            : [],
        markRequestsReported: (list) => reported.push(...list.map((x) => x.id)),
      },
      signInFailures: source,
      timers: t.timers,
      onFailure: () => {},
      fetch: async (input) => {
        const route = String(input).replace('https://cloud.faro.test', '')
        routes.push(route)
        return new Response(null, { status: route === '/v1/hubs/sign-in-failures' ? 500 : 204 })
      },
    })
    r.wake()
    await r.idle()
    expect(routes).toContain('/v1/hubs/authorization-requests')
    expect(reported).toEqual([id])
    expect(routes.at(-1)).toBe('/v1/hubs/sign-in-failures')
    // The failures are retried later, by themselves.
    expect(t.count()).toBe(1)
    expect(source.unreportedSignInFailures(10)).toHaveLength(2)
  })

  it('a new failure goes up and only it', async () => {
    const { m, source } = withFailures(1)
    const { r, calls } = reporter(source, () => new Response(null, { status: 204 }))
    r.wake()
    await r.idle()
    const { connection } = m.pair('waiter')
    m.access.startSession(connection, '1111')
    r.wake()
    await r.idle()
    expect(calls.map((c) => c.failures.length)).toEqual([1, 1])
    expect(calls[0]?.failures[0]?.id).not.toBe(calls[1]?.failures[0]?.id)
  })

  it('a chunk the cloud refuses is split until the bad one is alone; the rest go up', async () => {
    const { m, source } = withFailures(4)
    const bad = source.unreportedSignInFailures(10)[2]?.failure.id
    const { r, calls, failures } = reporter(source, (body) =>
      body.failures.some((f) => f.id === bad)
        ? new Response(null, { status: 400 })
        : new Response(null, { status: 204 }),
    )
    r.wake()
    await r.idle()
    const taken = calls
      .filter((c) => !c.failures.some((f) => f.id === bad))
      .flatMap((c) => c.failures.map((f) => f.id))
    expect(new Set(taken).size).toBe(3)
    expect(source.unreportedSignInFailures(10)).toEqual([])
    expect(cursor(m)).toBeGreaterThan(0)
    expect(String(failures.at(-1))).toContain('refused one record')
  })

  it('a row that does not pass the schema is left out but does not hold up the next ones', async () => {
    const { m, source } = withFailures(2)
    // A device id that is not a ULID goes without it (the row still goes).
    m.db
      .prepare(
        `INSERT INTO sign_in_failures (restaurant_id, id, at, business_day, kind, label, device_id, locked)
         VALUES (?, ?, ?, ?, 'pin', 'PIN que no es de nadie', 'equipo-raro', 0)`,
      )
      .run(m.restaurantId, '01JF0000000000000000000000', '2026-10-24T20:00:00.000Z', '2026-10-24')
    // A row the schema cannot take (a time that is not ISO).
    m.db
      .prepare(
        `INSERT INTO sign_in_failures (restaurant_id, id, at, business_day, kind, label, locked)
         VALUES (?, ?, 'ayer', ?, 'password', 'x', 0)`,
      )
      .run(m.restaurantId, '01JF0000000000000000000001', '2026-10-24')
    const { r, calls, failures } = reporter(source, () => new Response(null, { status: 204 }))
    r.wake()
    await r.idle()
    const sent = calls.flatMap((c) => c.failures)
    expect(sent).toHaveLength(3)
    expect(sent.find((f) => f.id === '01JF0000000000000000000000')?.device_id).toBeNull()
    expect(source.unreportedSignInFailures(10)).toEqual([])
    expect(String(failures[0])).toContain('do not pass the schema')
  })

  it('the access service tells whoever listens when it records one', () => {
    const m = setupAccess()
    let heard = 0
    m.access.onSignInFailure(() => {
      heard += 1
    })
    const { connection } = m.pair('waiter')
    m.access.startSession(connection, '0000')
    expect(heard).toBe(1)
  })
})
