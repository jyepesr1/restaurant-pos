import {
  applyEvent,
  newId,
  type OrderEvent,
  type OrderState,
  type RecordRow,
  roundSigned,
} from '@pos/core'
import fc from 'fast-check'
import { beforeAll, describe, expect, it } from 'vitest'
import { shuffle } from '../../../packages/core/src/testing/freeze'
import { inRestaurant } from './cloud'
import { settleStock } from './consumption'
import { lockCounter, saveRecords } from './records'
import { inventoryWorld, KG } from './testing/inventory'
import { kitchenWorld, later, ledgerMatches, Register } from './testing/kitchen'
import { createWorld, SEED, type World } from './testing/world'

// An independent count of what a service takes from the stock (docs/DINERO.md, C1 to C30), written
// without `orderMovements`: the test keeps its own lines, recipes and stock while it makes the
// register PC's events, and the cloud has to end with the same, per warehouse, ingredient and type.
// The recipes and the station's warehouse change in the middle of the service, and the inventory is
// turned off and on again.

let m: World
beforeAll(async () => {
  m = await createWorld()
})

type Frac = { n: bigint; d: bigint }
type Uses = Map<string, Frac>
const sum = (a: Frac | undefined, b: Frac): Frac =>
  a ? { n: a.n * b.d + b.n * a.d, d: a.d * b.d } : b
const round = (f: Frac, units: number) => Number(roundSigned(f.n * BigInt(units), f.d))
const same = (a?: Frac, b?: Frac) =>
  a === undefined || b === undefined ? a === b : a.n * b.d === b.n * a.d

/** quantity × 10000 / (10000 − waste), in thousandths. */
const gross = (quantity: number, waste: number): Frac => ({
  n: BigInt(quantity) * 10_000n,
  d: BigInt(10_000 - waste),
})

const [FLOUR, CHEESE, TOMATO] = [newId(), newId(), newId()]
const [PIZZA, SALAD, EXTRA, LESS] = [newId(), newId(), newId(), newId()]

interface Menu {
  flour: number
  cheese: number
  yield: number
  sauce: number
  tomato: number
  active: number
}

/** What one unit takes, by hand. */
function perUnit(menu: Menu, product: string, mods: readonly string[]): Uses {
  const out: Uses = new Map()
  const put = (id: string, f: Frac) => out.set(id, sum(out.get(id), f))
  if (product === PIZZA && menu.active === 1) {
    const perDish = (f: Frac): Frac => ({ n: f.n * 1000n, d: f.d * BigInt(menu.yield) })
    put(FLOUR, perDish(gross(menu.flour, 0)))
    put(CHEESE, perDish(gross(menu.cheese, 1000)))
    // The sauce makes 500 g; a line of `sauce` thousandths takes that share of its tomato.
    const used = gross(menu.sauce, 0)
    const tomato = gross(menu.tomato, 500)
    put(TOMATO, perDish({ n: used.n * tomato.n, d: used.d * tomato.d * 500_000n }))
  }
  for (const id of mods) {
    if (id === EXTRA) put(CHEESE, gross(33_333, 700))
    if (id === LESS) put(CHEESE, gross(-150_000, 0))
  }
  return new Map([...out].filter(([, f]) => f.n > 0n))
}

interface Line {
  id: string
  product: string
  qty: number
  voided: number
  status: 'pending' | 'sent' | 'ready' | 'served' | 'voided'
  mods: string[]
  taken?: { menu: Menu; warehouse: string; used: Map<string, number>; exact: Uses }
  /** Units charged without sending them and not changed since: by an order's closing. */
  charged: number
  /** Of what was charged before the inventory was turned off: taken then, or never. */
  spent: number
  unspent: number
  /** Sent before it was on again: it does not move the stock any more. */
  dead?: boolean
}
interface Order {
  id: string
  status: 'open' | 'closed' | 'canceled'
  lines: Line[]
}

type Op = [number, number, number, number]
const opArb: fc.Arbitrary<Op> = fc.tuple(
  fc.constantFrom(
    ...[0, 1, 1, 1, 1, 2, 2, 2, 3, 3, 4, 4, 5, 6, 6, 7, 8, 8, 9, 10, 11, 11, 12, 12, 13, 14, 15],
    ...[16, 16, 17, 18],
  ),
  fc.nat(999),
  fc.nat(999),
  fc.nat(999),
)

async function service(ops: readonly Op[], deliver: Deliver) {
  const w = await inventoryWorld(m)
  const { restaurantId } = w.hub
  const register = new Register(m, w.hub)
  const main = (await w.read()).records.find(
    (r) => r.entity === 'warehouses' && r.location_id === w.hub.hub.locationId,
  )?.id as string
  const bar = newId()
  await w.edit('inventory.warehouse', { id: bar, name: 'Barra', active: true })

  let menu: Menu = {
    flour: 250_001,
    cheese: 120_000,
    yield: 1000,
    sauce: 80_000,
    tomato: 625_000,
    active: 1,
  }
  const sauceId = newId()
  const ids = { pizza: newId(), sauce: sauceId, extra: newId(), less: newId() }
  const stored = new Map<string, RecordRow>()
  const save = async (menuNow: Menu) => {
    const line = (id: string, quantity: number, waste: number, type = 'ingredient') => ({
      type,
      id,
      quantity,
      waste,
    })
    const recipe = (
      target: string,
      targetId: string | null,
      made: number,
      items: object[],
      active = 1,
    ): RecordRow => ({
      target,
      target_id: targetId,
      name: target === 'sub_recipe' ? 'Salsa' : null,
      unit: target === 'sub_recipe' ? 'g' : null,
      yield: made,
      items: JSON.stringify(items),
      active,
    })
    const wanted: [string, RecordRow][] = [
      [sauceId, recipe('sub_recipe', null, 500_000, [line(TOMATO, menuNow.tomato, 500)])],
      [
        ids.pizza,
        recipe(
          'product',
          PIZZA,
          menuNow.yield,
          [
            line(FLOUR, menuNow.flour, 0),
            line(CHEESE, menuNow.cheese, 1000),
            line(sauceId, menuNow.sauce, 0, 'sub_recipe'),
          ],
          menuNow.active,
        ),
      ],
      [ids.extra, recipe('modifier', EXTRA, 1000, [line(CHEESE, 33_333, 700)])],
      [ids.less, recipe('modifier', LESS, 1000, [line(CHEESE, -150_000, 0)])],
    ]
    const changes = wanted.filter(
      ([id, content]) => JSON.stringify(stored.get(id)) !== JSON.stringify(content),
    )
    await inRestaurant(m.sql, restaurantId, async (tx) => {
      await lockCounter(tx, restaurantId)
      await saveRecords(
        tx,
        restaurantId,
        changes.map(([id, content]) => ({
          entity: 'recipes',
          id,
          locationId: null,
          content,
          before: stored.get(id) ?? null,
          userId: null,
          origin: 'system',
          hubId: null,
          now: m.clock.now.toISOString(),
        })),
      )
    })
    for (const [id, content] of changes) stored.set(id, content)
  }
  later(m)
  await save(menu)

  const stock = new Map<string, number>()
  const totals = new Map<string, number>()
  let on = true
  const count = (warehouse: string, ingredient: string, type: string, quantity: number) => {
    if (!on) throw new Error('Nothing moves with the inventory off')
    const s = `${warehouse}:${ingredient}`
    stock.set(s, (stock.get(s) ?? 0) + quantity)
    const t = `${type}:${ingredient}`
    totals.set(t, (totals.get(t) ?? 0) + quantity)
  }

  let delivered = 0
  const orders: Order[] = []
  let linked: string | null = null
  const live = (l: Line) => l.qty - l.voided
  /** The units of a line that move the stock. */
  const own = (l: Line) => live(l) - l.spent - l.unspent
  /** Units that leave a line: the ones that move the stock first. Returns how many of those. */
  const leave = (l: Line, k: number) => {
    const of = own(l)
    const mine = Math.min(k, of)
    const unspent = Math.min(k - mine, l.unspent)
    const spent = k - mine - unspent
    l.unspent -= unspent
    l.spent -= spent
    // The last units are the first to leave: the ones charged stay.
    l.charged = Math.min(l.charged, of - mine)
    return { mine, unspent, spent }
  }
  /** One of them; below zero, from the last one back. */
  const pick = <T>(list: readonly T[], n: number): T | undefined =>
    n < 0 ? list.at(n) : list[n % (list.length || 1)]
  const open = () => orders.filter((o) => o.status === 'open')
  const sentLines = () =>
    open().flatMap((o) =>
      o.lines
        .filter((l) => ['sent', 'ready', 'served'].includes(l.status))
        .map((l) => [o, l] as const),
    )
  /** Takes `k` of the `of` units a line has out of what it used. */
  const takeOut = (l: Line, k: number, of: number) => {
    const out = new Map<string, number>()
    for (const [id, used] of l.taken?.used ?? []) {
      const kept = Number(roundSigned(BigInt(used) * BigInt(of - k), BigInt(of)))
      l.taken?.used.set(id, kept)
      out.set(id, used - kept)
    }
    return out
  }
  const giveBack = (warehouse: string, id: string, q: number, made: boolean) => {
    if (made) {
      count(warehouse, id, 'consumption', q)
      count(warehouse, id, 'waste', -q)
    } else count(warehouse, id, 'return', q)
  }
  /** Before its units are taken out of `voided` or `qty`. */
  const drop = (l: Line, k: number, made: boolean) => {
    const of = own(l)
    const { mine } = leave(l, k)
    if (l.taken && mine > 0)
      for (const [id, q] of takeOut(l, mine, of)) giveBack(l.taken.warehouse, id, q, made)
  }
  /** Takes a line for the first time, sent or charged: with the recipe of this moment. */
  const take = (l: Line, warehouse: string) => {
    if (l.taken || l.dead || own(l) === 0) return
    const exact = perUnit(menu, l.product, l.mods)
    const used = new Map<string, number>()
    for (const [id, f] of exact) {
      used.set(id, round(f, own(l)))
      count(warehouse, id, 'consumption', -(used.get(id) ?? 0))
    }
    l.taken = { menu, warehouse, used, exact }
    if (l.status === 'pending') charged++
  }
  /** Leaves a line with what its units take now. */
  const level = (l: Line, ids: Iterable<string>, exact: Uses, made: boolean) => {
    const t = l.taken
    if (!t) return
    for (const id of ids) {
      const used = t.used.get(id) ?? 0
      const next = exact.has(id) ? round(exact.get(id) as Frac, own(l)) : 0
      t.used.set(id, next)
      if (next > used) count(t.warehouse, id, 'consumption', used - next)
      else if (next < used) giveBack(t.warehouse, id, used - next, made)
    }
  }
  /** From here on, what there was is of before: what was sent, what was taken and what was not. */
  const freeze = () => {
    for (const l of orders.flatMap((x) => x.lines)) {
      if (l.status !== 'pending') l.dead = true
      else if (l.taken && [...l.taken.used.values()].some((q) => q !== 0)) {
        l.spent += own(l)
        frozen++
      } else l.unspent += Math.min(l.charged, own(l))
      l.taken = undefined
      l.charged = 0
    }
  }
  let frozen = 0
  let charged = 0
  const copy = (l: Line, itemEvent: Extract<OrderEvent, { type: 'ItemAdded' }>['data']) => {
    const { catalog_version: _v, price_channel_id: _p, ...rest } = itemEvent
    return {
      item: {
        ...rest,
        item_id: l.id,
        quantity: l.qty,
        modifiers: l.mods.map((id) => ({ modifier_id: id, name: 'Opción', extra_price: 0 })),
      },
      status: l.status,
      voided_quantity: l.voided,
      added_by: itemEvent.item_id && register.events[0] ? register.events[0].user_id : '',
    }
  }
  const added = new Map<string, Extract<OrderEvent, { type: 'ItemAdded' }>['data']>()

  let seen = 0
  /** Some devices say it was hours before, when the inventory was still off: only that changes. */
  const behind = (much: boolean) => {
    for (const e of register.events.slice(seen))
      if (much && e.type !== 'ItemsSent' && e.type !== 'OrderClosed')
        e.hub_estimated_time = new Date(Date.parse(e.received_at) - 11 * 60 * 60_000).toISOString()
    seen = register.events.length
  }
  for (const [kind, a, b, c] of ops) {
    behind((a + b + c) % 3 === 0)
    later(m)
    const o = pick(open(), a)
    if (kind === 0 || open().length === 0) {
      if (open().length < 4) orders.push({ id: register.open(), status: 'open', lines: [] })
    } else if (kind === 1 && o) {
      const product = b % 4 === 0 ? SALAD : PIZZA
      const mods = [[], [], [EXTRA], [LESS], [EXTRA, EXTRA], [EXTRA, LESS]][c % 6] as string[]
      const qty = 1 + (b % 4)
      const id = register.order(o.id, product, {
        quantity: qty,
        unit_price: 0,
        modifiers: mods.map((x) => ({ modifier_id: x, name: 'Opción', extra_price: 0 })),
      })
      added.set(id, (register.events.at(-1) as Extract<OrderEvent, { type: 'ItemAdded' }>).data)
      o.lines.push({
        ...{ id, product, qty, voided: 0, status: 'pending', mods },
        ...{ charged: 0, spent: 0, unspent: 0 },
      })
    } else if (kind === 2 && o) {
      const pending = o.lines.filter((l) => l.status === 'pending')
      if (pending.length === 0) continue
      const linkedStation = b % 2 === 0
      register.send(
        o.id,
        pending.map((l) => l.id),
        linkedStation ? w.ids.station : newId(),
      )
      const warehouse = linkedStation && linked ? linked : main
      for (const l of pending) {
        l.status = 'sent'
        if (!on) {
          l.dead = true
          continue
        }
        const more = l.unspent > 0
        l.unspent = 0
        if (l.taken && more) level(l, l.taken.exact.keys(), l.taken.exact, false)
        else take(l, warehouse)
      }
    } else if (kind === 3) {
      const found = pick(sentLines(), a)
      if (!found) continue
      const [order, l] = found
      const k = 1 + (b % live(l))
      const made = c % 2 === 0
      register.void(order.id, l.id, k, made)
      drop(l, k, made)
      l.voided += k
      if (l.voided === l.qty) l.status = 'voided'
    } else if (kind === 4) {
      const found = pick(sentLines(), a)
      if (!found) continue
      const [order, l] = found
      const mods = [[], [EXTRA], [LESS], [EXTRA, EXTRA], [EXTRA, LESS]][c % 5] as string[]
      register.change(order.id, l.id, mods)
      register.add(order.id, 'ChangesSent', { item_ids: [l.id], order_note: false })
      l.mods = mods
      const t = l.taken
      if (!t) continue
      const exact = perUnit(t.menu, l.product, mods)
      const changed = [...new Set([...t.exact.keys(), ...exact.keys()])].filter(
        (id) => !same(exact.get(id), t.exact.get(id)),
      )
      // The kitchen had it ready: what it does not have any more was used all the same.
      level(l, changed, exact, l.status === 'ready' || l.status === 'served')
      t.exact = exact
    } else if (kind === 5 && o && c % 2 === 0) {
      register.add(o.id, 'OrderCanceled', {}, { reason: 'Se fueron' })
      for (const l of o.lines)
        if (l.status !== 'voided') drop(l, live(l), l.status === 'ready' || l.status === 'served')
      o.status = 'canceled'
    } else if ((kind === 6 || kind === 7) && o) {
      const target = pick(
        open().filter((x) => x !== o),
        b,
      )
      if (!target) continue
      const merge = kind === 7
      const moving = merge
        ? o.lines
        : o.lines.filter((l, i) => l.status !== 'voided' && (i + c) % 2 === 0)
      if (moving.length === 0) continue
      const items = moving.map((l) => copy(l, added.get(l.id) as never))
      if (merge)
        register.add(target.id, 'OrdersMerged', { source_order_id: o.id, items } as never, {
          related: [o.id],
        })
      else
        register.add(o.id, 'ItemsMoved', { target_order_id: target.id, items } as never, {
          related: [target.id],
        })
      target.lines.push(...moving)
      o.lines = o.lines.filter((l) => !moving.includes(l))
      if (merge) o.status = 'canceled'
    } else if (kind === 8 && o) {
      const l = pick(
        o.lines.filter((x) => x.status !== 'voided' && live(x) > 1),
        b,
      )
      if (!l) continue
      const k = 1 + (c % (live(l) - 1))
      const id = newId()
      register.add(o.id, 'ItemSplit', { item_id: l.id, new_item_id: id, quantity: k })
      const [of, had] = [own(l), l.charged]
      const { mine, unspent, spent } = leave(l, k)
      const used = l.taken && mine > 0 ? takeOut(l, mine, of) : new Map<string, number>()
      const taken = l.taken && { ...l.taken, used }
      l.qty -= k
      added.set(id, { ...(added.get(l.id) as never as object), item_id: id } as never)
      o.lines.push({
        ...l,
        id,
        qty: k,
        voided: 0,
        mods: [...l.mods],
        taken,
        unspent,
        spent,
        charged: had - l.charged,
      })
    } else if (kind === 9 || kind === 10 || kind === 15) {
      const [from, to, type] =
        kind === 9
          ? ([['sent'], 'ready', 'ItemReady'] as const)
          : kind === 10
            ? ([['sent', 'ready'], 'served', 'ItemServed'] as const)
            : ([['ready', 'served'], 'sent', 'ItemReturnedToQueue'] as const)
      const found = pick(
        sentLines().filter(([, l]) => (from as readonly string[]).includes(l.status)),
        a,
      )
      if (!found) continue
      register.add(found[0].id, type, { item_ids: [found[1].id] })
      found[1].status = to
    } else if (kind === 11 && o) {
      register.add(o.id, 'OrderClosed', {})
      o.status = 'closed'
      // What nobody sent is sold too: from the warehouse of the only station there is.
      for (const l of o.lines)
        if (l.status === 'pending') {
          if (on) take(l, linked ?? main)
          l.charged = own(l)
          if (!on) l.unspent += own(l)
        }
    } else if (kind === 12) {
      const closed = pick(
        orders.filter((x) => x.status === 'closed'),
        a,
      )
      if (!closed) continue
      register.add(closed.id, 'OrderReopened', {}, { reason: 'Faltaba algo' })
      closed.status = 'open'
    } else if (kind === 13) {
      menu = {
        ...menu,
        ...([
          { flour: 100_000 + b * 371 },
          { cheese: 50_000 + b * 113 },
          { yield: [1000, 3000, 7000][b % 3] as number },
          { sauce: 20_000 + b * 97 },
          { tomato: 100_000 + b * 511 },
          { active: menu.active === 1 ? 0 : 1 },
        ][c % 6] as Partial<Menu>),
      }
      await save(menu)
    } else if ((kind === 16 || kind === 17) && o) {
      // Preferably one that was charged and is open again: that is when it moves the stock.
      const pending = o.lines.filter((l) => l.status === 'pending')
      const l = pending.find((x) => x.taken) ?? pick(pending, b)
      if (!l) continue
      if (kind === 17) {
        register.add(o.id, 'ItemRemoved', { item_id: l.id })
        drop(l, live(l), false)
        o.lines = o.lines.filter((x) => x !== l)
        continue
      }
      const qty = 1 + (c % 5)
      register.add(o.id, 'ItemChanged', { item_id: l.id, quantity: qty })
      // Fewer units: what is left is rounded again, and not what leaves.
      const before = own(l)
      if (qty < l.qty) leave(l, l.qty - qty)
      l.qty = qty
      if (l.taken && own(l) !== before) level(l, l.taken.exact.keys(), l.taken.exact, false)
    } else if (kind === 18 || (kind === 19 && !on)) {
      if (on) {
        await deliver(w, register.events.slice(delivered))
        delivered = register.events.length
        freeze()
      }
      on = !on
      await w.edit('inventory.activation', { enabled: on })
      if (on) freeze()
    } else if (kind === 14 && on) {
      linked = linked ? null : bar
      await w.edit('inventory.station_warehouse', {
        station_id: w.ids.station,
        warehouse_id: linked,
      })
    }
  }
  behind(true)
  if (!on) {
    later(m)
    await w.edit('inventory.activation', { enabled: true })
  }
  allApply(register.events)
  later(m)
  await deliver(w, register.events.slice(delivered))
  return { stock, totals, restaurantId, charged, frozen }
}

/** Every event of the service is one the reducer applies: the count above is of a real service. */
function allApply(events: readonly OrderEvent[]) {
  const orders = new Map<string, OrderState | null>()
  for (const e of events)
    for (const id of new Set([e.aggregate_id, ...e.related])) {
      const r = applyEvent(orders.get(id) ?? null, e)
      orders.set(id, r.status)
      if (id === e.aggregate_id) expect([e.type, r.issue]).toEqual([e.type, null])
    }
}

/** How every service ends: what was charged is open again and changes, and nothing comes after. */
const LAST: readonly Op[] = [0, 1, 2, 3].flatMap((n): Op[] => [
  [0, n, n, n],
  [1, n, 1 + n, n],
  [11, n, 0, 0],
  [12, n, 0, 0],
  [n % 2 === 0 ? 16 : 17, n, n, 4 - n],
])

/**
 * And the very last: a dish is charged, open again and divided; what it was is taken out, the
 * station takes from another warehouse, and its half is charged, open again and taken out too.
 */
const DIVIDED: readonly Op[] = [
  ...[0, 1, 2, 3].map((): Op => [11, 0, 0, 0]),
  [19, 0, 0, 0],
  [0, 0, 0, 0],
  [1, 0, 2, 0],
  [11, 0, 0, 0],
  [12, -1, 0, 0],
  [8, 0, 0, 1],
  [17, 0, 0, 0],
  [14, 0, 0, 0],
  [11, 0, 0, 0],
  [12, -1, 0, 0],
  [17, 0, 0, 0],
]

type Delivery = 'live' | 'late' | 'shuffled' | 'withheld'
type Deliver = (
  w: Awaited<ReturnType<typeof inventoryWorld>>,
  events: readonly OrderEvent[],
) => Promise<void>

/**
 * Everything of one type arrives after all the rest, or all but the last one: the reopening after
 * what it let happen, the first charge after the second.
 */
function withhold(events: readonly OrderEvent[], seed: number): OrderEvent[] {
  const types = [
    ...['OrderReopened', 'OrderClosed', 'ItemsSent', 'ItemAdded', 'ItemSplit', 'ItemsMoved'],
    ...['ItemRemoved', 'ItemChanged', 'ItemVoided', 'ItemReady', 'OrderOpened', 'ChangesSent'],
  ]
  // Most of the times, the one that lets a charged dish change or the one that charges it.
  const last = types[seed % 3 === 2 ? (seed >> 2) % types.length : seed % 3]
  const all = events.filter((e) => e.type === last)
  const held = new Set((seed >> 1) % 2 === 0 ? all : all.slice(0, -1))
  return [...events.filter((e) => !held.has(e)), ...held]
}

async function check(delivery: Delivery, ops: readonly Op[], seed: number, piece: number) {
  // In `live`, the events go up in their order, a few at a time.
  const { stock, totals, restaurantId, charged, frozen } = await service(
    [...ops, ...LAST, ...DIVIDED],
    async (w, made) => {
      const events =
        delivery === 'shuffled'
          ? shuffle([...made], seed)
          : delivery === 'withheld'
            ? withhold(made, seed)
            : made
      for (let i = 0; i < events.length; i += piece) {
        await m.cloud.receiveEvents(w.hub.hub, [
          ...events.slice(i, i + piece),
          ...events.slice(0, i % 5),
        ])
        if (delivery !== 'late') await settleStock(m.sql, w.hub.hub, () => m.clock.now)
      }
      await settleStock(m.sql, w.hub.hub, () => m.clock.now)
    },
  )
  const balances = await m.db.query<{ w: string; i: string; q: string }>(
    `SELECT warehouse_id AS w, ingredient_id AS i, quantity::text AS q FROM stock_balances
     WHERE restaurant_id = $1`,
    [restaurantId],
  )
  const got = Object.fromEntries(
    balances.rows.filter((r) => r.q !== '0').map((r) => [`${r.w}:${r.i}`, Number(r.q)]),
  )
  const wanted = Object.fromEntries([...stock].filter(([, q]) => q !== 0))
  const byType = await m.db.query<{ k: string; q: string }>(
    `SELECT type || ':' || ingredient_id AS k, sum(quantity)::text AS q FROM stock_movements
     WHERE restaurant_id = $1 GROUP BY 1`,
    [restaurantId],
  )
  const gotTypes = Object.fromEntries(
    byType.rows.filter((r) => r.q !== '0').map((r) => [r.k, Number(r.q)]),
  )
  expect(got).toEqual(wanted)
  expect(gotTypes).toEqual(Object.fromEntries([...totals].filter(([, q]) => q !== 0)))
  const left = await m.db.query(
    `SELECT error FROM stock_queue
     WHERE restaurant_id = $1 AND error IS DISTINCT FROM 'before_activation'`,
    [restaurantId],
  )
  expect(left.rows).toEqual([])
  return { stocks: stock.size, charged, frozen }
}

describe('an independent count of a whole service', () => {
  for (const delivery of ['live', 'late', 'shuffled', 'withheld'] as const)
    it(`ends the same, per warehouse and type, uploaded ${delivery}`, async () => {
      let stocks = 0
      let charged = 0
      let frozen = 0
      await fc.assert(
        fc.asyncProperty(
          fc.array(opArb, { minLength: 30, maxLength: 70, size: 'max' }),
          fc.nat(1_000_000),
          fc.integer({ min: 2, max: 40 }),
          async (ops, seed, piece) => {
            const done = await check(delivery, ops, seed, piece)
            stocks += done.stocks
            charged += done.charged
            frozen += done.frozen
          },
        ),
        { seed: SEED, numRuns: Number(process.env.ORACLE_RUNS ?? 40) },
      )
      expect(stocks).toBeGreaterThan(100)
      expect(charged).toBeGreaterThan(20)
      expect(frozen).toBeGreaterThan(0)
      expect(await ledgerMatches(m)).toBe(true)
    }, 600_000)
})

// ── Turned off and on, unit by unit ────────────────────────────────────────────────────────────

/** One pizza: whether it came out of the stock, and when. */
interface Unit {
  /** Taken before the inventory was turned off, or since it is on again. */
  taken: 'before' | 'now' | null
  /** Sold before it was on again: only sending it now takes it. */
  sold: boolean
  /** Sold and never taken: the panel has to say it. */
  missing: boolean
}

/**
 * One order, whose dish is charged, open again, divided, changed, sent and voided: some of it before
 * turning the inventory off, some while it is off and some after it is on again. Everything from
 * while it was off, and one of the first charges, only arrives at the end. Each unit is followed on
 * its own, so what is taken and what is missing is known without counting by lines.
 */
async function offAndOn(ops: readonly Op[], times: readonly number[], held: number) {
  const w = await kitchenWorld(m)
  const r = w.register
  later(m)
  const order = r.open()
  const fresh = (): Unit => ({ taken: null, sold: false, missing: false })
  type Dish = { id: string; sent: boolean; follows: boolean; voided: number; units: Unit[] }
  const dishes: Dish[] = []
  let open = true
  let period: 'before' | 'off' | 'now' = 'before'
  let charges = 0
  let heldCharge: OrderEvent | null = null
  /** Units voided after being sent: if they were missing, they still are. */
  const gone: Unit[] = []
  const add = (quantity: number) =>
    dishes.push({
      ...{ id: r.order(order, w.pizza, { quantity, unit_price: 0 }), sent: false, follows: false },
      ...{ voided: 0, units: Array.from({ length: quantity }, fresh) },
    })
  add(2)
  const take = (d: Dish, units: readonly Unit[]) => {
    // While it is on, a line that was taken follows its changes.
    if (period !== 'off' && units.some((u) => !u.taken)) d.follows = true
    for (const u of units)
      if (period === 'off') Object.assign(u, u.taken ? {} : { sold: true, missing: true })
      else if (!u.taken) Object.assign(u, { taken: period, missing: false })
  }
  /** Taken before it was turned off and out of the order since: they do not come back. */
  let spent = 0
  /** The ones that leave: first what this time took or would, then what nobody took. */
  const leave = (d: Dish, k: number): Unit[] => {
    const rank = (u: Unit) => (u.taken === 'before' && period !== 'before' ? 2 : u.sold ? 1 : 0)
    const out = [...d.units].sort((a, b) => rank(a) - rank(b)).slice(0, k)
    d.units = d.units.filter((u) => !out.includes(u))
    return out
  }
  const quit = (d: Dish, k: number): Unit[] => {
    const out = leave(d, k)
    if (period !== 'before') spent += out.filter((u) => u.taken === 'before').length
    return out
  }
  for (const [i, [kind, a, b]] of ops.entries()) {
    later(m)
    if (i === times[0]) {
      await m.cloud.receiveEvents(
        w.hub.hub,
        r.events.filter((e) => e !== heldCharge),
      )
      await settleStock(m.sql, w.hub.hub, () => m.clock.now)
      await w.edit('inventory.activation', { enabled: false })
      period = 'off'
      for (const d of dishes) d.follows = false
      later(m)
    }
    if (i === times[1]) {
      await w.edit('inventory.activation', { enabled: true })
      period = 'now'
      later(m)
    }
    if (!open) {
      r.add(order, 'OrderReopened', {}, { reason: 'Faltaba algo' })
      open = true
      later(m)
    }
    const pending = dishes.filter((d) => !d.sent && d.units.length > 0)
    const d = pending[a % (pending.length || 1)]
    if (kind % 6 === 0) {
      const e = r.add(order, 'OrderClosed', {})
      open = false
      if (period === 'before' && charges++ === held) {
        heldCharge = e
        for (const x of pending)
          for (const u of x.units)
            if (!x.follows && !u.taken) Object.assign(u, { sold: true, missing: true })
        continue
      }
      // What was sold before is not sold again.
      for (const x of pending)
        if (!x.follows)
          take(
            x,
            x.units.filter((u) => !u.sold || period === 'before'),
          )
    } else if (kind % 6 === 1 && d) {
      r.send(order, [d.id], w.ids.station)
      take(d, d.units)
      d.sent = true
    } else if (kind % 6 === 2) {
      const many = dishes.filter((x) => x.units.length > 1)
      const from = many[a % (many.length || 1)]
      if (!from) continue
      const k = 1 + (b % (from.units.length - 1))
      const id = newId()
      r.add(order, 'ItemSplit', { item_id: from.id, new_item_id: id, quantity: k })
      dishes.push({ ...from, id, voided: 0, units: leave(from, k) })
    } else if (kind % 6 === 3 && d) {
      const quantity = 1 + (b % 5)
      r.add(order, 'ItemChanged', { item_id: d.id, quantity })
      if (quantity < d.units.length) quit(d, d.units.length - quantity)
      const more = Array.from({ length: Math.max(0, quantity - d.units.length) }, fresh)
      d.units.push(...more)
      if (d.follows) take(d, more)
    } else if (kind % 6 === 4) {
      const sent = dishes.filter((x) => x.sent && x.units.length > 0)
      const x = sent[a % (sent.length || 1)]
      if (!x) continue
      const k = 1 + (b % x.units.length)
      r.void(order, x.id, k)
      // Not made: what this time took comes back, and what was missing is still said.
      gone.push(...quit(x, k).filter((u) => period !== 'before' && u.missing))
    } else if (kind % 6 === 5 && pending.length < 3) add(1 + (b % 3))
  }
  allApply(r.events)
  later(m)
  const late = r.events.filter((e) => e !== heldCharge)
  // What went up before goes again: it changes nothing.
  for (const some of [late, heldCharge ? [heldCharge] : []]) {
    if (some.length > 0) await m.cloud.receiveEvents(w.hub.hub, some)
    await settleStock(m.sql, w.hub.hub, () => m.clock.now)
  }
  const units = dishes.flatMap((x) => x.units)
  const taken = spent + units.filter((u) => u.taken).length
  const missing = [...units, ...gone].some((u) => u.missing)
  expect({
    flour: (await w.left()).flour,
    told: (await w.read()).pending.before_activation,
  }).toEqual({ flour: 10 * KG - taken * 250_000, told: missing ? 1 : 0 })
  return { missing, held: heldCharge !== null }
}

it('turned off and on, each unit is taken once or said to be missing', async () => {
  let missing = 0
  let held = 0
  await fc.assert(
    fc.asyncProperty(
      fc.array(fc.tuple(fc.nat(5), fc.nat(99), fc.nat(99), fc.constant(0)), {
        minLength: 12,
        maxLength: 24,
        size: 'max',
      }),
      fc.integer({ min: 4, max: 8 }),
      fc.nat(3),
      fc.nat(2),
      async (ops, off, gap, charge) => {
        const done = await offAndOn(ops as Op[], [off, off + gap], charge)
        missing += done.missing ? 1 : 0
        held += done.held ? 1 : 0
      },
    ),
    { seed: SEED, numRuns: Number(process.env.ORACLE_RUNS ?? 60) },
  )
  expect(missing).toBeGreaterThan(5)
  expect(held).toBeGreaterThan(5)
}, 600_000)
