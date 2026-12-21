import { newId, type SignInFailure } from '@pos/core'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { handle } from './api'
import { type LiveRooms, roomOf } from './live-protocol'
import { panelRequest } from './testing/panel'
import { person, publish, signInAs } from './testing/session'
import { ADMIN, createWorld, NOW, type TestHub, type World } from './testing/world'

// The failed sign-ins of the register PCs in the cloud (cierre de pendientes de la Fase 1,
// migration 10): the hub uploads them (the same one twice is one row), each restaurant sees only
// its own under row security, and the panel shows a day's only to whoever closes the register or
// reads the reports. All with the faro_data role, as in production.

let m: World
let h: TestHub

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  m = await createWorld()
  h = await m.newHub()
})
afterEach(() => {
  vi.useRealTimers()
})

const TODAY = '2026-10-26'

const failure = (overrides: Partial<SignInFailure> = {}): SignInFailure => ({
  id: newId(),
  at: '2026-10-26T14:30:00.000Z',
  business_day: TODAY,
  kind: 'pin',
  user_id: null,
  label: 'PIN que no es de nadie',
  device_id: newId(),
  device_name: 'Celular de Ana',
  locked: false,
  ...overrides,
})

const upload = (hub: TestHub, body: unknown, live?: LiveRooms) =>
  handle(
    new Request('https://cloud.faro.test/v1/hubs/sign-in-failures', {
      method: 'POST',
      headers: { authorization: `Bearer ${hub.credential}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
    { sql: m.sql, adminToken: ADMIN, clock: () => m.clock.now, ...(live ? { live } : {}) },
  )

const rows = async (restaurantId: string) =>
  (
    await m.db.query<{ id: string; location_id: string; hub_id: string }>(
      'SELECT id, location_id, hub_id FROM sign_in_failures WHERE restaurant_id = $1',
      [restaurantId],
    )
  ).rows

async function signedIn(permissions: string[]) {
  const p = person(['remote_access', ...permissions], 'Dueña')
  await publish(m, h, [p])
  return signInAs(m, h, p)
}

const read = async (cookie: string, query = '') =>
  panelRequest(m, 'GET', `/v1/panel/sign-in-failures${query}`, { cookie })

describe('failed sign-ins in the cloud', () => {
  it('the hub uploads them for its location; the same one again is the same row', async () => {
    const f = failure()
    expect(
      (await upload(h, { failures: [f, failure({ kind: 'password', label: 'x@y.co' })] })).status,
    ).toBe(204)
    expect((await upload(h, { failures: [f] })).status).toBe(204)
    const saved = await rows(h.restaurantId)
    expect(saved).toHaveLength(2)
    for (const r of saved) {
      expect(r.location_id).toBe(h.hub.locationId)
      expect(r.hub_id).toBe(h.hub.id)
    }
  })

  it('the panels of the location hear of new ones at once, not of the same one again', async () => {
    const notices: { room: string; reason: string }[] = []
    const live: LiveRooms = {
      connect: async () => new Response(null, { status: 500 }),
      notify: async (room, reason) => void notices.push({ room, reason }),
      closeSession: async () => {},
    }
    const f = failure()
    await upload(h, { failures: [f] }, live)
    await vi.waitFor(() => expect(notices).toHaveLength(1))
    expect(notices[0]).toEqual({ room: roomOf(h.restaurantId, h.hub.locationId), reason: 'events' })
    await upload(h, { failures: [f] }, live)
    await new Promise((r) => setTimeout(r, 10))
    expect(notices).toHaveLength(1)
  })

  it('what does not pass the schema is a 400 (the hub sets it aside), also text Postgres cannot keep', async () => {
    for (const body of [
      { failures: [{ ...failure(), at: 'ayer' }] },
      { failures: [{ ...failure(), kind: 'huella' }] },
      { failures: [{ ...failure(), typed: '0000' }] },
      { failures: [failure({ label: 'a\u0000b' })] },
      { otra: [] },
    ])
      expect((await upload(h, body)).status).toBe(400)
    expect(await rows(h.restaurantId)).toEqual([])
  })

  it('without a credential, or revoked, it is a 401 and nothing is kept', async () => {
    await m.db.query('UPDATE hubs SET revoked_at = $2 WHERE id = $1', [h.hub.id, NOW.toISOString()])
    expect((await upload(h, { failures: [failure()] })).status).toBe(401)
    expect((await upload({ ...h, credential: 'otra' }, { failures: [failure()] })).status).toBe(401)
    expect(await rows(h.restaurantId)).toEqual([])
  })

  it('one restaurant never sees another’s, even with the same id', async () => {
    const other = await m.newHub()
    const f = failure()
    await upload(h, { failures: [f] })
    await upload(other, { failures: [f, failure()] })
    expect(await rows(h.restaurantId)).toHaveLength(1)
    expect(await rows(other.restaurantId)).toHaveLength(2)
    // Under row security, with the other restaurant set, the faro_data role reads none of them.
    const seen = await m.sql.transaction(async (tx) => {
      await tx.query("SELECT set_config('faro.restaurant_id', $1, true)", [other.restaurantId])
      await tx.query('SET LOCAL ROLE faro_data')
      return tx.query<{ id: string }>('SELECT id FROM sign_in_failures WHERE restaurant_id = $1', [
        h.restaurantId,
      ])
    })
    expect(seen).toEqual([])
    const [table] = (
      await m.db.query<{ relrowsecurity: boolean }>(
        "SELECT relrowsecurity FROM pg_class WHERE relname = 'sign_in_failures'",
      )
    ).rows
    expect(table?.relrowsecurity).toBe(true)
  })

  it('the panel shows today’s, newest first, to whoever reads the reports or closes the register', async () => {
    await upload(h, {
      failures: [
        failure({ at: '2026-10-26T13:00:00.000Z', label: 'Luis', user_id: newId(), locked: true }),
        failure({ at: '2026-10-26T14:00:00.000Z', kind: 'password', label: 'carla@x.co' }),
        // Another day: not today's.
        failure({ at: '2026-10-25T14:00:00.000Z', business_day: '2026-10-25' }),
      ],
    })
    for (const permission of ['view_reports', 'close_register_shift']) {
      const r = await read(await signedIn([permission]))
      expect(r.status).toBe(200)
      const data = (await r.json()) as {
        day: string
        failures: { label: string; locked: boolean }[]
      }
      expect(data.day).toBe(TODAY)
      expect(data.failures.map((f) => [f.label, f.locked])).toEqual([
        ['carla@x.co', false],
        ['Luis', true],
      ])
    }
    const yesterday = await read(await signedIn(['view_reports']), '?day=2026-10-25')
    expect(((await yesterday.json()) as { failures: unknown[] }).failures).toHaveLength(1)
  })

  it('without those permissions it is a 403; a bad or future day is a 400', async () => {
    const none = await read(await signedIn(['take_order']))
    expect(none.status).toBe(403)
    const cookie = await signedIn(['view_reports'])
    expect((await read(cookie, '?day=2026-02-30')).status).toBe(400)
    expect((await read(cookie, '?day=2026-10-27')).status).toBe(400)
    expect((await read(cookie, '?day=2025-01-01')).status).toBe(400)
  })

  it('another location of the same restaurant does not show this one’s', async () => {
    const second = await m.newHub(h.restaurantId)
    await upload(second, { failures: [failure()] })
    const r = await read(await signedIn(['view_reports']))
    expect(((await r.json()) as { failures: unknown[] }).failures).toEqual([])
  })
})
