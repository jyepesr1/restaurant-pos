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
import { openOrders } from './projection'
import { DeviceDatabase } from './store'
import { itemData, testCatalog } from './testing'

// «Enviar y juntar» (`joinChecks`, owner 10-nov-2026) through the engine on IndexedDB and the real
// reducer, with an in-memory hub: the edges of its two steps (`ChangesSent`, then `OrdersMerged`).
// The other table gets charged in between, the connection drops between the steps or before the
// first, another phone sent those changes first, only the note waiting, a dish never sent. The
// moment between the two steps is controlled with a hook around `recordConfirmed`. Simulated
// clocks, no real waits.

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

const settled =
  (...floors: Floor[]) =>
  () =>
    floors.every((f) => isConnected(f) && noPending(f))

const SENT = 'ChangesSent'

/** Runs something right before or right after a step of the join, on the same phone's engine. */
function hooked(
  floor: Floor,
  hooks: {
    before?: Record<string, () => Promise<void>>
    after?: Record<string, () => Promise<void>>
  },
) {
  return {
    get sync() {
      return floor.sync
    },
    recordConfirmed: async (...args: Parameters<Floor['recordConfirmed']>) => {
      await hooks.before?.[args[0]]?.()
      const event = await floor.recordConfirmed(...args)
      await hooks.after?.[args[0]]?.()
      return event
    },
  } as Pick<Floor, 'recordConfirmed' | 'sync'>
}

const hubHas = (h: Hub, order: string) => h.hub.order(order)
const idsShown = async (f: Floor) =>
  openOrders(await locals(f))
    .map((p) => p.status.id)
    .sort()
const eventsOf = async (f: Floor, type: string) =>
  (await locals(f)).filter((l) => l.event.type === type)

/** Table with a sent dish and then a note on it, waiting for «Enviar». */
async function tableWithChange(floor: Floor, name: string) {
  const t = await table(floor, name)
  await floor.record('ItemModifiedAfterSend', t.order, {
    item_id: t.dish,
    ticket_id: newId(),
    notes: 'sin sal',
  })
  return t
}

/** What another phone does on a table: waits until it has it, then charges part in cash. */
async function chargeSome(h: Hub, caja: Awaited<ReturnType<typeof device>>, order: string) {
  await until(async () => (await orderOf(caja.floor, order)) !== undefined)
  const shift = await caja.floor.openShift(0)
  await until(() => noPending(caja.floor))
  await caja.floor.recordConfirmed('PaymentRecorded', order, {
    payment_id: newId(),
    check_id: null,
    register_shift_id: shift,
    method: 'cash',
    amount: 1_000,
    tip: 0,
    tendered: 1_000,
    change: 0,
    rounding_adjustment: 0,
    rounding: null,
    cardTerminal: null,
    charge_reference: null,
  })
  expect(Object.keys(h.hub.order(order)?.payments ?? {})).toHaveLength(1)
}

describe('«Enviar y juntar»: the other table gets charged between the two steps', () => {
  it('the phone already knows the payment: the join stops with the block text, the change is out and both tables stay open', async () => {
    const h = setupHub()
    const ana = await device(h, 'Ana')
    const caja = await device(h, 'Caja', { type: 'register' })
    await until(() => isConnected(ana.floor) && isConnected(caja.floor))
    const a = await table(ana.floor, 'Pizza')
    const b = await tableWithChange(ana.floor, 'Pasta')
    await until(settled(ana.floor, caja.floor))
    expect(hubHas(h, b.order)?.unsentChanges).toEqual([b.dish])

    const floor = hooked(ana.floor, {
      after: {
        [SENT]: async () => {
          await chargeSome(h, caja, b.order)
          // Ana's phone gets the payment before the second read.
          await until(
            async () =>
              Object.keys((await orderOf(ana.floor, b.order))?.status.payments ?? {}).length > 0,
          )
        },
      },
    })
    const result = track(joinChecks(floor, catalog(), a.order, b.order))
    await until(() => result.done)
    expect(result.text).toMatch(/pagos/)
    expect(result.text).not.toMatch(/has_payments|unsent_changes/)
    await until(settled(ana.floor, caja.floor), 30_000)

    // «Enviar» was confirmed (the CAMBIO went out); the join was never sent.
    const sent = await eventsOf(ana.floor, 'ChangesSent')
    expect(sent.some((l) => l.status === 'confirmed')).toBe(true)
    expect(hubHas(h, b.order)?.unsentChanges).toEqual([])
    expect(hubHas(h, b.order)?.status).toBe('open')
    expect(hubHas(h, a.order)?.status).toBe('open')
    expect(Object.keys(hubHas(h, a.order)?.items ?? {})).toEqual([a.dish])
    expect(await idsShown(ana.floor)).toEqual([a.order, b.order].sort())
    expect(await eventsOf(ana.floor, 'OrdersMerged')).toHaveLength(0)
  })

  it('the payment reaches the hub while the phone is cut: the late join is rejected, the error is in words and both tables show again', async () => {
    const h = setupHub()
    const ana = await device(h, 'Ana')
    const caja = await device(h, 'Caja', { type: 'register' })
    await until(() => isConnected(ana.floor) && isConnected(caja.floor))
    const a = await table(ana.floor, 'Pizza')
    const b = await tableWithChange(ana.floor, 'Pasta')
    await until(settled(ana.floor, caja.floor))

    const floor = hooked(ana.floor, {
      after: {
        [SENT]: async () => {
          ana.floor.simulateOffline(true)
          await chargeSome(h, caja, b.order)
        },
      },
    })
    const result = track(joinChecks(floor, catalog(), a.order, b.order, 800))
    await until(() => result.done)
    expect(result.text).toMatch(/no confirmó a tiempo/)
    ana.floor.simulateOffline(false)
    await until(settled(ana.floor, caja.floor), 30_000)

    expect(hubHas(h, b.order)?.status).toBe('open')
    expect(hubHas(h, a.order)?.status).toBe('open')
    expect(hubHas(h, b.order)?.unsentChanges).toEqual([])
    const merges = await eventsOf(ana.floor, 'OrdersMerged')
    expect(merges).toHaveLength(1)
    expect(merges[0]?.status).toBe('rejected')
    expect(await idsShown(ana.floor)).toEqual([a.order, b.order].sort())
    expect(Object.keys(hubHas(h, a.order)?.items ?? {})).toEqual([a.dish])
  })
})

describe('«Enviar y juntar»: the connection drops', () => {
  it('between the two steps: the change is out, the join waits on the phone, and on return it applies once', async () => {
    const h = setupHub()
    const ana = await device(h, 'Ana')
    await until(() => isConnected(ana.floor))
    const a = await table(ana.floor, 'Pizza')
    const b = await tableWithChange(ana.floor, 'Pasta')
    await until(settled(ana.floor))

    const floor = hooked(ana.floor, {
      after: {
        [SENT]: async () => {
          ana.floor.simulateOffline(true)
        },
      },
    })
    const result = track(joinChecks(floor, catalog(), a.order, b.order, 800))
    await until(() => result.done)
    expect(result.text).toMatch(/no confirmó a tiempo/)
    // The hub got the change; the join stayed on the phone, shown as unconfirmed.
    expect(hubHas(h, b.order)?.unsentChanges).toEqual([])
    expect(hubHas(h, b.order)?.status).toBe('open')
    const shown = openOrders(await locals(ana.floor))
    expect(shown.map((p) => p.status.id)).toEqual([a.order])
    expect(shown[0]?.pendingConfirmation).toBe(true)

    ana.floor.simulateOffline(false)
    await until(settled(ana.floor), 30_000)
    expect(hubHas(h, b.order)?.status).toBe('canceled')
    expect(Object.keys(hubHas(h, a.order)?.items ?? {}).sort()).toEqual([a.dish, b.dish].sort())
    expect(hubHas(h, a.order)?.items[b.dish]?.notes).toBe('sin sal')
    const sent = await eventsOf(ana.floor, 'ChangesSent')
    const merges = await eventsOf(ana.floor, 'OrdersMerged')
    expect(sent.filter((l) => l.event.aggregate_id === b.order)).toHaveLength(1)
    expect(merges).toHaveLength(1)
    expect(merges[0]?.status).toBe('confirmed')
  })

  it('before the first step: «Enviar» stays pending, the join is never recorded, and on return only the change goes up', async () => {
    const h = setupHub()
    const ana = await device(h, 'Ana')
    await until(() => isConnected(ana.floor))
    const a = await table(ana.floor, 'Pizza')
    const b = await tableWithChange(ana.floor, 'Pasta')
    await until(settled(ana.floor))
    ana.floor.simulateOffline(true)

    const result = track(joinChecks(ana.floor, catalog(), a.order, b.order, 800))
    await until(() => result.done)
    expect(result.text).toMatch(/no confirmó a tiempo/)
    expect(await eventsOf(ana.floor, 'OrdersMerged')).toHaveLength(0)
    // The phone shows the change as sent (it is saved) but the tables are still two.
    expect(await idsShown(ana.floor)).toEqual([a.order, b.order].sort())

    ana.floor.simulateOffline(false)
    await until(settled(ana.floor), 30_000)
    expect(hubHas(h, b.order)?.unsentChanges).toEqual([])
    expect(hubHas(h, b.order)?.status).toBe('open')
    expect(hubHas(h, a.order)?.status).toBe('open')
    expect(await eventsOf(ana.floor, 'OrdersMerged')).toHaveLength(0)
  })

  it('tapping it again after the first attempt timed out does not send the change twice nor lose the join', async () => {
    const h = setupHub()
    const ana = await device(h, 'Ana')
    await until(() => isConnected(ana.floor))
    const a = await table(ana.floor, 'Pizza')
    const b = await tableWithChange(ana.floor, 'Pasta')
    await until(settled(ana.floor))
    ana.floor.simulateOffline(true)
    const first = track(joinChecks(ana.floor, catalog(), a.order, b.order, 500))
    await until(() => first.done)
    ana.floor.simulateOffline(false)
    await until(settled(ana.floor), 30_000)
    // The change went up while the join was never recorded: the second try only joins.
    const second = track(joinChecks(ana.floor, catalog(), a.order, b.order))
    await until(() => second.done)
    expect(second.text).toBe('joined')
    await until(settled(ana.floor))
    expect(hubHas(h, b.order)?.status).toBe('canceled')
    const sentOf = (await eventsOf(ana.floor, 'ChangesSent')).filter(
      (l) => l.event.aggregate_id === b.order,
    )
    expect(sentOf).toHaveLength(1)
  })
})

describe('«Enviar y juntar»: another phone sent those changes first', () => {
  it('the hub has nothing to send (saved unapplied or rejected): the join still goes through, with no raw code in the message', async () => {
    const h = setupHub()
    const ana = await device(h, 'Ana')
    const luis = await device(h, 'Luis')
    await until(() => isConnected(ana.floor) && isConnected(luis.floor))
    const a = await table(ana.floor, 'Pizza')
    const b = await tableWithChange(ana.floor, 'Pasta')
    await until(
      async () =>
        settled(ana.floor, luis.floor)() && (await orderOf(luis.floor, b.order)) !== undefined,
    )
    // Luis taps «Enviar» on table 5 an instant before Ana's join gets to its first step.
    const floor = hooked(ana.floor, {
      before: {
        [SENT]: async () => {
          await luis.floor.recordConfirmed('ChangesSent', b.order, {
            item_ids: [b.dish],
            order_note: false,
          })
        },
      },
    })
    const result = track(joinChecks(floor, catalog(), a.order, b.order))
    await until(() => result.done)
    expect(result.text).not.toMatch(/nothing_to_send/)
    expect(result.text).toBe('joined')
    await until(settled(ana.floor, luis.floor), 30_000)
    expect(hubHas(h, b.order)?.status).toBe('canceled')
    expect(hubHas(h, a.order)?.items[b.dish]?.notes).toBe('sin sal')
  })
})

describe('«Enviar y juntar»: a new change appears on the other table after «Enviar»', () => {
  it('the hub refuses the join: the error says the changes already went out and why, in words', async () => {
    const h = setupHub()
    const ana = await device(h, 'Ana')
    const luis = await device(h, 'Luis')
    await until(() => isConnected(ana.floor) && isConnected(luis.floor))
    const a = await table(ana.floor, 'Pizza')
    const b = await tableWithChange(ana.floor, 'Pasta')
    await until(
      async () =>
        settled(ana.floor, luis.floor)() && (await orderOf(luis.floor, b.order)) !== undefined,
    )
    const floor = hooked(ana.floor, {
      after: {
        [SENT]: async () => {
          await luis.floor.record('ItemModifiedAfterSend', b.order, {
            item_id: b.dish,
            ticket_id: newId(),
            notes: 'sin hielo',
          })
          await until(settled(luis.floor))
        },
      },
    })
    const result = track(joinChecks(floor, catalog(), a.order, b.order))
    await until(() => result.done)
    expect(result.text).toMatch(
      /^Los cambios de la .* ya salieron a cocina, pero no se pudo juntar: /,
    )
    expect(result.text).toContain('Hubo otro cambio sin enviar en esa mesa')
    await until(settled(ana.floor, luis.floor), 30_000)
    expect(hubHas(h, b.order)?.status).toBe('open')
    expect(hubHas(h, a.order)?.status).toBe('open')
    // The new change waits on its own for the next «Enviar»; the phone shows both tables.
    expect(hubHas(h, b.order)?.unsentChanges).toEqual([b.dish])
    expect(await idsShown(ana.floor)).toEqual([a.order, b.order].sort())
  })
})

describe('«Enviar y juntar»: only the note of the order, or a dish never sent', () => {
  it('only the note waiting: it goes out with no dishes and arrives in the joined note, nothing waiting', async () => {
    const h = setupHub()
    const ana = await device(h, 'Ana')
    await until(() => isConnected(ana.floor))
    const a = await table(ana.floor, 'Pizza')
    const b = await table(ana.floor, 'Pasta')
    await ana.floor.record('OrderNoteChanged', b.order, { notes: 'alérgico al maní' })
    await until(settled(ana.floor))
    expect(hubHas(h, b.order)?.unsentChanges).toEqual([])
    expect(hubHas(h, b.order)?.unsentNote).toBe(true)

    const result = track(joinChecks(ana.floor, catalog(), a.order, b.order))
    await until(() => result.done)
    expect(result.text).toBe('joined')
    await until(settled(ana.floor))
    const joined = hubHas(h, a.order)
    expect(joined?.notes).toContain('alérgico al maní')
    expect(joined?.unsentNote).toBe(false)
    expect(joined?.unsentChanges).toEqual([])
    const sent = await eventsOf(ana.floor, 'ChangesSent')
    expect(sent.filter((l) => l.event.aggregate_id === b.order).map((l) => l.event.data)).toEqual([
      { item_ids: [], order_note: true },
    ])
    expect(hubHas(h, b.order)?.status).toBe('canceled')
  })

  it('a dish never sent plus a change: the change goes out, the dish joins as pending and nothing waits wrongly', async () => {
    const h = setupHub()
    const ana = await device(h, 'Ana')
    await until(() => isConnected(ana.floor))
    const a = await table(ana.floor, 'Pizza')
    const b = await tableWithChange(ana.floor, 'Pasta')
    const dessert = itemData({ name: 'Postre' })
    await ana.floor.record('ItemAdded', b.order, dessert)
    await until(settled(ana.floor))

    const result = track(joinChecks(ana.floor, catalog(), a.order, b.order))
    await until(() => result.done)
    expect(result.text).toBe('joined')
    await until(settled(ana.floor))
    const joined = hubHas(h, a.order)
    expect(joined?.items[b.dish]).toMatchObject({ status: 'sent', notes: 'sin sal' })
    expect(joined?.items[dessert.item_id]?.status).toBe('pending')
    expect(joined?.unsentChanges).toEqual([])
    const sent = await eventsOf(ana.floor, 'ChangesSent')
    // The never-sent dish is not part of «Enviar»: only the dish already in the kitchen.
    expect(sent.filter((l) => l.event.aggregate_id === b.order).map((l) => l.event.data)).toEqual([
      { item_ids: [b.dish], order_note: false },
    ])
    expect(hubHas(h, b.order)?.status).toBe('canceled')
  })
})
