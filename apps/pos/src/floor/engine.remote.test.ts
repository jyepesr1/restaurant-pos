import 'fake-indexeddb/auto'
import { authorizableFingerprint, newId, sessionCloseProof, signEvent } from '@pos/core'
import type { Channel, Handlers, HubMessage } from '@pos/sync'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { type Device, Floor, type Session } from './engine'
import { DeviceDatabase } from './store'
import { answeringChannel, testCatalog, type Verdict } from './testing'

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
  // biome-ignore lint/suspicious/noExplicitAny: what the device sent, read freely in the tests
  body: Record<string, any>
}

function fakeHub(respond: (c: Call) => Response | Promise<Response>) {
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
  return { floor, session: s, say, connect, setVerdict, db }
}

const VOID_ITEM = { item_id: newId(), quantity: 1, already_prepared: false, ticket_id: newId() }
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
    const { floor, session: s, connect } = await open()
    connect()
    const order = newId()
    const r = await floor.requestRemoteAuthorization('ItemVoided', order, VOID_ITEM, {
      reason: 'Error del mesero',
    })
    expect(r).toMatchObject({ id: REQUEST, status: 'pending', authorizationId: null })
    // About 5 minutes from now, in this device's clock.
    expect(r.expiresAtMs - Date.now()).toBeGreaterThan(290_000)
    const asked = calls.find((c) => c.url === '/api/authorizations/remote')
    // The event itself, unsigned: the hub describes it from its own order.
    expect(asked?.body).toMatchObject({
      session_id: s.sessionId,
      secret: 'secreto-ana',
      event: { type: 'ItemVoided', aggregate_id: order, authorization_id: null },
    })
    expect(asked?.body.event.signature).toBeUndefined()
    expect(asked?.body.summary).toBeUndefined()
    // Nothing is saved while waiting.
    expect(await floor.sync?.locals()).toEqual([])

    const event = await floor.recordRemotelyAuthorized(REQUEST, APPROVAL)
    expect(event).toMatchObject({
      id: asked?.body.event.id,
      authorization_id: APPROVAL,
      reason: 'Error del mesero',
      aggregate_id: order,
    })
    // The approval was for exactly this event: same fingerprint, valid signature.
    expect(authorizableFingerprint(event)).toBe(authorizableFingerprint(asked?.body.event))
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
      floor.requestRemoteAuthorization('OrderCanceled', newId(), {}, { reason: 'x' }),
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
    await floor.requestRemoteAuthorization('ItemVoided', newId(), VOID_ITEM, { reason: 'x' })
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

  it('reconnecting, it asks whether its session is still open; closed meanwhile, out with the notice', async () => {
    const calls = fakeHub((c) =>
      c.url === '/api/sessions/check'
        ? json({ error: 'invalid_session', message: 'La sesión se cerró: vuelve a entrar' }, 401)
        : json({}, 404),
    )
    const { floor, session: s, connect } = await open()
    connect()
    await vi.waitFor(() => expect(floor.snapshot().session).toBeNull())
    expect(floor.snapshot().sessionClosedBy).toBe('remote')
    expect(calls.find((c) => c.url === '/api/sessions/check')?.body).toEqual({
      session_id: s.sessionId,
      secret: 'secreto-ana',
    })
  })

  it('reconnecting with the session still open, or without an answer, it stays', async () => {
    fakeHub((c) =>
      c.url === '/api/sessions/check' ? new Response(null, { status: 204 }) : json({}, 404),
    )
    const { floor, connect } = await open()
    connect()
    await new Promise((r) => setTimeout(r, 20))
    expect(floor.snapshot().session).not.toBeNull()
  })

  it('reading the state of a request does not count as using the device', async () => {
    fakeHub((c) =>
      c.url.startsWith('/api/authorizations/remote') ? state('pending') : json({}, 404),
    )
    const { floor } = await open()
    const before = floor.snapshot().session?.lastUsed
    await new Promise((r) => setTimeout(r, 5))
    await floor.remoteAuthorization(REQUEST)
    expect(floor.snapshot().session?.lastUsed).toBe(before)
  })
})

describe('Floor: signing out without connection (closing of phase 1)', () => {
  it('the session is closed in the hub as soon as it answers again; once', async () => {
    let up = false
    const calls = fakeHub((c) => {
      if (!up && c.url === '/api/sessions/close-later') throw new TypeError('fetch failed')
      return c.url === '/api/sessions/close-later'
        ? new Response(null, { status: 204 })
        : json({}, 404)
    })
    const { floor, session: s, connect, db } = await open()
    await floor.exit()
    expect(floor.snapshot().session).toBeNull()
    const closes = () => calls.filter((c) => c.url === '/api/sessions/close-later')
    expect(closes()).toHaveLength(1)
    expect(await db.readSetting('closeLater')).toEqual([
      { session_id: s.sessionId, proof: sessionCloseProof('secreto-ana') },
    ])
    // The secret that signs events is not kept anywhere (Codex, closing of phase 1).
    expect(JSON.stringify(await db.readSetting('closeLater'))).not.toContain('secreto-ana')
    expect(await db.readSetting('session')).toBeUndefined()
    // The connection comes back: the hub is told, and it is not kept for later.
    up = true
    connect()
    await vi.waitFor(() => expect(closes()).toHaveLength(2))
    expect(closes()[1]?.body).toEqual({
      session_id: s.sessionId,
      proof: sessionCloseProof('secreto-ana'),
    })
    await vi.waitFor(async () => expect(await db.readSetting('closeLater')).toBeUndefined())
  })

  it('a hub that answers with an error (already closed) is the end of it', async () => {
    fakeHub((c) =>
      c.url === '/api/sessions/close-later'
        ? json({ error: 'invalid_session', message: 'La sesión ya se cerró' }, 401)
        : json({}, 404),
    )
    const { floor, db } = await open()
    await floor.exit()
    expect(await db.readSetting('closeLater')).toBeUndefined()
  })
})

/** Web Locks as a browser has them, for one lock name: `ifAvailable` and `steal`. */
function fakeLocks(): LockManager {
  let holder: { reject: (e: unknown) => void } | null = null
  return {
    request: (
      _name: string,
      options: { ifAvailable?: boolean; steal?: boolean },
      job: (lock: object | null) => Promise<void> | undefined,
    ) =>
      new Promise<void>((resolve, reject) => {
        if (holder && options.ifAvailable) {
          void job(null)
          resolve()
          return
        }
        if (holder && options.steal) {
          const stolen = holder
          holder = null
          stolen.reject(new DOMException('Lock broken by another request', 'AbortError'))
        }
        holder = { reject }
        const held = job({})
        void held?.then(resolve, reject)
      }),
  } as unknown as LockManager
}

describe('Floor: two tabs on the same device (closing of phase 1)', () => {
  it('the second tab waits; «Usar aquí» takes over and the first one waits', async () => {
    const locks = fakeLocks()
    fakeHub(() => json({}, 404))
    const db = new DeviceDatabase(`prueba-${newId()}`)
    databases.push(db)
    await db.saveSetting('device', device)
    await db.saveSetting('session', session())
    await db.saveSetting('catalog', testCatalog())
    const tab = () => {
      const f = new Floor({ db, open: () => ({ send: () => {}, close: () => {} }), locks })
      floors.push(f)
      return f
    }
    const first = tab()
    await first.load()
    expect(first.snapshot().otherTab).toBe(false)
    const second = tab()
    await second.load()
    expect(second.snapshot()).toMatchObject({ otherTab: true, connection: 'disconnected' })
    await second.takeOverTab()
    expect(second.snapshot()).toMatchObject({ otherTab: false, device, catalog: expect.anything() })
    await vi.waitFor(() => expect(first.snapshot().otherTab).toBe(true))
    expect(first.snapshot().connection).toBe('disconnected')
  })

  it('a waiting tab never closes nor touches the session the other one is using', async () => {
    const locks = fakeLocks()
    fakeHub(() => json({}, 404))
    const db = new DeviceDatabase(`prueba-${newId()}`)
    databases.push(db)
    const old = { ...session(), lastUsed: Date.now() - 60_000 }
    await db.saveSetting('device', device)
    await db.saveSetting('session', old)
    await db.saveSetting('catalog', testCatalog())
    const tab = () => {
      const f = new Floor({ db, open: () => ({ send: () => {}, close: () => {} }), locks })
      floors.push(f)
      return f
    }
    const first = tab()
    await first.load()
    // The first tab is in use: its session is fresh in the database.
    const fresh = { ...old, lastUsed: Date.now() }
    await db.saveSetting('session', fresh)
    const second = tab()
    await second.load()
    expect(second.snapshot()).toMatchObject({ otherTab: true, session: null })
    second.expireSessionIfDue(Date.now() + 365 * 24 * 3_600_000)
    second.markUsed(Date.now() + 365 * 24 * 3_600_000)
    await new Promise((r) => setTimeout(r, 20))
    expect(await db.readSetting('session')).toEqual(fresh)
    // «Usar aquí»: it takes the session as it is now in the database, not an old copy.
    await second.takeOverTab()
    expect(second.snapshot().session).toEqual(fresh)
    await vi.waitFor(() =>
      expect(first.snapshot()).toMatchObject({ otherTab: true, session: null }),
    )
    first.expireSessionIfDue(Date.now() + 365 * 24 * 3_600_000)
    await new Promise((r) => setTimeout(r, 20))
    expect(await db.readSetting('session')).toEqual(fresh)
  })

  it('taken over while it was still reading the database: it stays waiting, without the session', async () => {
    const locks = fakeLocks()
    fakeHub(() => json({}, 404))
    const db = new DeviceDatabase(`prueba-${newId()}`)
    databases.push(db)
    await db.saveSetting('device', device)
    await db.saveSetting('session', session())
    await db.saveSetting('catalog', testCatalog())
    let opened = 0
    const tab = () => {
      const f = new Floor({
        db,
        open: () => {
          opened += 1
          return { send: () => {}, close: () => {} }
        },
        locks,
      })
      floors.push(f)
      return f
    }
    const first = tab()
    const second = tab()
    const loading = first.load()
    // The lock is taken before the reads: the other tab takes it over in between.
    await Promise.resolve()
    await Promise.resolve()
    await second.takeOverTab()
    await loading
    expect(first.snapshot()).toMatchObject({ otherTab: true, session: null, loaded: true })
    expect(second.snapshot()).toMatchObject({ otherTab: false, session: expect.anything() })
    expect(opened).toBe(1)
  })

  it('without Web Locks (an old browser) every tab works as before', async () => {
    fakeHub(() => json({}, 404))
    const { floor } = await open()
    expect(floor.snapshot().otherTab).toBe(false)
  })
})

describe('Floor: permissions that change while someone works (closing of phase 1)', () => {
  it('the menu changes (roles are part of it): the session takes the permissions of its role now', async () => {
    let permissions = ['take_order']
    fakeHub((c) => (c.url === '/api/sessions/check' ? json({ permissions }) : json({}, 404)))
    const { floor, say, db, session: s } = await open()
    permissions = ['take_order', 'void_item']
    say({ type: 'catalog', version: testCatalog().version + 1 })
    await vi.waitFor(() =>
      expect(floor.snapshot().session?.permissions).toEqual(['take_order', 'void_item']),
    )
    expect(await db.readSetting<Session>('session')).toMatchObject({
      sessionId: s.sessionId,
      permissions: ['take_order', 'void_item'],
    })
  })

  it('two checks in a row: the late answer of the first does not undo the second', async () => {
    let answers: ((r: Response) => void)[] = []
    fakeHub((c) =>
      c.url === '/api/sessions/check'
        ? new Promise<Response>((r) => answers.push(r))
        : json({}, 404),
    )
    const { floor, say } = await open()
    say({ type: 'catalog', version: testCatalog().version + 1 })
    say({ type: 'catalog', version: testCatalog().version + 2 })
    await vi.waitFor(() => expect(answers).toHaveLength(2))
    const [older, newer] = answers as [(r: Response) => void, (r: Response) => void]
    answers = []
    newer(json({ permissions: ['take_order', 'void_item'] }))
    await vi.waitFor(() =>
      expect(floor.snapshot().session?.permissions).toEqual(['take_order', 'void_item']),
    )
    older(json({ permissions: ['take_order'] }))
    await new Promise((r) => setTimeout(r, 30))
    expect(floor.snapshot().session?.permissions).toEqual(['take_order', 'void_item'])
  })

  it('a hub from before this (204, no permissions) changes nothing', async () => {
    fakeHub((c) =>
      c.url === '/api/sessions/check' ? new Response(null, { status: 204 }) : json({}, 404),
    )
    const { floor, connect } = await open()
    connect()
    await new Promise((r) => setTimeout(r, 30))
    expect(floor.snapshot().session?.permissions).toEqual(['take_order'])
  })
})
