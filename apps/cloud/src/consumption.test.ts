import { newId, type OrderEvent } from '@pos/core'
import { describe, expect, it, vi } from 'vitest'
import { STOCK_RETRY_MS } from './api'
import { inRestaurant } from './cloud'
import { retryDelayMs, settleStock } from './consumption'
import type { Sql } from './sql'
import { adjustment, initial, inventoryWorld, KG } from './testing/inventory'
import { kitchenWorld, later, ledgerMatches, Register } from './testing/kitchen'
import { counted } from './testing/queries'
import { count, createWorld, secondActiveHub, type World } from './testing/world'

// What the orders take from the stock (task 2.3, ADR-022), from what the register PC uploads to
// what the panel reads. The rules of what each event does are tested in @pos/core.

const FULL = { flour: 10 * KG, cheese: 5 * KG }
/** What is left after `n` orders of one pizza, or after one line of `n`: each line is rounded once. */
const minus = (n: number) => ({ flour: 10 * KG - n * 250_000, cheese: 5 * KG - n * 133_333 })
const minusLine = (n: number) => ({
  flour: 10 * KG - n * 250_000,
  cheese: 5 * KG - Math.round((n * 400_000) / 3),
})

const NOTHING_PENDING = {
  orders: 0,
  failing: 0,
  stuck: 0,
  retry_at: null,
  before_activation: 0,
  missed: false,
}

describe('sending to the kitchen', () => {
  it('takes the recipe from the station’s warehouse, and the history says what dish it was', async () => {
    const m = await createWorld()
    const w = await kitchenWorld(m)
    later(m)
    const table = w.ids.table
    const order = w.register.open(table)
    const item = w.register.order(order, w.pizza, { quantity: 2, name: 'Pizza · Grande' })
    const user_id = w.ids.admin
    w.register.send(order, [item], w.ids.station, { user_id })
    const answer = await w.register.upload()
    // What the register PC gets is what it always got.
    expect(answer).toMatchObject({ status: 200, body: { last_sequence: 3 } })
    expect(answer.body.results.map((r) => r.status)).toEqual(['saved', 'saved', 'saved'])
    expect(await w.left()).toEqual(minusLine(2))
    const { movements } = await w.history(w.flour)
    expect(movements[0]).toMatchObject({
      id: null,
      type: 'consumption',
      quantity: -500_000,
      value: -220_000,
      user: 'Ana Admin',
      at: m.clock.now.toISOString(),
      reason: null,
      correction: false,
      order: { dish: 'Pizza · Grande', units: 2, table: 'Mesa 1', channel: 'dine_in', number: 7 },
    })
    expect(movements[1]).toMatchObject({ type: 'initial', order: null, correction: false })
    expect((await w.read()).pending).toEqual(NOTHING_PENDING)
    expect(await ledgerMatches(m)).toBe(true)
  })

  it('from the warehouse each station has, or the location’s first', async () => {
    const m = await createWorld()
    const w = await kitchenWorld(m)
    const bar = { id: newId(), name: 'Barra', active: true }
    await w.edit('inventory.warehouse', bar)
    await w.edit('inventory.station_warehouse', {
      station_id: w.ids.station,
      warehouse_id: bar.id,
    })
    later(m)
    const { order, item } = w.register.sold(w.pizza, {}, w.ids.station)
    w.register.sold(w.pizza, {}, newId())
    await w.register.upload()
    expect(await w.left(bar.id)).toEqual({ flour: -250_000, cheese: -133_333 })
    expect(await w.left()).toEqual(minus(1))
    // The station moves to the other one: what comes back goes where it was taken from.
    later(m)
    await w.edit('inventory.station_warehouse', { station_id: w.ids.station, warehouse_id: null })
    later(m)
    w.register.void(order, item)
    w.register.sold(w.pizza, {}, w.ids.station)
    await w.register.upload()
    expect(await w.left(bar.id)).toEqual({ flour: 0, cheese: 0 })
    expect(await w.left()).toEqual(minus(2))
  })

  it('from the station’s warehouse now, if the one it had is archived', async () => {
    const m = await createWorld()
    const w = await kitchenWorld(m)
    const bar = { id: newId(), name: 'Barra', active: true }
    await w.edit('inventory.warehouse', bar)
    const link = { station_id: w.ids.station, warehouse_id: bar.id }
    await w.edit('inventory.station_warehouse', link)
    later(m)
    w.register.sold(w.pizza, {}, w.ids.station)
    later(m)
    await w.edit('inventory.warehouse', { ...bar, active: false })
    await w.register.upload()
    expect(await w.left()).toEqual(minus(1))
  })

  it('a dish without a recipe takes nothing, and everything else of the order does', async () => {
    const m = await createWorld()
    const w = await kitchenWorld(m)
    later(m)
    const order = w.register.open()
    const items = [w.register.order(order, newId()), w.register.order(order, w.pizza)]
    w.register.send(order, items)
    await w.register.upload()
    expect(await w.left()).toEqual(minus(1))
  })
})

describe('voids and changes', () => {
  it('unmade, everything is back; made, it is waste and the stock stays', async () => {
    const m = await createWorld()
    const w = await kitchenWorld(m)
    later(m)
    const { order, item } = w.register.sold(w.pizza, { quantity: 3 })
    await w.register.upload()
    w.register.void(order, item, 1)
    await w.register.upload()
    expect(await w.left()).toEqual(minusLine(2))
    w.register.void(order, item, 2, true)
    await w.register.upload()
    expect(await w.left()).toEqual(minusLine(2))
    const { movements } = await w.history(w.flour)
    // The waste is one line for whoever reads it; the ledger has the two that make it.
    expect(movements.map((x) => [x.type, x.quantity, x.quantity_after])).toEqual([
      ['waste', -500_000, 9_500_000],
      ['return', 250_000, 9_500_000],
      ['consumption', -750_000, 9_250_000],
      ['initial', 10 * KG, 10 * KG],
    ])
    expect(movements[0]).toMatchObject({ reason: 'El cliente cambió', order: { units: 2 } })
    const { rows } = await m.db.query(
      `SELECT type, sum(quantity)::int AS quantity FROM stock_movements
       WHERE ingredient_id = $1 AND source = 'order' GROUP BY type ORDER BY type`,
      [w.flour],
    )
    expect(rows).toEqual([
      { type: 'consumption', quantity: -250_000 },
      { type: 'return', quantity: 250_000 },
      { type: 'waste', quantity: -500_000 },
    ])
    expect(await ledgerMatches(m)).toBe(true)
  })

  it('another option takes or puts back only the difference', async () => {
    const m = await createWorld()
    const w = await kitchenWorld(m)
    const noCheese = newId()
    // The rules check the option is of the menu: straight into the records, as an old one.
    await withRecipe(m, w, {
      target: 'modifier',
      target_id: noCheese,
      items: [w.line(w.cheese, -900_000)],
    })
    later(m)
    const { order, item } = w.register.sold(w.pizza)
    w.register.change(order, item, [noCheese])
    await w.register.upload()
    expect(await w.left()).toEqual({ flour: 9_750_000, cheese: 5 * KG })
    w.register.change(order, item, [])
    await w.register.upload()
    expect(await w.left()).toEqual(minus(1))
    expect((await w.history(w.flour)).movements).toHaveLength(2)
    // What came back says why: nobody claims it was not made.
    const { movements } = await w.history(w.cheese, undefined, undefined, 'returns')
    expect(movements.map((x) => x.order?.event)).toEqual(['ItemModifiedAfterSend'])
  })

  it('what comes back is what was taken, although the recipe changed', async () => {
    const m = await createWorld()
    const w = await kitchenWorld(m)
    later(m)
    const { order, item } = w.register.sold(w.pizza)
    await w.register.upload()
    later(m)
    await w.edit('inventory.recipe', { ...w.recipe, items: [w.line(w.flour, 900_000)] })
    later(m)
    w.register.void(order, item)
    await w.register.upload()
    expect(await w.left()).toEqual(FULL)
  })
})

/** A recipe straight into the records, without the menu's rules. */
async function withRecipe(
  m: World,
  w: { hub: { restaurantId: string } },
  recipe: { target: string; target_id: string; items: object[] },
) {
  const { lockCounter, saveRecords } = await import('./records')
  const now = m.clock.now.toISOString()
  await inRestaurant(m.sql, w.hub.restaurantId, async (tx) => {
    await lockCounter(tx, w.hub.restaurantId)
    await saveRecords(tx, w.hub.restaurantId, [
      {
        entity: 'recipes',
        id: newId(),
        locationId: null,
        content: {
          ...recipe,
          items: JSON.stringify(recipe.items),
          name: null,
          unit: null,
          yield: 1000,
          active: 1,
        },
        before: null,
        userId: null,
        origin: 'system',
        hubId: null,
        now,
      },
    ])
  })
}

describe('the recipe of the moment it was sent', () => {
  it('a register PC back from hours offline uses the recipes of then, each send its own', async () => {
    const m = await createWorld()
    const w = await kitchenWorld(m)
    const change = (flour: number, active = true) =>
      w.edit('inventory.recipe', { ...w.recipe, items: [w.line(w.flour, flour)], active })
    later(m)
    w.register.sold(w.pizza) // 250 g and its cheese
    later(m)
    await change(300_000)
    later(m)
    w.register.sold(w.pizza)
    later(m)
    await change(300_000, false)
    later(m)
    w.register.sold(w.pizza) // without a recipe
    later(m)
    await change(1_000_000)
    later(m, 60)
    await w.register.upload()
    expect(await w.left()).toEqual({ flour: 10 * KG - 550_000, cheese: 5 * KG - 133_333 })
  })

  it('a dish whose recipe was written after sending it takes nothing', async () => {
    const m = await createWorld()
    const w = await kitchenWorld(m)
    const salad = newId()
    later(m)
    w.register.sold(salad)
    later(m)
    await withRecipe(m, w, { target: 'product', target_id: salad, items: [w.line(w.flour, 5000)] })
    later(m)
    await w.register.upload()
    expect(await w.left()).toEqual(FULL)
    w.register.sold(salad)
    await w.register.upload()
    expect((await w.left()).flour).toBe(10 * KG - 5000)
  })

  it('a wrong clock: the register PC’s time beats the phone’s, and the cloud’s beats both', async () => {
    const m = await createWorld()
    const w = await kitchenWorld(m)
    later(m)
    const phone = w.register.sold(w.pizza)
    const [sent] = w.register.events.slice(-1)
    // The phone says last year: the hub's time, a moment ago, is the one that counts.
    Object.assign(sent as OrderEvent, { hub_estimated_time: '2025-01-01T00:00:00.000Z' })
    // The register PC itself is in 2030: no later than now.
    const ahead = '2030-01-01T00:00:00.000Z'
    const pc = w.register.sold(w.pizza)
    Object.assign(w.register.events.at(-1) as OrderEvent, {
      hub_estimated_time: ahead,
      received_at: ahead,
    })
    await w.register.upload()
    expect(await w.left()).toEqual({ flour: 9_500_000, cheese: 5 * KG - 266_666 })
    const { movements } = await w.history(w.flour)
    expect(movements.slice(0, 2).map((x) => x.at)).toEqual([
      m.clock.now.toISOString(),
      m.clock.now.toISOString(),
    ])
    expect(phone.item).not.toBe(pc.item)
  })
})

describe('since it was turned on', () => {
  it('what was sent before neither takes nor comes back, in the same order either', async () => {
    const m = await createWorld()
    const w = await inventoryWorld(m, { on: false })
    const register = new Register(m, w.hub)
    const order = register.open()
    const old = register.order(order, w.ids.product)
    register.send(order, [old])
    await register.upload()
    expect(await count(m.db, 'stock_queue')).toBe(0)
    later(m)
    const k = await kitchenWorld(m, { hub: w.hub }).catch(() => null)
    // `kitchenWorld` signs a new copy in: the same restaurant, now with recipes.
    if (!k) throw new Error('no kitchen')
    later(m)
    const dish = register.order(order, k.pizza)
    register.send(order, [dish])
    register.void(order, old)
    await register.upload()
    expect(await k.left()).toEqual(minus(1))
    register.void(order, dish)
    await register.upload()
    expect(await k.left()).toEqual(FULL)
  })

  it('off, nothing moves; on again, only what is sent from then', async () => {
    const m = await createWorld()
    const w = await kitchenWorld(m)
    later(m)
    const first = w.register.sold(w.pizza)
    await w.register.upload()
    later(m)
    await w.edit('inventory.activation', { enabled: false })
    later(m)
    w.register.sold(w.pizza)
    await w.register.upload()
    expect(await count(m.db, 'stock_queue')).toBe(0)
    later(m)
    await w.edit('inventory.activation', { enabled: true })
    later(m)
    // Voiding what an earlier period took: that period is closed, and what it recorded stays.
    w.register.void(first.order, first.item)
    w.register.sold(w.pizza)
    await w.register.upload()
    expect(await w.left()).toEqual(minus(2))
  })

  it('what was noted when it was turned off is forgotten', async () => {
    const m = await createWorld()
    const w = await kitchenWorld(m)
    later(m)
    w.register.sold(w.pizza)
    await m.cloud.receiveEvents(w.hub.hub, w.register.events)
    expect(await count(m.db, 'stock_queue')).toBe(1)
    await w.edit('inventory.activation', { enabled: false })
    await settleStock(m.sql, w.hub.hub, () => m.clock.now)
    expect(await count(m.db, 'stock_queue')).toBe(0)
    expect(await w.left()).toEqual(FULL)
  })
})

describe('events that come twice, late or in another order', () => {
  it('the same batch again, or parts of it, changes nothing', async () => {
    const m = await createWorld()
    const w = await kitchenWorld(m)
    later(m)
    const { order, item } = w.register.sold(w.pizza, { quantity: 2 })
    w.register.void(order, item)
    await w.register.upload()
    const [left, movements] = [await w.left(), await count(m.db, 'stock_movements')]
    for (const events of [w.register.events, w.register.events.slice(2, 3), w.register.events])
      expect((await w.register.upload(events)).status).toBe(200)
    // Not even if the order is looked at again.
    await noteAgain(m, w, order)
    await settleStock(m.sql, w.hub.hub, () => m.clock.now)
    expect(await count(m.db, 'stock_queue')).toBe(0)
    expect([await w.left(), await count(m.db, 'stock_movements')]).toEqual([left, movements])
  })

  it('the void before its send, and what the order was before both', async () => {
    const m = await createWorld()
    const w = await kitchenWorld(m)
    later(m)
    const { order, item } = w.register.sold(w.pizza, { quantity: 2 })
    w.register.void(order, item)
    const [opened, added, sent, voided] = w.register.events as [
      OrderEvent,
      OrderEvent,
      OrderEvent,
      OrderEvent,
    ]
    await w.register.upload([voided])
    expect(await w.left()).toEqual(FULL)
    await w.register.upload([sent])
    expect(await w.left()).toEqual(FULL)
    await w.register.upload([added])
    expect(await w.left()).toEqual(FULL)
    // The one that opens it moves nothing by itself: it was what was missing.
    await w.register.upload([opened])
    expect((await w.left()).flour).toBe(10 * KG - 250_000)
    expect(await ledgerMatches(m)).toBe(true)
  })

  it('something from before that arrives late corrects what was recorded, without erasing it', async () => {
    const m = await createWorld()
    const w = await kitchenWorld(m)
    later(m)
    const order = w.register.open()
    const item = w.register.order(order, w.pizza)
    const more = w.register.add(order, 'ItemChanged', { item_id: item, quantity: 4 })
    w.register.send(order, [item])
    const rest = w.register.events.filter((e) => e !== more)
    await w.register.upload(rest)
    expect(await w.left()).toEqual(minus(1))
    await w.register.upload([more])
    expect(await w.left()).toEqual(minusLine(4))
    const { movements } = await w.history(w.flour)
    expect(movements.slice(0, 2).map((x) => [x.quantity, x.correction])).toEqual([
      [-750_000, true],
      [-250_000, false],
    ])
    expect(await ledgerMatches(m)).toBe(true)
  })

  it('a dish that turns out not to have been there gives back what it took', async () => {
    const m = await createWorld()
    const w = await kitchenWorld(m)
    later(m)
    const order = w.register.open()
    const item = w.register.order(order, w.pizza)
    const canceled = w.register.add(order, 'OrderCanceled', {}, { reason: 'Se fueron' })
    w.register.send(order, [item])
    await w.register.upload(w.register.events.filter((e) => e !== canceled))
    expect(await w.left()).toEqual(minus(1))
    await w.register.upload([canceled])
    expect(await w.left()).toEqual(FULL)
    expect((await w.history(w.flour)).movements[0]).toMatchObject({
      type: 'consumption',
      quantity: 250_000,
      correction: true,
      order: { dish: 'Pizza', units: 1 },
    })
  })

  it('what the register PC did not apply moves nothing', async () => {
    const m = await createWorld()
    const w = await kitchenWorld(m)
    later(m)
    const { order, item } = w.register.sold(w.pizza)
    w.register.void(order, item)
    Object.assign(w.register.void(order, item), { unapplied: true })
    await w.register.upload()
    expect(await w.left()).toEqual(FULL)
  })

  it('a dish moved to another table comes back from its new order, also hours later', async () => {
    const m = await createWorld()
    const w = await kitchenWorld(m)
    later(m)
    const { order, item } = w.register.sold(w.pizza)
    const target = w.register.open()
    const added = w.register.events[1] as Extract<OrderEvent, { type: 'ItemAdded' }>
    const { catalog_version: _v, price_channel_id: _p, ...copy } = added.data
    w.register.add(order, 'ItemsMoved', {
      target_order_id: target,
      items: [{ item: copy, status: 'sent', voided_quantity: 0, added_by: added.user_id }],
    })
    await w.register.upload()
    expect(await w.left()).toEqual(minus(1))
    w.register.void(target, item)
    await w.register.upload()
    expect(await w.left()).toEqual(FULL)
  })
})

/** Notes an order as if one of its events had just arrived. */
const noteAgain = (
  m: World,
  w: { hub: { hub: { restaurantId: string; locationId: string } } },
  order: string,
) =>
  m.db.query(
    `INSERT INTO stock_queue (restaurant_id, location_id, order_id, added_at, retry_at)
     VALUES ($1, $2, $3, $4, $4)`,
    [w.hub.hub.restaurantId, w.hub.hub.locationId, order, m.clock.now.toISOString()],
  )

describe('when the calculation fails', () => {
  /** The database, but writing movements fails while `broken()` says so. */
  const breaking = (sql: Sql, broken: (params: readonly unknown[]) => boolean): Sql => {
    const wrap = (s: Sql): Sql => ({
      query: (text, params = []) => {
        // The last thing it writes: what came before in the transaction has to go too.
        if (text.includes('INSERT INTO stock_balances') && broken(params))
          throw Object.assign(new Error('no such luck'), { code: 'XX000' })
        return s.query(text, params)
      },
      execute: (script) => s.execute(script),
      transaction: (job) => s.transaction((tx) => job(wrap(tx))),
    })
    return wrap(sql)
  }

  it('the events are stored all the same, half of nothing is recorded, and it goes in later', async () => {
    const m = await createWorld()
    const w = await kitchenWorld(m)
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const works = m.sql
    let broken = true
    Object.assign(m, { sql: breaking(works, () => broken) })
    later(m)
    w.register.sold(w.pizza)
    w.register.sold(w.pizza)
    const { handle } = await import('./api')
    const send = (body: unknown) =>
      handle(
        new Request('https://cloud.faro.test/v1/events', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${w.hub.credential}`,
          },
          body: JSON.stringify(body),
        }),
        { sql: m.sql, adminToken: 'x', clock: () => m.clock.now },
      )
    const r = await send({ events: w.register.events })
    expect(r.status).toBe(200)
    expect(await r.json()).toMatchObject({ last_sequence: 6 })
    expect(await count(m.db, 'events')).toBe(6)
    // Not a movement without its balance.
    expect(await w.left()).toEqual(FULL)
    expect(await ledgerMatches(m)).toBe(true)
    expect((await w.read()).pending).toEqual({
      orders: 2,
      failing: 2,
      stuck: 0,
      retry_at: new Date(m.clock.now.getTime() + 60_000).toISOString(),
      before_activation: 0,
      missed: false,
    })
    const { rows } = await m.db.query('SELECT attempts, error, retry_at FROM stock_queue')
    expect(rows).toHaveLength(2)
    expect(rows[0]).toMatchObject({ attempts: 1, error: 'XX000' })
    // Logged without anything of the restaurant.
    expect(JSON.stringify(log.mock.calls)).not.toContain(w.register.events[0]?.aggregate_id)

    broken = false
    // Not before its time, unless the order has news.
    await settleStock(m.sql, w.hub.hub, () => m.clock.now)
    expect(await w.left()).toEqual(FULL)
    later(m, 2)
    expect(await settleStock(m.sql, w.hub.hub, () => m.clock.now)).toEqual({
      settled: 2,
      failed: 0,
    })
    expect(await w.left()).toEqual(minus(2))
    expect((await w.read()).pending).toEqual(NOTHING_PENDING)
    log.mockRestore()
  })

  it('one order that cannot be recorded does not hold the others back', async () => {
    const m = await createWorld()
    const w = await kitchenWorld(m)
    later(m)
    w.register.sold(w.pizza)
    // An event no register PC sends (the cloud stores it as it comes): it cannot be calculated.
    const bad = w.register.sold(w.pizza)
    const added = w.register.events.at(-2) as OrderEvent
    Object.assign(added.data, { quantity: 1.5 })
    w.register.sold(w.pizza)
    await m.cloud.receiveEvents(w.hub.hub, w.register.events)
    const run = () => settleStock(m.sql, w.hub.hub, () => m.clock.now)
    expect(await run()).toEqual({ settled: 2, failed: 1 })
    expect(await w.left()).toEqual(minus(2))
    const { rows } = await m.db.query('SELECT order_id, attempts, error FROM stock_queue')
    expect(rows).toEqual([{ order_id: bad.order, attempts: 1, error: 'RangeError' }])
    later(m, 1)
    expect(await run()).toEqual({ settled: 0, failed: 1 })
    // The second failure waits longer: one minute later it is not tried.
    later(m, 1)
    expect(await run()).toEqual({ settled: 0, failed: 0 })
    expect([1, 2, 3, 9, 10, 500].map((n) => retryDelayMs(n) / 60_000)).toEqual([
      1, 2, 4, 256, 360, 360,
    ])
  })

  it('without a warehouse it waits for one', async () => {
    const m = await createWorld()
    const w = await kitchenWorld(m)
    const noWarehouse = (active: number) =>
      m.db.query(
        `UPDATE records SET content = jsonb_set(content, '{active}', $1::text::jsonb)
         WHERE entity = 'warehouses'`,
        [String(active)],
      )
    later(m)
    await noWarehouse(0)
    w.register.sold(w.pizza)
    await m.cloud.receiveEvents(w.hub.hub, w.register.events)
    await settleStock(m.sql, w.hub.hub, () => m.clock.now)
    expect((await m.db.query('SELECT error FROM stock_queue')).rows).toEqual([
      { error: 'no_warehouse' },
    ])
    await noWarehouse(1)
    later(m)
    await settleStock(m.sql, w.hub.hub, () => m.clock.now)
    expect(await w.left()).toEqual(minus(1))
  })

  it('it is tried again with the register PC’s next calls, or when someone opens «Inventario»', async () => {
    const m = await createWorld()
    const w = await kitchenWorld(m)
    later(m)
    w.register.sold(w.pizza)
    await m.request('GET', '/v1/events/last', undefined, w.hub.credential)
    // Stored, but whoever had to take it from the stock went away.
    await m.cloud.receiveEvents(w.hub.hub, w.register.events)
    m.clock.now = new Date(m.clock.now.getTime() + STOCK_RETRY_MS)
    await m.request('GET', '/v1/events/last', undefined, w.hub.credential)
    expect(await count(m.db, 'stock_queue')).toBe(0)
    const more = new Register(m, w.hub, 4)
    more.sold(w.pizza)
    await m.cloud.receiveEvents(w.hub.hub, more.events)
    expect((await w.read()).pending).toEqual({ ...NOTHING_PENDING, orders: 1 })
    expect((await w.read()).pending).toEqual(NOTHING_PENDING)
    expect((await w.left()).flour).toBe(9_500_000)
  })

  it('after the answer, when the Worker can: the register PC does not wait for it', async () => {
    const m = await createWorld()
    const w = await kitchenWorld(m)
    later(m)
    w.register.sold(w.pizza)
    const { handle } = await import('./api')
    const after: Promise<unknown>[] = []
    const r = await handle(
      new Request('https://cloud.faro.test/v1/events', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${w.hub.credential}`,
        },
        body: JSON.stringify({ events: w.register.events }),
      }),
      { sql: m.sql, clock: () => m.clock.now, waitUntil: (p) => void after.push(p) },
    )
    expect(r.status).toBe(200)
    expect(after).toHaveLength(1)
    await Promise.all(after)
    expect(await w.left()).toEqual(minus(1))
  })
})

describe('a stock past what the numbers hold', () => {
  it('waits with its reason instead of recording something else', async () => {
    const m = await createWorld()
    const w = await kitchenWorld(m)
    await w.edit('inventory.recipe', { ...w.recipe, items: [w.line(w.flour, 1_000_000_000)] })
    later(m)
    w.register.sold(w.pizza, { quantity: 999 })
    w.register.sold(w.pizza, { quantity: 999 })
    await w.register.upload()
    // The first one fits (999 tonnes); the second one is not cut to what would.
    expect((await w.left()).flour).toBe(10 * KG - 999_000_000_000)
    const { rows } = await m.db.query('SELECT error FROM stock_queue')
    expect(rows).toEqual([{ error: 'stock_limit' }])
  })
})

describe('several register PCs, locations and restaurants', () => {
  it('two PCs of a location with the same numbers, at the same time', async () => {
    const m = await createWorld()
    const w = await kitchenWorld(m)
    const other = new Register(m, await secondActiveHub(m, w.hub))
    later(m)
    const a = w.register.sold(w.pizza)
    other.sold(w.pizza)
    // The second one voids the first one's dish with a number the first one also used.
    other.void(a.order, a.item)
    await Promise.all([w.register.upload(), other.upload()])
    await Promise.all([1, 2, 3].map(() => settleStock(m.sql, w.hub.hub, () => m.clock.now)))
    expect(await w.left()).toEqual(minus(1))
    expect(await ledgerMatches(m)).toBe(true)
  })

  it('each location takes from its own warehouse, with the restaurant’s recipes', async () => {
    const m = await createWorld()
    const north = await kitchenWorld(m)
    later(m)
    const southHub = await m.newHub(north.hub.restaurantId)
    const south = await inventoryWorld(m, { hub: southHub })
    const place = (await south.read()).records.find(
      (r) => r.entity === 'warehouses' && r.location_id === southHub.hub.locationId,
    )?.id as string
    await south.move(initial(place, north.flour, KG, 4400))
    later(m)
    const register = new Register(m, southHub)
    register.sold(north.pizza)
    await register.upload()
    const flour = (await south.read()).balances.find((b) => b.ingredient_id === north.flour)
    expect(flour?.quantity).toBe(750_000)
    expect(await north.left()).toEqual(FULL)
    // Settling one location leaves the other's notes alone.
    north.register.sold(north.pizza)
    await m.cloud.receiveEvents(north.hub.hub, north.register.events)
    await settleStock(m.sql, southHub.hub, () => m.clock.now)
    expect(await count(m.db, 'stock_queue')).toBe(1)
  })

  it('nobody sees another restaurant’s notes, nor takes from its stock', async () => {
    const m = await createWorld()
    const a = await kitchenWorld(m)
    const b = await kitchenWorld(m)
    later(m)
    a.register.sold(a.pizza)
    b.register.sold(a.pizza) // the other one's product: no recipe here
    await m.cloud.receiveEvents(a.hub.hub, a.register.events)
    await m.cloud.receiveEvents(b.hub.hub, b.register.events)
    const seen = await inRestaurant(m.sql, a.hub.restaurantId, (tx) =>
      tx.query<{ restaurant_id: string }>('SELECT restaurant_id FROM stock_queue'),
    )
    expect(seen).toEqual([{ restaurant_id: a.hub.restaurantId }])
    expect(await m.sql.query('SELECT 1 FROM stock_queue')).toEqual([])
    await expect(
      inRestaurant(m.sql, a.hub.restaurantId, (tx) =>
        tx.query(
          `INSERT INTO stock_queue (restaurant_id, location_id, order_id, added_at, retry_at)
           VALUES ($1, 'x', 'y', now(), now())`,
          [b.hub.restaurantId],
        ),
      ),
    ).rejects.toThrow(/row-level security/)
    await settleStock(m.sql, a.hub.hub, () => m.clock.now)
    await settleStock(m.sql, b.hub.hub, () => m.clock.now)
    expect(await a.left()).toEqual(minus(1))
    expect(await b.left()).toEqual(FULL)
  })
})

describe('how much it asks the database', () => {
  it('the same for five orders as for ninety', async () => {
    const queriesFor = async (orders: number) => {
      const m = await createWorld()
      const w = await kitchenWorld(m)
      const c = counted(m.sql)
      later(m)
      for (let i = 0; i < orders; i++) {
        const { order, item } = w.register.sold(w.pizza, { quantity: 2 })
        w.register.void(order, item, 1, i % 2 === 0)
      }
      const { Cloud } = await import('./cloud')
      const cloud = new Cloud(c.sql, () => m.clock.now)
      const before = c.queries()
      await cloud.receiveEvents(w.hub.hub, w.register.events)
      const received = c.queries() - before
      const { settled } = await settleStock(c.sql, w.hub.hub, () => m.clock.now)
      expect(settled).toBe(orders)
      expect((await w.left()).flour).toBe(
        10 * KG - Math.ceil(orders / 2) * 500_000 - Math.floor(orders / 2) * 250_000,
      )
      return { received, settling: c.queries() - before - received }
    }
    const few = await queriesFor(5)
    expect(await queriesFor(90)).toEqual(few)
    expect(few.settling).toBeLessThanOrEqual(16)
  })

  it('a register PC back online with more than one batch: in several goes, all of it', async () => {
    const m = await createWorld()
    const w = await kitchenWorld(m)
    later(m)
    const orders = 230
    for (let i = 0; i < orders; i++) w.register.sold(w.pizza)
    for (let i = 0; i < w.register.events.length; i += 500)
      await m.cloud.receiveEvents(w.hub.hub, w.register.events.slice(i, i + 500))
    // Out of time after the first go: what is left waits.
    const run = (ms: number) =>
      settleStock(m.sql, w.hub.hub, () => m.clock.now, { orders: 100, ms })
    expect(await run(0)).toEqual({ settled: 0, failed: 0 })
    expect(await run(60_000)).toEqual({ settled: orders, failed: 0 })
    expect((await w.left()).flour).toBe(10 * KG - orders * 250_000)
    expect(await ledgerMatches(m)).toBe(true)
  })
})

describe('writing how much there is after selling', () => {
  it('what there is now is what counts: the sales before it are not taken twice', async () => {
    const m = await createWorld()
    const w = await kitchenWorld(m, { flour: null })
    later(m)
    w.register.sold(w.pizza)
    await w.register.upload()
    const flour = async () => (await w.read()).balances.find((b) => b.ingredient_id === w.flour)
    expect(await flour()).toMatchObject({ quantity: -250_000, value: 0, by_hand: null })
    const first = initial(w.warehouse, w.flour, 5 * KG, 4000)
    await w.move(first)
    expect(await flour()).toMatchObject({ quantity: 5 * KG, value: 2_000_000, by_hand: 4 })
    expect((await w.move(first)).repeated).toBe(true)
    expect((await w.tryMove(initial(w.warehouse, w.flour, KG, 4000))).status).toBe(409)
    expect(await ledgerMatches(m)).toBe(true)
  })

  it('selling while someone adjusts is not «another person moved it»', async () => {
    const m = await createWorld()
    const w = await kitchenWorld(m)
    const { balances } = await w.read()
    const seen = balances.find((b) => b.ingredient_id === w.flour)?.sequence ?? 0
    later(m)
    w.register.sold(w.pizza)
    await w.register.upload()
    await w.move(adjustment(w.warehouse, w.flour, -1000), seen)
    expect((await w.left()).flour).toBe(10 * KG - 251_000)
    expect((await w.tryMove(adjustment(w.warehouse, w.flour, -1000), seen)).status).toBe(409)
  })
})
