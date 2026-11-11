import 'fake-indexeddb/auto'
import { type NewEvent, newId, pendingChanges, signEvent } from '@pos/core'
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
import { ticketsByStation, unitsToSend } from './order'
import { openOrders, tableStatus, unsentChangeCount } from './projection'
import { DeviceDatabase } from './store'
import { itemData, testCatalog } from './testing'

// The engine and the projection with changes waiting for «Enviar» (`ChangesSent`, owner 10-nov-2026):
// what the waiter sees while the changes wait, the two events the «Enviar» button records (new
// items first, then the changes), a phone offline, two phones tapping at once, and the hub going
// down in the middle. The engine on IndexedDB and the real reducer, with an in-memory hub that
// checks the signature; simulated clocks, no real waits.

const T0 = new Date('2026-10-24T15:00:00.000Z')
const HOUR = 3_600_000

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

/** An order with the given dishes already added and sent to the kitchen (as the waiter does). */
async function inKitchen(floor: Floor, dishes: { quantity?: number }[] = [{}, {}]) {
  const order = newId()
  await floor.record('OrderOpened', order, { channel: 'dine_in', table_id: newId(), guests: 2 })
  const ids: string[] = []
  for (const d of dishes) {
    const it = itemData({ quantity: d.quantity ?? 1 })
    await floor.record('ItemAdded', order, it)
    ids.push(it.item_id)
  }
  await floor.record('ItemsSent', order, {
    tickets: [{ ticket_id: newId(), station_id: KITCHEN, item_ids: ids }],
  })
  return { order, ids }
}

const modify = (floor: Floor, order: string, id: string, notes: string | null) =>
  floor.record('ItemModifiedAfterSend', order, { item_id: id, ticket_id: newId(), notes })

/** What the «Enviar» button records (`OrderEntry.send`): new items first, then the changes. */
async function tapSend(floor: Floor, catalog: Catalog, order: string) {
  const status = (await orderOf(floor, order))?.status
  if (!status) throw new Error('no order')
  if (unitsToSend(status) > 0) {
    const data = ticketsByStation(catalog, status)
    if (data) await floor.record('ItemsSent', order, data)
  }
  const saved = (await orderOf(floor, order))?.status
  if (saved && unsentChangeCount(saved) > 0) {
    const pending = pendingChanges(saved)
    await floor.record('ChangesSent', order, {
      item_ids: pending.itemIds,
      order_note: pending.note,
    })
  }
}

describe('what the waiter sees while changes wait', () => {
  it('a note on a sent dish is saved at once, signed, and waits: the table is «taking» and counts 1', async () => {
    const { floor, session } = await device(setupHub(), 'Ana', { noConnection: true })
    const { order, ids } = await inKitchen(floor)
    expect(tableStatus(openOrders(await locals(floor)))).toBe('in_kitchen')
    const e = await modify(floor, order, ids[0] as string, 'sin sal')
    const { signature, ...unsigned } = e
    expect(signature).toBe(signEvent(unsigned as NewEvent, session.secret))
    const v = await orderOf(floor, order)
    expect(v?.status.items[ids[0] as string]?.notes).toBe('sin sal')
    expect(unsentChangeCount(v?.status as never)).toBe(1)
    expect(tableStatus(openOrders(await locals(floor)))).toBe('taking')
  })

  it('the changes survive closing and reopening the app (they come from IndexedDB)', async () => {
    const h = setupHub()
    const { floor, db } = await device(h, 'Ana', { noConnection: true })
    const { order, ids } = await inKitchen(floor)
    await modify(floor, order, ids[0] as string, 'sin sal')
    await floor.record('OrderNoteChanged', order, { notes: 'alérgico' })
    const again = new Floor({ db, open: (m) => h.open(m) })
    floors.push(again)
    again.simulateOffline(true)
    await again.load()
    const v = await orderOf(again, order)
    expect(unsentChangeCount(v?.status as never)).toBe(2)
    expect(v?.pendingConfirmation).toBe(true)
  })

  it('«Enviar» records ChangesSent: the count drops to 0 and the table goes back to «in_kitchen»', async () => {
    const catalog = catalogWithKitchen()
    const { floor } = await device(setupHub(), 'Ana', { noConnection: true, catalog })
    const { order, ids } = await inKitchen(floor)
    await modify(floor, order, ids[0] as string, 'sin sal')
    await modify(floor, order, ids[1] as string, 'bien caliente')
    await floor.record('OrderNoteChanged', order, { notes: 'cumpleaños' })
    expect(unsentChangeCount((await orderOf(floor, order))?.status as never)).toBe(3)
    await tapSend(floor, catalog, order)
    const v = await orderOf(floor, order)
    expect(unsentChangeCount(v?.status as never)).toBe(0)
    expect(tableStatus(openOrders(await locals(floor)))).toBe('in_kitchen')
    // Three events were left pending: the two changes, the note, and the send.
    const sent = (await locals(floor)).filter((l) => l.event.type === 'ChangesSent')
    expect(sent).toHaveLength(1)
    expect(sent[0]?.event.data).toEqual({ item_ids: ids, order_note: true })
  })

  it('«Enviar» with new items and changes records both, items first, in that order', async () => {
    const catalog = catalogWithKitchen()
    const { floor } = await device(setupHub(), 'Ana', { noConnection: true, catalog })
    const { order, ids } = await inKitchen(floor)
    await modify(floor, order, ids[0] as string, 'sin sal')
    const fresh = itemData({ name: 'Mojito' })
    await floor.record('ItemAdded', order, fresh)
    await tapSend(floor, catalog, order)
    const types = (await locals(floor)).map((l) => l.event.type)
    expect(types.slice(-2)).toEqual(['ItemsSent', 'ChangesSent'])
    const status = (await orderOf(floor, order))?.status
    expect(status?.items[fresh.item_id]?.status).toBe('sent')
    expect(unsentChangeCount(status as never)).toBe(0)
    expect(unitsToSend(status as never)).toBe(0)
  })

  it('a dish voided after the change leaves the count: «Enviar» has nothing left for it', async () => {
    const { floor } = await device(setupHub(), 'Ana', { noConnection: true })
    const { order, ids } = await inKitchen(floor)
    await modify(floor, order, ids[1] as string, 'x')
    await floor.record(
      'ItemVoided',
      order,
      { item_id: ids[1] as string, quantity: 1, already_prepared: false, ticket_id: null },
      { reason: 'Se arrepintió' },
    )
    const v = await orderOf(floor, order)
    expect(unsentChangeCount(v?.status as never)).toBe(0)
    expect(pendingChanges(v?.status as never)).toEqual({ itemIds: [], note: false })
  })

  it('the engine refuses a ChangesSent with nothing in it or with repeated dishes: nothing is saved', async () => {
    const { floor } = await device(setupHub(), 'Ana', { noConnection: true })
    const { order, ids } = await inKitchen(floor)
    const pending = floor.snapshot().pendingList
    await expect(
      floor.record('ChangesSent', order, { item_ids: [], order_note: false }),
    ).rejects.toThrow('Evento inválido')
    await expect(
      floor.record('ChangesSent', order, {
        item_ids: [ids[0] as string, ids[0] as string],
        order_note: false,
      }),
    ).rejects.toThrow('Evento inválido')
    await expect(
      floor.record('ChangesSent', order, { item_ids: ['no-es-un-id'], order_note: false }),
    ).rejects.toThrow('Evento inválido')
    expect(floor.snapshot().pendingList).toBe(pending)
  })
})

describe('the phone is offline when it taps «Enviar»', () => {
  it('everything waits on the phone and goes up in order when the connection returns', async () => {
    const h = setupHub()
    const catalog = catalogWithKitchen()
    const { floor } = await device(h, 'Ana', { noConnection: true, catalog })
    const { order, ids } = await inKitchen(floor)
    await modify(floor, order, ids[0] as string, 'sin sal')
    await floor.record('OrderNoteChanged', order, { notes: 'alérgico' })
    await tapSend(floor, catalog, order)
    expect(h.hub.order(order)).toBeNull()
    floor.simulateOffline(false)
    await until(() => isConnected(floor) && noPending(floor))
    const atHub = h.hub.order(order)
    expect(atHub?.unsentChanges).toEqual([])
    expect(atHub?.unsentNote).toBe(false)
    expect(atHub?.notes).toBe('alérgico')
    const all = await locals(floor)
    expect(all.every((l) => l.status === 'confirmed')).toBe(true)
    const types = all.map((l) => l.event.type)
    expect(types.at(-1)).toBe('ChangesSent')
    expect(types.indexOf('ItemModifiedAfterSend')).toBeLessThan(types.indexOf('ChangesSent'))
  })

  it('the connection is cut right after the hub got the «Enviar»: on return it is not applied twice', async () => {
    const h = setupHub()
    const catalog = catalogWithKitchen()
    const { floor } = await device(h, 'Ana', { noConnection: true, catalog })
    const { order, ids } = await inKitchen(floor)
    await modify(floor, order, ids[0] as string, 'sin sal')
    await tapSend(floor, catalog, order)
    h.cutAfter = (m) => {
      if (m.type !== 'push') return false
      h.down = true
      return true
    }
    floor.simulateOffline(false)
    await until(() => h.received.some((m) => m.type === 'push'))
    await settle(10)
    // The hub has it, the phone did not hear back: it still shows the send as pending.
    expect(h.hub.order(order)?.unsentChanges).toEqual([])
    expect(floor.snapshot().pendingList).toBeGreaterThan(0)
    h.down = false
    h.cutAfter = null
    await until(() => noPending(floor), 30_000)
    const sent = (await locals(floor)).filter((l) => l.event.type === 'ChangesSent')
    expect(sent).toHaveLength(1)
    expect(sent[0]?.status).toBe('confirmed')
    expect(unsentChangeCount((await orderOf(floor, order))?.status as never)).toBe(0)
  })

  it('the hub is down when «Enviar» is tapped: the phone keeps counting 0 and uploads when it returns', async () => {
    const h = setupHub()
    h.down = true
    const catalog = catalogWithKitchen()
    const { floor } = await device(h, 'Ana', { catalog })
    const { order, ids } = await inKitchen(floor)
    await modify(floor, order, ids[0] as string, 'sin sal')
    await tapSend(floor, catalog, order)
    expect(unsentChangeCount((await orderOf(floor, order))?.status as never)).toBe(0)
    expect(floor.snapshot().pendingList).toBe(6)
    h.down = false
    await until(() => isConnected(floor) && noPending(floor), 10_000)
    expect(h.hub.order(order)?.unsentChanges).toEqual([])
  })
})

describe('two phones tapping «Enviar» for the same changes', () => {
  it('the hub takes the first; the second is rejected and both phones end up showing nothing waiting', async () => {
    const h = setupHub()
    const catalog = catalogWithKitchen()
    const ana = await device(h, 'Ana', { catalog })
    const luis = await device(h, 'Luis', { catalog })
    await until(() => isConnected(ana.floor) && isConnected(luis.floor))
    const { order, ids } = await inKitchen(ana.floor)
    await modify(ana.floor, order, ids[0] as string, 'sin sal')
    await until(
      async () =>
        noPending(ana.floor) &&
        unsentChangeCount((await orderOf(luis.floor, order))?.status as never) === 1,
    )
    // Both see the same waiting change.
    expect(unsentChangeCount((await orderOf(luis.floor, order))?.status as never)).toBe(1)

    ana.floor.simulateOffline(true)
    luis.floor.simulateOffline(true)
    await tapSend(ana.floor, catalog, order)
    await tapSend(luis.floor, catalog, order)
    // Luis reaches the hub first.
    luis.floor.simulateOffline(false)
    await until(() => noPending(luis.floor))
    ana.floor.simulateOffline(false)
    await until(() => noPending(ana.floor) && isConnected(ana.floor))

    const fromAna = (await locals(ana.floor)).filter((l) => l.event.type === 'ChangesSent')
    expect(fromAna.map((l) => l.status).sort()).toEqual(['confirmed', 'rejected'])
    const rejected = fromAna.find((l) => l.status === 'rejected')
    expect(rejected?.reason).toContain('nothing_to_send')
    expect(h.hub.order(order)?.unsentChanges).toEqual([])
    for (const f of [ana.floor, luis.floor]) {
      const v = await orderOf(f, order)
      expect(unsentChangeCount(v?.status as never)).toBe(0)
      expect(tableStatus(openOrders(await locals(f)))).toBe('in_kitchen')
    }
    // The hub kept exactly one ChangesSent.
    const atHub = h.hub.order(order)
    expect(atHub?.unsentChanges).toEqual([])
  })

  it('one phone changes the note while the other sends: what was sent goes, what was written after waits', async () => {
    const h = setupHub()
    const catalog = catalogWithKitchen()
    const ana = await device(h, 'Ana', { catalog })
    const luis = await device(h, 'Luis', { catalog })
    await until(() => isConnected(ana.floor) && isConnected(luis.floor))
    const { order, ids } = await inKitchen(ana.floor)
    await modify(ana.floor, order, ids[0] as string, 'sin sal')
    await until(
      async () =>
        noPending(ana.floor) &&
        unsentChangeCount((await orderOf(luis.floor, order))?.status as never) === 1,
    )
    ana.floor.simulateOffline(true)
    luis.floor.simulateOffline(true)
    await tapSend(ana.floor, catalog, order)
    await luis.floor.record('OrderNoteChanged', order, { notes: 'nueva' })
    ana.floor.simulateOffline(false)
    await until(() => noPending(ana.floor))
    luis.floor.simulateOffline(false)
    await until(() => noPending(luis.floor))
    const atHub = h.hub.order(order)
    expect(atHub?.unsentChanges).toEqual([])
    expect(atHub?.unsentNote).toBe(true)
    await until(async () => (await orderOf(ana.floor, order))?.status.unsentNote === true)
    expect(unsentChangeCount((await orderOf(ana.floor, order))?.status as never)).toBe(1)
  })
})

describe('the device clock is off', () => {
  it.each([
    ['3 hours behind the hub', 3 * HOUR],
    ['3 hours ahead of the hub', -3 * HOUR],
  ])(
    'with the phone %s, the change and the «Enviar» are accepted in the order they were recorded',
    async (_n, offset) => {
      const h = setupHub({ hubOffsetMs: offset })
      const catalog = catalogWithKitchen()
      const { floor } = await device(h, 'Ana', { noConnection: true, catalog })
      const { order, ids } = await inKitchen(floor)
      await modify(floor, order, ids[0] as string, 'sin sal')
      await tapSend(floor, catalog, order)
      floor.simulateOffline(false)
      await until(() => isConnected(floor) && noPending(floor))
      const atHub = h.hub.order(order)
      expect(atHub?.unsentChanges).toEqual([])
      expect(atHub?.items[ids[0] as string]?.notes).toBe('sin sal')
      const all = await locals(floor)
      expect(all.every((l) => l.status === 'confirmed')).toBe(true)
      expect(all.map((l) => l.event.sequence)).toEqual(all.map((_, i) => i + 1))
    },
  )
})
