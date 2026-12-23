import { newId, type OrderEvent } from '@pos/core'
import { describe, expect, it } from 'vitest'
import { settleStock } from './consumption'
import { initial, inventoryWorld, KG, panelOf } from './testing/inventory'
import { kitchenWorld, later, ledgerMatches, Register } from './testing/kitchen'
import { signInAs } from './testing/session'
import { count, createWorld, secondActiveHub, type World } from './testing/world'

// What the reviews of task 2.3 found at the edges: another location's events, two register PCs,
// units, clocks, archived warehouses, and what is charged without being sent (docs/DINERO.md).

const settle = (m: World, w: { hub: { hub: Parameters<typeof settleStock>[1] } }) =>
  settleStock(m.sql, w.hub.hub, () => m.clock.now)

const reopen = (r: Register, order: string) =>
  r.add(order, 'OrderReopened', {}, { reason: 'Faltaba algo' })

describe('another location of the restaurant', () => {
  it('cannot void, move or join what this one sent', async () => {
    const m = await createWorld()
    const north = await kitchenWorld(m)
    later(m)
    const southHub = await m.newHub(north.hub.restaurantId)
    const south = await inventoryWorld(m, { hub: southHub })
    later(m)
    const { order, item } = north.register.sold(north.pizza)
    await north.register.upload()
    // A register PC of the south with an event about the north's order: it is stored as it comes.
    const wrong = new Register(m, southHub, 10)
    const own = wrong.open()
    wrong.void(order, item)
    wrong.add(own, 'OrdersMerged', { source_order_id: order, items: [] }, { related: [order] })
    await m.cloud.receiveEvents(southHub.hub, wrong.events)
    await settle(m, south)
    // Nor when the north's own order is looked at again.
    north.register.change(order, item, [])
    await north.register.upload()
    expect((await north.left()).flour).toBe(10 * KG - 250_000)
    const { rows } = await m.db.query(
      `SELECT DISTINCT m.location_id FROM stock_movements m WHERE source = 'order'`,
    )
    expect(rows).toEqual([{ location_id: north.hub.hub.locationId }])
    expect(await ledgerMatches(m)).toBe(true)
  })
})

describe('two register PCs in use at the location', () => {
  it('every event of an order is looked at again: the other PC’s are not seen while stored', async () => {
    const m = await createWorld()
    const w = await kitchenWorld(m)
    later(m)
    const order = w.register.open()
    await m.cloud.receiveEvents(w.hub.hub, w.register.events)
    // Alone, taking an order leaves nothing to look at.
    expect(await count(m.db, 'stock_queue')).toBe(0)
    const other = new Register(m, await secondActiveHub(m, w.hub), 2)
    const item = other.order(order, w.pizza)
    await m.cloud.receiveEvents(other.hub.hub, other.events)
    expect(await count(m.db, 'stock_queue')).toBe(1)
    await settle(m, w)
    w.register.send(order, [item])
    await w.register.upload()
    expect((await w.left()).flour).toBe(10 * KG - 250_000)
  })
})

describe('the unit of an ingredient', () => {
  it('does not change once a recipe had it, although none has it now', async () => {
    const m = await createWorld()
    const w = await kitchenWorld(m, { flour: null, cheese: null })
    later(m)
    // Offline: it is sent now and arrives after the panel took the flour out of the recipe.
    w.register.sold(w.pizza)
    later(m)
    await w.edit('inventory.recipe', { ...w.recipe, items: [w.line(w.cheese, 100_000)] })
    const { records } = await w.read()
    const flour = records.find((r) => r.id === w.flour)?.content ?? {}
    const { name, purchase_unit, purchase_factor, minimum_stock } = flour
    const other = {
      ...{ id: w.flour, name, purchase_unit, purchase_factor, minimum_stock },
      ...{ unit: 'unit', active: true },
    }
    const alone = await w.tryEdit('inventory.ingredient', other)
    expect([alone.status, alone.body.message]).toEqual([
      400,
      expect.stringContaining('La unidad no se cambia'),
    ])
    const together = await w.tryEdit('inventory.changes', {
      changes: [{ operation: 'inventory.ingredient', data: other }],
    })
    expect(together.status).toBe(400)
    await w.register.upload()
    expect((await w.left()).flour).toBe(-250_000)
  })
})

describe('what is charged without being sent', () => {
  it('if that it had been sent arrives after the closing, it is taken from that warehouse', async () => {
    const m = await createWorld()
    const w = await kitchenWorld(m)
    const bar = { id: newId(), name: 'Barra', active: true }
    await w.edit('inventory.warehouse', bar)
    later(m)
    const { order } = w.register.sold(w.pizza, { unit_price: 0 }, w.ids.station)
    later(m)
    await w.edit('inventory.station_warehouse', {
      station_id: w.ids.station,
      warehouse_id: bar.id,
    })
    later(m)
    w.register.add(order, 'OrderClosed', {})
    const sent = w.register.events.filter((e) => e.type === 'ItemsSent')
    await w.register.upload(w.register.events.filter((e) => e.type !== 'ItemsSent'))
    const inBar = async () =>
      (await w.read()).balances
        .filter((b) => b.warehouse_id === bar.id && b.ingredient_id === w.flour)
        .map((b) => b.quantity)
    // It looks charged without being sent: from where its station takes at that hour.
    expect(await inBar()).toEqual([-250_000])
    await w.register.upload(sent)
    expect(await inBar()).toEqual([0])
    expect((await w.left()).flour).toBe(10 * KG - 250_000)
    expect(await ledgerMatches(m)).toBe(true)
  })

  it('and what had come back meanwhile goes to that warehouse too, once', async () => {
    const m = await createWorld()
    const w = await kitchenWorld(m)
    const bar = { id: newId(), name: 'Barra', active: true }
    await w.edit('inventory.warehouse', bar)
    later(m)
    const dish = { quantity: 2, unit_price: 0 }
    const { order } = w.register.sold(w.pizza, dish, w.ids.station)
    later(m)
    await w.edit('inventory.station_warehouse', {
      station_id: w.ids.station,
      warehouse_id: bar.id,
    })
    later(m)
    w.register.add(order, 'OrderClosed', {})
    later(m)
    reopen(w.register, order)
    later(m)
    w.register.add(order, 'OrderCanceled', {}, { reason: 'Se fueron' })
    const sent = w.register.events.filter((e) => e.type === 'ItemsSent')
    await w.register.upload(w.register.events.filter((e) => e.type !== 'ItemsSent'))
    const inBar = async () =>
      (await w.read()).balances
        .filter((b) => b.warehouse_id === bar.id && b.ingredient_id === w.flour)
        .map((b) => b.quantity)
    // Charged and then canceled: out of the bar and back to it.
    expect(await inBar()).toEqual([0])
    await w.register.upload(sent)
    expect(await inBar()).toEqual([0])
    expect((await w.left()).flour).toBe(10 * KG)
    // Uploaded again, it is already right.
    const before = await count(m.db, 'stock_movements')
    await w.register.upload(w.register.events)
    await settle(m, w)
    expect(await count(m.db, 'stock_movements')).toBe(before)
    expect(await ledgerMatches(m)).toBe(true)
  })

  /** An order with two pizzas that nobody sent, charged. */
  const charged = async () => {
    const m = await createWorld()
    const w = await kitchenWorld(m)
    later(m)
    const r = w.register
    const order = r.open()
    const item = r.order(order, w.pizza, { quantity: 2, unit_price: 0 })
    await r.upload()
    expect((await w.left()).flour).toBe(10 * KG)
    r.add(order, 'OrderClosed', {})
    await r.upload()
    return { m, w, r, order, item }
  }

  it('is taken when the order closes, once, whatever happens after', async () => {
    const { m, w, r, order, item } = await charged()
    expect((await w.left()).flour).toBe(9_500_000)
    expect((await w.history(w.flour)).movements[0]).toMatchObject({
      type: 'consumption',
      quantity: -500_000,
      order: { dish: 'Pizza', units: 2, event: 'OrderClosed' },
    })
    later(m)
    // The recipe of then, also if it is sent later.
    await w.edit('inventory.recipe', { ...w.recipe, items: [w.line(w.flour, 900_000)] })
    later(m)
    reopen(r, order)
    r.send(order, [item])
    await r.upload()
    expect((await w.left()).flour).toBe(9_500_000)
    r.void(order, item)
    r.add(order, 'OrderClosed', {})
    await r.upload()
    expect((await w.left()).flour).toBe(9_750_000)
    expect(await ledgerMatches(m)).toBe(true)
  })

  it('open again, more units, fewer or none move only the difference', async () => {
    const { m, w, r, order, item } = await charged()
    reopen(r, order)
    r.add(order, 'ItemChanged', { item_id: item, quantity: 3 })
    await r.upload()
    expect((await w.left()).flour).toBe(9_250_000)
    r.add(order, 'ItemChanged', { item_id: item, quantity: 1 })
    await r.upload()
    expect((await w.left()).flour).toBe(9_750_000)
    r.add(order, 'ItemRemoved', { item_id: item })
    await r.upload()
    expect(await w.left()).toEqual({ flour: 10 * KG, cheese: 5 * KG })
    expect(await ledgerMatches(m)).toBe(true)
  })

  it('also if it is removed from the order it was moved to', async () => {
    const { w, r, order, item } = await charged()
    reopen(r, order)
    const target = r.open()
    const added = r.events[1] as Extract<OrderEvent, { type: 'ItemAdded' }>
    const { catalog_version: _v, price_channel_id: _p, ...copy } = added.data
    r.add(
      order,
      'ItemsMoved',
      {
        target_order_id: target,
        items: [{ item: copy, status: 'pending', voided_quantity: 0, added_by: added.user_id }],
      },
      { related: [target] },
    )
    await r.upload()
    expect((await w.left()).flour).toBe(9_500_000)
    r.add(target, 'ItemRemoved', { item_id: item })
    await r.upload()
    expect((await w.left()).flour).toBe(10 * KG)
  })

  it('the send that arrives after the close takes its place, and nothing is taken twice', async () => {
    const m = await createWorld()
    const w = await kitchenWorld(m)
    later(m)
    const r = w.register
    const order = r.open()
    const item = r.order(order, w.pizza, { unit_price: 0 })
    const sent = r.send(order, [item])
    r.add(order, 'OrderClosed', {})
    await r.upload(r.events.filter((e) => e !== sent))
    expect((await w.left()).flour).toBe(9_750_000)
    await r.upload([sent])
    expect((await w.left()).flour).toBe(9_750_000)
    expect(await ledgerMatches(m)).toBe(true)
  })

  it('from the warehouse of its category’s station at that hour', async () => {
    const m = await createWorld()
    const w = await kitchenWorld(m)
    const bar = { id: newId(), name: 'Barra', active: true }
    await w.edit('inventory.warehouse', bar)
    const link = (warehouse_id: string | null) =>
      w.edit('inventory.station_warehouse', { station_id: w.ids.station, warehouse_id })
    await link(bar.id)
    await w.move(initial(bar.id, w.flour, 2 * KG, 4400))
    later(m)
    const r = w.register
    const order = r.open()
    r.order(order, w.pizza, { unit_price: 0 })
    r.order(order, w.pizza, { unit_price: 0 })
    r.add(order, 'OrderClosed', {})
    later(m)
    await link(null)
    await r.upload()
    expect((await w.left(bar.id)).flour).toBe(1_500_000)
    expect((await w.left()).flour).toBe(10 * KG)
  })
})

describe('orders with a time from before the inventory was on', () => {
  it('are shown only if they arrived with it on, for a week, and settle as always', async () => {
    const m = await createWorld()
    const w = await inventoryWorld(m, { on: false })
    const r = new Register(m, w.hub)
    r.sold(w.ids.product)
    await r.upload()
    later(m)
    // Sent before turning it on, and uploaded after: offline, or a clock behind.
    r.sold(w.ids.product)
    const free = r.open()
    r.order(free, w.ids.product, { unit_price: 0 })
    r.add(free, 'OrderClosed', {})
    later(m)
    await w.edit('inventory.activation', { enabled: true })
    later(m)
    const again = r.events[2] as OrderEvent
    r.void(
      again.aggregate_id,
      (again.data as { tickets: { item_ids: string[] }[] }).tickets[0]?.item_ids[0] as string,
    )
    await r.upload()
    // The first one was known before it was on: there is no doubt about it.
    expect((await w.read()).pending).toMatchObject({ orders: 0, before_activation: 2 })
    // Looked at again, the order says the same once.
    await r.upload(r.events)
    r.add(free, 'OrderReopened', {}, { reason: 'Faltaba algo' })
    r.add(free, 'OrderClosed', {})
    await r.upload()
    expect((await w.read()).pending).toMatchObject({ orders: 0, before_activation: 2 })
    expect(await count(m.db, 'stock_movements')).toBe(0)
    later(m, 8 * 24 * 60)
    const panel = panelOf(m, await signInAs(m, w.hub, w.ana))
    expect((await panel.read()).pending).toMatchObject({ orders: 0, before_activation: 0 })
  })
})
