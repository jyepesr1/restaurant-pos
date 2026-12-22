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
import { inventoryWorld } from './testing/inventory'
import { later, ledgerMatches, Register } from './testing/kitchen'
import { createWorld, SEED, type World } from './testing/world'

// An independent count of what a service takes from the stock (docs/DINERO.md, C1 to C25), written
// without `orderMovements`: the test keeps its own lines, recipes and stock while it makes the
// register PC's events, and the cloud has to end with the same, per warehouse, ingredient and type.
// The recipes and the station's warehouse change in the middle of the service.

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
    ...[16, 16, 17],
  ),
  fc.nat(999),
  fc.nat(999),
  fc.nat(999),
)

async function service(ops: readonly Op[]) {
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
  const count = (warehouse: string, ingredient: string, type: string, quantity: number) => {
    const s = `${warehouse}:${ingredient}`
    stock.set(s, (stock.get(s) ?? 0) + quantity)
    const t = `${type}:${ingredient}`
    totals.set(t, (totals.get(t) ?? 0) + quantity)
  }

  const orders: Order[] = []
  let linked: string | null = null
  const live = (l: Line) => l.qty - l.voided
  const pick = <T>(list: readonly T[], n: number): T | undefined => list[n % (list.length || 1)]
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
  const drop = (l: Line, k: number, made: boolean) => {
    const t = l.taken
    if (!t) return
    for (const [id, q] of takeOut(l, k, live(l))) {
      if (made) {
        count(t.warehouse, id, 'consumption', q)
        count(t.warehouse, id, 'waste', -q)
      } else count(t.warehouse, id, 'return', q)
    }
  }
  /** Takes a line for the first time, sent or charged: with the recipe of this moment. */
  const take = (l: Line, warehouse: string) => {
    if (l.taken) return
    const exact = perUnit(menu, l.product, l.mods)
    const used = new Map<string, number>()
    for (const [id, f] of exact) {
      used.set(id, round(f, live(l)))
      count(warehouse, id, 'consumption', -(used.get(id) ?? 0))
    }
    l.taken = { menu, warehouse, used, exact }
    if (l.status === 'pending') charged++
  }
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

  for (const [kind, a, b, c] of ops) {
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
      o.lines.push({ id, product, qty, voided: 0, status: 'pending', mods })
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
        take(l, warehouse)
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
      for (const id of new Set([...t.exact.keys(), ...exact.keys()])) {
        if (same(exact.get(id), t.exact.get(id))) continue
        const used = t.used.get(id) ?? 0
        const next = exact.has(id) ? round(exact.get(id) as Frac, live(l)) : 0
        t.used.set(id, next)
        if (next > used) count(t.warehouse, id, 'consumption', used - next)
        else if (next < used) count(t.warehouse, id, 'return', used - next)
      }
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
      const taken = l.taken && { ...l.taken, used: takeOut(l, k, live(l)) }
      l.qty -= k
      added.set(id, { ...(added.get(l.id) as never as object), item_id: id } as never)
      o.lines.push({ ...l, id, qty: k, voided: 0, mods: [...l.mods], taken })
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
      for (const l of o.lines) if (l.status === 'pending') take(l, linked ?? main)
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
      l.qty = 1 + (c % 5)
      register.add(o.id, 'ItemChanged', { item_id: l.id, quantity: l.qty })
      const t = l.taken
      for (const [id, f] of t?.exact ?? []) {
        const used = t?.used.get(id) ?? 0
        const next = round(f, l.qty)
        t?.used.set(id, next)
        count(t?.warehouse ?? '', id, next > used ? 'consumption' : 'return', used - next)
      }
    } else if (kind === 14) {
      linked = linked ? null : bar
      await w.edit('inventory.station_warehouse', {
        station_id: w.ids.station,
        warehouse_id: linked,
      })
    }
  }
  return { w, register, stock, totals, restaurantId, charged }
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

type Delivery = 'live' | 'late' | 'shuffled'

async function check(delivery: Delivery, ops: readonly Op[], seed: number, piece: number) {
  // In `live`, the events go up as the service goes, a few operations at a time.
  const { w, register, stock, totals, restaurantId, charged } = await service(ops)
  allApply(register.events)
  later(m)
  const events = delivery === 'shuffled' ? shuffle(register.events, seed) : register.events
  for (let i = 0; i < events.length; i += piece) {
    await m.cloud.receiveEvents(w.hub.hub, [
      ...events.slice(i, i + piece),
      ...events.slice(0, i % 5),
    ])
    if (delivery !== 'late') await settleStock(m.sql, w.hub.hub, () => m.clock.now)
  }
  await settleStock(m.sql, w.hub.hub, () => m.clock.now)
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
  const left = await m.db.query('SELECT error FROM stock_queue WHERE restaurant_id = $1', [
    restaurantId,
  ])
  expect(left.rows).toEqual([])
  return { stocks: stock.size, charged }
}

describe('an independent count of a whole service', () => {
  for (const delivery of ['live', 'late', 'shuffled'] as const)
    it(`ends the same, per warehouse and type, uploaded ${delivery}`, async () => {
      let stocks = 0
      let charged = 0
      await fc.assert(
        fc.asyncProperty(
          fc.array(opArb, { minLength: 30, maxLength: 70, size: 'max' }),
          fc.nat(1_000_000),
          fc.integer({ min: 2, max: 40 }),
          async (ops, seed, piece) => {
            const done = await check(delivery, ops, seed, piece)
            stocks += done.stocks
            charged += done.charged
          },
        ),
        { seed: SEED, numRuns: Number(process.env.ORACLE_RUNS ?? 40) },
      )
      expect(stocks).toBeGreaterThan(100)
      expect(charged).toBeGreaterThan(20)
      expect(await ledgerMatches(m)).toBe(true)
    }, 600_000)
})
