import 'fake-indexeddb/auto'
import { newId, signEvent } from '@pos/core'
import {
  type AccessControl,
  type Catalog,
  type Channel,
  type DeviceMessage,
  FloorSync,
  type Handlers,
  HubSync,
  MemoryStore,
} from '@pos/sync'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { type Device, Floor, type Session } from './engine'
import { joinChecks } from './order'
import { openOrders, tableMarks } from './projection'
import { DeviceDatabase } from './store'
import { itemData, testCatalog } from './testing'

// Network cases of the closing of phase 1 through the engine on IndexedDB and the real reducer,
// with an in-memory hub that can go down: joining tables while the register does not answer (the
// default 10 s wait), the table lock by waiter with a phone that was offline, and dirty or reserved
// tables marked without a connection. Simulated clocks, no real waits.

const T0 = new Date('2026-10-24T15:00:00.000Z')

const secretOf = (sessionId: string) => `secreto-${sessionId}`
const accessWithSignature: AccessControl = {
  verify: (_c, event) =>
    event.session_id && event.signature === signEvent(event, secretOf(event.session_id))
      ? { ok: true, authorizedById: null, authorizationId: null }
      : { ok: false, reason: 'invalid_signature' },
  recordUse: () => {},
}

beforeEach(() => {
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
    now: T0,
  })
  // The catalog the device asks for on connecting; anything else (sign-out notices) is a 204.
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) =>
      url === '/api/catalog'
        ? new Response(JSON.stringify(catalogWithKitchen()), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          })
        : new Response(null, { status: 204 }),
    ),
  )
})

/** Lets IndexedDB operations run (they use `setImmediate`, which is not faked). */
async function settle(rounds = 4) {
  for (let i = 0; i < rounds; i++) await new Promise((r) => setImmediate(r))
}
async function advance(ms: number) {
  for (let t = 0; t < ms; t += 100) {
    await vi.advanceTimersByTimeAsync(Math.min(100, ms - t))
    await settle(3)
  }
}
async function until(condition: () => Promise<boolean> | boolean, maxMs = 20_000) {
  for (let t = 0; t <= maxMs; t += 100) {
    if (await condition()) return
    await advance(100)
  }
  throw new Error('Condition not met within the simulated time')
}

// ── In-memory hub that can go down and cut a channel ─────────────────────────────────────────

function setupHub(options: { hubOffsetMs?: number } = {}) {
  const tokens = new Map<string, Device & { revokedAt: string | null }>()
  const hub = new HubSync(new MemoryStore(), {
    restaurantId: newId(),
    timeZone: 'America/Bogota',
    businessDayStart: '06:00',
    instance: 'hub-test',
    clock: () => new Date(Date.now() + (options.hubOffsetMs ?? 0)).toISOString(),
    access: accessWithSignature,
    // The floor plan the hub knows: only the tables in `h.tables` exist, the archived ones apart.
    tableState: (id) => (h.archived.has(id) ? 'archived' : h.tables.has(id) ? 'active' : null),
    tableLock: { enabled: () => h.lock, exempt: (userId) => h.exempt.has(userId) },
    checkoutRules: () => ({
      multiple: 100,
      mode: 'nearest_half_down',
      methods: ['cash'],
      cardTerminals: [],
    }),
  })
  const hubFloor = new FloorSync(hub, (token) => {
    const e = tokens.get(token)
    return e ? { deviceId: e.deviceId, type: e.type, revokedAt: e.revokedAt } : null
  })
  const channels = new Set<{ cut: () => void }>()
  const h = {
    hub,
    tables: new Set<string>(),
    archived: new Set<string>(),
    lock: false,
    exempt: new Set<string>(),
    tokens,
    down: false,
    received: [] as DeviceMessage[],
    cutAfter: null as ((m: DeviceMessage) => boolean) | null,
    open(m: Handlers): Channel {
      let link: ReturnType<FloorSync['connect']> | null = null
      let closed = false
      const channel = {
        cut: () => {
          if (closed) return
          closed = true
          channels.delete(channel)
          link?.close()
          link = null
          m.onClose()
        },
      }
      channels.add(channel)
      setTimeout(() => {
        if (closed) return
        if (h.down) {
          channel.cut()
          return
        }
        link = hubFloor.connect((msg) => {
          const copy = JSON.parse(JSON.stringify(msg))
          setTimeout(() => {
            if (!closed) m.onMessage(copy)
          })
        })
        m.onOpen()
      })
      return {
        send: (msg) => {
          if (!link || closed) return
          const copy = JSON.parse(JSON.stringify(msg)) as DeviceMessage
          h.received.push(copy)
          link.receive(copy)
          if (h.cutAfter?.(copy)) channel.cut()
        },
        close: () => {
          closed = true
          channels.delete(channel)
          link?.close()
          link = null
        },
      }
    },
  }
  return h
}
type Hub = ReturnType<typeof setupHub>

const floors: Floor[] = []
const databases: DeviceDatabase[] = []
afterEach(async () => {
  for (const s of floors.splice(0)) s.simulateOffline(true)
  await settle(10)
  vi.useRealTimers()
  await settle(10)
  for (const b of databases.splice(0)) await b.delete()
  vi.unstubAllGlobals()
})

const KITCHEN = newId()
/** The catalog with a station the events accept (they require canonical ULIDs). */
const catalogWithKitchen = () => testCatalog({ stations: [{ id: KITCHEN, name: 'Cocina' }] })

async function device(
  h: Hub,
  name: string,
  o: { noConnection?: boolean; catalog?: Catalog; type?: 'waiter' | 'register' } = {},
) {
  const db = new DeviceDatabase(`cambios-${newId()}`)
  databases.push(db)
  const e = {
    deviceId: newId(),
    token: newId(),
    name,
    type: o.type ?? ('waiter' as const),
    revokedAt: null,
  }
  h.tokens.set(e.token, e)
  const sessionId = newId()
  const session: Session = {
    sessionId,
    secret: secretOf(sessionId),
    user: { id: newId(), name, role: 'Mesero' },
    permissions: ['take_order', 'record_payment', 'open_register_shift'],
    lastUsed: Date.now(),
  }
  await db.saveSetting('device', {
    deviceId: e.deviceId,
    token: e.token,
    name: e.name,
    type: e.type,
  } satisfies Device)
  await db.saveSetting('session', session)
  await db.saveSetting('catalog', o.catalog ?? catalogWithKitchen())
  const floor = new Floor({ db, open: (m) => h.open(m) })
  floors.push(floor)
  if (o.noConnection) floor.simulateOffline(true)
  await floor.load()
  return { floor, db, session }
}

const locals = async (s: Floor) => (await s.sync?.locals()) ?? []
const orderOf = async (s: Floor, id: string) =>
  openOrders(await locals(s)).find((p) => p.status.id === id)
const isConnected = (s: Floor) => s.snapshot().connection === 'connected'
const noPending = (s: Floor) => s.snapshot().pendingList === 0

const catalog = () => catalogWithKitchen()

/** Follows a promise under fake timers: `done` and what it said («joined» or the error text). */
function track(promise: Promise<unknown>) {
  const r = { done: false, text: '' }
  promise.then(
    () => {
      r.done = true
      r.text = 'joined'
    },
    (e: Error) => {
      r.done = true
      r.text = e.message
    },
  )
  return r
}

// ── Helpers of these tests ───────────────────────────────────────────────────────────────────

const hubHas = (h: Hub, order: string) => h.hub.order(order)
const eventsOf = async (f: Floor, type: string) =>
  (await locals(f)).filter((l) => l.event.type === type)
const settled =
  (...floors: Floor[]) =>
  () =>
    floors.every((f) => isConnected(f) && noPending(f))
const plan = (h: Hub, ...names: string[]) =>
  names.map(() => {
    const id = newId()
    h.tables.add(id)
    return id
  })
const marksOf = async (f: Floor) => tableMarks(await locals(f))

/** An order on a table with one dish, confirmed everywhere. */
async function takeTable(floor: Floor, tableId: string, name = 'Pizza') {
  const order = newId()
  await floor.record('OrderOpened', order, { channel: 'dine_in', table_id: tableId, guests: 2 })
  const dish = itemData({ name })
  await floor.record('ItemAdded', order, dish)
  return { order, dish: dish.item_id }
}
const markTable = (floor: Floor, type: 'TableMarkedDirty' | 'TableCleaned', table: string) =>
  floor.record(type, table, { table_id: table })

describe('joining while the register does not answer (default 10 s)', () => {
  it('the join waits 10 s, then says it is saved and not to repeat it; on return it applies once', async () => {
    const h = setupHub()
    const [five, seven] = plan(h, '5', '7')
    const ana = await device(h, 'Ana')
    await until(() => isConnected(ana.floor))
    const a = await takeTable(ana.floor, five as string)
    const b = await takeTable(ana.floor, seven as string, 'Pasta')
    await until(settled(ana.floor))
    ana.floor.simulateOffline(true)

    const result = track(joinChecks(ana.floor, catalog(), a.order, b.order))
    await advance(9_500)
    expect(result.done).toBe(false)
    await advance(1_500)
    expect(result.done).toBe(true)
    expect(result.text).toMatch(/Quedó guardada en este celular/)
    expect(result.text).toMatch(/no la repitas/)
    expect(result.text).not.toMatch(/NotConfirmed|Error:/)
    // The join is saved and shown as waiting; the other table is gone from the floor meanwhile.
    expect(await eventsOf(ana.floor, 'OrdersMerged')).toHaveLength(1)
    const shown = openOrders(await locals(ana.floor))
    expect(shown.map((p) => p.status.id)).toEqual([a.order])
    expect(shown[0]?.pendingConfirmation).toBe(true)
    expect(hubHas(h, b.order)?.status).toBe('open')

    ana.floor.simulateOffline(false)
    await until(settled(ana.floor), 30_000)
    expect(hubHas(h, b.order)?.status).toBe('canceled')
    expect(Object.keys(hubHas(h, a.order)?.items ?? {}).sort()).toEqual([a.dish, b.dish].sort())
    const merges = await eventsOf(ana.floor, 'OrdersMerged')
    expect(merges).toHaveLength(1)
    expect(merges[0]?.status).toBe('confirmed')
  })

  it('the same text when the hub is down as the phone reconnects, and the join still applies once it is back', async () => {
    const h = setupHub()
    const [five, seven] = plan(h, '5', '7')
    const ana = await device(h, 'Ana')
    await until(() => isConnected(ana.floor))
    const a = await takeTable(ana.floor, five as string)
    const b = await takeTable(ana.floor, seven as string, 'Pasta')
    await until(settled(ana.floor))
    // The hub takes the batch but its answers never reach the phone before the wait ends.
    h.down = true
    ana.floor.simulateOffline(true)
    ana.floor.simulateOffline(false)
    const result = track(joinChecks(ana.floor, catalog(), a.order, b.order))
    await advance(10_500)
    expect(result.text).toMatch(/no la repitas/)
    h.down = false
    await until(settled(ana.floor), 60_000)
    expect(await eventsOf(ana.floor, 'OrdersMerged')).toHaveLength(1)
    expect(hubHas(h, b.order)?.status).toBe('canceled')
  })

  it('tapping again after the message does not stack a second join: the screen has one table', async () => {
    const h = setupHub()
    const [five, seven] = plan(h, '5', '7')
    const ana = await device(h, 'Ana')
    await until(() => isConnected(ana.floor))
    const a = await takeTable(ana.floor, five as string)
    const b = await takeTable(ana.floor, seven as string, 'Pasta')
    await until(settled(ana.floor))
    ana.floor.simulateOffline(true)
    const first = track(joinChecks(ana.floor, catalog(), a.order, b.order))
    await advance(10_500)
    expect(first.done).toBe(true)
    // The second try finds the other check already gone from this phone: it is told so, not joined.
    const second = track(joinChecks(ana.floor, catalog(), a.order, b.order))
    await advance(10_500)
    expect(second.text).toMatch(/cambió|cerr/i)
    expect(await eventsOf(ana.floor, 'OrdersMerged')).toHaveLength(1)
  })
})

describe('the table lock with a phone that was offline', () => {
  async function scene() {
    const h = setupHub()
    h.lock = true
    const [five] = plan(h, '5')
    const ana = await device(h, 'Ana')
    const luis = await device(h, 'Luis')
    await until(() => isConnected(ana.floor) && isConnected(luis.floor))
    const mine = await takeTable(ana.floor, five as string)
    await until(settled(ana.floor, luis.floor))
    return { h, ana, luis, mine, five: five as string }
  }

  it('Luis knew the table was Ana’s and the register is reachable: refused, in words, and the dish does not stay', async () => {
    const { h, luis, mine } = await scene()
    const dish = itemData({ name: 'Cerveza' })
    const done = track(luis.floor.recordConfirmed('ItemAdded', mine.order, dish))
    await until(() => done.done)
    expect(done.text).toBe('Esa mesa es de otro mesero: pídele a caja que te la pase.')
    await until(settled(luis.floor))
    expect(hubHas(h, mine.order)?.items[dish.item_id]).toBeUndefined()
    const shown = await orderOf(luis.floor, mine.order)
    expect(shown?.status.items[dish.item_id]).toBeUndefined()
    const rejected = (await eventsOf(luis.floor, 'ItemAdded')).filter(
      (l) => l.status === 'rejected',
    )
    expect(rejected.map((l) => l.reason)).toEqual(['table_locked'])
  })

  it('Luis offline when Ana kept adding: his dish is accepted when he returns and the register is flagged', async () => {
    const { h, ana, luis, mine } = await scene()
    luis.floor.simulateOffline(true)
    const dish = itemData({ name: 'Cerveza' })
    await luis.floor.record('ItemAdded', mine.order, dish)
    // Ana adds while he is cut off, so his base is behind the order.
    await ana.floor.record('ItemAdded', mine.order, itemData({ name: 'Agua' }))
    await until(() => noPending(ana.floor))
    expect((await orderOf(luis.floor, mine.order))?.status.items[dish.item_id]).toBeDefined()
    luis.floor.simulateOffline(false)
    await until(settled(ana.floor, luis.floor), 30_000)
    expect(hubHas(h, mine.order)?.items[dish.item_id]).toBeDefined()
    expect(h.hub.conflicts().map((c) => c.type)).toContain('table_locked')
    const added = (await eventsOf(luis.floor, 'ItemAdded')).find(
      (l) =>
        l.event.id !== undefined &&
        l.event.data &&
        (l.event.data as { item_id: string }).item_id === dish.item_id,
    )
    expect(added?.status).toBe('confirmed')
  })

  it('turning the lock off while Luis is offline: his dish is a plain confirmed one, no flag', async () => {
    const { h, ana, luis, mine } = await scene()
    luis.floor.simulateOffline(true)
    const dish = itemData({ name: 'Cerveza' })
    await luis.floor.record('ItemAdded', mine.order, dish)
    await ana.floor.record('ItemAdded', mine.order, itemData({ name: 'Agua' }))
    h.lock = false
    luis.floor.simulateOffline(false)
    await until(settled(ana.floor, luis.floor), 30_000)
    expect(hubHas(h, mine.order)?.items[dish.item_id]).toBeDefined()
    expect(h.hub.conflicts().map((c) => c.type)).not.toContain('table_locked')
  })

  it('someone who may reassign tables works on the order without a flag', async () => {
    const { h, luis, mine } = await scene()
    h.exempt.add(luis.session.user.id)
    const dish = itemData({ name: 'Cerveza' })
    const done = track(luis.floor.recordConfirmed('ItemAdded', mine.order, dish))
    await until(() => done.done)
    expect(done.text).toBe('joined')
    expect(hubHas(h, mine.order)?.items[dish.item_id]).toBeDefined()
    expect(h.hub.conflicts()).toEqual([])
  })

  it('opening his own order on a free table is never locked', async () => {
    const { h, luis } = await scene()
    const [nine] = plan(h, '9')
    const done = track(
      luis.floor.recordConfirmed('OrderOpened', newId(), {
        channel: 'dine_in',
        table_id: nine as string,
        guests: 1,
      }),
    )
    await until(() => done.done)
    expect(done.text).toBe('joined')
  })

  it('a duplicate delivery of the refused dish (the phone retries) stays refused once', async () => {
    const { h, luis, mine } = await scene()
    const dish = itemData({ name: 'Cerveza' })
    const done = track(luis.floor.recordConfirmed('ItemAdded', mine.order, dish))
    await until(() => done.done)
    // The phone reconnects and replays everything it has: nothing new is accepted.
    luis.floor.simulateOffline(true)
    luis.floor.simulateOffline(false)
    await until(settled(luis.floor), 30_000)
    expect(hubHas(h, mine.order)?.items[dish.item_id]).toBeUndefined()
    expect(
      (await eventsOf(luis.floor, 'ItemAdded')).filter((l) => l.status === 'rejected'),
    ).toHaveLength(1)
  })
})

describe('dirty and reserved tables without a connection', () => {
  it('marked dirty offline: it shows at once on this phone, and the others see it after reconnecting', async () => {
    const h = setupHub()
    const [five] = plan(h, '5')
    const ana = await device(h, 'Ana')
    const luis = await device(h, 'Luis')
    await until(() => isConnected(ana.floor) && isConnected(luis.floor))
    ana.floor.simulateOffline(true)
    await markTable(ana.floor, 'TableMarkedDirty', five as string)
    expect((await marksOf(ana.floor)).get(five as string)).toEqual({ kind: 'dirty' })
    expect((await marksOf(luis.floor)).has(five as string)).toBe(false)
    expect(noPending(ana.floor)).toBe(false)

    ana.floor.simulateOffline(false)
    await until(settled(ana.floor, luis.floor), 30_000)
    expect((await marksOf(luis.floor)).get(five as string)).toEqual({ kind: 'dirty' })
    expect((await eventsOf(ana.floor, 'TableMarkedDirty'))[0]?.status).toBe('confirmed')
  })

  it('the same table cleaned by another phone in the meantime: the later one by the hub decides', async () => {
    const h = setupHub()
    const [five] = plan(h, '5')
    const ana = await device(h, 'Ana')
    const luis = await device(h, 'Luis')
    await until(() => isConnected(ana.floor) && isConnected(luis.floor))
    await markTable(ana.floor, 'TableMarkedDirty', five as string)
    await until(settled(ana.floor, luis.floor))
    ana.floor.simulateOffline(true)
    luis.floor.simulateOffline(true)
    // Both offline: Ana marks it dirty again, Luis cleans it. Luis reaches the hub first.
    await markTable(ana.floor, 'TableMarkedDirty', five as string)
    await markTable(luis.floor, 'TableCleaned', five as string)
    luis.floor.simulateOffline(false)
    await until(settled(luis.floor), 30_000)
    ana.floor.simulateOffline(false)
    await until(settled(ana.floor, luis.floor), 30_000)
    // Whatever arrived last wins, and both phones end with the same answer.
    const a = await marksOf(ana.floor)
    const l = await marksOf(luis.floor)
    expect([...a]).toEqual([...l])
    expect(a.get(five as string)).toEqual({ kind: 'dirty' })
  })

  it('a table the hub does not know: refused when it returns, and the mark goes away from the phone', async () => {
    const h = setupHub()
    const ana = await device(h, 'Ana')
    await until(() => isConnected(ana.floor))
    const ghost = newId()
    ana.floor.simulateOffline(true)
    await markTable(ana.floor, 'TableMarkedDirty', ghost)
    expect((await marksOf(ana.floor)).get(ghost)).toEqual({ kind: 'dirty' })
    ana.floor.simulateOffline(false)
    await until(settled(ana.floor), 30_000)
    const rejected = await eventsOf(ana.floor, 'TableMarkedDirty')
    expect(rejected[0]?.status).toBe('rejected')
    expect(rejected[0]?.reason).toBe('unknown_table')
    expect((await marksOf(ana.floor)).has(ghost)).toBe(false)
  })

  it('a table archived while the phone was offline: the mark is still accepted (the plan shows it apart)', async () => {
    const h = setupHub()
    const [five] = plan(h, '5')
    const ana = await device(h, 'Ana')
    await until(() => isConnected(ana.floor))
    ana.floor.simulateOffline(true)
    await ana.floor.record('TableReserved', five as string, {
      table_id: five as string,
      note: 'Ana, 8 p. m.',
    })
    h.archived.add(five as string)
    ana.floor.simulateOffline(false)
    await until(settled(ana.floor), 30_000)
    expect((await eventsOf(ana.floor, 'TableReserved'))[0]?.status).toBe('confirmed')
  })

  it('the hub going down right after receiving the mark: it is not applied twice', async () => {
    const h = setupHub()
    const [five] = plan(h, '5')
    const ana = await device(h, 'Ana')
    await until(() => isConnected(ana.floor))
    h.cutAfter = (m) => m.type === 'push'
    await markTable(ana.floor, 'TableMarkedDirty', five as string)
    await advance(2_000)
    h.cutAfter = null
    await until(settled(ana.floor), 60_000)
    const sequences = h.received.filter((m) => m.type === 'push')
    expect(sequences.length).toBeGreaterThanOrEqual(1)
    const dirty = (await eventsOf(ana.floor, 'TableMarkedDirty')).filter(
      (l) => l.status === 'confirmed',
    )
    expect(dirty).toHaveLength(1)
    expect((await marksOf(ana.floor)).get(five as string)).toEqual({ kind: 'dirty' })
  })
})
