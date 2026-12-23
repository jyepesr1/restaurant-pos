import { newId } from '@pos/core'
import { describe, expect, it } from 'vitest'
import { retryDelayMs, STUCK_ATTEMPTS, settleStock } from './consumption'
import { adjustment, counting, initial, KG, recipeData } from './testing/inventory'
import { kitchenWorld, later, ledgerMatches, type Register } from './testing/kitchen'
import { count, createWorld, type World } from './testing/world'

// What the last rounds of reviews of task 2.3 found (docs/DINERO.md, C26 to C30, and the ADR-022).

type Kitchen = Awaited<ReturnType<typeof kitchenWorld>>
const reason = { reason: 'Faltaba algo' }
const reopen = (r: Register, order: string) => r.add(order, 'OrderReopened', {}, reason)
const settle = (m: World, w: Kitchen) => settleStock(m.sql, w.hub.hub, () => m.clock.now)
const movements = (m: World) => count(m.db, 'stock_movements')
/** Looks at every order again, with nothing new. */
const again = async (m: World, w: Kitchen) => {
  const at = m.clock.now.toISOString()
  await m.db.query(
    `INSERT INTO stock_queue (restaurant_id, location_id, order_id, added_at, retry_at)
     SELECT DISTINCT restaurant_id, $1, aggregate_id, $2::timestamptz, $2::timestamptz
     FROM events WHERE aggregate_type = 'order'`,
    [w.hub.hub.locationId, at],
  )
  await settle(m, w)
}
const station = (w: Kitchen, warehouse_id: string | null) =>
  w.edit('inventory.station_warehouse', { station_id: w.ids.station, warehouse_id })
const warehouse = async (w: Kitchen, name: string) => {
  const id = newId()
  await w.edit('inventory.warehouse', { id, name, active: true })
  return id
}
/** Leaves a warehouse with nothing and archives it. */
const archive = async (w: Kitchen, id: string, name: string) => {
  for (const b of (await w.read()).balances)
    if (b.warehouse_id === id && b.quantity !== 0)
      await w.move(adjustment(id, b.ingredient_id, -b.quantity), b.sequence)
  await w.edit('inventory.warehouse', { id, name, active: false })
}

describe('events that arrive before the one that lets them happen', () => {
  for (const [name, edit, left] of [
    ['removing a dish', 'ItemRemoved', 10 * KG],
    ['changing its units', 'ItemChanged', 10 * KG - 750_000],
  ] as const)
    it(`${name}: the reopening that comes last looks at the order again`, async () => {
      const m = await createWorld()
      const w = await kitchenWorld(m)
      later(m)
      const r = w.register
      const order = r.open()
      const item = r.order(order, w.pizza, { quantity: 2, unit_price: 0 })
      r.add(order, 'OrderClosed', {})
      await r.upload()
      expect((await w.left()).flour).toBe(10 * KG - 500_000)
      const open = reopen(r, order)
      const change =
        edit === 'ItemRemoved'
          ? r.add(order, 'ItemRemoved', { item_id: item })
          : r.add(order, 'ItemChanged', { item_id: item, quantity: 3 })
      await r.upload([change])
      expect((await w.left()).flour).toBe(10 * KG - 500_000)
      await r.upload([open])
      expect((await w.left()).flour).toBe(left)
      expect(await ledgerMatches(m)).toBe(true)
    })
})

describe('an archived warehouse', () => {
  it('what was put right after archiving it is not put right again', async () => {
    const m = await createWorld()
    const w = await kitchenWorld(m)
    const bar = await warehouse(w, 'Barra')
    const cellar = await warehouse(w, 'Cava')
    later(m)
    const r = w.register
    const { order } = r.sold(w.pizza, { unit_price: 0 }, w.ids.station)
    later(m)
    await station(w, bar)
    later(m)
    r.add(order, 'OrderClosed', {})
    const sent = r.events.filter((e) => e.type === 'ItemsSent')
    await r.upload(r.events.filter((e) => e.type !== 'ItemsSent'))
    expect((await w.left(bar)).flour).toBe(-250_000)
    await archive(w, bar, 'Barra')
    later(m)
    // It had been sent, from the main one: what the bar gave comes back to where its station takes now.
    await r.upload(sent)
    const total = (await w.left()).flour
    const done = await movements(m)
    for (const where of [null, cellar, null, cellar]) {
      await station(w, where)
      later(m)
      await again(m, w)
      expect(await movements(m)).toBe(done)
    }
    expect((await w.left()).flour).toBe(total)
    expect(await ledgerMatches(m)).toBe(true)
  })

  it('nor a dish with no recipe that only takes by an option, with its station changed twice', async () => {
    const m = await createWorld()
    const w = await kitchenWorld(m)
    const extra = newId()
    await w.edit('inventory.recipe', { ...w.recipe, active: false })
    // The rules check the option is of the menu: straight into the records, as an old one.
    const { items, ...option } = recipeData(extra, [w.cheese])
    await m.db.query(
      `INSERT INTO records (restaurant_id, entity, id, version, content, updated_at)
       VALUES ($1, 'recipes', $2, 1, $3, now())`,
      [
        w.hub.restaurantId,
        option.id,
        { ...option, target: 'modifier', items: JSON.stringify(items), active: 1 },
      ],
    )
    const bar = await warehouse(w, 'Barra')
    const cellar = await warehouse(w, 'Cava')
    await station(w, bar)
    later(m)
    const r = w.register
    const { order, item } = r.sold(w.pizza, {}, w.ids.station)
    await r.upload()
    expect(await movements(m)).toBe(2)
    await archive(w, bar, 'Barra')
    later(m)
    r.change(order, item, [extra])
    await r.upload()
    expect((await w.left()).cheese).toBe(5 * KG - 250_000)
    const done = await movements(m)
    for (const where of [cellar, null, cellar]) {
      await station(w, where)
      later(m)
      await again(m, w)
      expect(await movements(m)).toBe(done)
    }
    expect(await ledgerMatches(m)).toBe(true)
  })
})

describe('the inventory turned off and on again', () => {
  const onAgain = async (m: World, w: Kitchen) => {
    for (const enabled of [false, true]) {
      later(m)
      await w.edit('inventory.activation', { enabled })
    }
    later(m)
  }

  it('C27: charged, off, on, open again and sent, it is taken once', async () => {
    const m = await createWorld()
    const w = await kitchenWorld(m)
    later(m)
    const r = w.register
    const order = r.open()
    const item = r.order(order, w.pizza, { quantity: 2, unit_price: 0 })
    r.add(order, 'OrderClosed', {})
    await r.upload()
    await onAgain(m, w)
    reopen(r, order)
    r.send(order, [item], w.ids.station)
    await r.upload()
    expect((await w.left()).flour).toBe(10 * KG - 500_000)
    expect((await w.read()).pending).toMatchObject({ orders: 0, before_activation: 0 })
    expect(await ledgerMatches(m)).toBe(true)
  })

  it('C28: with more units than then, only the new ones', async () => {
    const m = await createWorld()
    const w = await kitchenWorld(m)
    later(m)
    const r = w.register
    const order = r.open()
    const item = r.order(order, w.pizza, { quantity: 2, unit_price: 0 })
    r.add(order, 'OrderClosed', {})
    await r.upload()
    await onAgain(m, w)
    reopen(r, order)
    r.add(order, 'ItemChanged', { item_id: item, quantity: 5 })
    r.add(order, 'OrderClosed', {})
    await r.upload()
    expect((await w.left()).flour).toBe(10 * KG - 1_250_000)
    expect((await w.history(w.flour)).movements[0]?.order?.units).toBe(3)
  })
})

describe('counting with sales still to be taken', () => {
  /** A sale the cloud already has and has not taken yet. */
  const waiting = async (o: Parameters<typeof kitchenWorld>[1] = {}) => {
    const m = await createWorld()
    const w = await kitchenWorld(m, o)
    later(m)
    w.register.sold(w.pizza)
    return { m, w }
  }

  it('they are taken first: the person sees what there is before saving', async () => {
    const { m, w } = await waiting()
    await m.cloud.receiveEvents(w.hub.hub, w.register.events)
    const count = counting(w.warehouse, w.flour, 3 * KG, 10 * KG)
    expect(await w.tryMove(count)).toMatchObject({
      status: 409,
      body: { error: 'stock_moved', balance: { quantity: 9_750_000 } },
    })
    await w.move({ ...count, seen: 9_750_000 })
    await settle(m, w)
    expect((await w.left()).flour).toBe(3 * KG)
    expect(await ledgerMatches(m)).toBe(true)
  })

  it('also with the first count', async () => {
    const { m, w } = await waiting({ flour: null })
    await m.cloud.receiveEvents(w.hub.hub, w.register.events)
    await w.move(initial(w.warehouse, w.flour, 3 * KG, 4400))
    await settle(m, w)
    expect((await w.left()).flour).toBe(3 * KG)
  })

  it('and the ones whose note could not be written', async () => {
    const { m, w } = await waiting()
    await m.cloud.receiveEvents(w.hub.hub, w.register.events)
    await m.db.query('DELETE FROM stock_queue')
    await m.db.query('UPDATE hubs SET stock_missed_from = 1')
    const count = counting(w.warehouse, w.flour, 3 * KG, 10 * KG)
    expect(await w.tryMove(count)).toMatchObject({
      status: 409,
      body: { error: 'stock_moved', balance: { quantity: 9_750_000 } },
    })
  })

  it('if some cannot be taken, it says how many; the rest are, and an adjustment does not wait', async () => {
    const { m, w } = await waiting()
    const bad = w.register.sold(w.pizza)
    const added = w.register.events.find(
      (e) => e.type === 'ItemAdded' && e.aggregate_id === bad.order,
    ) as { data: object }
    Object.assign(added.data, { quantity: 1.5 })
    await m.cloud.receiveEvents(w.hub.hub, w.register.events)
    for (const movement of [
      counting(w.warehouse, w.flour, 3 * KG, 10 * KG),
      counting(w.warehouse, w.flour, 3 * KG, 9_750_000),
    ]) {
      const { status, body } = await w.tryMove(movement)
      expect([status, body.error]).toEqual([409, 'stock_pending'])
      expect(body.message).toContain('1 pedido')
    }
    expect((await w.left()).flour).toBe(9_750_000)
    const { sequence } = (await w.read()).balances.find((b) => b.ingredient_id === w.flour) ?? {}
    await w.move(adjustment(w.warehouse, w.flour, -KG), sequence ?? null)
  })

  it('the ones from before the inventory was on do not hold it back', async () => {
    const { m, w } = await waiting()
    await m.cloud.receiveEvents(w.hub.hub, w.register.events)
    await m.db.query(`UPDATE stock_queue SET retry_at = 'infinity', error = 'before_activation'`)
    await w.move(counting(w.warehouse, w.flour, 3 * KG, 10 * KG))
  })
})

describe('what counts as sold', () => {
  it('«Ventas» adds up to the consumption of the ledger', async () => {
    const m = await createWorld()
    const w = await kitchenWorld(m)
    later(m)
    const r = w.register
    for (const made of [false, true]) {
      const { order, item } = r.sold(w.pizza, { quantity: 3 })
      r.void(order, item, 1, made)
    }
    await r.upload()
    const [ledger] = (
      await m.db.query<{ q: string }>(
        `SELECT sum(quantity)::text AS q FROM stock_movements
         WHERE type = 'consumption' AND ingredient_id = $1`,
        [w.flour],
      )
    ).rows
    const sales = (await w.history(w.flour, undefined, undefined, 'sales')).movements
    expect(sales.reduce((n, x) => n + x.quantity, 0)).toBe(Number(ledger?.q))
    // The one that stops being a sale says so: it is not something that came in.
    expect(sales.map((x) => [x.quantity, x.to_waste])).toEqual([
      [250_000, true],
      [-750_000, false],
      [-750_000, false],
    ])
    // With everything together it still is one thing: the waste.
    const all = (await w.history(w.flour)).movements
    expect(all.filter((x) => x.to_waste)).toEqual([])
  })
})

describe('orders whose note could not be written', () => {
  it('opening «Inventario» is enough to take them, and it says so meanwhile', async () => {
    const m = await createWorld()
    const w = await kitchenWorld(m)
    later(m)
    w.register.sold(w.pizza)
    await m.cloud.receiveEvents(w.hub.hub, w.register.events)
    await m.db.query('DELETE FROM stock_queue')
    expect((await w.read()).pending).toMatchObject({ orders: 0, missed: false })
    await m.db.query('UPDATE hubs SET stock_missed_from = 1')
    expect((await w.read()).pending).toMatchObject({ orders: 0, missed: true })
    expect((await w.read()).pending).toMatchObject({ orders: 0, missed: false })
    expect((await w.left()).flour).toBe(9_750_000)
  })
})

describe('the first station', () => {
  it('is the register PC’s: by position and then by name, letter by letter as SQLite does', async () => {
    const m = await createWorld()
    const w = await kitchenWorld(m)
    const bar = await warehouse(w, 'Barra')
    // Neither has the category of the dish; «Á» goes after «B» for SQLite, not in Spanish.
    const other = newId()
    await m.db.query(
      `UPDATE records SET content = jsonb_set(content, '{station_id}', 'null')
       WHERE entity = 'categories'`,
    )
    await m.db.query(
      `UPDATE records SET content = jsonb_set(content, '{name}', '"Ático"') WHERE entity = 'stations'`,
    )
    await m.db.query(
      `INSERT INTO records (restaurant_id, location_id, entity, id, version, content, updated_at)
       SELECT restaurant_id, location_id, entity, $1, version,
              jsonb_set(content, '{name}', '"Barra"'), updated_at
       FROM records WHERE entity = 'stations' LIMIT 1`,
      [other],
    )
    await w.edit('inventory.station_warehouse', { station_id: other, warehouse_id: bar })
    later(m)
    const r = w.register
    const order = r.open()
    r.order(order, w.pizza, { unit_price: 0 })
    r.add(order, 'OrderClosed', {})
    await r.upload()
    expect((await w.left(bar)).flour).toBe(-250_000)
    expect((await w.left()).flour).toBe(10 * KG)
  })
})

describe('the notice of what is from before', () => {
  it('counts its days from the first time, not from the last event', async () => {
    const m = await createWorld()
    const w = await kitchenWorld(m)
    later(m)
    const r = w.register
    const order = r.open()
    const item = r.order(order, w.pizza)
    r.send(order, [item])
    for (const enabled of [false, true]) {
      later(m)
      await w.edit('inventory.activation', { enabled })
    }
    later(m)
    await r.upload()
    const first = m.clock.now.toISOString()
    const added = async () =>
      (
        await m.db.query<{ added_at: Date | string; error: string }>(
          'SELECT added_at, error FROM stock_queue',
        )
      ).rows.map((x) => [new Date(x.added_at).toISOString(), x.error])
    expect(await added()).toEqual([[first, 'before_activation']])
    later(m, 60)
    r.void(order, item)
    await r.upload()
    expect(await added()).toEqual([[first, 'before_activation']])
  })
})

describe('what a count is worth', () => {
  it('E13: the movement takes its value at the average; with no known cost, nothing', async () => {
    const m = await createWorld()
    const w = await kitchenWorld(m, { cheese: null })
    await w.move(counting(w.warehouse, w.flour, 7 * KG, 10 * KG))
    expect((await w.history(w.flour)).movements[0]).toMatchObject({
      type: 'count',
      quantity: -3 * KG,
      value: -1_320_000,
      value_after: 3_080_000,
    })
    await w.move(initial(w.warehouse, w.cheese, 5 * KG, null))
    await w.move(counting(w.warehouse, w.cheese, 7 * KG, 5 * KG))
    expect((await w.history(w.cheese)).movements[0]).toMatchObject({
      type: 'count',
      quantity: 2 * KG,
      value: 0,
      quantity_after: 7 * KG,
      value_after: 0,
      average: null,
    })
  })
})

describe('something done after turning it on, by a clock that says before', () => {
  it('a void that says it was before the send is not recorded twice', async () => {
    const m = await createWorld()
    const w = await kitchenWorld(m)
    const behind = new Date(m.clock.now.getTime() - 30 * 60_000).toISOString()
    later(m)
    const r = w.register
    const { order, item } = r.sold(w.pizza, { quantity: 2 })
    const reasoned = { reason: 'El cliente cambió', hub_estimated_time: behind }
    r.add(
      order,
      'ItemVoided',
      { item_id: item, quantity: 1, already_prepared: false, ticket_id: null },
      reasoned,
    )
    await r.upload()
    expect((await w.left()).flour).toBe(9_750_000)
    const done = await movements(m)
    await again(m, w)
    expect((await w.read()).pending).toMatchObject({ orders: 0, failing: 0 })
    expect(await movements(m)).toBe(done)
    expect(await ledgerMatches(m)).toBe(true)
  })

  it('and it is put right if what arrives later says it did something else', async () => {
    const m = await createWorld()
    const w = await kitchenWorld(m)
    const behind = new Date(m.clock.now.getTime() - 30 * 60_000).toISOString()
    later(m)
    const r = w.register
    const { order, item } = r.sold(w.pizza)
    const ready = r.add(order, 'ItemReady', { item_ids: [item] })
    r.add(order, 'OrderCanceled', {}, { reason: 'Se fueron', hub_estimated_time: behind })
    await r.upload(r.events.filter((e) => e !== ready))
    expect((await w.left()).flour).toBe(10 * KG)
    await r.upload([ready])
    // It was made: it is waste, and nothing comes back.
    expect((await w.left()).flour).toBe(9_750_000)
    expect(await ledgerMatches(m)).toBe(true)
  })
})

describe('a charge that arrives late, of a line divided since', () => {
  it('what came back of the half goes to the warehouse the whole was taken from', async () => {
    const m = await createWorld()
    const w = await kitchenWorld(m)
    const bar = await warehouse(w, 'Barra')
    later(m)
    const r = w.register
    const order = r.open()
    const item = r.order(order, w.pizza, { quantity: 2, unit_price: 0 })
    const charge = r.add(order, 'OrderClosed', {})
    later(m)
    reopen(r, order)
    const half = newId()
    r.add(order, 'ItemSplit', { item_id: item, new_item_id: half, quantity: 1 })
    r.add(order, 'ItemRemoved', { item_id: item })
    later(m)
    await station(w, bar)
    later(m)
    r.add(order, 'OrderClosed', {})
    reopen(r, order)
    r.add(order, 'ItemRemoved', { item_id: half })
    await r.upload(r.events.filter((e) => e !== charge))
    await r.upload([charge])
    expect([(await w.left()).flour, (await w.left(bar)).flour]).toEqual([10 * KG, 0])
    const done = await movements(m)
    await again(m, w)
    expect(await movements(m)).toBe(done)
    expect(await ledgerMatches(m)).toBe(true)
  })

  it('also of a half of the half', async () => {
    const m = await createWorld()
    const w = await kitchenWorld(m)
    const bar = await warehouse(w, 'Barra')
    later(m)
    const r = w.register
    const order = r.open()
    const item = r.order(order, w.pizza, { quantity: 3, unit_price: 0 })
    const charge = r.add(order, 'OrderClosed', {})
    later(m)
    reopen(r, order)
    const [half, last] = [newId(), newId()]
    r.add(order, 'ItemSplit', { item_id: item, new_item_id: half, quantity: 2 })
    r.add(order, 'ItemRemoved', { item_id: item })
    later(m)
    await station(w, bar)
    later(m)
    r.add(order, 'OrderClosed', {})
    reopen(r, order)
    r.add(order, 'ItemSplit', { item_id: half, new_item_id: last, quantity: 1 })
    r.add(order, 'ItemRemoved', { item_id: last })
    await r.upload(r.events.filter((e) => e !== charge))
    await r.upload([charge])
    expect([(await w.left()).flour, (await w.left(bar)).flour]).toEqual([9_750_000, 0])
    expect(await ledgerMatches(m)).toBe(true)
  })
})

describe('a waste that turns out not to be', () => {
  it('its correction counts among the sales, and is not told as a dish that was made', async () => {
    const m = await createWorld()
    const w = await kitchenWorld(m)
    later(m)
    const r = w.register
    const { order, item } = r.sold(w.pizza)
    r.add(order, 'ItemReady', { item_ids: [item] })
    const again = r.add(order, 'ItemReturnedToQueue', { item_ids: [item] })
    r.add(order, 'OrderCanceled', {}, { reason: 'Se fueron' })
    await r.upload(r.events.filter((e) => e !== again))
    expect((await w.left()).flour).toBe(9_750_000)
    await r.upload([again])
    expect((await w.left()).flour).toBe(10 * KG)
    const told = async (kind: 'sales' | 'all') =>
      (await w.history(w.flour, undefined, undefined, kind)).movements
        .filter((x) => x.order)
        .map((x) => [x.type, x.quantity, x.correction, x.to_waste])
        .reverse()
    expect(await told('sales')).toEqual([
      ['consumption', -250_000, false, false],
      ['consumption', 250_000, false, true],
      ['consumption', -250_000, true, false],
    ])
    // With everything together, the correction is there too: what it did not is the waste's pair.
    expect(await told('all')).toEqual(
      expect.arrayContaining([
        ['consumption', -250_000, true, false],
        ['waste', 250_000, true, false],
      ]),
    )
  })
})

describe('the notes of an order, in their order', () => {
  it('the tenth does not go before the ninth: the notice keeps the day of the first', async () => {
    const m = await createWorld()
    const w = await kitchenWorld(m)
    later(m)
    const r = w.register
    const order = r.open()
    const item = r.order(order, w.pizza)
    r.send(order, [item])
    for (const enabled of [false, true]) {
      later(m)
      await w.edit('inventory.activation', { enabled })
    }
    later(m)
    await m.db.query('ALTER TABLE stock_queue ALTER COLUMN id RESTART WITH 9')
    await r.upload()
    const first = m.clock.now.toISOString()
    later(m, 60)
    r.void(order, item)
    await r.upload()
    const { rows } = await m.db.query<{ id: string; added_at: string }>(
      'SELECT id::text, added_at FROM stock_queue',
    )
    expect(rows.map((x) => [x.id, new Date(x.added_at).toISOString()])).toEqual([['9', first]])
  })
})

describe('an order that can never be taken', () => {
  /** A good sale and a bad one (its line says one unit and a half), tried that many times. */
  const stuck = async (attempts: number) => {
    const m = await createWorld()
    const w = await kitchenWorld(m, { cheese: null })
    later(m)
    w.register.sold(w.pizza)
    const bad = w.register.sold(w.pizza)
    const added = w.register.events.find(
      (e) => e.type === 'ItemAdded' && e.aggregate_id === bad.order,
    ) as { id: string; data: object }
    Object.assign(added.data, { quantity: 1.5 })
    await m.cloud.receiveEvents(w.hub.hub, w.register.events)
    for (let n = 1; n <= attempts; n++) {
      if (n > 1) later(m, retryDelayMs(n - 1) / 60_000)
      await settle(m, w)
    }
    return { m, w, added }
  }
  const counts = (w: Kitchen) => [
    counting(w.warehouse, w.flour, 3 * KG, 9_750_000),
    initial(w.warehouse, w.cheese, 3 * KG, null),
  ]

  it('while it was tried a few times, nobody counts', async () => {
    const { w } = await stuck(STUCK_ATTEMPTS - 1)
    expect((await w.read()).pending).toMatchObject({ orders: 1, stuck: 0 })
    for (const movement of counts(w))
      for (const told of [0, 1])
        expect(await w.tryMove(movement, null, told)).toMatchObject({
          status: 409,
          body: { error: 'stock_pending' },
        })
  })

  it('after that, whoever was told can, and it is taken from what they counted', async () => {
    const { m, w, added } = await stuck(STUCK_ATTEMPTS)
    expect((await w.read()).pending).toMatchObject({ orders: 1, stuck: 1 })
    for (const movement of counts(w)) {
      // Not told yet: it says so instead of saving.
      const { status, body } = await w.tryMove(movement)
      expect([status, body.error]).toEqual([409, 'stock_stuck'])
      expect(body.message).toContain('1 pedido')
      await w.move(movement, null, 1)
    }
    expect((await w.left()).flour).toBe(3 * KG)
    // Faro fixes it: it is taken, from what was counted.
    await m.db.query('ALTER TABLE events DISABLE TRIGGER USER')
    await m.db.query(
      `UPDATE events SET content = jsonb_set(content, '{data,quantity}', '1') WHERE id = $1`,
      [added.id],
    )
    later(m, 24 * 60)
    await settle(m, w)
    expect((await w.read()).pending).toMatchObject({ orders: 0, stuck: 0 })
    expect((await w.left()).flour).toBe(2_750_000)
    expect(await ledgerMatches(m)).toBe(true)
  })

  it('a new one that cannot be taken yet still holds the count back', async () => {
    const { m, w } = await stuck(STUCK_ATTEMPTS)
    const [flour] = counts(w)
    const other = w.register.sold(w.pizza)
    const added = w.register.events.find(
      (e) => e.type === 'ItemAdded' && e.aggregate_id === other.order,
    ) as { data: object }
    Object.assign(added.data, { quantity: 1.5 })
    await m.cloud.receiveEvents(
      w.hub.hub,
      w.register.events.filter((e) => e.aggregate_id === other.order),
    )
    const { body } = await w.tryMove(flour as object, null, 1)
    expect(body.error).toBe('stock_pending')
    expect(body.message).toContain('1 pedido')
  })
})

describe('a line taken in an earlier time', () => {
  it('that it had been sent arrives after turning it off and on: nothing is missing', async () => {
    const m = await createWorld()
    const w = await kitchenWorld(m)
    later(m)
    const r = w.register
    const { order } = r.sold(w.pizza, { unit_price: 0 }, w.ids.station)
    r.add(order, 'OrderClosed', {})
    const sending = r.events.filter((e) => e.type === 'ItemsSent')
    await r.upload(r.events.filter((e) => e.type !== 'ItemsSent'))
    expect((await w.left()).flour).toBe(9_750_000)
    for (const enabled of [false, true]) {
      later(m)
      await w.edit('inventory.activation', { enabled })
    }
    later(m)
    await r.upload(sending)
    expect((await w.left()).flour).toBe(9_750_000)
    expect((await w.read()).pending).toMatchObject({ orders: 0, before_activation: 0 })
  })
})

describe('units taken in an earlier time, and units that were not', () => {
  const offAndOn = async (m: World, w: Kitchen) => {
    for (const enabled of [false, true]) {
      later(m)
      await w.edit('inventory.activation', { enabled })
    }
    later(m)
  }
  /** Two pizzas charged and open again. */
  const charged = async () => {
    const m = await createWorld()
    const w = await kitchenWorld(m)
    later(m)
    const r = w.register
    const order = r.open()
    const item = r.order(order, w.pizza, { quantity: 2, unit_price: 0 })
    const charge = r.add(order, 'OrderClosed', {})
    reopen(r, order)
    return { m, w, r, order, item, charge }
  }

  it.each([
    ['the first half', 0],
    ['the other half', 1],
  ])(
    'a late charge of a divided line, with %s sent before: each one is taken once',
    async (_, n) => {
      const { m, w, r, order, item, charge } = await charged()
      const half = newId()
      r.add(order, 'ItemSplit', { item_id: item, new_item_id: half, quantity: 1 })
      const parts = n === 0 ? [item, half] : [half, item]
      r.send(order, [parts[0] as string], w.ids.station)
      await r.upload(r.events.filter((e) => e !== charge))
      const known = r.events.length
      await offAndOn(m, w)
      r.send(order, [parts[1] as string], w.ids.station)
      await r.upload(r.events.slice(known))
      expect((await w.left()).flour).toBe(9_500_000)
      await r.upload([charge])
      expect((await w.left()).flour).toBe(9_500_000)
      expect((await w.read()).pending).toMatchObject({ orders: 0, before_activation: 0 })
      expect(await ledgerMatches(m)).toBe(true)
    },
  )

  it('more units than were taken, sent before and uploaded after: it says they are missing', async () => {
    const { m, w, r, order, item } = await charged()
    await r.upload()
    expect((await w.left()).flour).toBe(9_500_000)
    r.add(order, 'ItemChanged', { item_id: item, quantity: 5 })
    r.send(order, [item], w.ids.station)
    await offAndOn(m, w)
    await r.upload()
    expect((await w.left()).flour).toBe(9_500_000)
    expect((await w.read()).pending).toMatchObject({ orders: 0, before_activation: 1 })
  })

  it('a division that arrives late: both halves had been taken, as the whole', async () => {
    const m = await createWorld()
    const w = await kitchenWorld(m)
    later(m)
    const r = w.register
    const order = r.open()
    const item = r.order(order, w.pizza, { quantity: 2, unit_price: 0 })
    const half = newId()
    const split = r.add(order, 'ItemSplit', { item_id: item, new_item_id: half, quantity: 1 })
    r.add(order, 'OrderClosed', {})
    await r.upload(r.events.filter((e) => e !== split))
    expect((await w.left()).flour).toBe(9_500_000)
    const known = r.events.length
    await offAndOn(m, w)
    reopen(r, order)
    r.send(order, [item, half], w.ids.station)
    await r.upload([split, ...r.events.slice(known)])
    expect((await w.left()).flour).toBe(9_500_000)
    expect((await w.read()).pending).toMatchObject({ orders: 0, before_activation: 0 })
  })
})
