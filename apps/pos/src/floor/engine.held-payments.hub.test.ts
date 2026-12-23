import 'fake-indexeddb/auto'
import { newId, orderTaxes, orderTotals, reapplyDiscount } from '@pos/core'
import { type Channel, type DeviceMessage, FloorSync, type Handlers } from '@pos/sync'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { setupPrinting } from '../../../hub/src/printing/printing-setup'
import { cashPayment, setAsideHere } from './checks'
import {
  type Device,
  Floor,
  NotConfirmedError,
  RejectedError,
  type Session,
  SetAsideError,
} from './engine'
import { movedFrom } from './order'
import { DeviceDatabase } from './store'
import { itemData, testCatalog } from './testing'

// Money set aside by the real hub (its access control, its sync and its rescue route) seen from
// the app engine: the session the hub no longer knows, the reload with the payment held, the rescue
// from the check, charging the same money again afterwards, and cuts around the two events of a
// reapplied discount.

type Message = { type: string; events?: { id: string; type: string }[] }

function world() {
  const t = setupPrinting()
  const floorSync = new FloorSync(t.hub, t.access.authenticate)
  const net = {
    /** The hub the next connections reach; a restore replaces it. */
    sync: floorSync,
    /** Sees every message of a device before the hub; it may answer for the network. */
    intercept: null as
      | ((m: Message, link: { forward(m: Message): void; cut(): void }) => boolean)
      | null,
    open() {
      return (handlers: Handlers): Channel => {
        let link: ReturnType<FloorSync['connect']> | null = null
        let closed = false
        const cut = () => {
          if (closed) return
          closed = true
          link?.close()
          setTimeout(() => handlers.onClose?.())
        }
        setTimeout(() => {
          if (closed) return
          link = net.sync.connect((msg) => {
            const copy = JSON.parse(JSON.stringify(msg))
            setTimeout(() => {
              if (!closed) handlers.onMessage(copy)
            })
          })
          handlers.onOpen()
        })
        const forward = (m: Message) =>
          link?.receive(JSON.parse(JSON.stringify(m)) as DeviceMessage)
        return {
          send: (m) => {
            if (closed || !link) return
            if (net.intercept?.(m as unknown as Message, { forward, cut })) return
            forward(m as unknown as Message)
          },
          close: () => {
            closed = true
            link?.close()
          },
        }
      }
    },
  }
  let rescuing = false
  const { receiveBatch, recordAudit } = t.hub
  t.hub.receiveBatch = (connection, events, resent) => {
    const r = receiveBatch.call(t.hub, connection, events, resent)
    // biome-ignore lint/complexity/useLiteralKeys: it is private
    if (rescuing) floorSync['broadcast'](r.acceptedEvents)
    return r
  }
  t.hub.recordAudit = (event) => {
    const saved = recordAudit.call(t.hub, event)
    // biome-ignore lint/complexity/useLiteralKeys: it is private
    if (rescuing) floorSync['broadcast']([saved])
    return saved
  }
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      // As `main.ts` wires it: what the rescue saves goes out to the connected devices.
      rescuing = url.endsWith('/held-payments/resolve')
      const r = await t.app.inject({
        method: (init?.method ?? 'GET') as 'GET',
        url,
        headers: init?.headers as Record<string, string>,
        payload: init?.body as string | undefined,
        remoteAddress: '10.0.0.20',
      })
      rescuing = false
      return new Response(r.statusCode === 204 ? null : r.body, {
        status: r.statusCode,
        headers: { 'content-type': 'application/json' },
      })
    }),
  )
  return { t, net, floorSync }
}
type World = ReturnType<typeof world>

const floors: Floor[] = []
const databases: DeviceDatabase[] = []
afterEach(async () => {
  for (const f of floors.splice(0)) f.simulateOffline(true)
  await new Promise((r) => setImmediate(r))
  for (const d of databases.splice(0)) await d.delete()
  vi.unstubAllGlobals()
})

const until = (condition: () => unknown) =>
  vi.waitFor(async () => expect(await condition()).toBeTruthy(), { timeout: 10_000, interval: 20 })

/** A register with the cashier signed in; `reload` opens the app again with a new session. */
async function register(
  w: World,
  name = 'Caja 1',
  who: 'cashier' | 'waiter' = 'cashier',
  type: 'register' | 'waiter' = 'register',
) {
  const { token, connection } = w.t.pair(type, name)
  const db = new DeviceDatabase(`held-${newId()}`)
  databases.push(db)
  const device: Device = { deviceId: connection.deviceId, token, name, type }
  await db.saveSetting('device', device)
  await db.saveSetting('catalog', testCatalog())
  const signIn = async () => {
    const r = w.t.signIn(connection, who) as unknown as Session
    const session: Session = {
      sessionId: r.sessionId,
      secret: r.secret,
      user: r.user,
      permissions: r.permissions,
      lastUsed: Date.now(),
    }
    await db.saveSetting('session', session)
    return session
  }
  const start = async () => {
    const floor = new Floor({ db, open: w.net.open() })
    floors.push(floor)
    await floor.load()
    await until(() => floor.snapshot().connection === 'connected')
    return floor
  }
  let session = await signIn()
  let floor = await start()
  return {
    device,
    get floor() {
      return floor
    },
    get session() {
      return session
    },
    /** The app is closed and opened again, and the person signs in again. */
    async reload() {
      floor.simulateOffline(true)
      session = await signIn()
      floor = await start()
      return floor
    },
  }
}
type Register = Awaited<ReturnType<typeof register>>

const one = <T>(x: T | undefined): T => {
  if (x === undefined) throw new Error('Nothing held')
  return x
}
const settled = (f: Floor) => until(() => f.snapshot().pendingList === 0)
const locals = async (f: Floor) => (await f.sync?.locals()) ?? []
const stateOf = (w: World, id: string) => {
  const s = w.t.hub.order(id)
  if (!s) throw new Error('order missing')
  return s
}
const paidHere = (order: Parameters<typeof orderTotals>[0] | null | undefined) =>
  order ? orderTotals(order).paid : 0
const paidOf = (w: World, id: string) => orderTotals(stateOf(w, id)).paid

async function orderOf(f: Floor, price = 100_000) {
  const order = newId()
  await f.record('OrderOpened', order, { channel: 'takeout', table_id: null, guests: 2 })
  await f.record('ItemAdded', order, itemData({ unit_price: price }))
  await settled(f)
  return order
}

const nequi = (shift: string, amount: number, check: string | null = null) => ({
  payment_id: newId(),
  check_id: check,
  register_shift_id: shift,
  method: 'nequi' as const,
  amount,
  tip: 0,
  tendered: null,
  change: null,
  rounding_adjustment: 0,
  rounding: null,
  cardTerminal: null,
  charge_reference: null,
})

/** The hub forgets the session just before the next money event reaches it. */
function forgetSessionOnMoney(w: World, r: Register) {
  w.net.intercept = (m) => {
    if (m.type === 'push' && m.events?.some((e) => e.type === 'PaymentRecorded')) {
      w.t.db.prepare('DELETE FROM sessions WHERE id = ?').run(r.session.sessionId)
      w.net.intercept = null
    }
    return false
  }
}

/** Charges with a session the hub forgot: it is set aside, and the person signs in again. */
async function setAside(w: World, r: Register, order: string, payment: ReturnType<typeof nequi>) {
  forgetSessionOnMoney(w, r)
  await expect(r.floor.recordConfirmed('PaymentRecorded', order, payment)).rejects.toBeInstanceOf(
    SetAsideError,
  )
  return r.reload()
}

async function heldOf(f: Floor, shift: string, order: string) {
  const status = await f.registerStatus(shift)
  return status.held_payments.filter((h) => h.order_id === order)
}
const resolve = (
  f: Floor,
  shift: string,
  held: { event_id: string; content_hash?: string },
  action: 'record' | 'discard' = 'record',
) => f.resolveHeldPayment(shift, held.event_id, action, 'El cliente sí pagó', held.content_hash)

const reasonOf = async (job: Promise<unknown>) =>
  job.then(
    () => null,
    (e: unknown) => (e instanceof RejectedError ? e.reason : (e as Error).message),
  )

describe('a payment set aside by the real hub for an unknown session', () => {
  it('survives the reload, is recorded from the check, and the same money cannot go in again', async () => {
    const w = world()
    const r = await register(w)
    const shift = await r.floor.openShift(0)
    const order = await orderOf(r.floor)
    const payment = nequi(shift, 100_000)

    const floor = await setAside(w, r, order, payment)
    expect(setAsideHere(await locals(floor))).toMatchObject([
      { order_id: order, payment_id: payment.payment_id, amount: 100_000 },
    ])
    const held = await heldOf(floor, shift, order)
    expect(held).toMatchObject([{ kind: 'quarantined', reason: 'unknown_session' }])
    expect(paidOf(w, order)).toBe(0)

    const done = await resolve(floor, shift, one(held[0]))
    expect(done).toMatchObject({ status: 'recorded', conflict: null })
    // It is already here when the call returns: the order owes nothing.
    expect((await locals(floor)).some((l) => l.event.id === done.event_id)).toBe(true)
    expect((await floor.sync?.order(order))?.payments[payment.payment_id]).toBeDefined()
    expect(setAsideHere(await locals(floor))).toEqual([])
    expect(await heldOf(floor, shift, order)).toEqual([])

    expect(
      await reasonOf(floor.recordConfirmed('PaymentRecorded', order, nequi(shift, 100_000))),
    ).toBe('payment_exceeds_balance')
    expect(await reasonOf(floor.recordConfirmed('PaymentRecorded', order, payment))).not.toBeNull()
    await expect(resolve(floor, shift, one(held[0]))).rejects.toThrow('ya no está retenido')
    expect(paidOf(w, order)).toBe(100_000)
  })

  it('discarded, it is charged again once; this device still remembers it as set aside', async () => {
    const w = world()
    const r = await register(w)
    const shift = await r.floor.openShift(0)
    const order = await orderOf(r.floor)
    const floor = await setAside(w, r, order, nequi(shift, 100_000))
    const [held] = await heldOf(floor, shift, order)

    expect(await resolve(floor, shift, one(held), 'discard')).toMatchObject({ status: 'discarded' })
    expect(await heldOf(floor, shift, order)).toEqual([])
    // Only the hub knows it was discarded: offline, the check still blocks on this.
    expect(setAsideHere(await locals(floor))).toHaveLength(1)
    await floor.recordConfirmed('PaymentRecorded', order, nequi(shift, 100_000))
    expect(paidOf(w, order)).toBe(100_000)
  })

  it('two on the same check are resolved one by one', async () => {
    const w = world()
    const r = await register(w)
    const shift = await r.floor.openShift(0)
    const order = await orderOf(r.floor)
    await setAside(w, r, order, nequi(shift, 30_000))
    const floor = await setAside(w, r, order, nequi(shift, 20_000))
    const both = await heldOf(floor, shift, order)
    expect(both.map((h) => h.amount).sort()).toEqual([20_000, 30_000])

    await resolve(floor, shift, one(both[0]))
    expect(await heldOf(floor, shift, order)).toMatchObject([{ event_id: one(both[1]).event_id }])
    expect(setAsideHere(await locals(floor))).toHaveLength(1)
    await resolve(floor, shift, one(both[1]))
    expect(await heldOf(floor, shift, order)).toEqual([])
    expect(setAsideHere(await locals(floor))).toEqual([])
    expect(paidOf(w, order)).toBe(50_000)
  })

  it('of one part of a split bill, it is recorded on that part', async () => {
    const w = world()
    const r = await register(w)
    const shift = await r.floor.openShift(0)
    const order = await orderOf(r.floor)
    const [first, second] = [newId(), newId()]
    await r.floor.record('CheckSplit', order, {
      checks: [first, second].map((check_id, i) => ({
        check_id,
        name: `Cuenta ${i + 1}`,
        items: [],
        amount: 50_000,
        suggested_tip: 0,
      })),
    })
    await settled(r.floor)
    const floor = await setAside(w, r, order, nequi(shift, 50_000, first))
    const [held] = await heldOf(floor, shift, order)
    const done = await resolve(floor, shift, one(held))
    expect(done.conflict).toBeNull()
    expect(Object.values(stateOf(w, order).payments).map((p) => p.checkId)).toEqual([first])
    expect(
      await reasonOf(floor.recordConfirmed('PaymentRecorded', order, nequi(shift, 50_000, first))),
    ).not.toBeNull()
    await floor.recordConfirmed('PaymentRecorded', order, nequi(shift, 50_000, second))
    expect(paidOf(w, order)).toBe(100_000)
  })

  it('a rescue whose answer is lost is not recorded twice by trying again', async () => {
    const w = world()
    const r = await register(w)
    const shift = await r.floor.openShift(0)
    const order = await orderOf(r.floor)
    const floor = await setAside(w, r, order, nequi(shift, 100_000))
    const [held] = await heldOf(floor, shift, order)
    const real = globalThis.fetch
    let lost = false
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      const answer = await real(url, init)
      if (url.endsWith('/held-payments/resolve') && !lost) {
        lost = true
        throw new TypeError('network down')
      }
      return answer
    })
    await expect(resolve(floor, shift, one(held))).rejects.toThrow('No hay conexión')
    await expect(resolve(floor, shift, one(held))).rejects.toThrow('ya no está retenido')
    await until(async () => setAsideHere(await locals(floor)).length === 0)
    expect(paidOf(w, order)).toBe(100_000)
    expect(Object.keys(stateOf(w, order).payments)).toHaveLength(1)
  })

  it('in cash, what was recorded from the check counts once in the drawer', async () => {
    const w = world()
    const r = await register(w)
    const shift = await r.floor.openShift(10_000)
    const order = await orderOf(r.floor)
    const c = cashPayment(
      { balance: 100_000, amount: 100_000, tip: 0, tendered: 100_000 },
      {
        paymentMethods: ['cash'],
        suggestedTip: 1000,
        roundingMode: 'half_up',
        cashRounding: 100,
        cashRoundingMode: 'nearest_half_down',
        printsPreBill: false,
      },
    )
    const payment = {
      ...nequi(shift, 100_000),
      method: 'cash' as const,
      tendered: 100_000,
      change: c.change,
      rounding_adjustment: c.adjustment,
      rounding: c.rounding,
    }
    forgetSessionOnMoney(w, r)
    await expect(r.floor.recordConfirmed('PaymentRecorded', order, payment)).rejects.toBeInstanceOf(
      SetAsideError,
    )
    const floor = await r.reload()
    const [held] = await heldOf(floor, shift, order)
    expect(held).toMatchObject({ method: 'cash', amount: 100_000 })
    await resolve(floor, shift, one(held))
    const payments = w.t.db
      .prepare("SELECT COUNT(*) AS n FROM events WHERE type = 'PaymentRecorded'")
      .get()
    expect(payments?.n).toBe(1)
  })
})

describe('what the real hub says of an order before its money moves', () => {
  it('another register sees what is set aside, and if it can still be recorded', async () => {
    const w = world()
    const r = await register(w)
    const shift = await r.floor.openShift(0)
    const order = await orderOf(r.floor)
    const floor = await setAside(w, r, order, nequi(shift, 100_000))
    const other = await register(w, 'Caja 2')
    await other.floor.openShift(0)
    await settled(other.floor)

    expect(await other.floor.orderMoney(order)).toMatchObject({
      held: [{ shift_id: shift, amount: 100_000, shift_open: true }],
      behind: false,
    })
    const [held] = await heldOf(floor, shift, order)
    await resolve(floor, shift, one(held))
    await until(async () => paidHere(await other.floor.sync?.order(order)) === 100_000)
    expect(await other.floor.orderMoney(order)).toEqual({ held: [], stopped: false, behind: false })
  })

  it('money the hub has and this device does not yet is said to be on its way', async () => {
    const w = world()
    const r = await register(w)
    const shift = await r.floor.openShift(0)
    const order = await orderOf(r.floor)
    const other = await register(w, 'Caja 2')
    const shift2 = await other.floor.openShift(0)
    await settled(other.floor)
    const sync = one(r.floor.sync ?? undefined)
    const receive = sync.receive.bind(sync)
    const late: Parameters<typeof receive>[0][] = []
    sync.receive = (m) => {
      if (m.type !== 'new') return receive(m)
      late.push(m)
      return Promise.resolve()
    }
    await other.floor.recordConfirmed('PaymentRecorded', order, nequi(shift2, 40_000))
    await until(() => late.length > 0)
    expect(await r.floor.orderMoney(order)).toEqual({ held: [], stopped: false, behind: true })
    for (const m of late) await receive(m)
    expect(await r.floor.orderMoney(order)).toEqual({ held: [], stopped: false, behind: false })
    expect(shift).not.toBe(shift2)
  })
})

describe('a reapplied discount with the network or the hub cut around its two events', () => {
  async function discounted(w: World) {
    const r = await register(w)
    await r.floor.openShift(0)
    const order = await orderOf(r.floor)
    const itemId = Object.keys(stateOf(w, order).items)[0] as string
    const discount = (amount: number) => ({
      discount_id: newId(),
      scope: 'order' as const,
      rule: 'value' as const,
      value: amount,
      unit_count: null,
      amounts: [{ item_id: itemId, amount }],
    })
    const first = discount(10_000)
    await r.floor.recordConfirmed('DiscountApplied', order, first, { reason: 'Promo' })
    const next = discount(15_000)
    const replace = () =>
      r.floor.replaceDiscount(
        order,
        { discountId: first.discount_id, reason: 'Reaplicar sobre todo' },
        { data: next, reason: 'Promo' },
      )
    const there = () => Object.keys(stateOf(w, order).discounts)
    return { r, order, first, next, replace, there }
  }
  const isReplacement = (m: Message) =>
    m.type === 'push' && m.events?.[0]?.type === 'DiscountRemoved'

  it('the hub takes the first and dies: on return the second goes, and only it stays', async () => {
    const w = world()
    const d = await discounted(w)
    let cuts = 0
    w.net.intercept = (m, link) => {
      if (!isReplacement(m) || cuts > 0) return false
      cuts++
      link.forward({ ...m, events: (m.events ?? []).slice(0, 1) } as Message)
      link.cut()
      return true
    }
    const r = await d.replace()
    expect(cuts).toBe(1)
    expect([r.removed.status, r.given.status]).toEqual(['fulfilled', 'fulfilled'])
    expect(d.there()).toEqual([d.next.discount_id])
    expect(Object.keys((await d.r.floor.sync?.order(d.order))?.discounts ?? {})).toEqual([
      d.next.discount_id,
    ])
  })

  it('the pair delivered twice leaves one discount', async () => {
    const w = world()
    const d = await discounted(w)
    w.net.intercept = (m, link) => {
      if (isReplacement(m)) link.forward(m)
      return false
    }
    await d.replace()
    expect(d.there()).toEqual([d.next.discount_id])
  })

  it('saved with the network down and the app reloaded: both arrive on return', async () => {
    const w = world()
    const d = await discounted(w)
    d.r.floor.simulateOffline(true)
    const events = d.r.floor.replaceDiscount(
      d.order,
      { discountId: d.first.discount_id, reason: 'Reaplicar sobre todo' },
      { data: d.next, reason: 'Promo' },
      0,
    )
    const r = await events
    expect([r.removed.status, r.given.status]).toEqual(['rejected', 'rejected'])
    expect(d.there()).toEqual([d.first.discount_id])
    d.r.floor.simulateOffline(false)
    await settled(d.r.floor)
    await until(() => d.there()[0] === d.next.discount_id)
    expect(d.there()).toEqual([d.next.discount_id])
  })
})

describe('a percentage reapplied while another device changes the order', () => {
  async function tenPercent(w: World) {
    const r = await register(w)
    const other = await register(w, 'Ana', 'waiter', 'waiter')
    const order = await orderOf(r.floor)
    const itemId = Object.keys(stateOf(w, order).items)[0] as string
    const first = {
      discount_id: newId(),
      scope: 'order' as const,
      rule: 'percent' as const,
      value: 1000,
      unit_count: null,
      amounts: [{ item_id: itemId, amount: 10_000 }],
    }
    await r.floor.recordConfirmed('DiscountApplied', order, first, { reason: 'Promo' })
    await r.floor.recordConfirmed('ItemAdded', order, itemData({ unit_price: 50_000 }))
    await until(async () => Object.keys((await other.floor.sync?.order(order))?.items ?? {})[1])
    /** Each time the discount goes out, the other device adds one more of these first. */
    const meanwhile = (...prices: number[]) => {
      w.net.intercept = (m, link) => {
        const goes = m.type === 'push' && m.events?.some((e) => e.type === 'DiscountApplied')
        const price = goes ? prices.shift() : undefined
        if (price === undefined) return false
        void other.floor
          .recordConfirmed('ItemAdded', order, itemData({ unit_price: price }))
          .then(() => link.forward(m))
        return true
      }
    }
    const d = one((await r.floor.sync?.order(order))?.discounts[first.discount_id])
    /** As the check does it, with what this device sees. */
    const reapply = async () => {
      const here = one((await r.floor.sync?.order(order)) ?? undefined)
      const again = reapplyDiscount(here, d.id, newId())
      if (!again.ok) throw new Error(again.reason)
      return r.floor.replaceDiscount(
        order,
        { discountId: d.id, reason: 'Reaplicar sobre todo' },
        { data: again.data, reason: 'Promo' },
      )
    }
    const there = () => Object.values(stateOf(w, order).discounts)
    return { r, order, first, d, meanwhile, reapply, there }
  }

  it('is given on the order as it ended up: 10 % of 170.000', async () => {
    const w = world()
    const x = await tenPercent(w)
    x.meanwhile(20_000)
    const { removed, given } = await x.reapply()
    expect(removed.status).toBe('fulfilled')
    expect(
      await reasonOf(
        given.status === 'rejected' ? Promise.reject(given.reason) : Promise.resolve(),
      ),
    ).toBe('discount_mismatch')
    // The original as it was is refused too: its amounts are not 10 % of what there is now.
    expect(
      await reasonOf(
        x.r.floor.recordConfirmed(
          'DiscountApplied',
          x.order,
          { ...x.first, discount_id: newId() },
          { reason: 'Promo' },
        ),
      ),
    ).toBe('discount_mismatch')
    expect(x.there()).toEqual([])

    expect(await x.r.floor.giveDiscountAgain(x.order, x.d)).toEqual({
      amount: 17_000,
      fixed: false,
    })
    expect(x.there()).toMatchObject([{ rule: 'percent', value: 1000 }])
    expect(orderTotals(stateOf(w, x.order)).net).toBe(153_000)
  })

  it('changed once more, it stays as a fixed value for what it took off', async () => {
    const w = world()
    const x = await tenPercent(w)
    x.meanwhile(20_000, 30_000)
    await x.reapply()
    expect(await x.r.floor.giveDiscountAgain(x.order, x.d)).toEqual({ amount: 10_000, fixed: true })
    expect(x.there()).toMatchObject([{ rule: 'value', value: 10_000 }])
    expect(orderTotals(stateOf(w, x.order)).net).toBe(190_000)
    // The tax is of what is charged: 190.000 with the 8 % included.
    expect(orderTaxes(stateOf(w, x.order))).toMatchObject([{ base: 175_926, tax: 14_074 }])
  })

  it('any other failure is thrown, and nothing else is given', async () => {
    const w = world()
    const x = await tenPercent(w)
    x.meanwhile(20_000)
    await x.reapply()
    const failed = new Error('IndexedDB failed')
    const save = vi.spyOn(x.r.floor, 'recordConfirmed').mockRejectedValue(failed)
    await expect(x.r.floor.giveDiscountAgain(x.order, x.d)).rejects.toBe(failed)
    expect(save).toHaveBeenCalledOnce()
    expect(x.there()).toEqual([])
  })
})

describe('products that the hub does not let move to a free table', () => {
  async function moving(w: World) {
    const r = await register(w)
    const shift = await r.floor.openShift(0)
    const order = await orderOf(r.floor)
    await setAside(w, r, order, nequi(shift, 100_000))
    // A waiter: without the permission to cancel an order.
    const ana = await register(w, 'Ana', 'waiter', 'waiter')
    await until(() => ana.floor.sync?.order(order))
    const table = newId()
    const target = newId()
    const move = async () => {
      const here = one((await ana.floor.sync?.order(order)) ?? undefined)
      await ana.floor.record('OrderOpened', target, {
        channel: 'dine_in',
        table_id: table,
        guests: 0,
      })
      return ana.floor.recordConfirmed(
        'ItemsMoved',
        order,
        { target_order_id: target, items: Object.values(here.items).map(movedFrom) },
        { related: [target] },
        1_000,
      )
    }
    return { ana, order, table, target, move }
  }

  it('the waiter is told only that the check waits', async () => {
    const w = world()
    const x = await moving(w)
    expect(await x.ana.floor.orderMoney(x.order)).toEqual({
      held: [],
      stopped: true,
      behind: false,
    })
  })

  it('nothing is canceled by itself; the waiter frees the table', async () => {
    const w = world()
    const x = await moving(w)
    expect(await reasonOf(x.move())).toBe('money_held')
    await x.ana.reload()
    expect(w.t.hub.order(x.target)?.status).toBe('open')
    await x.ana.floor.recordConfirmed('OrderCanceled', x.target, {}, { reason: 'Se fueron' })
    expect(w.floorSync.hasOpenOrder(x.table)).toBe(false)
  })

  it('refused when the network is back: whoever waited for the answer is told', async () => {
    const w = world()
    const x = await moving(w)
    x.ana.floor.simulateOffline(true)
    const late = await x.move().catch((e) => e)
    expect(late).toBeInstanceOf(NotConfirmedError)
    x.ana.floor.simulateOffline(false)
    expect(await reasonOf(late.later())).toBe('money_held')
    expect((await x.ana.floor.sync?.order(x.target))?.status).toBe('open')
    expect(Object.keys(stateOf(w, x.order).items)).toHaveLength(1)
  })
})

describe('the real hub restored from a copy while the register keeps working', () => {
  /** Takes the hub back to what it had at `sequence`, as restoring a copy of that moment does. */
  function restore(w: World, sequence: number) {
    // The hub's log and its index, which the database does not let delete.
    w.t.db.exec('PRAGMA foreign_keys = OFF')
    for (const table of ['event_aggregates', 'events']) {
      const triggers = w.t.db
        .prepare("SELECT name FROM sqlite_schema WHERE type = 'trigger' AND tbl_name = ?")
        .all(table)
      for (const { name } of triggers) w.t.db.exec(`DROP TRIGGER ${String(name)}`)
      w.t.db.prepare(`DELETE FROM ${table} WHERE sequence > ?`).run(sequence)
    }
    w.t.db.exec('PRAGMA foreign_keys = ON')
    w.t.db.exec('UPDATE quarantined_events SET resolved_at = NULL')
    const hub = w.t.createHub(newId())
    w.net.sync = new FloorSync(hub, w.t.access.authenticate)
    return hub
  }

  it('the confirmed payment goes back once, and what is recorded before `welcome` waits', async () => {
    const w = world()
    const r = await register(w)
    const shift = await r.floor.openShift(0)
    const order = await orderOf(r.floor)
    const floor = await setAside(w, r, order, nequi(shift, 30_000))
    // The copy: the payment is still set aside, neither discarded nor charged again.
    const copied = Number(w.t.db.prepare('SELECT max(sequence) AS n FROM events').get()?.n)
    const [held] = await heldOf(floor, shift, order)
    await resolve(floor, shift, one(held), 'discard')
    const payment = nequi(shift, 100_000)
    await floor.recordConfirmed('PaymentRecorded', order, payment)
    await settled(floor)

    floor.simulateOffline(true)
    const hub = restore(w, copied)
    expect(orderTotals(one(hub.order(order) ?? undefined)).paid).toBe(0)
    let greet: (() => void) | null = null
    const sent: string[] = []
    // The greeting is held on its way: the channel is open and the hub has not answered.
    w.net.intercept = (m, link) => {
      sent.push(m.type)
      if (m.type !== 'hello' || greet) return false
      greet = () => link.forward(m)
      return true
    }
    floor.simulateOffline(false)
    await until(() => greet)
    await floor.record('ItemAdded', order, itemData({ unit_price: 10_000 }))
    await floor.sync?.ready()
    expect(sent).toEqual(['hello'])
    one((greet as (() => void) | null) ?? undefined)()
    await until(async () => (await floor.sync?.pendingList()) === 0)

    const after = one(hub.order(order) ?? undefined)
    expect(Object.keys(after.payments)).toEqual([payment.payment_id])
    expect(orderTotals(after).paid).toBe(100_000)
    expect(Object.keys(after.items)).toHaveLength(2)
    expect((await locals(floor)).filter((l) => l.status === 'rejected')).toEqual([])
    // The one discarded before the copy was taken is all the hub has turned down.
    expect(w.t.db.prepare('SELECT reason FROM rejected_events').all()).toMatchObject([
      { reason: 'discarded' },
    ])
  })
})
