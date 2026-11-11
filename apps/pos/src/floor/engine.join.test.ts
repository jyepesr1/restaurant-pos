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
import { joinChecks, mergeData } from './order'
import { openOrders } from './projection'
import { DeviceDatabase } from './store'
import { itemData, testCatalog } from './testing'

// Joining two checks (`OrdersMerged`, owner 10-nov-2026) through the engine on IndexedDB and the
// real reducer, with an in-memory hub that checks the signature: what the phone shows while the
// hub has not answered, a phone with no connection, the hub going down in the middle, a source
// that changed meanwhile, and two phones joining the same check. Simulated clocks, no real waits.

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
  })
  const hubFloor = new FloorSync(hub, (token) => {
    const e = tokens.get(token)
    return e ? { deviceId: e.deviceId, type: e.type, revokedAt: e.revokedAt } : null
  })
  const channels = new Set<{ cut: () => void }>()
  const h = {
    hub,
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

async function device(h: Hub, name: string, o: { noConnection?: boolean; catalog?: Catalog } = {}) {
  const db = new DeviceDatabase(`cambios-${newId()}`)
  databases.push(db)
  const e = { deviceId: newId(), token: newId(), name, type: 'waiter' as const, revokedAt: null }
  h.tokens.set(e.token, e)
  const sessionId = newId()
  const session: Session = {
    sessionId,
    secret: secretOf(sessionId),
    user: { id: newId(), name, role: 'Mesero' },
    permissions: ['take_order'],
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

/** A table's order with a dish in the kitchen, as the waiter leaves it (confirmed everywhere). */
async function table(floor: Floor, name: string, note: string | null = null) {
  const order = newId()
  const tableId = newId()
  await floor.record('OrderOpened', order, { channel: 'dine_in', table_id: tableId, guests: 2 })
  const dish = itemData({ name })
  await floor.record('ItemAdded', order, dish)
  if (note) await floor.record('OrderNoteChanged', order, { notes: note })
  await floor.record('ItemsSent', order, {
    tickets: [{ ticket_id: newId(), station_id: KITCHEN, item_ids: [dish.item_id] }],
  })
  if (note) await floor.record('ChangesSent', order, { item_ids: [], order_note: true })
  return { order, dish: dish.item_id, tableId }
}

/** What «Juntar con otra mesa» does, as `OrderEntry` calls it. */
const joinOnto = (floor: Floor, target: string, source: string, minWait = 10_000) =>
  joinChecks(floor, catalog(), target, source, minWait)

const settled =
  (...floors: Floor[]) =>
  () =>
    floors.every((f) => isConnected(f) && noPending(f))

describe('joining through the engine', () => {
  it('confirmed by the hub: the target has both dishes and notes, the source is gone from the floor', async () => {
    const h = setupHub()
    const ana = await device(h, 'Ana')
    await until(() => isConnected(ana.floor))
    const a = await table(ana.floor, 'Pizza', 'cumpleaños')
    const b = await table(ana.floor, 'Pasta', 'alérgico al maní')
    await until(settled(ana.floor))
    const waiting = track(joinOnto(ana.floor, a.order, b.order))
    await until(() => waiting.done)
    expect(waiting.text).toBe('joined')
    await until(settled(ana.floor))
    const shown = openOrders(await locals(ana.floor)).map((p) => p.status.id)
    expect(shown).toEqual([a.order])
    const atHub = h.hub.order(a.order)
    expect(Object.keys(atHub?.items ?? {}).sort()).toEqual([a.dish, b.dish].sort())
    expect(atHub?.notes).toContain('cumpleaños')
    expect(atHub?.notes).toContain('alérgico al maní')
    expect(h.hub.order(b.order)?.status).toBe('canceled')
    expect(h.hub.hasOpenOrder(b.tableId)).toBe(false)
  })

  it('the hub refuses it (the other table has changes waiting): the error is in words and nothing joins', async () => {
    const h = setupHub()
    const ana = await device(h, 'Ana')
    await until(() => isConnected(ana.floor))
    const a = await table(ana.floor, 'Pizza')
    const b = await table(ana.floor, 'Pasta')
    await until(settled(ana.floor))
    // The two copies were taken, then a note on a sent dish makes changes wait on the source.
    const t = (await orderOf(ana.floor, a.order))?.status
    const s = (await orderOf(ana.floor, b.order))?.status
    if (!t || !s) throw new Error('missing')
    const data = mergeData(t, s, 'Mesa 5')
    await ana.floor.record('ItemModifiedAfterSend', b.order, {
      item_id: b.dish,
      ticket_id: newId(),
      notes: 'sin sal',
    })
    await until(settled(ana.floor))
    const result = track(
      ana.floor.recordConfirmed('OrdersMerged', a.order, data, { related: [b.order] }),
    )

    await until(() => result.done)
    expect(result.text).toMatch(/cambio sin enviar|cambió mientras tanto/)
    expect(h.hub.order(b.order)?.status).toBe('open')
    expect(
      openOrders(await locals(ana.floor))
        .map((p) => p.status.id)
        .sort(),
    ).toEqual([a.order, b.order].sort())
  })
})

describe('the other table has changes waiting for «Enviar» (owner, 10-nov-2026)', () => {
  it('they go to the kitchen first and then the checks join', async () => {
    const h = setupHub()
    const ana = await device(h, 'Ana')
    await until(() => isConnected(ana.floor))
    const a = await table(ana.floor, 'Pizza')
    const b = await table(ana.floor, 'Pasta')
    await ana.floor.record('ItemModifiedAfterSend', b.order, {
      item_id: b.dish,
      ticket_id: newId(),
      notes: 'sin sal',
    })
    await ana.floor.record('OrderNoteChanged', b.order, { notes: 'alérgico al maní' })
    await until(settled(ana.floor))
    expect(h.hub.order(b.order)?.unsentChanges).toEqual([b.dish])

    const waiting = track(joinOnto(ana.floor, a.order, b.order))
    await until(() => waiting.done)
    expect(waiting.text).toBe('joined')
    // The kitchen got the change and the note before the join: nothing is left waiting.
    const joined = h.hub.order(a.order)
    expect(joined?.items[b.dish]?.notes).toBe('sin sal')
    expect(joined?.notes).toContain('alérgico al maní')
    expect(joined?.unsentChanges).toEqual([])
    expect(joined?.unsentNote).toBe(false)
    expect(h.hub.order(b.order)?.status).toBe('canceled')
  })
})

describe('with no connection or with the hub down', () => {
  it('the phone times out saying it stayed pending; on return the hub applies it once', async () => {
    const h = setupHub()
    const ana = await device(h, 'Ana')
    await until(() => isConnected(ana.floor))
    const a = await table(ana.floor, 'Pizza')
    const b = await table(ana.floor, 'Pasta')
    await until(settled(ana.floor))
    h.down = true
    ana.floor.simulateOffline(true)
    const attempt = track(joinOnto(ana.floor, a.order, b.order, 1_000))
    await until(() => attempt.done)
    expect(attempt.text).toMatch(/no confirmó a tiempo/)
    // Saved on the phone before anything: the phone shows the joined check, unconfirmed.
    const shown = openOrders(await locals(ana.floor))
    expect(shown.map((p) => p.status.id)).toEqual([a.order])
    expect(shown[0]?.pendingConfirmation).toBe(true)
    expect(h.hub.order(b.order)?.status).toBe('open')

    h.down = false
    ana.floor.simulateOffline(false)
    await until(settled(ana.floor), 30_000)
    expect(h.hub.order(b.order)?.status).toBe('canceled')
    const merges = (await locals(ana.floor)).filter((l) => l.event.type === 'OrdersMerged')
    expect(merges).toHaveLength(1)
    expect(merges[0]?.status).toBe('confirmed')
    expect(Object.keys(h.hub.order(a.order)?.items ?? {})).toHaveLength(2)
  })

  it('the source got a new dish on another phone meanwhile: the hub rejects the late join and the phone shows both tables again', async () => {
    const h = setupHub()
    const ana = await device(h, 'Ana')
    const luis = await device(h, 'Luis')
    await until(() => isConnected(ana.floor) && isConnected(luis.floor))
    const a = await table(ana.floor, 'Pizza')
    const b = await table(ana.floor, 'Pasta')
    await until(
      async () =>
        settled(ana.floor, luis.floor)() && (await orderOf(luis.floor, b.order)) !== undefined,
    )
    ana.floor.simulateOffline(true)
    const attempt = track(joinOnto(ana.floor, a.order, b.order, 500))
    await until(() => attempt.done)
    // Luis adds to table B while Ana's join waits on her phone.
    await luis.floor.record('ItemAdded', b.order, itemData({ name: 'Postre' }))
    await until(settled(luis.floor))
    ana.floor.simulateOffline(false)
    await until(settled(ana.floor, luis.floor), 30_000)
    expect(h.hub.order(b.order)?.status).toBe('open')
    expect(Object.keys(h.hub.order(b.order)?.items ?? {})).toHaveLength(2)
    expect(Object.keys(h.hub.order(a.order)?.items ?? {})).toHaveLength(1)
    const rejected = (await locals(ana.floor)).filter(
      (l) => l.event.type === 'OrdersMerged' && l.status === 'rejected',
    )
    expect(rejected).toHaveLength(1)
    // Both tables are back on Ana's floor, with Luis's dish.
    const ids = openOrders(await locals(ana.floor)).map((p) => p.status.id)
    expect(ids.sort()).toEqual([a.order, b.order].sort())
  })

  it('the hub goes down right after receiving the join: on return it is not applied twice', async () => {
    const h = setupHub()
    const ana = await device(h, 'Ana')
    await until(() => isConnected(ana.floor))
    const a = await table(ana.floor, 'Pizza')
    const b = await table(ana.floor, 'Pasta')
    await until(settled(ana.floor))
    h.cutAfter = (m) => {
      if (m.type !== 'push') return false
      h.down = true
      return true
    }
    const attempt = track(joinOnto(ana.floor, a.order, b.order, 500))
    await until(() => attempt.done)
    expect(h.hub.order(b.order)?.status).toBe('canceled')
    h.down = false
    h.cutAfter = null
    await until(settled(ana.floor), 30_000)
    const merges = (await locals(ana.floor)).filter((l) => l.event.type === 'OrdersMerged')
    expect(merges).toHaveLength(1)
    expect(merges[0]?.status).toBe('confirmed')
    expect(Object.keys(h.hub.order(a.order)?.items ?? {})).toHaveLength(2)
  })
})

describe('two phones joining the same check', () => {
  it('the hub takes the first; the second is told the check is already closed, and both end the same', async () => {
    const h = setupHub()
    const ana = await device(h, 'Ana')
    const luis = await device(h, 'Luis')
    await until(() => isConnected(ana.floor) && isConnected(luis.floor))
    const a = await table(ana.floor, 'Pizza')
    const b = await table(ana.floor, 'Pasta')
    const c = await table(ana.floor, 'Vino')
    await until(
      async () =>
        settled(ana.floor, luis.floor)() &&
        (await orderOf(luis.floor, c.order)) !== undefined &&
        (await orderOf(luis.floor, a.order)) !== undefined,
    )
    luis.floor.simulateOffline(true)
    const first = track(joinOnto(ana.floor, a.order, b.order))
    await until(() => first.done)
    expect(first.text).toBe('joined')
    // Luis did not know yet: his join of the same table into another one.
    const second = track(joinOnto(luis.floor, c.order, b.order, 500))
    await until(() => second.done)
    expect(second.text).toMatch(/no confirmó a tiempo/)
    luis.floor.simulateOffline(false)
    await until(settled(ana.floor, luis.floor), 30_000)
    expect(h.hub.order(b.order)).toMatchObject({ status: 'canceled', mergedInto: a.order })
    expect(Object.keys(h.hub.order(c.order)?.items ?? {})).toHaveLength(1)
    for (const f of [ana.floor, luis.floor]) {
      expect(
        openOrders(await locals(f))
          .map((p) => p.status.id)
          .sort(),
      ).toEqual([a.order, c.order].sort())
    }
  })
})
