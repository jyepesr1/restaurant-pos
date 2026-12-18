import 'fake-indexeddb/auto'
import { authorizableFingerprint, newId, signEvent } from '@pos/core'
import type { Channel, Handlers, HubMessage } from '@pos/sync'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { type Device, Floor, type Session } from './engine'
import { DeviceDatabase } from './store'
import { testCatalog } from './testing'

// The engine asking for a remote authorization (task 1.11d, ADR-020): the event is built once
// and fixed, the hub gets its fingerprint and a summary, and once approved that same event goes out
// with the approval and a valid signature. Also: sessions closed from the panel take the device out.

const floors: Floor[] = []
const databases: DeviceDatabase[] = []
afterEach(async () => {
  for (const s of floors.splice(0)) s.simulateOffline(true)
  vi.unstubAllGlobals()
  await new Promise((r) => setTimeout(r, 20))
  for (const b of databases.splice(0)) await b.delete()
})

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

interface Call {
  url: string
  body: Record<string, unknown>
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

/** A floor whose channel hands its handlers to the test: it says what the hub would say. */
async function open(s: Session = session()) {
  const db = new DeviceDatabase(`prueba-${newId()}`)
  databases.push(db)
  await db.saveSetting('device', device)
  await db.saveSetting('session', s)
  await db.saveSetting('catalog', testCatalog())
  let handlers: Handlers | null = null
  const floor = new Floor({
    db,
    open: (m): Channel => {
      handlers = m
      return { send: () => {}, close: () => {} }
    },
  })
  floors.push(floor)
  await floor.load()
  const say = (m: HubMessage) => (handlers as Handlers | null)?.onMessage(m)
  return { floor, session: s, say }
}

const VOID_ITEM = { item_id: newId(), quantity: 1, already_prepared: false, ticket_id: newId() }
const SUMMARY = {
  table: 'Mesa 4',
  order_number: 7,
  product: 'Aperol Spritz',
  quantity: 1,
  amount: 32_000,
  reason: 'Error del mesero',
}
const REQUEST = newId()
const APPROVAL = newId()
const state = (status: string, extra: object = {}) =>
  json({
    id: REQUEST,
    status,
    expires_at: new Date(Date.now() + 300_000).toISOString(),
    authorization_id: null,
    decided_by: null,
    reason: null,
    ...extra,
  })

describe('Floor: remote authorization', () => {
  it('asks with the fingerprint and the summary; approved, the same event goes with the approval', async () => {
    const calls = fakeHub((c) =>
      c.url === '/api/authorizations/remote' ? state('pending') : json({}, 404),
    )
    const { floor, session: s } = await open()
    const order = newId()
    const r = await floor.requestRemoteAuthorization('ItemVoided', order, VOID_ITEM, {
      reason: 'Error del mesero',
      permission: 'void_sent_item',
      summary: SUMMARY,
    })
    expect(r).toMatchObject({ id: REQUEST, status: 'pending', authorizationId: null })
    // About 5 minutes from now, in this device's clock.
    expect(r.expiresAtMs - Date.now()).toBeGreaterThan(290_000)
    const asked = calls.find((c) => c.url === '/api/authorizations/remote')
    expect(asked?.body).toMatchObject({
      session_id: s.sessionId,
      secret: 'secreto-ana',
      action: 'void_sent_item',
      aggregate_id: order,
      summary: SUMMARY,
    })
    // Nothing is saved while waiting.
    expect(await floor.sync?.locals()).toEqual([])

    const event = await floor.recordRemotelyAuthorized(REQUEST, APPROVAL)
    expect(event).toMatchObject({
      id: asked?.body.event_id,
      authorization_id: APPROVAL,
      reason: 'Error del mesero',
      aggregate_id: order,
    })
    // The approval was for exactly this event: same fingerprint, valid signature.
    expect(authorizableFingerprint(event)).toBe(asked?.body.fingerprint)
    const { signature, ...unsigned } = event
    expect(signature).toBe(signEvent(unsigned as never, 'secreto-ana'))
    expect((await floor.sync?.locals())?.map((l) => l.event.id)).toEqual([event.id])
    // Used once.
    await expect(floor.recordRemotelyAuthorized(REQUEST, APPROVAL)).rejects.toThrow(
      'pídela de nuevo',
    )
  })

  it('without the cloud the hub says to ask for the PIN, and nothing is kept', async () => {
    fakeHub(() =>
      json(
        {
          error: 'offline',
          message: 'La caja no tiene conexión con la nube: pide el PIN de un supervisor',
        },
        503,
      ),
    )
    const { floor } = await open()
    await expect(
      floor.requestRemoteAuthorization(
        'OrderCanceled',
        newId(),
        {},
        {
          reason: 'x',
          permission: 'cancel_order',
          summary: { ...SUMMARY, product: null, quantity: null },
        },
      ),
    ).rejects.toThrow('pide el PIN')
    await expect(floor.recordRemotelyAuthorized(REQUEST, APPROVAL)).rejects.toThrow()
  })

  it('reads the state and cancels; canceled, the event is dropped', async () => {
    const calls = fakeHub((c) => {
      if (c.url === '/api/authorizations/remote') return state('pending')
      if (c.url === '/api/authorizations/remote/state')
        return state('rejected', { decided_by: 'Gloria', reason: 'Sí salió' })
      if (c.url === '/api/authorizations/remote/cancel') return state('canceled')
      return json({}, 404)
    })
    const { floor } = await open()
    await floor.requestRemoteAuthorization('ItemVoided', newId(), VOID_ITEM, {
      reason: 'x',
      permission: 'void_sent_item',
      summary: SUMMARY,
    })
    expect(await floor.remoteAuthorization(REQUEST)).toMatchObject({
      status: 'rejected',
      decidedBy: 'Gloria',
      reason: 'Sí salió',
    })
    expect((await floor.cancelRemoteAuthorization(REQUEST)).status).toBe('canceled')
    expect(calls.find((c) => c.url.endsWith('/cancel'))?.body).toMatchObject({ id: REQUEST })
    await expect(floor.recordRemotelyAuthorized(REQUEST, APPROVAL)).rejects.toThrow()
  })

  it('hears the hub notice for a request', async () => {
    fakeHub(() => json({}, 404))
    const { floor, say } = await open()
    const heard: string[] = []
    const off = floor.onRemoteAuthorization((id) => heard.push(id))
    say({ type: 'remote_authorization', id: REQUEST, status: 'approved' })
    off()
    say({ type: 'remote_authorization', id: REQUEST, status: 'expired' })
    expect(heard).toEqual([REQUEST])
  })
})

describe('Floor: sessions closed from the panel', () => {
  it('its own session among them: out now, saying it was from the panel', async () => {
    fakeHub(() => json({}, 404))
    const { floor, session: s, say } = await open()
    say({ type: 'sessions_closed', session_ids: [newId()] })
    expect(floor.snapshot().session?.sessionId).toBe(s.sessionId)
    say({ type: 'sessions_closed', session_ids: [newId(), s.sessionId] })
    expect(floor.snapshot()).toMatchObject({ session: null, sessionClosedBy: 'remote' })
  })
})
