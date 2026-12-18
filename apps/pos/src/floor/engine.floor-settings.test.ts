import 'fake-indexeddb/auto'
import { newId } from '@pos/core'
import type { Catalog, Channel } from '@pos/sync'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { type Device, Floor, NotConfirmedError, type Session } from './engine'
import { DeviceDatabase } from './store'
import { testCatalog } from './testing'

// The engine's calls for quick notes, the table lock, the printers' buzzer and «Dejar de ser
// pantalla» (closing of phase 1), what a tablet does when the hub answers badly, the brand chosen
// here against late menus, and the 10 s wait for the hub to confirm.

const floors: Floor[] = []
const databases: DeviceDatabase[] = []
beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(async () => {
  for (const s of floors.splice(0)) s.simulateOffline(true)
  vi.useRealTimers()
  for (const b of databases.splice(0)) await b.delete()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const noNetwork = (): Channel => ({ send: () => {}, close: () => {} })
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

interface Call {
  route: string
  token: string | null
  body: Record<string, unknown> | null
}
function fakeHub(respond: (call: Call) => Response | Error | undefined) {
  const calls: Call[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (route: string, init: RequestInit = {}) => {
      const headers = (init.headers ?? {}) as Record<string, string>
      const call: Call = {
        route,
        token: headers.authorization?.replace('Bearer ', '') ?? null,
        body: init.body ? JSON.parse(String(init.body)) : null,
      }
      calls.push(call)
      const r = respond(call) ?? json({ error: 'not_found' }, 404)
      if (r instanceof Error) throw r
      return r
    }),
  )
  return { calls, forRoute: (route: string) => calls.filter((c) => c.route === route) }
}

const admin: Device = { deviceId: newId(), token: 'token-caja', name: 'Caja', type: 'register' }
const adminSession = (): Session => ({
  sessionId: newId(),
  secret: 'secreto-admin',
  user: { id: newId(), name: 'Gloria', role: 'Administrador' },
  permissions: ['manage_devices', 'take_order'],
  lastUsed: Date.now(),
})

function menu(version: number, brand: string | null): Catalog {
  return testCatalog({ version, restaurant: { name: 'Prueba', sessionIdleMin: 30, brand } })
}

async function open(
  options: { device?: Device; session?: Session | null; catalog?: Catalog } = {},
) {
  const db = new DeviceDatabase(`prueba-${newId()}`)
  databases.push(db)
  const session = options.session === undefined ? adminSession() : options.session
  await db.saveSetting('device', options.device ?? admin)
  if (session) await db.saveSetting('session', session)
  await db.saveSetting('catalog', options.catalog ?? menu(5, 'faro'))
  const floor = new Floor({ db, open: noNetwork })
  floors.push(floor)
  await floor.load()
  return { floor, db, session }
}

describe('quick notes, table lock and buzzer: what is sent', () => {
  it.each([
    [
      'quickNotes',
      '/api/kitchen/quick-notes',
      (f: Floor) => f.quickNotes(['Sin sal', 'Con limón']),
      { notes: ['Sin sal', 'Con limón'] },
    ],
    ['tableLock on', '/api/floor/table-lock', (f: Floor) => f.tableLock(true), { enabled: true }],
    [
      'tableLock off',
      '/api/floor/table-lock',
      (f: Floor) => f.tableLock(false),
      { enabled: false },
    ],
    [
      'printerBeep on',
      '/api/printers/beep',
      (f: Floor) => f.printerBeep('P'.repeat(26), true),
      { printer_id: 'P'.repeat(26), enabled: true },
    ],
    [
      'printerBeep off',
      '/api/printers/beep',
      (f: Floor) => f.printerBeep('P'.repeat(26), false),
      { printer_id: 'P'.repeat(26), enabled: false },
    ],
  ])('%s goes with the session and the device token', async (_name, route, call, extra) => {
    const hub = fakeHub(() => new Response(null, { status: 204 }))
    const { floor, session } = await open()
    await call(floor)
    expect(hub.forRoute(route)).toEqual([
      {
        route,
        token: 'token-caja',
        body: { session_id: session?.sessionId, secret: 'secreto-admin', ...extra },
      },
    ])
  })

  it('an empty list of quick notes is a valid thing to send', async () => {
    const hub = fakeHub(() => new Response(null, { status: 204 }))
    const { floor } = await open()
    await floor.quickNotes([])
    expect(hub.forRoute('/api/kitchen/quick-notes')[0]?.body).toMatchObject({ notes: [] })
  })

  it.each([
    ['quickNotes', (f: Floor) => f.quickNotes(['a'])],
    ['tableLock', (f: Floor) => f.tableLock(true)],
    ['printerBeep', (f: Floor) => f.printerBeep('P'.repeat(26), true)],
  ])('%s without a session does not call the hub', async (_name, call) => {
    const hub = fakeHub(() => new Response(null, { status: 204 }))
    const { floor } = await open({ session: null })
    await expect(call(floor)).rejects.toThrow('Sin sesión')
    expect(hub.calls.filter((c) => !c.route.startsWith('/api/catalog'))).toEqual([])
  })

  it.each([
    ['quickNotes', (f: Floor) => f.quickNotes(['a'])],
    ['tableLock', (f: Floor) => f.tableLock(true)],
    ['printerBeep', (f: Floor) => f.printerBeep('P'.repeat(26), true)],
  ])(
    '%s: a 403 arrives in words and the session stays; the hub off is «offline»',
    async (_name, call) => {
      fakeHub(() => json({ error: 'no_permission', message: 'No tienes permiso' }, 403))
      const first = await open()
      await expect(call(first.floor)).rejects.toMatchObject({
        code: 'no_permission',
        message: 'No tienes permiso',
      })
      expect(first.floor.snapshot().session).not.toBeNull()
      fakeHub(() => new TypeError('Failed to fetch'))
      const second = await open()
      await expect(call(second.floor)).rejects.toMatchObject({ code: 'offline' })
      expect(second.floor.snapshot().session).not.toBeNull()
    },
  )

  it('with the simulated outage none of them calls the hub', async () => {
    const hub = fakeHub(() => new Response(null, { status: 204 }))
    const { floor } = await open()
    floor.simulateOffline(true)
    await expect(floor.tableLock(true)).rejects.toMatchObject({ code: 'offline' })
    await expect(floor.quickNotes(['a'])).rejects.toMatchObject({ code: 'offline' })
    await expect(floor.printerBeep('P'.repeat(26), true)).rejects.toMatchObject({ code: 'offline' })
    expect(hub.calls).toEqual([])
  })

  it('a session closed by the hub (401) while saving ends the session here', async () => {
    fakeHub((c) =>
      c.route === '/api/sessions/close'
        ? new Response(null, { status: 204 })
        : json({ error: 'invalid_session', message: 'La sesión se cerró' }, 401),
    )
    const { floor, db } = await open()
    await expect(floor.tableLock(true)).rejects.toMatchObject({ code: 'invalid_session' })
    expect(floor.snapshot().session).toBeNull()
    expect(await db.readSetting('session')).toBeUndefined()
  })
})

describe('leaveScreen', () => {
  const screen: Device = { deviceId: newId(), token: 'token-pantalla', name: 'Cocina', type: 'kds' }
  const screenSession = (): Session => ({
    sessionId: newId(),
    secret: 'secreto-pantalla',
    user: { id: newId(), name: 'Cocina', role: 'Pantalla de cocina' },
    permissions: ['mark_preparation'],
    lastUsed: Date.now(),
  })
  const answer = (type: 'register' | 'waiter') => ({
    device: null,
    type,
    session_id: newId(),
    secret: 'secreto-nuevo',
    user: { id: newId(), name: 'Gloria', role: 'Administrador' },
    permissions: ['manage_devices', 'take_order'],
    must_change_password: false,
    needs_confirmation: false,
  })

  it('sends the email and password to its own route, with the device token and no PIN', async () => {
    const hub = fakeHub((c) =>
      c.route === '/api/screens/leave' ? json(answer('register'), 201) : json(menu(6, 'faro')),
    )
    const { floor } = await open({ device: screen, session: screenSession() })
    await floor.leaveScreen('gloria@spritz.test', 'clave-de-gloria')
    expect(hub.forRoute('/api/screens/leave')).toEqual([
      {
        route: '/api/screens/leave',
        token: 'token-pantalla',
        body: { email: 'gloria@spritz.test', password: 'clave-de-gloria' },
      },
    ])
    expect(hub.forRoute('/api/sign-in')).toEqual([])
  })

  it('the tablet becomes a register or a phone, stored, with the new session', async () => {
    for (const type of ['register', 'waiter'] as const) {
      const r = answer(type)
      fakeHub((c) => (c.route === '/api/screens/leave' ? json(r, 201) : json(menu(6, 'faro'))))
      const { floor, db } = await open({ device: screen, session: screenSession() })
      await floor.leaveScreen('gloria@spritz.test', 'clave')
      expect(floor.snapshot().device).toEqual({ ...screen, type })
      expect(await db.readSetting<Device>('device')).toEqual({ ...screen, type })
      expect(floor.snapshot().session).toMatchObject({
        sessionId: r.session_id,
        secret: 'secreto-nuevo',
        withPassword: true,
      })
    }
  })

  it.each([
    ['wrong password', 401, 'invalid_credentials'],
    ['not allowed', 403, 'no_permission'],
    ['not a screen any more', 400, 'invalid_data'],
  ])('%s: the tablet stays a screen with its session', async (_name, status, error) => {
    fakeHub(() => json({ error, message: 'No se pudo' }, status))
    const kept = screenSession()
    const { floor, db } = await open({ device: screen, session: kept })
    await expect(floor.leaveScreen('gloria@spritz.test', 'mala')).rejects.toMatchObject({
      code: error,
    })
    expect(floor.snapshot().device).toEqual(screen)
    expect(floor.snapshot().session).toEqual(kept)
    expect(await db.readSetting<Device>('device')).toEqual(screen)
    expect(await db.readSetting<Session>('session')).toEqual(kept)
  })

  it('the register off: «offline» and nothing changes', async () => {
    fakeHub(() => new TypeError('Failed to fetch'))
    const kept = screenSession()
    const { floor } = await open({ device: screen, session: kept })
    await expect(floor.leaveScreen('gloria@spritz.test', 'clave')).rejects.toMatchObject({
      code: 'offline',
    })
    expect(floor.snapshot().device).toEqual(screen)
    expect(floor.snapshot().session).toEqual(kept)
  })
})

describe('the brand chosen here and late menus', () => {
  it('a later menu from another administrator wins over the brand chosen here', async () => {
    let served = 0
    fakeHub((c) => {
      if (c.route === '/api/restaurant/brand') return json({ brand: 'la-spritzzeria' })
      if (c.route === '/api/catalog') {
        served += 1
        return json(served === 1 ? menu(6, 'la-spritzzeria') : menu(7, 'faro'))
      }
      return undefined
    })
    const { floor } = await open()
    await floor.changeBrand('la-spritzzeria')
    expect(floor.snapshot().catalog?.restaurant.brand).toBe('la-spritzzeria')
    await floor.updateCatalog()
    expect(floor.snapshot().catalog?.version).toBe(7)
    expect(floor.snapshot().catalog?.restaurant.brand).toBe('faro')
  })

  it('choosing twice in a row, the old menu arriving late does not bring back the first brand', async () => {
    const queue: Catalog[] = [menu(5, 'faro'), menu(5, 'faro'), menu(6, 'la-spritzzeria')]
    fakeHub((c) => {
      if (c.route === '/api/restaurant/brand') return json({ ok: true })
      if (c.route === '/api/catalog') return json(queue.shift() ?? menu(6, 'la-spritzzeria'))
      return undefined
    })
    const { floor } = await open()
    await floor.changeBrand('otra')
    await floor.changeBrand('la-spritzzeria')
    expect(floor.snapshot().catalog?.restaurant.brand).toBe('la-spritzzeria')
    await floor.updateCatalog()
    expect(floor.snapshot().catalog?.restaurant.brand).toBe('la-spritzzeria')
  })

  it('if the hub refuses the brand, the one on screen does not change', async () => {
    fakeHub((c) =>
      c.route === '/api/restaurant/brand'
        ? json({ error: 'invalid_data', message: 'Marca desconocida' }, 400)
        : undefined,
    )
    const { floor } = await open()
    await expect(floor.changeBrand('inventada')).rejects.toMatchObject({ code: 'invalid_data' })
    expect(floor.snapshot().catalog?.restaurant.brand).toBe('faro')
    // A later menu of the same version does not flip it either.
    fakeHub((c) => (c.route === '/api/catalog' ? json(menu(5, 'faro')) : undefined))
    await floor.updateCatalog()
    expect(floor.snapshot().catalog?.restaurant.brand).toBe('faro')
  })
})

describe('waiting for the hub to confirm (10 s)', () => {
  beforeEach(() => {
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'Date'],
      now: new Date('2026-11-12T15:00:00.000Z'),
    })
  })
  const settle = async (rounds = 6) => {
    for (let i = 0; i < rounds; i++) await new Promise((r) => setImmediate(r))
  }
  async function advance(ms: number) {
    for (let t = 0; t < ms; t += 50) {
      await vi.advanceTimersByTimeAsync(Math.min(50, ms - t))
      await settle(2)
    }
  }
  const opened = { channel: 'dine_in' as const, table_id: null, guests: 2 }

  it('a hub that never answers: nothing happens before 10 s, then NotConfirmedError, and the event stays saved', async () => {
    const { floor } = await open()
    const order = newId()
    let result: unknown = 'waiting'
    floor.recordConfirmed('OrderOpened', order, opened).then(
      () => {
        result = 'confirmed'
      },
      (e: unknown) => {
        result = e
      },
    )
    await advance(9_800)
    expect(result).toBe('waiting')
    await advance(600)
    expect(result).toBeInstanceOf(NotConfirmedError)
    expect((result as Error).name).toBe('NotConfirmedError')
    expect((result as Error).message).toContain('no confirmó a tiempo')
    const locals = (await floor.sync?.locals()) ?? []
    expect(
      locals.filter((l) => l.event.aggregate_id === order && l.status === 'pending'),
    ).toHaveLength(1)
  })

  it('a shorter wait is honored exactly, and the error is also a plain Error', async () => {
    const { floor } = await open()
    let result: unknown = 'waiting'
    floor.recordConfirmed('OrderOpened', newId(), opened, {}, 1_000).then(
      () => {
        result = 'confirmed'
      },
      (e: unknown) => {
        result = e
      },
    )
    await advance(800)
    expect(result).toBe('waiting')
    await advance(600)
    expect(result).toBeInstanceOf(Error)
    expect(result).toBeInstanceOf(NotConfirmedError)
  })
})
