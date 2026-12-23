import 'fake-indexeddb/auto'
import {
  authorizableFingerprint,
  discountData,
  type NewEvent,
  newId,
  ONLY_FROM_REGISTER,
  type OrderState,
  orderTotals,
  type Permission,
  permissionFor,
  reapplyDiscount,
  signEvent,
} from '@pos/core'
import {
  type AccessControl,
  type Channel,
  type DeviceMessage,
  FloorSync,
  type Handlers,
  HubSync,
  MemoryStore,
} from '@pos/sync'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  type CheckoutRules,
  cashPayment,
  registerReconciliation,
  setAsideHere,
  shiftOfRegister,
} from './checks'
import {
  type Device,
  Floor,
  NotConfirmedError,
  RejectedError,
  type Session,
  SetAsideError,
} from './engine'
import { mergeData } from './order'
import { DeviceDatabase } from './store'
import { itemData, testCatalog } from './testing'

// The money actions through the engine (IndexedDB) against a real in-memory `HubSync` whose
// access control checks the permission of each event like the real one: discounts and comps with
// a permission or a supervisor's PIN, reopening, voiding and refunding, passing a table, the
// withdrawal and the movement void, the drawer and the tip pool. Timers are fake: nothing waits.

const T0 = new Date('2026-10-26T15:00:00.000Z')
const TODAY = '2026-10-26'
const RULES: CheckoutRules = {
  paymentMethods: ['cash', 'card', 'nequi'],
  suggestedTip: 1000,
  roundingMode: 'half_up',
  cashRounding: 100,
  cashRoundingMode: 'nearest_half_down',
  printsPreBill: false,
}
const CARD_TERMINAL = newId()
const SUPERVISOR_PIN = '4321'

interface Granted {
  sessionSecret: string
  permissions: readonly Permission[]
  type: string
}
interface Approval {
  eventId: string
  permission: string
  fingerprint: string
  used: boolean
}

beforeEach(() => {
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
    now: T0,
  })
})

async function settle(rounds = 4) {
  for (let i = 0; i < rounds; i++) await new Promise((r) => setImmediate(r))
}
async function advance(ms: number) {
  for (let t = 0; t < ms; t += 100) {
    await vi.advanceTimersByTimeAsync(Math.min(100, ms - t))
    await settle(3)
  }
}
async function until(condition: () => Promise<boolean> | boolean, maxMs = 30_000) {
  for (let t = 0; t <= maxMs; t += 100) {
    if (await condition()) return
    await advance(100)
  }
  throw new Error('Not met within the simulated time')
}

type Outcome<T> = { ok: true; value: T } | { ok: false; error: Error }
/** Lets the simulated clock run until the promise settles (well or badly). */
async function outcome<T>(promise: Promise<T>): Promise<Outcome<T>> {
  let r: Outcome<T> | null = null
  promise.then(
    (value) => {
      r = { ok: true, value }
    },
    (error) => {
      r = { ok: false, error }
    },
  )
  await until(() => r !== null)
  return r as never
}
const reasonOf = (r: Outcome<unknown>) =>
  r.ok ? null : r.error instanceof RejectedError ? r.error.reason : `error:${r.error.message}`

function setupHub() {
  const tokens = new Map<string, Device>()
  const grants = new Map<string, Granted>()
  const approvals = new Map<string, Approval>()
  const access: AccessControl = {
    verify: (connection, event, order) => {
      if (h.review?.(event.type)) return { ok: false, reason: 'unknown_session', quarantine: true }
      const granted = event.session_id ? grants.get(event.session_id) : undefined
      if (
        !granted ||
        !event.session_id ||
        event.signature !== signEvent(event, granted.sessionSecret)
      )
        return { ok: false, reason: 'invalid_signature' }
      if (ONLY_FROM_REGISTER.has(event.type) && connection.type !== 'register')
        return { ok: false, reason: 'register_only' }
      const needed = permissionFor(event as NewEvent, order)
      if (needed === null) return { ok: false, reason: 'hub_only' }
      if (granted.permissions.includes(needed))
        return { ok: true, authorizedById: null, authorizationId: null }
      const approval = event.authorization_id ? approvals.get(event.authorization_id) : undefined
      if (
        approval &&
        !approval.used &&
        approval.eventId === event.id &&
        approval.permission === needed &&
        approval.fingerprint === authorizableFingerprint(event as NewEvent)
      )
        return { ok: true, authorizedById: SUPERVISOR_ID, authorizationId: event.authorization_id }
      return { ok: false, reason: 'missing_permission' }
    },
    recordUse: (_event, verdict) => {
      const approval = verdict.authorizationId ? approvals.get(verdict.authorizationId) : undefined
      if (approval) approval.used = true
    },
  }
  const hub = new HubSync(new MemoryStore(), {
    restaurantId: newId(),
    timeZone: 'America/Bogota',
    businessDayStart: '06:00',
    instance: 'hub-test',
    clock: () => new Date(Date.now()).toISOString(),
    access,
    checkoutRules: () => ({
      multiple: 100,
      mode: 'nearest_half_down',
      methods: RULES.paymentMethods,
      cardTerminals: [CARD_TERMINAL],
      varianceThreshold: 1000,
    }),
  })
  const hubFloor = new FloorSync(hub, (token) => {
    const e = tokens.get(token)
    return e ? { deviceId: e.deviceId, type: e.type, revokedAt: null } : null
  })
  const h = {
    hub,
    tokens,
    grants,
    approvals,
    authorizationRequests: 0,
    /** Which events the hub sets aside for review. */
    review: null as ((type: string) => boolean) | null,
    /** The hub's answers wait here while it is slow. */
    waiting: null as (() => void)[] | null,
    slow() {
      h.waiting = []
    },
    answer() {
      const late = h.waiting ?? []
      h.waiting = null
      for (const say of late) say()
    },
    /** What the rescue of a held payment answers. */
    rescued: null as string | null,
    open(m: Handlers): Channel {
      let link: ReturnType<FloorSync['connect']> | null = null
      let closed = false
      setTimeout(() => {
        if (closed) return
        link = hubFloor.connect((msg) => {
          const copy = JSON.parse(JSON.stringify(msg))
          const say = () =>
            setTimeout(() => {
              if (!closed) m.onMessage(copy)
            })
          if (h.waiting) h.waiting.push(say)
          else say()
        })
        m.onOpen()
      })
      return {
        send: (msg) => {
          if (!link || closed) return
          link.receive(JSON.parse(JSON.stringify(msg)) as DeviceMessage)
        },
        close: () => {
          closed = true
          link?.close()
          link = null
        },
      }
    },
  }
  // The supervisor's PIN route: a valid PIN gives a single-use approval for that exact event.
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      if (url === '/api/register/held-payments/resolve')
        return new Response(
          JSON.stringify({ status: 'recorded', event_id: h.rescued, conflict: null }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        )
      if (url !== '/api/authorizations') return new Response(null, { status: 204 })
      h.authorizationRequests++
      const body = JSON.parse(String(init?.body))
      if (body.pin !== SUPERVISOR_PIN)
        return new Response(JSON.stringify({ error: 'invalid_pin', message: 'PIN incorrecto' }), {
          status: 403,
          headers: { 'content-type': 'application/json' },
        })
      const id = newId()
      approvals.set(id, {
        eventId: body.event_id,
        permission: body.action,
        fingerprint: body.fingerprint,
        used: false,
      })
      return new Response(JSON.stringify({ authorization_id: id }), {
        status: 201,
        headers: { 'content-type': 'application/json' },
      })
    }),
  )
  return h
}
type Hub = ReturnType<typeof setupHub>
const SUPERVISOR_ID = newId()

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

const CASHIER: Permission[] = [
  'take_order',
  'record_payment',
  'close_table',
  'split_check',
  'open_register_shift',
  'cash_movement',
  'close_register_shift',
  'void_payment',
  'reopen_check',
  'open_drawer_no_sale',
]
const WAITER: Permission[] = ['take_order']

async function device(
  h: Hub,
  name: string,
  type: 'register' | 'waiter',
  permissions: readonly Permission[],
) {
  const db = new DeviceDatabase(`money-${newId()}`)
  databases.push(db)
  const e: Device = { deviceId: newId(), token: newId(), name, type }
  h.tokens.set(e.token, e)
  const sessionId = newId()
  const secret = `secreto-${sessionId}`
  h.grants.set(sessionId, { sessionSecret: secret, permissions, type })
  const session: Session = {
    sessionId,
    secret,
    user: { id: newId(), name, role: type === 'register' ? 'Cajero' : 'Mesero' },
    permissions: [...permissions],
    lastUsed: Date.now(),
  }
  await db.saveSetting('device', e)
  await db.saveSetting('session', session)
  await db.saveSetting('catalog', testCatalog())
  const floor = new Floor({ db, open: (m) => h.open(m) })
  floors.push(floor)
  await floor.load()
  await until(() => floor.snapshot().connection === 'connected')
  return { floor, e, session }
}
const register = (h: Hub, permissions: readonly Permission[] = CASHIER, name = 'Caja 1') =>
  device(h, name, 'register', permissions)
const waiter = (h: Hub, permissions: readonly Permission[] = WAITER, name = 'Ana') =>
  device(h, name, 'waiter', permissions)

const noPending = (f: Floor) => f.snapshot().pendingList === 0
const locals = async (f: Floor) => (await f.sync?.locals()) ?? []

const confirmed = <T>(r: Outcome<T>) => {
  if (!r.ok) throw r.error
  return r.value
}
const send = async <T extends Parameters<Floor['recordConfirmed']>[0]>(
  floor: Floor,
  type: T,
  id: string,
  data: Parameters<typeof floor.recordConfirmed<T>>[2],
  options: Parameters<Floor['recordConfirmed']>[3] = {},
) => outcome(floor.recordConfirmed(type, id, data, options))

async function openShift(floor: Floor, base: number) {
  return confirmed(await outcome(floor.openShift(base)))
}

/** An open order with Tagliata 60.050 + Pizza 40.000 = $100.050, already in the hub. */
async function orderOfHundred(floor: Floor, tableId: string | null = null) {
  const order = newId()
  const tagliata = itemData({ unit_price: 60_050, name: 'Tagliata' })
  const pizza = itemData({ unit_price: 40_000, name: 'Pizza' })
  await floor.record('OrderOpened', order, { channel: 'dine_in', table_id: tableId, guests: 2 })
  await floor.record('ItemAdded', order, tagliata)
  await floor.record('ItemAdded', order, pizza)
  await until(() => noPending(floor))
  return { order, tagliata: tagliata.item_id as string, pizza: pizza.item_id as string }
}
const stateOf = (h: Hub, id: string): OrderState => {
  const s = h.hub.order(id)
  if (!s) throw new Error('order missing')
  return s
}

const nequi = (shift: string, amount: number, tip = 0) => ({
  payment_id: newId(),
  check_id: null,
  register_shift_id: shift,
  method: 'nequi' as const,
  amount,
  tip,
  tendered: null,
  change: null,
  rounding_adjustment: 0,
  rounding: null,
  cardTerminal: null,
  charge_reference: null,
})
const cash = (shift: string, balance: number, tip: number, tendered: number) => {
  const c = cashPayment({ balance, amount: balance, tip, tendered }, RULES)
  return {
    payment_id: newId(),
    check_id: null,
    register_shift_id: shift,
    method: 'cash' as const,
    amount: balance,
    tip,
    tendered,
    change: c.change,
    rounding_adjustment: c.adjustment,
    rounding: c.rounding,
    cardTerminal: null,
    charge_reference: null,
  }
}

function discount(
  order: OrderState,
  spec: Parameters<typeof discountData>[1],
  id = newId(),
): NonNullable<ReturnType<typeof discountData> & { ok: true }>['data'] {
  const r = discountData(order, spec, id)
  if (!r.ok) throw new Error(r.reason)
  return r.data
}

describe('discounts and comps through the engine', () => {
  it('a cashier with «Dar descuentos» gives and removes an order discount; the hub applies both', async () => {
    const h = setupHub()
    const { floor } = await register(h, [...CASHIER, 'apply_discount'])
    const { order } = await orderOfHundred(floor)
    const data = discount(stateOf(h, order), { scope: 'order', rule: 'percent', points: 1_000 })
    confirmed(await send(floor, 'DiscountApplied', order, data, { reason: 'Cumpleaños' }))
    // 10 % of 100.050 = 10.005, spread over the two lines.
    expect(orderTotals(stateOf(h, order))).toMatchObject({
      gross: 100_050,
      discount: 10_005,
      net: 90_045,
    })

    confirmed(
      await send(
        floor,
        'DiscountRemoved',
        order,
        { discount_id: data.discount_id },
        { reason: 'Se equivocó' },
      ),
    )
    expect(orderTotals(stateOf(h, order))).toMatchObject({ discount: 0, net: 100_050 })
  })

  it('a waiter without the permission is rejected; with a supervisor PIN the approval goes with the event', async () => {
    const h = setupHub()
    const { floor } = await waiter(h)
    const { order, pizza } = await orderOfHundred(floor)
    const data = discount(stateOf(h, order), {
      scope: 'item',
      itemId: pizza,
      rule: 'percent',
      points: 2_500,
    })

    const denied = await send(floor, 'DiscountApplied', order, data, {
      reason: 'Cliente frecuente',
    })
    expect(reasonOf(denied)).toBe('missing_permission')
    expect(Object.keys(stateOf(h, order).discounts)).toEqual([])

    const again = discount(stateOf(h, order), {
      scope: 'item',
      itemId: pizza,
      rule: 'percent',
      points: 2_500,
    })
    const event = confirmed(
      await send(floor, 'DiscountApplied', order, again, {
        reason: 'Cliente frecuente',
        authorizes: { pin: SUPERVISOR_PIN, permission: 'apply_discount' },
      }),
    )
    expect(event.authorization_id).not.toBeNull()
    expect(stateOf(h, order).discounts[again.discount_id]?.amounts[pizza]).toBe(10_000)
    const stored = (await locals(floor)).find((l) => l.event.id === event.id)
    expect(stored?.event).toMatchObject({ authorized_by_id: SUPERVISOR_ID })
    // The approval is single-use: the same one on another event is not valid.
    const spent = [...h.approvals.values()][0]
    expect(spent?.used).toBe(true)
  })

  it('a wrong PIN saves nothing locally and sends nothing to the hub', async () => {
    const h = setupHub()
    const { floor } = await waiter(h)
    const { order, pizza } = await orderOfHundred(floor)
    const before = (await locals(floor)).length
    const data = discount(stateOf(h, order), {
      scope: 'item',
      itemId: pizza,
      rule: 'value',
      pesos: 5_000,
    })
    const r = await outcome(
      floor.record('DiscountApplied', order, data, {
        reason: 'x',
        authorizes: { pin: '0000', permission: 'apply_discount' },
      }),
    )
    expect(r.ok).toBe(false)
    expect((await locals(floor)).length).toBe(before)
    expect(Object.keys(stateOf(h, order).discounts)).toEqual([])
  })

  it('network cut while the PIN approval is asked: it fails without saving, and works once back', async () => {
    const h = setupHub()
    const { floor } = await waiter(h)
    const { order, pizza } = await orderOfHundred(floor)
    const before = (await locals(floor)).length
    const data = discount(stateOf(h, order), {
      scope: 'item',
      itemId: pizza,
      rule: 'value',
      pesos: 5_000,
    })

    floor.simulateOffline(true)
    const cut = await outcome(
      floor.record('DiscountApplied', order, data, {
        reason: 'Demora',
        authorizes: { pin: SUPERVISOR_PIN, permission: 'apply_discount' },
      }),
    )
    expect(cut.ok).toBe(false)
    expect((await locals(floor)).length).toBe(before)
    expect(h.authorizationRequests).toBe(0)

    floor.simulateOffline(false)
    await until(() => floor.snapshot().connection === 'connected')
    confirmed(
      await send(floor, 'DiscountApplied', order, data, {
        reason: 'Demora',
        authorizes: { pin: SUPERVISOR_PIN, permission: 'apply_discount' },
      }),
    )
    expect(stateOf(h, order).discounts[data.discount_id]?.amounts[pizza]).toBe(5_000)
  })

  it('a comp needs «Dar cortesías»; removing it too, even for who has «Dar descuentos»', async () => {
    const h = setupHub()
    const { floor } = await register(h, [...CASHIER, 'apply_discount'])
    const { order, pizza } = await orderOfHundred(floor)
    const data = discount(stateOf(h, order), {
      scope: 'item',
      itemId: pizza,
      rule: 'comp',
      units: 1,
    })
    expect(data.amounts).toEqual([{ item_id: pizza, amount: 40_000 }])
    expect(
      reasonOf(await send(floor, 'DiscountApplied', order, data, { reason: 'Cortesía' })),
    ).toBe('missing_permission')

    const boss = await register(h, [...CASHIER, 'apply_discount', 'comp'], 'Caja 2')
    confirmed(await send(boss.floor, 'DiscountApplied', order, data, { reason: 'Cortesía' }))
    expect(orderTotals(stateOf(h, order)).net).toBe(60_050)

    // The cashier without «comp» cannot undo it: it is a comp, not a plain discount.
    const undo = await send(
      floor,
      'DiscountRemoved',
      order,
      { discount_id: data.discount_id },
      { reason: 'Error' },
    )
    expect(reasonOf(undo)).toBe('missing_permission')
    expect(orderTotals(stateOf(h, order)).net).toBe(60_050)
    confirmed(
      await send(
        boss.floor,
        'DiscountRemoved',
        order,
        { discount_id: data.discount_id },
        { reason: 'Error' },
      ),
    )
    expect(orderTotals(stateOf(h, order)).net).toBe(100_050)
  })

  it('an order discount reapplied after another table is joined covers the joined lines', async () => {
    const h = setupHub()
    const { floor } = await register(h, [...CASHIER, 'apply_discount'])
    const a = await orderOfHundred(floor)
    const b = newId()
    const dish = itemData({ unit_price: 20_000, name: 'Pasta' })
    await floor.record('OrderOpened', b, { channel: 'dine_in', table_id: null, guests: 1 })
    await floor.record('ItemAdded', b, dish)
    await until(() => noPending(floor))

    const first = discount(stateOf(h, a.order), { scope: 'order', rule: 'percent', points: 1_000 })
    confirmed(await send(floor, 'DiscountApplied', a.order, first, { reason: '10 %' }))
    confirmed(
      await send(
        floor,
        'OrdersMerged',
        a.order,
        mergeData(stateOf(h, a.order), stateOf(h, b), 'Mesa 2'),
        {
          related: [b],
        },
      ),
    )
    // Joined: the 20.000 of the pasta is outside the 10 % (fixed in pesos on the lines it had).
    expect(orderTotals(stateOf(h, a.order))).toMatchObject({ gross: 120_050, discount: 10_005 })

    const again = reapplyDiscount(stateOf(h, a.order), first.discount_id, newId())
    if (!again.ok) throw new Error(again.reason)
    confirmed(
      await send(
        floor,
        'DiscountRemoved',
        a.order,
        { discount_id: first.discount_id },
        { reason: 'Volver a dar' },
      ),
    )
    confirmed(await send(floor, 'DiscountApplied', a.order, again.data, { reason: '10 %' }))
    // 10 % of 120.050 = 12.005.
    expect(orderTotals(stateOf(h, a.order))).toMatchObject({ discount: 12_005, net: 108_045 })
  })

  it('two devices give a discount to the same line: the lines never go below 0 and the totals add up', async () => {
    const h = setupHub()
    const one = await register(h, [...CASHIER, 'apply_discount'], 'Caja 1')
    const two = await register(h, [...CASHIER, 'apply_discount'], 'Caja 2')
    const { order, pizza } = await orderOfHundred(one.floor)
    await until(() => noPending(two.floor))
    // Both computed on the same state: 30.000 and 25.000 over a 40.000 line.
    const state = stateOf(h, order)
    const x = discount(state, { scope: 'item', itemId: pizza, rule: 'value', pesos: 30_000 })
    const y = discount(state, { scope: 'item', itemId: pizza, rule: 'value', pesos: 25_000 })
    const first = outcome(one.floor.recordConfirmed('DiscountApplied', order, x, { reason: 'A' }))
    const second = outcome(two.floor.recordConfirmed('DiscountApplied', order, y, { reason: 'B' }))
    await Promise.all([first, second])
    const totals = orderTotals(stateOf(h, order))
    const applied = Object.keys(stateOf(h, order).discounts)
    // The reducer keeps the invariant: it accepts at most what fits in the line.
    expect(totals.net).toBeGreaterThanOrEqual(60_050)
    expect(totals.discount).toBeLessThanOrEqual(40_000)
    expect(applied.length).toBeGreaterThanOrEqual(1)
    expect(applied.length).toBeLessThanOrEqual(2)
    for (const i of Object.values(stateOf(h, order).items)) {
      const d = Object.values(stateOf(h, order).discounts).reduce(
        (a, x2) => a + (x2.amounts[i.id] ?? 0),
        0,
      )
      expect(d).toBeLessThanOrEqual(i.unitPrice * i.quantity)
    }
  })
})

describe('reopen, void a payment, refund and charge again', () => {
  async function paid(h: Hub, floor: Floor, shift: string, method: 'nequi' | 'cash' = 'nequi') {
    const { order } = await orderOfHundred(floor)
    const payment = method === 'nequi' ? nequi(shift, 100_050) : cash(shift, 100_050, 0, 100_100)
    confirmed(await send(floor, 'PaymentRecorded', order, payment))
    confirmed(await send(floor, 'OrderClosed', order, {}))
    expect(stateOf(h, order).status).toBe('closed')
    return { order, payment }
  }

  it('reopen, refund part of the payment, charge the difference again and close', async () => {
    const h = setupHub()
    const { floor } = await register(h)
    const shift = await openShift(floor, 100_000)
    const { order, payment } = await paid(h, floor, shift)

    confirmed(await send(floor, 'OrderReopened', order, {}, { reason: 'Cobro con error' }))
    expect(stateOf(h, order).status).toBe('open')
    const refund = {
      payment_id: payment.payment_id,
      refund_id: newId(),
      sale_amount: 20_000,
      tip_amount: 0,
      method: 'nequi' as const,
      register_shift_id: shift,
    }
    confirmed(await send(floor, 'RefundRecorded', order, refund, { reason: 'Cobró de más' }))
    expect(orderTotals(stateOf(h, order))).toMatchObject({ paid: 80_050, balance: 20_000 })

    confirmed(await send(floor, 'PaymentRecorded', order, nequi(shift, 20_000)))
    confirmed(await send(floor, 'OrderClosed', order, {}))
    expect(stateOf(h, order)).toMatchObject({ status: 'closed' })
    expect(orderTotals(stateOf(h, order))).toMatchObject({ paid: 100_050, balance: 0 })
  })

  it('reopen, void the whole payment (cash), charge again by card and close; the drawer gives the cash back', async () => {
    const h = setupHub()
    const { floor, e } = await register(h)
    const shift = await openShift(floor, 100_000)
    const { order, payment } = await paid(h, floor, shift, 'cash')
    const before = h.hub.reconciliation(shift)
    expect(before?.cash.expected).toBe(100_000 + 100_000)

    confirmed(await send(floor, 'OrderReopened', order, {}, { reason: 'Mesa equivocada' }))
    confirmed(
      await send(
        floor,
        'PaymentVoided',
        order,
        { payment_id: payment.payment_id, register_shift_id: shift },
        { reason: 'Error de cobro' },
      ),
    )
    expect(h.hub.reconciliation(shift)?.cash.expected).toBe(100_000)
    confirmed(await send(floor, 'PaymentRecorded', order, nequi(shift, 100_050)))
    confirmed(await send(floor, 'OrderClosed', order, {}))
    expect(orderTotals(stateOf(h, order)).balance).toBe(0)
    expect(shiftOfRegister(await locals(floor), e.deviceId)?.id).toBe(shift)
  })

  it('reopening without «Reabrir una cuenta cerrada» is rejected', async () => {
    const h = setupHub()
    const { floor } = await register(
      h,
      CASHIER.filter((p) => p !== 'reopen_check'),
    )
    const shift = await openShift(floor, 0)
    const { order } = await paid(h, floor, shift)
    expect(reasonOf(await send(floor, 'OrderReopened', order, {}, { reason: 'x' }))).toBe(
      'missing_permission',
    )
    expect(stateOf(h, order).status).toBe('closed')
  })

  it('hub down in the middle of the reopen: it stays pending, is confirmed once on return and the order opens', async () => {
    const h = setupHub()
    const { floor } = await register(h)
    const shift = await openShift(floor, 0)
    const { order } = await paid(h, floor, shift)

    floor.simulateOffline(true)
    const waiting = await outcome(
      floor.recordConfirmed('OrderReopened', order, {}, { reason: 'Error' }, 2_000),
    )
    expect(waiting.ok).toBe(false)
    expect(waiting.ok ? '' : waiting.error.message).toMatch(/no confirmó a tiempo/)
    expect(stateOf(h, order).status).toBe('closed')

    floor.simulateOffline(false)
    await until(() => floor.snapshot().connection === 'connected' && noPending(floor))
    expect(stateOf(h, order).status).toBe('open')
    const reopens = (await locals(floor)).filter((l) => l.event.type === 'OrderReopened')
    expect(reopens).toHaveLength(1)
    expect(reopens[0]?.status).toBe('confirmed')
  })

  it('the same refund id sent twice is applied once', async () => {
    const h = setupHub()
    const { floor } = await register(h)
    const shift = await openShift(floor, 0)
    const { order, payment } = await paid(h, floor, shift)
    confirmed(await send(floor, 'OrderReopened', order, {}, { reason: 'Error' }))
    const refund = {
      payment_id: payment.payment_id,
      refund_id: newId(),
      sale_amount: 10_000,
      tip_amount: 0,
      method: 'nequi' as const,
      register_shift_id: shift,
    }
    confirmed(await send(floor, 'RefundRecorded', order, refund, { reason: 'Cobró de más' }))
    // The retry (another event, the same refund id) after a doubtful answer.
    await outcome(
      floor.recordConfirmed('RefundRecorded', order, refund, { reason: 'Cobró de más' }),
    )
    await until(() => noPending(floor))
    expect(stateOf(h, order).payments[payment.payment_id]?.refundedSale).toBe(10_000)
    expect(stateOf(h, order).payments[payment.payment_id]?.refundIds).toEqual([refund.refund_id])
    expect(orderTotals(stateOf(h, order)).paid).toBe(90_050)
    // The cash expected counts it once (nequi is not cash: the shift's cash is untouched).
    expect(h.hub.reconciliation(shift)?.cash.expected).toBe(0)
  })
})

describe('passing a table to another waiter', () => {
  it('with «Pasar una mesa» the hub assigns it; without it is rejected; with a supervisor PIN it works', async () => {
    const h = setupHub()
    const ana = await waiter(h, WAITER, 'Ana')
    const { order } = await orderOfHundred(ana.floor)
    const luis = newId()

    const denied = await send(ana.floor, 'WaiterAssigned', order, { waiter_id: luis })
    expect(reasonOf(denied)).toBe('missing_permission')
    expect(stateOf(h, order).assignedWaiterId).toBe(ana.session.user.id)

    confirmed(
      await send(
        ana.floor,
        'WaiterAssigned',
        order,
        { waiter_id: luis },
        {
          authorizes: { pin: SUPERVISOR_PIN, permission: 'reassign_table' },
        },
      ),
    )
    expect(stateOf(h, order).assignedWaiterId).toBe(luis)

    const boss = await waiter(h, [...WAITER, 'reassign_table'], 'Gloria')
    const back = newId()
    confirmed(await send(boss.floor, 'WaiterAssigned', order, { waiter_id: back }))
    expect(stateOf(h, order).assignedWaiterId).toBe(back)
  })
})

describe('cash: withdrawals, voided movements, drawer and the tip pool', () => {
  const movement = (
    type: 'cash_in' | 'cash_out' | 'withdrawal' | 'tip_payout',
    amount: number,
  ) => ({
    movement_id: newId(),
    type,
    amount,
    description: type === 'withdrawal' ? 'A la caja fuerte' : 'Motivo',
    to_whom: type === 'tip_payout' ? 'Equipo' : null,
    days: type === 'tip_payout' ? [TODAY] : [],
  })
  const tally = (counted: number) =>
    [{ value: 50, quantity: counted / 50 }].filter((c) => c.quantity > 0)

  it('a withdrawal and a voided movement change the expected cash, and the close with that expected works', async () => {
    const h = setupHub()
    const { floor, e } = await register(h)
    const shift = await openShift(floor, 200_000)
    const withdrawal = movement('withdrawal', 150_000)
    const mistake = movement('cash_in', 20_000)
    confirmed(await send(floor, 'CashMovementRecorded', shift, withdrawal))
    confirmed(await send(floor, 'CashMovementRecorded', shift, mistake))
    expect(h.hub.reconciliation(shift)?.cash.expected).toBe(200_000 - 150_000 + 20_000)

    confirmed(
      await send(
        floor,
        'CashMovementVoided',
        shift,
        { movement_id: mistake.movement_id },
        { reason: 'Era otro valor' },
      ),
    )
    expect(h.hub.reconciliation(shift)?.cash.expected).toBe(50_000)
    const view = registerReconciliation(await locals(floor), shift)
    expect(view?.cash.expected).toBe(50_000)

    const cashCount = newId()
    confirmed(
      await send(floor, 'CashCountRecorded', shift, {
        cash_count_id: cashCount,
        tally: tally(50_000),
        counted_cash: 50_000,
      }),
    )
    confirmed(
      await send(floor, 'ShiftClosed', shift, {
        cash_count_id: cashCount,
        expected_cash: 50_000,
        counted_cash: 50_000,
        variance: 0,
        justification: null,
      }),
    )
    expect(h.hub.openShift(e.deviceId)).toBeNull()
  })

  it('a close that ignores the voided movement is rejected as expected_mismatch', async () => {
    const h = setupHub()
    const { floor } = await register(h)
    const shift = await openShift(floor, 100_000)
    const m = movement('cash_out', 30_000)
    confirmed(await send(floor, 'CashMovementRecorded', shift, m))
    confirmed(
      await send(
        floor,
        'CashMovementVoided',
        shift,
        { movement_id: m.movement_id },
        { reason: 'Error' },
      ),
    )
    const cashCount = newId()
    confirmed(
      await send(floor, 'CashCountRecorded', shift, {
        cash_count_id: cashCount,
        tally: tally(100_000),
        counted_cash: 100_000,
      }),
    )
    const wrong = await send(floor, 'ShiftClosed', shift, {
      cash_count_id: cashCount,
      expected_cash: 70_000,
      counted_cash: 100_000,
      variance: 30_000,
      justification: 'x',
    })
    expect(reasonOf(wrong)).toBe('expected_mismatch')
  })

  it('opening the drawer without a sale needs a reason, moves no money and is listed', async () => {
    const h = setupHub()
    const { floor } = await register(h)
    const shift = await openShift(floor, 100_000)
    const r = await send(floor, 'CashDrawerOpened', shift, {}, { reason: 'Cambiar un billete' })
    confirmed(r)
    expect(h.hub.reconciliation(shift)?.cash.expected).toBe(100_000)
    expect(h.hub.reconciliation(shift)?.drawerOpenings).toHaveLength(1)
    // Without the permission it is rejected.
    const clerk = await register(
      h,
      CASHIER.filter((p) => p !== 'open_drawer_no_sale'),
      'Caja 2',
    )
    const other = await openShift(clerk.floor, 0)
    expect(reasonOf(await send(clerk.floor, 'CashDrawerOpened', other, {}, { reason: 'x' }))).toBe(
      'missing_permission',
    )
  })

  it('a tip payout over the pool is rejected; exactly the pool is accepted; one peso more is not', async () => {
    const h = setupHub()
    const { floor } = await register(h)
    const shift = await openShift(floor, 0)
    const { order } = await orderOfHundred(floor)
    confirmed(await send(floor, 'PaymentRecorded', order, cash(shift, 100_050, 5_000, 105_000)))
    expect(h.hub.tipPool()).toBe(5_000)

    expect(
      reasonOf(await send(floor, 'CashMovementRecorded', shift, movement('tip_payout', 5_001))),
    ).toBe('tip_pool_exceeded')
    confirmed(await send(floor, 'CashMovementRecorded', shift, movement('tip_payout', 5_000)))
    expect(h.hub.tipPool()).toBe(0)
    expect(
      reasonOf(await send(floor, 'CashMovementRecorded', shift, movement('tip_payout', 1))),
    ).toBe('tip_pool_exceeded')
  })

  it('voiding a payout gives the money back to the pool; the same movement id cannot be recorded twice', async () => {
    const h = setupHub()
    const { floor } = await register(h)
    const shift = await openShift(floor, 0)
    const { order } = await orderOfHundred(floor)
    confirmed(await send(floor, 'PaymentRecorded', order, cash(shift, 100_050, 5_000, 105_000)))
    const payout = movement('tip_payout', 5_000)
    confirmed(await send(floor, 'CashMovementRecorded', shift, payout))
    expect(reasonOf(await send(floor, 'CashMovementRecorded', shift, payout))).toBe(
      'movement_already_exists',
    )
    confirmed(
      await send(
        floor,
        'CashMovementVoided',
        shift,
        { movement_id: payout.movement_id },
        { reason: 'Error' },
      ),
    )
    expect(h.hub.tipPool()).toBe(5_000)
    expect(
      reasonOf(
        await send(
          floor,
          'CashMovementVoided',
          shift,
          { movement_id: payout.movement_id },
          { reason: 'Otra vez' },
        ),
      ),
    ).toBe('movement_already_voided')
  })

  it('voiding a movement of another (closed) shift is rejected in the new shift', async () => {
    const h = setupHub()
    const { floor } = await register(h)
    const first = await openShift(floor, 0)
    const m = movement('cash_in', 10_000)
    confirmed(await send(floor, 'CashMovementRecorded', first, m))
    const cashCount = newId()
    confirmed(
      await send(floor, 'CashCountRecorded', first, {
        cash_count_id: cashCount,
        tally: tally(10_000),
        counted_cash: 10_000,
      }),
    )
    confirmed(
      await send(floor, 'ShiftClosed', first, {
        cash_count_id: cashCount,
        expected_cash: 10_000,
        counted_cash: 10_000,
        variance: 0,
        justification: null,
      }),
    )
    const second = await openShift(floor, 0)
    expect(
      reasonOf(
        await send(
          floor,
          'CashMovementVoided',
          second,
          { movement_id: m.movement_id },
          { reason: 'Error' },
        ),
      ),
    ).toBe('movement_not_found')
    expect(h.hub.reconciliation(second)?.cash.expected).toBe(0)
  })
})

describe('opening the shift waits for the hub', () => {
  it('with the hub down it fails saying it did not confirm, and the shift is confirmed once back (never twice)', async () => {
    const h = setupHub()
    const { floor, e } = await register(h)
    floor.simulateOffline(true)
    const r = await outcome(floor.openShift(10_000))
    expect(r.ok).toBe(false)
    expect(r.ok ? '' : r.error.message).toMatch(/no confirmó a tiempo/)
    expect(h.hub.openShift(e.deviceId)).toBeNull()

    floor.simulateOffline(false)
    await until(() => floor.snapshot().connection === 'connected' && noPending(floor))
    expect(h.hub.openShift(e.deviceId)).toMatchObject({ base: 10_000 })
    const opened = (await locals(floor)).filter((l) => l.event.type === 'ShiftOpened')
    expect(opened).toHaveLength(1)
  })

  it('a second shift on the same register is rejected with the reason in words', async () => {
    const h = setupHub()
    const { floor } = await register(h)
    await openShift(floor, 0)
    const again = await outcome(floor.openShift(5_000))
    expect(again.ok).toBe(false)
    expect(again.ok ? '' : again.error.message).toBe('Esta caja ya tiene un turno abierto.')
  })
})

describe('money the hub sets aside for review', () => {
  it('says so at once, without waiting as if there were no answer', async () => {
    const h = setupHub()
    const { floor } = await register(h)
    const shift = await openShift(floor, 0)
    const { order } = await orderOfHundred(floor)
    h.review = (type) => type === 'PaymentRecorded'
    const start = Date.now()
    const r = await send(floor, 'PaymentRecorded', order, nequi(shift, 100_050))
    expect(!r.ok && r.error).toBeInstanceOf(SetAsideError)
    expect(!r.ok && r.error.message).toContain('No lo repitas')
    expect(Date.now() - start).toBeLessThan(2_000)
    expect(orderTotals(stateOf(h, order)).balance).toBe(100_050)
  })

  it('anything else set aside was not done: it says to do it again', async () => {
    const h = setupHub()
    const { floor } = await register(h)
    await openShift(floor, 0)
    const { order } = await orderOfHundred(floor)
    h.review = (type) => type === 'OrderClosed'
    const r = await send(floor, 'OrderClosed', order, {})
    expect(!r.ok && r.error).toBeInstanceOf(SetAsideError)
    expect(!r.ok && r.error.message).toContain('hazlo otra vez')
  })

  it('is kept in view until the same payment is recorded from the review', async () => {
    const h = setupHub()
    const { floor } = await register(h)
    const shift = await openShift(floor, 0)
    const { order } = await orderOfHundred(floor)
    const payment = nequi(shift, 40_000, 4_000)
    h.review = (type) => type === 'PaymentRecorded'
    await send(floor, 'PaymentRecorded', order, payment)
    expect(setAsideHere(await locals(floor))).toMatchObject([
      {
        order_id: order,
        payment_id: payment.payment_id,
        type: 'PaymentRecorded',
        method: 'nequi',
        amount: 40_000,
        tip: 4_000,
      },
    ])
    h.review = null
    // The rescue is another event with the same payment.
    confirmed(await send(floor, 'PaymentRecorded', order, payment))
    expect(setAsideHere(await locals(floor))).toEqual([])
    // And it cannot go in a second time.
    expect(reasonOf(await send(floor, 'PaymentRecorded', order, payment))).toBe(
      'payment_already_exists',
    )
    expect(orderTotals(stateOf(h, order)).paid).toBe(40_000)
  })

  it('a void and a refund set aside say of which payment and how much', async () => {
    const h = setupHub()
    const { floor } = await register(h)
    const shift = await openShift(floor, 0)
    const { order } = await orderOfHundred(floor)
    const payment = nequi(shift, 40_000, 4_000)
    confirmed(await send(floor, 'PaymentRecorded', order, payment))
    h.review = (type) => type === 'PaymentVoided' || type === 'RefundRecorded'
    const { payment_id } = payment
    await send(
      floor,
      'RefundRecorded',
      order,
      {
        payment_id,
        refund_id: newId(),
        sale_amount: 5_000,
        tip_amount: 500,
        method: 'nequi',
        register_shift_id: shift,
      },
      { reason: 'Frío' },
    )
    await send(
      floor,
      'PaymentVoided',
      order,
      { payment_id, register_shift_id: shift },
      { reason: 'Error' },
    )
    expect(setAsideHere(await locals(floor))).toMatchObject([
      { type: 'RefundRecorded', payment_id, amount: 5_000, tip: 500 },
      { type: 'PaymentVoided', payment_id, amount: 40_000, tip: 4_000 },
    ])
  })

  it('recorded from the review, it is done only once its payment is here', async () => {
    const h = setupHub()
    const { floor } = await register(h)
    const other = await waiter(h)
    const shift = await openShift(floor, 0)
    const { order } = await orderOfHundred(floor)
    h.slow()
    // Any event the hub already has and this device does not: it stands for the rescue's.
    h.rescued = (await other.floor.record('ItemAdded', order, itemData())).id
    let done = false
    const rescue = floor.resolveHeldPayment(shift, newId(), 'record', 'Sí pagó').then(() => {
      done = true
    })
    await advance(1_000)
    expect(done).toBe(false)
    h.answer()
    await until(() => done)
    await rescue
    expect((await locals(floor)).some((l) => l.event.id === h.rescued)).toBe(true)
  })
})

describe('a discount replaced by another', () => {
  /** An order with 10 % on everything and then one more product, and the 10 % on all of it. */
  async function discounted(h: Hub) {
    const { floor } = await register(h, [...CASHIER, 'apply_discount'])
    await openShift(floor, 0)
    const { order } = await orderOfHundred(floor)
    const first = discountData(
      stateOf(h, order),
      { scope: 'order', rule: 'percent', points: 1000 },
      newId(),
    )
    if (!first.ok) throw new Error(first.reason)
    confirmed(await send(floor, 'DiscountApplied', order, first.data, { reason: 'Promo' }))
    await floor.record('ItemAdded', order, itemData({ unit_price: 50_000, name: 'Vino' }))
    await until(() => noPending(floor))
    const again = reapplyDiscount(stateOf(h, order), first.data.discount_id, newId())
    if (!again.ok) throw new Error(again.reason)
    const replace = (data = again.data) =>
      floor.replaceDiscount(
        order,
        { discountId: first.data.discount_id, reason: 'Reaplicar sobre todo' },
        { data, reason: 'Promo' },
      )
    const here = async () => Object.keys((await floor.sync?.order(order))?.discounts ?? {})
    const there = () => Object.keys(stateOf(h, order).discounts)
    return { floor, order, first: first.data, again: again.data, replace, here, there }
  }

  it('leaves only the new one', async () => {
    const h = setupHub()
    const d = await discounted(h)
    const r = confirmed(await outcome(d.replace()))
    expect([r.removed.status, r.given.status]).toEqual(['fulfilled', 'fulfilled'])
    expect(d.there()).toEqual([d.again.discount_id])
    expect(await d.here()).toEqual([d.again.discount_id])
  })

  it('without an answer in time it is one discount here and, when it answers, one there', async () => {
    const h = setupHub()
    const d = await discounted(h)
    h.slow()
    const r = confirmed(await outcome(d.replace()))
    expect(r.removed.status === 'rejected' && r.removed.reason).toBeInstanceOf(NotConfirmedError)
    expect(r.given.status === 'rejected' && r.given.reason).toBeInstanceOf(NotConfirmedError)
    expect(await d.here()).toEqual([d.again.discount_id])
    h.answer()
    await until(() => noPending(d.floor))
    expect(d.there()).toEqual([d.again.discount_id])
    expect(await d.here()).toEqual([d.again.discount_id])
  })

  it('the removal refused or set aside: the original stays alone', async () => {
    for (const quarantine of [false, true]) {
      const h = setupHub()
      const d = await discounted(h)
      if (quarantine) h.review = () => true
      else for (const g of h.grants.values()) g.permissions = ['take_order']
      const r = confirmed(await outcome(d.replace()))
      expect([r.removed.status, r.given.status]).toEqual(['rejected', 'rejected'])
      expect(d.there()).toEqual([d.first.discount_id])
      expect(await d.here()).toEqual([d.first.discount_id])
    }
  })

  it('only the new one refused: it says which, to give the original back', async () => {
    const h = setupHub()
    const d = await discounted(h)
    const wrong = d.again.amounts.map((a) => ({ ...a, amount: a.amount + 500 }))
    const r = confirmed(await outcome(d.replace({ ...d.again, amounts: wrong })))
    expect(r.removed.status).toBe('fulfilled')
    expect(r.given.status === 'rejected' && r.given.reason).toBeInstanceOf(RejectedError)
    expect(d.there()).toEqual([])
  })
})
