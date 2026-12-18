import 'fake-indexeddb/auto'
import { authorizableFingerprint, newId, signEvent } from '@pos/core'
import type { Channel, Handlers, HubMessage } from '@pos/sync'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { type Device, Floor, type Session } from './engine'
import { DeviceDatabase } from './store'
import { answeringChannel, testCatalog, type Verdict } from './testing'

// Edge cases of the device side of remote authorization (task 1.11d, ADR-020): the event is fixed
// when it is asked (its time too), a device clock that is off does not move the countdown, an
// answer and a cancel that cross, the session closed from the panel while waiting, and a hub that
// cannot be reached.

const floors: Floor[] = []
const databases: DeviceDatabase[] = []
afterEach(async () => {
  vi.useRealTimers()
  for (const s of floors.splice(0)) s.simulateOffline(true)
  vi.unstubAllGlobals()
  await new Promise((r) => setTimeout(r, 20))
  for (const b of databases.splice(0)) await b.delete()
})

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

interface Call {
  url: string
  // biome-ignore lint/suspicious/noExplicitAny: what the device sent, read freely in the tests
  body: Record<string, any>
}

function fakeHub(respond: (c: Call) => Response) {
  const calls: Call[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const call = { url, body: init?.body ? JSON.parse(String(init.body)) : {} }
      calls.push(call)
      if (url === '/api/catalog') return json(testCatalog())
      return respond(call)
    }),
  )
  return calls
}

const device: Device = { deviceId: newId(), token: 'token-ana', name: 'Ana', type: 'waiter' }
const session = (): Session => ({
  sessionId: newId(),
  secret: 'secreto-ana',
  user: { id: newId(), name: 'Ana', role: 'Mesero' },
  permissions: ['take_order'],
  lastUsed: Date.now(),
})

async function open(s: Session = session()) {
  const db = new DeviceDatabase(`prueba-${newId()}`)
  databases.push(db)
  await db.saveSetting('device', device)
  await db.saveSetting('session', s)
  await db.saveSetting('catalog', testCatalog())
  let handlers: Handlers | null = null
  let verdict: Verdict = { status: 'confirmed' }
  const floor = new Floor({
    db,
    open: (m): Channel => {
      handlers = m
      // The hub answers each event pushed once the test connects (`connect`).
      return answeringChannel(
        () => handlers,
        () => verdict,
      )
    },
  })
  floors.push(floor)
  await floor.load()
  const say = (m: HubMessage) => (handlers as Handlers | null)?.onMessage(m)
  const connect = () => (handlers as Handlers | null)?.onOpen()
  const setVerdict = (v: Verdict) => {
    verdict = v
  }
  return { floor, session: s, say, connect, setVerdict }
}

const VOID_ITEM = { item_id: newId(), quantity: 1, already_prepared: false, ticket_id: newId() }
const ASK = { reason: 'Error del mesero' }
const REQUEST = newId()
const APPROVAL = newId()
const state = (status: string, extra: object = {}, expiresAt = Date.now() + 300_000) =>
  json({
    id: REQUEST,
    status,
    expires_at: new Date(expiresAt).toISOString(),
    authorization_id: null,
    decided_by: null,
    reason: null,
    ...extra,
  })
const asks = (c: Call) => c.url === '/api/authorizations/remote'

describe('Floor: the event of a remote request', () => {
  it('keeps the moment it was asked: approving minutes later does not change its times', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-18T20:00:00.000Z'))
    const calls = fakeHub((c) => (asks(c) ? state('pending') : json({}, 404)))
    const { floor, connect } = await open()
    connect()
    const order = newId()
    await floor.requestRemoteAuthorization('ItemVoided', order, VOID_ITEM, ASK)
    const fingerprint = authorizableFingerprint(calls.find(asks)?.body.event)
    vi.setSystemTime(new Date('2026-12-18T20:04:30.000Z'))
    const event = await floor.recordRemotelyAuthorized(REQUEST, APPROVAL)
    expect(event.device_time).toBe('2026-12-18T20:00:00.000Z')
    expect(event.hub_estimated_time).toBe('2026-12-18T20:00:00.000Z')
    expect(authorizableFingerprint(event)).toBe(fingerprint)
    const { signature, ...unsigned } = event
    expect(signature).toBe(signEvent(unsigned as never, 'secreto-ana'))
  })

  it('every request builds its own event: two asks never share an event id or an approval', async () => {
    const calls = fakeHub((c) => (asks(c) ? state('pending') : json({}, 404)))
    const { floor } = await open()
    const order = newId()
    await floor.requestRemoteAuthorization('ItemVoided', order, VOID_ITEM, ASK)
    await floor.requestRemoteAuthorization('ItemVoided', order, VOID_ITEM, ASK)
    const [a, b] = calls.filter(asks)
    expect(a?.body.event.id).not.toBe(b?.body.event.id)
  })

  it('an approval can only be recorded once, and a made-up request id never records anything', async () => {
    fakeHub((c) => (asks(c) ? state('pending') : json({}, 404)))
    const { floor, connect } = await open()
    connect()
    await floor.requestRemoteAuthorization('ItemVoided', newId(), VOID_ITEM, ASK)
    await expect(floor.recordRemotelyAuthorized(newId(), APPROVAL)).rejects.toThrow(
      'pídela de nuevo',
    )
    await floor.recordRemotelyAuthorized(REQUEST, APPROVAL)
    expect((await floor.sync?.locals())?.length).toBe(1)
    await expect(floor.recordRemotelyAuthorized(REQUEST, newId())).rejects.toThrow()
    expect((await floor.sync?.locals())?.length).toBe(1)
  })
})

describe('Floor: the countdown with a device clock that is off', () => {
  const HUB_NOW = Date.parse('2026-12-18T20:00:00.000Z')
  const countdownWith = async (skew: number, hubSaidItsTime: boolean) => {
    // The device's clock reads `skew` more than the hub's; the hub's expiry is 5 minutes ahead of its own.
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(HUB_NOW + skew)
    fakeHub((c) => (asks(c) ? state('pending', {}, HUB_NOW + 300_000) : json({}, 404)))
    const { floor, say } = await open()
    if (hubSaidItsTime) {
      say({
        type: 'welcome',
        hub_instance: 'hub-1',
        max_sequence: 0,
        hub_time: new Date(HUB_NOW).toISOString(),
      })
      // The device learns the difference once the welcome is processed.
      await vi.waitFor(async () => {
        const r = await floor.requestRemoteAuthorization('ItemVoided', newId(), VOID_ITEM, ASK)
        expect(r.expiresAtMs - Date.now()).toBeLessThanOrEqual(300_000)
        if (Math.abs(r.expiresAtMs - Date.now() - 300_000) > 1000)
          throw new Error('offset not learned yet')
      })
    }
    const r = await floor.requestRemoteAuthorization('ItemVoided', newId(), VOID_ITEM, ASK)
    return r.expiresAtMs - Date.now()
  }

  it.each([
    ['an hour ahead', 3_600_000],
    ['an hour behind', -3_600_000],
  ])('%s: 5 minutes left once the hub’s time is known', async (_label, skew) => {
    expect(Math.abs((await countdownWith(skew, true)) - 300_000)).toBeLessThan(1000)
  })

  it('before the hub’s time is known the device can only trust its own clock (the wait is then off by the skew)', async () => {
    expect(await countdownWith(3_600_000, false)).toBe(300_000 - 3_600_000)
  })
})

describe('Floor: the hub’s verdict on the approved event', () => {
  it('done only once the hub accepts it; rejected (the order changed), it says to ask again', async () => {
    fakeHub((c) => (asks(c) ? state('pending') : json({}, 404)))
    const { floor, connect, setVerdict } = await open()
    connect()
    await floor.requestRemoteAuthorization('ItemVoided', newId(), VOID_ITEM, ASK)
    setVerdict({ status: 'rejected', reason: 'invalid_authorization' })
    await expect(floor.recordRemotelyAuthorized(REQUEST, APPROVAL)).rejects.toThrow(
      'La caja no lo aceptó: el pedido cambió mientras esperabas. Pide la autorización de nuevo.',
    )
    const [saved] = (await floor.sync?.locals()) ?? []
    expect(saved?.status).toBe('rejected')
  })

  it('another rejection says why, and to ask again', async () => {
    fakeHub((c) => (asks(c) ? state('pending') : json({}, 404)))
    const { floor, connect, setVerdict } = await open()
    connect()
    await floor.requestRemoteAuthorization('OrderCanceled', newId(), {}, ASK)
    setVerdict({ status: 'rejected', reason: 'order_closed' })
    await expect(floor.recordRemotelyAuthorized(REQUEST, APPROVAL)).rejects.toThrow(
      'El pedido ya estaba cerrado. Pide la autorización de nuevo si todavía hace falta.',
    )
  })

  it('without an answer in time it says it stayed pending, not that it was done', async () => {
    fakeHub((c) => (asks(c) ? state('pending') : json({}, 404)))
    // Never connected: the event waits in this device.
    const { floor } = await open()
    await floor.requestRemoteAuthorization('ItemVoided', newId(), VOID_ITEM, ASK)
    await expect(floor.recordRemotelyAuthorized(REQUEST, APPROVAL, 300)).rejects.toThrow(
      'quedó pendiente',
    )
    expect((await floor.sync?.locals())?.map((l) => l.status)).toEqual(['pending'])
  })
})

describe('Floor: answer and cancel that cross', () => {
  it('the hub already approved when the waiter canceled: the event is still there to be saved', async () => {
    fakeHub((c) => {
      if (asks(c)) return state('pending')
      if (c.url.endsWith('/cancel')) return state('approved', { authorization_id: APPROVAL })
      return json({}, 404)
    })
    const { floor, connect } = await open()
    connect()
    await floor.requestRemoteAuthorization('ItemVoided', newId(), VOID_ITEM, ASK)
    const r = await floor.cancelRemoteAuthorization(REQUEST)
    expect(r).toMatchObject({ status: 'approved', authorizationId: APPROVAL })
    const event = await floor.recordRemotelyAuthorized(REQUEST, APPROVAL)
    expect(event.authorization_id).toBe(APPROVAL)
  })

  it('canceled, rejected or expired by the hub: the event is dropped and cannot be saved', async () => {
    for (const status of ['canceled', 'rejected', 'expired']) {
      fakeHub((c) =>
        asks(c) ? state('pending') : c.url.endsWith('/cancel') ? state(status) : json({}, 404),
      )
      const { floor } = await open()
      await floor.requestRemoteAuthorization('ItemVoided', newId(), VOID_ITEM, ASK)
      await floor.cancelRemoteAuthorization(REQUEST)
      await expect(floor.recordRemotelyAuthorized(REQUEST, APPROVAL), status).rejects.toThrow()
      expect(await floor.sync?.locals()).toEqual([])
    }
  })

  it('polling after a notice gives the same answer; an unknown request is an error, not a crash', async () => {
    fakeHub((c) => {
      if (asks(c)) return state('pending')
      if (c.url.endsWith('/state'))
        return json({ error: 'invalid_data', message: 'Esa solicitud no existe' }, 400)
      return json({}, 404)
    })
    const { floor, connect } = await open()
    connect()
    await floor.requestRemoteAuthorization('ItemVoided', newId(), VOID_ITEM, ASK)
    await expect(floor.remoteAuthorization(REQUEST)).rejects.toThrow('Esa solicitud no existe')
    // The pending event is still there: a hiccup of the hub does not lose it.
    await expect(floor.recordRemotelyAuthorized(REQUEST, APPROVAL)).resolves.toBeDefined()
  })
})

describe('Floor: the session ends while waiting', () => {
  it('closed from the panel: out now, the waiting event is dropped and nothing is saved', async () => {
    fakeHub((c) => (asks(c) ? state('pending') : json({}, 404)))
    const { floor, session: s, say } = await open()
    await floor.requestRemoteAuthorization('ItemVoided', newId(), VOID_ITEM, ASK)
    say({ type: 'sessions_closed', session_ids: [s.sessionId] })
    expect(floor.snapshot()).toMatchObject({ session: null, sessionClosedBy: 'remote' })
    await expect(floor.recordRemotelyAuthorized(REQUEST, APPROVAL)).rejects.toThrow()
    expect(await floor.sync?.locals()).toEqual([])
  })

  it('closed in another device (not this one’s id) or an empty list: nothing changes', async () => {
    fakeHub((c) => (asks(c) ? state('pending') : json({}, 404)))
    const { floor, session: s, say, connect } = await open()
    connect()
    await floor.requestRemoteAuthorization('ItemVoided', newId(), VOID_ITEM, ASK)
    say({ type: 'sessions_closed', session_ids: [] })
    say({ type: 'sessions_closed', session_ids: [newId(), newId()] })
    expect(floor.snapshot()).toMatchObject({
      session: { sessionId: s.sessionId },
      sessionClosedBy: null,
    })
    await expect(floor.recordRemotelyAuthorized(REQUEST, APPROVAL)).resolves.toBeDefined()
  })

  it('told twice, or told after already leaving: it does not fail', async () => {
    fakeHub(() => json({}, 404))
    const { floor, session: s, say } = await open()
    say({ type: 'sessions_closed', session_ids: [s.sessionId] })
    expect(() => say({ type: 'sessions_closed', session_ids: [s.sessionId] })).not.toThrow()
    await floor.exit()
    expect(() => say({ type: 'sessions_closed', session_ids: [s.sessionId] })).not.toThrow()
    expect(floor.snapshot().session).toBeNull()
  })

  it('the hub saying the session is invalid sends the device out and drops what was waiting', async () => {
    fakeHub((c) => {
      if (asks(c)) return state('pending')
      if (c.url.endsWith('/state'))
        return json(
          { error: 'invalid_session', message: 'La sesión se cerró: vuelve a entrar' },
          401,
        )
      return json({}, 404)
    })
    const { floor } = await open()
    await floor.requestRemoteAuthorization('ItemVoided', newId(), VOID_ITEM, ASK)
    await expect(floor.remoteAuthorization(REQUEST)).rejects.toThrow('vuelve a entrar')
    expect(floor.snapshot().session).toBeNull()
    await expect(floor.recordRemotelyAuthorized(REQUEST, APPROVAL)).rejects.toThrow()
  })

  it('leaving by hand while an approval is on its way: it cannot be saved afterwards', async () => {
    fakeHub((c) => (asks(c) ? state('pending') : json({}, 404)))
    const { floor } = await open()
    await floor.requestRemoteAuthorization('ItemVoided', newId(), VOID_ITEM, ASK)
    await floor.exit()
    await expect(floor.recordRemotelyAuthorized(REQUEST, APPROVAL)).rejects.toThrow()
    expect(await floor.sync?.locals()).toEqual([])
  })
})

describe('Floor: the hub cannot be reached', () => {
  it('a network failure while asking leaves nothing waiting', async () => {
    fakeHub((c) => {
      if (asks(c)) throw new TypeError('Failed to fetch')
      return json({}, 404)
    })
    const { floor } = await open()
    await expect(
      floor.requestRemoteAuthorization('ItemVoided', newId(), VOID_ITEM, ASK),
    ).rejects.toThrow()
    await expect(floor.recordRemotelyAuthorized(REQUEST, APPROVAL)).rejects.toThrow()
    expect(floor.snapshot().session).not.toBeNull()
  })

  it('a failing poll does not lose the event: the next one can still approve', async () => {
    let up = false
    fakeHub((c) => {
      if (asks(c)) return state('pending')
      if (c.url.endsWith('/state')) {
        if (!up) throw new TypeError('Failed to fetch')
        return state('approved', { authorization_id: APPROVAL, decided_by: 'Gloria' })
      }
      return json({}, 404)
    })
    const { floor, connect } = await open()
    connect()
    await floor.requestRemoteAuthorization('ItemVoided', newId(), VOID_ITEM, ASK)
    await expect(floor.remoteAuthorization(REQUEST)).rejects.toThrow()
    up = true
    const r = await floor.remoteAuthorization(REQUEST)
    expect(r).toMatchObject({ status: 'approved', decidedBy: 'Gloria' })
    await expect(
      floor.recordRemotelyAuthorized(REQUEST, r.authorizationId as string),
    ).resolves.toBeDefined()
  })
})
