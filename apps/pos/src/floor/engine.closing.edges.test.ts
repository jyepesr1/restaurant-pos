import 'fake-indexeddb/auto'
import { newId, sessionCloseProof } from '@pos/core'
import type { Channel, Handlers, HubMessage } from '@pos/sync'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { type Device, Floor, type Session } from './engine'
import { DeviceDatabase } from './store'
import { answeringChannel, testCatalog } from './testing'

// Edges of the closing of phase 1 in the engine: sessions closed offline, the tab lock going back
// and forth, permissions checked late or badly, a waiter device that becomes a register, and
// account answers that arrive after a change of person. Fake `fetch`, fake Web Locks, no real waits.

const floors: Floor[] = []
const databases: DeviceDatabase[] = []
afterEach(async () => {
  for (const f of floors.splice(0)) f.simulateOffline(true)
  vi.unstubAllGlobals()
  await new Promise((r) => setTimeout(r, 10))
  for (const d of databases.splice(0)) await d.delete()
})

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

interface Call {
  url: string
  // biome-ignore lint/suspicious/noExplicitAny: free reading of what the device sent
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
const makeSession = (name = 'Ana', permissions: string[] = ['take_order']): Session =>
  ({
    sessionId: newId(),
    secret: `secreto-${name}`,
    user: { id: newId(), name, role: 'Mesero' },
    permissions,
    lastUsed: Date.now(),
  }) as Session

async function open(s: Session | null = makeSession(), dev: Device = device) {
  const db = new DeviceDatabase(`prueba-${newId()}`)
  databases.push(db)
  await db.saveSetting('device', dev)
  if (s) await db.saveSetting('session', s)
  await db.saveSetting('catalog', testCatalog())
  let handlers: Handlers | null = null
  let opened = 0
  const floor = new Floor({
    db,
    open: (m): Channel => {
      handlers = m
      opened++
      return answeringChannel(
        () => handlers,
        () => ({ status: 'confirmed' }),
      )
    },
  })
  floors.push(floor)
  await floor.load()
  return {
    floor,
    db,
    session: s,
    opened: () => opened,
    say: (m: HubMessage) => (handlers as Handlers | null)?.onMessage(m),
    connect: () => (handlers as Handlers | null)?.onOpen(),
  }
}

/** Another person signs in on this floor (the fake hub answers `/api/sign-in` with `next`). */
let nextSession: Session | null = null
async function signInAs(floor: Floor, s: Session) {
  nextSession = s
  await floor.signIn('4821')
}
const signInAnswer = (s: Session) => ({
  device: null,
  type: 'waiter',
  session_id: s.sessionId,
  secret: s.secret,
  user: s.user,
  permissions: s.permissions,
})

const closes = (calls: Call[]) => calls.filter((c) => c.url === '/api/sessions/close-later')

describe('sessions closed without connection', () => {
  it('several sessions left offline are all kept and all told when the hub answers', async () => {
    let up = false
    const calls = fakeHub((c) => {
      if (c.url === '/api/sign-in') return json(signInAnswer(nextSession as Session), 201)
      if (c.url === '/api/sessions/close-later') {
        if (!up) throw new TypeError('fetch failed')
        return new Response(null, { status: 204 })
      }
      return json({}, 404)
    })
    const a = makeSession('Ana')
    const { floor, db, connect } = await open(a)
    await floor.exit()
    // Another person signs in (saved directly) and leaves, still offline.
    const b = makeSession('Beto')
    await signInAs(floor, b)
    await floor.exit()
    expect(await db.readSetting('closeLater')).toEqual([
      { session_id: a.sessionId, proof: sessionCloseProof(a.secret) },
      { session_id: b.sessionId, proof: sessionCloseProof(b.secret) },
    ])
    const before = closes(calls).length
    up = true
    connect()
    await vi.waitFor(async () => expect(await db.readSetting('closeLater')).toBeUndefined())
    const told = closes(calls)
      .slice(before)
      .map((c) => c.body.session_id)
    expect(told.sort()).toEqual([a.sessionId, b.sessionId].sort())
  })

  for (const up of [false, true])
    it(`a close left by the version before (with the secret) goes as its proof; the secret is not kept (hub ${up ? 'up' : 'down'})`, async () => {
      const calls = fakeHub((c) => {
        if (c.url !== '/api/sessions/close-later') return json({}, 404)
        if (!up) throw new TypeError('fetch failed')
        return new Response(null, { status: 204 })
      })
      const { db, connect } = await open(makeSession('Ana'))
      const old = { session_id: newId(), secret: 'secreto-de-antes' }
      await db.saveSetting('closeLater', [old])
      connect()
      const sent = { session_id: old.session_id, proof: sessionCloseProof(old.secret) }
      await vi.waitFor(() => expect(closes(calls).map((c) => c.body)).toEqual([sent]))
      if (up)
        await vi.waitFor(async () => expect(await db.readSetting('closeLater')).toBeUndefined())
      else await vi.waitFor(async () => expect(await db.readSetting('closeLater')).toEqual([sent]))
    })

  it('signing out forgets the session and keeps the close in one step', async () => {
    fakeHub(() => {
      throw new TypeError('fetch failed')
    })
    const a = makeSession('Ana')
    const { floor, db } = await open(a)
    const writes: string[][] = []
    const change = db.changeSettings.bind(db)
    db.changeSettings = (keys, fn) =>
      change(keys, (c) => {
        const r = fn(c)
        writes.push(Object.keys(r).sort())
        return r
      })
    await floor.exit()
    expect(writes[0]).toEqual(['closeLater', 'session'])
  })

  it('the same session is not kept twice', async () => {
    fakeHub((c) => {
      if (c.url === '/api/sign-in') return json(signInAnswer(nextSession as Session), 201)
      throw new TypeError('fetch failed')
    })
    const a = makeSession()
    const { floor, db } = await open(a)
    await floor.exit()
    await signInAs(floor, a)
    await floor.exit()
    expect(await db.readSetting<unknown[]>('closeLater')).toHaveLength(1)
  })

  it('at most 20 pending sessions are kept (the newest)', async () => {
    fakeHub((c) => {
      if (c.url === '/api/sign-in') return json(signInAnswer(nextSession as Session), 201)
      throw new TypeError('fetch failed')
    })
    const first = makeSession('Ana')
    const { floor, db } = await open(first)
    await floor.exit()
    for (let i = 0; i < 22; i++) {
      await signInAs(floor, makeSession(`P${i}`))
      await floor.exit()
    }
    const kept = (await db.readSetting<{ session_id: string }[]>('closeLater')) ?? []
    expect(kept).toHaveLength(20)
    expect(kept.some((k) => k.session_id === first.sessionId)).toBe(false)
  })

  it('on reconnect: a hub error for one is the end of that one; an offline one is kept', async () => {
    let phase: 'offline' | 'mixed' = 'offline'
    const bad = makeSession('Ana')
    const calls = fakeHub((c) => {
      if (c.url === '/api/sign-in') return json(signInAnswer(nextSession as Session), 201)
      if (c.url !== '/api/sessions/close-later') return json({}, 404)
      if (phase === 'offline') throw new TypeError('fetch failed')
      if (c.body.session_id === bad.sessionId)
        return json({ error: 'invalid_session', message: 'ya cerrada' }, 401)
      throw new TypeError('fetch failed')
    })
    const { floor, db, connect } = await open(bad)
    await floor.exit()
    const other = makeSession('Beto')
    await signInAs(floor, other)
    await floor.exit()
    phase = 'mixed'
    const before = closes(calls).length
    connect()
    await vi.waitFor(() => expect(closes(calls).length - before).toBe(2))
    await vi.waitFor(async () =>
      expect(await db.readSetting('closeLater')).toEqual([
        { session_id: other.sessionId, proof: sessionCloseProof(other.secret) },
      ]),
    )
  })

  it('another tab adding a pending session while the first are told: the new one stays', async () => {
    let release: () => void = () => {}
    const gate = new Promise<void>((r) => {
      release = r
    })
    let up = false
    const a = makeSession('Ana')
    const calls = fakeHub(async (c) => {
      if (c.url !== '/api/sessions/close-later') return json({}, 404)
      if (!up) throw new TypeError('fetch failed')
      await gate
      return new Response(null, { status: 204 })
    })
    const { floor, db, connect } = await open(a)
    await floor.exit()
    up = true
    connect()
    await vi.waitFor(() => expect(closes(calls)).toHaveLength(2))
    // The other tab adds its own while this one waits for the hub.
    const c = { session_id: newId(), proof: sessionCloseProof('otro') }
    const now = (await db.readSetting<object[]>('closeLater')) ?? []
    await db.saveSetting('closeLater', [...now, c])
    release()
    await vi.waitFor(async () => expect(await db.readSetting('closeLater')).toEqual([c]))
  })
})

/** Web Locks for one name: `ifAvailable` and `steal`, as in the engine tests of the remote. */
function fakeLocks(): LockManager {
  let holder: { reject: (e: unknown) => void } | null = null
  return {
    request: (
      _n: string,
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
        void job({})?.then(resolve, reject)
      }),
  } as unknown as LockManager
}

describe('tab lock going back and forth', () => {
  async function twoTabs() {
    const locks = fakeLocks()
    fakeHub(() => json({}, 404))
    const db = new DeviceDatabase(`prueba-${newId()}`)
    databases.push(db)
    await db.saveSetting('device', device)
    await db.saveSetting('session', makeSession())
    await db.saveSetting('catalog', testCatalog())
    const channels: { send: ReturnType<typeof vi.fn> }[] = []
    const tab = () => {
      const f = new Floor({
        db,
        locks,
        open: () => {
          const ch = { send: vi.fn(), close: vi.fn() }
          channels.push(ch)
          return ch
        },
      })
      floors.push(f)
      return f
    }
    return { tab, db, channels }
  }

  it('A, B takes over, A takes over again, B again: exactly one syncs each time', async () => {
    const { tab } = await twoTabs()
    const a = tab()
    await a.load()
    const b = tab()
    await b.load()
    expect(b.snapshot().otherTab).toBe(true)
    for (let i = 0; i < 3; i++) {
      await b.takeOverTab()
      await vi.waitFor(() => expect(a.snapshot().otherTab).toBe(true))
      expect(b.snapshot().otherTab).toBe(false)
      await a.takeOverTab()
      await vi.waitFor(() => expect(b.snapshot().otherTab).toBe(true))
      expect(a.snapshot().otherTab).toBe(false)
    }
  })

  it('the tab that lost the lock has no client, stops its connection and is disconnected', async () => {
    const { tab } = await twoTabs()
    const a = tab()
    await a.load()
    const b = tab()
    await b.load()
    await b.takeOverTab()
    await vi.waitFor(() => expect(a.snapshot().otherTab).toBe(true))
    expect(a.snapshot().connection).toBe('disconnected')
    expect(a.sync).toBeFalsy()
  })

  it('a sign-in answered after another tab took over saves nothing and starts no sync', async () => {
    const locks = fakeLocks()
    let answer: (r: Response) => void = () => {}
    const calls = fakeHub((c) =>
      c.url === '/api/sign-in'
        ? new Promise<Response>((r) => {
            answer = r
          })
        : json({}, 204),
    )
    const db = new DeviceDatabase(`prueba-${newId()}`)
    databases.push(db)
    const theirs = makeSession('Carla')
    await db.saveSetting('catalog', testCatalog())
    let opened = 0
    const tab = () => {
      const f = new Floor({
        db,
        locks,
        open: () => {
          opened++
          return { send: vi.fn(), close: vi.fn() }
        },
      })
      floors.push(f)
      return f
    }
    // A browser not yet paired: tab A signs in and the hub would register it as a register.
    const a = tab()
    await a.load()
    const pending = a.signIn({ email: 'carla@spritz.co', password: 'una-clave-larga' })
    await vi.waitFor(() => expect(calls.some((c) => c.url === '/api/sign-in')).toBe(true))
    // Meanwhile tab B takes over with the device and session it has.
    await db.saveSetting('device', device)
    await db.saveSetting('session', theirs)
    const b = tab()
    await b.load()
    await b.takeOverTab()
    await vi.waitFor(() => expect(a.snapshot().otherTab).toBe(true))
    const before = opened
    answer(
      json(
        {
          device: { device_id: newId(), token: 'token-nuevo', name: 'Caja', type: 'register' },
          type: 'register',
          session_id: newId(),
          secret: 'secreto-tarde',
          user: { id: newId(), name: 'Carla', role: 'Cajero' },
          permissions: ['record_payment'],
        },
        201,
      ),
    )
    await expect(pending).rejects.toMatchObject({ code: 'other_tab' })
    // The shared database keeps B's device and session; A connects nothing.
    expect(await db.readSetting('device')).toEqual(device)
    expect((await db.readSetting<Session>('session'))?.sessionId).toBe(theirs.sessionId)
    expect(opened).toBe(before)
    expect(a.snapshot().session).toBeNull()
    // The session the hub opened for it is closed there, with the token it gave.
    await vi.waitFor(() =>
      expect(calls.find((c) => c.url === '/api/sessions/close')?.body).toMatchObject({
        secret: 'secreto-tarde',
      }),
    )
  })

  it('taking over reads again what the other tab saved in the shared database', async () => {
    const { tab, db } = await twoTabs()
    const a = tab()
    await a.load()
    const b = tab()
    await b.load()
    const later = makeSession('Carla')
    await db.saveSetting('session', later)
    await b.takeOverTab()
    expect(b.snapshot().session?.sessionId).toBe(later.sessionId)
  })
})

describe('permissions checked with the hub', () => {
  it('a late answer from another session does not change the one now open', async () => {
    let release: () => void = () => {}
    const gate = new Promise<void>((r) => {
      release = r
    })
    let first = true
    fakeHub(async (c) => {
      if (c.url === '/api/sign-in') return json(signInAnswer(nextSession as Session), 201)
      if (c.url !== '/api/sessions/check') return json({}, 404)
      if (first) {
        first = false
        await gate
        return json({ permissions: ['take_order', 'void_item'] })
      }
      return new Response(null, { status: 204 })
    })
    const a = makeSession('Ana')
    const { floor, db, say } = await open(a)
    say({ type: 'catalog', version: testCatalog().version + 1 })
    await vi.waitFor(() => expect(first).toBe(false))
    const b = makeSession('Beto', ['take_order', 'record_payment'])
    await signInAs(floor, b)
    release()
    await new Promise((r) => setTimeout(r, 20))
    expect(floor.snapshot().session?.permissions).toEqual(['take_order', 'record_payment'])
    expect((await db.readSetting<Session>('session'))?.permissions).toEqual([
      'take_order',
      'record_payment',
    ])
  })

  it.each([
    ['not an array', { permissions: 'void_item' }],
    ['an array with a non-string', { permissions: ['take_order', 5] }],
    ['null', { permissions: null }],
    ['absent', {}],
  ])('an invalid answer (%s) changes nothing', async (_n, body) => {
    const calls = fakeHub((c) => (c.url === '/api/sessions/check' ? json(body) : json({}, 404)))
    const { floor, connect } = await open()
    connect()
    await vi.waitFor(() =>
      expect(calls.filter((c) => c.url === '/api/sessions/check').length).toBeGreaterThan(0),
    )
    await new Promise((r) => setTimeout(r, 10))
    expect(floor.snapshot().session?.permissions).toEqual(['take_order'])
  })

  it('the same permissions in another order are not a change (nothing rewritten)', async () => {
    fakeHub((c) =>
      c.url === '/api/sessions/check'
        ? json({ permissions: ['void_item', 'take_order'] })
        : json({}, 404),
    )
    const s = makeSession('Ana', ['take_order', 'void_item'])
    const { floor, connect } = await open(s)
    connect()
    await new Promise((r) => setTimeout(r, 20))
    expect(floor.snapshot().session?.permissions).toEqual(['take_order', 'void_item'])
  })

  it('reconnecting also asks for the permissions and takes them', async () => {
    fakeHub((c) =>
      c.url === '/api/sessions/check'
        ? json({ permissions: ['take_order', 'split_check'] })
        : json({}, 404),
    )
    const { floor, connect } = await open()
    connect()
    await vi.waitFor(() =>
      expect(floor.snapshot().session?.permissions).toEqual(['take_order', 'split_check']),
    )
  })

  it('the same catalog version does not ask again', async () => {
    const calls = fakeHub(() => json({}, 404))
    const { say } = await open()
    say({ type: 'catalog', version: testCatalog().version })
    await new Promise((r) => setTimeout(r, 10))
    expect(calls.filter((c) => c.url === '/api/sessions/check')).toHaveLength(0)
  })
})

describe('a waiter device that becomes a register', () => {
  const signInAnswer = (type: 'waiter' | 'register') => ({
    device: null,
    type,
    session_id: newId(),
    secret: 's',
    user: { id: newId(), name: 'Carla', role: 'Cajero' },
    permissions: ['take_order'],
  })

  it('resets the cursor to 0 and opens a new connection', async () => {
    fakeHub((c) => (c.url === '/api/sign-in' ? json(signInAnswer('register'), 201) : json({}, 404)))
    const { floor, db, opened } = await open(null)
    await db.saveSetting('cursor', { until: 57, instance: 'hub-1', offsetMs: 1200 })
    const before = opened()
    await floor.signIn({ email: 'carla@spritz.co', password: 'una-clave-larga' })
    expect(floor.snapshot().device?.type).toBe('register')
    expect(await db.readSetting('cursor')).toMatchObject({
      until: 0,
      instance: 'hub-1',
      offsetMs: 1200,
    })
    expect(opened()).toBeGreaterThan(before)
  })

  it('a register that stays a register keeps its cursor and does not reconnect', async () => {
    fakeHub((c) => (c.url === '/api/sign-in' ? json(signInAnswer('register'), 201) : json({}, 404)))
    const reg: Device = { ...device, type: 'register' }
    const { floor, db, opened } = await open(null, reg)
    await db.saveSetting('cursor', { until: 57, instance: 'hub-1', offsetMs: 0 })
    const before = opened()
    await floor.signIn({ email: 'carla@spritz.co', password: 'una-clave-larga' })
    expect((await db.readSetting<{ until: number }>('cursor'))?.until).toBe(57)
    expect(opened()).toBe(before)
  })

  it('a register that becomes a waiter keeps its cursor', async () => {
    fakeHub((c) => (c.url === '/api/sign-in' ? json(signInAnswer('waiter'), 201) : json({}, 404)))
    const reg: Device = { ...device, type: 'register' }
    const { floor, db } = await open(null, reg)
    await db.saveSetting('cursor', { until: 57, instance: 'hub-1', offsetMs: 0 })
    await floor.signIn('4821')
    expect(floor.snapshot().device?.type).toBe('waiter')
    expect((await db.readSetting<{ until: number }>('cursor'))?.until).toBe(57)
  })
})

describe('account answers that arrive after a change of person', () => {
  it('confirmAccount answered late does not change the next person', async () => {
    let release: () => void = () => {}
    const gate = new Promise<void>((r) => {
      release = r
    })
    let n = 0
    fakeHub(async (c) => {
      if (c.url === '/api/account/confirm') {
        await gate
        return json({ must_change_password: true })
      }
      if (c.url === '/api/sign-in') {
        n++
        return json(
          {
            device: null,
            type: 'waiter',
            session_id: newId(),
            secret: 's',
            user: { id: newId(), name: `P${n}`, role: 'Cajero' },
            permissions: ['take_order'],
            needs_confirmation: n === 1,
          },
          201,
        )
      }
      return new Response(null, { status: 204 })
    })
    const { floor, db } = await open(null)
    await floor.signIn({ email: 'a@spritz.co', password: 'clave-larga-1' })
    const confirming = floor.confirmAccount('clave-faro')
    await floor.exit()
    await floor.signIn({ email: 'b@spritz.co', password: 'clave-larga-2' })
    const second = floor.snapshot().session as Session
    release()
    await confirming
    expect(floor.snapshot().session).toMatchObject({
      sessionId: second.sessionId,
      needsConfirmation: false,
      mustChangePassword: false,
    })
    expect(await db.readSetting<Session>('session')).toMatchObject({ sessionId: second.sessionId })
  })

  it('changePassword answered late (success) does not touch the next person', async () => {
    let release: () => void = () => {}
    const gate = new Promise<void>((r) => {
      release = r
    })
    let n = 0
    fakeHub(async (c) => {
      if (c.url === '/api/account/password') {
        await gate
        return new Response(null, { status: 204 })
      }
      if (c.url === '/api/sign-in') {
        n++
        return json(
          {
            device: null,
            type: 'waiter',
            session_id: newId(),
            secret: 's',
            user: { id: newId(), name: `P${n}`, role: 'Cajero' },
            permissions: ['take_order'],
            must_change_password: true,
          },
          201,
        )
      }
      return new Response(null, { status: 204 })
    })
    const { floor } = await open(null)
    await floor.signIn({ email: 'a@spritz.co', password: 'clave-larga-1' })
    const changing = floor.changePassword('clave-nueva-xyz')
    await floor.exit()
    await floor.signIn({ email: 'b@spritz.co', password: 'clave-larga-2' })
    release()
    await changing
    // The second person still has to change theirs: the first one's answer was not theirs.
    expect(floor.snapshot().session?.mustChangePassword).toBe(true)
  })
})
