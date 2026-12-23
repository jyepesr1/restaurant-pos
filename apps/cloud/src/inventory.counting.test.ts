import { newId } from '@pos/core'
import { describe, expect, it } from 'vitest'
import { retryDelayMs, settleStock } from './consumption'
import { adjustment, counting, initial, KG } from './testing/inventory'
import { kitchenWorld, later, ledgerMatches } from './testing/kitchen'
import { count, createWorld } from './testing/world'

// «Contar lo que hay ahora» and the history by parts (task 2.3, docs/PANEL.md).

describe('counting what there is now', () => {
  it('the cloud works out the difference, at the average, and sent twice counts once', async () => {
    const m = await createWorld()
    const w = await kitchenWorld(m)
    const counted = counting(w.warehouse, w.flour, 7 * KG, 10 * KG)
    const first = await w.move(counted)
    expect(first).toMatchObject({
      repeated: false,
      balance: { quantity: 7 * KG, value: 3_080_000 },
    })
    expect((await w.move(counted)).repeated).toBe(true)
    expect((await w.tryMove({ ...counted, quantity: KG })).status).toBe(409)
    expect((await w.history(w.flour)).movements[0]).toMatchObject({
      id: counted.id,
      type: 'count',
      quantity: -3 * KG,
      quantity_after: 7 * KG,
      reason: null,
      user: 'Ana Admin',
    })
    // The same as there is, or nothing at all, are counts too.
    await w.move(counting(w.warehouse, w.flour, 7 * KG, 7 * KG))
    await w.move(counting(w.warehouse, w.flour, 0, 7 * KG))
    expect((await w.left()).flour).toBe(0)
    expect(await ledgerMatches(m)).toBe(true)
  })

  it('if something was sold meanwhile, it says what there is before recording anything', async () => {
    const m = await createWorld()
    const w = await kitchenWorld(m)
    later(m)
    w.register.sold(w.pizza)
    await w.register.upload()
    const before = await count(m.db, 'stock_movements')
    const late = await w.tryMove(counting(w.warehouse, w.flour, 3 * KG, 10 * KG))
    expect(late).toMatchObject({
      status: 409,
      body: { error: 'stock_moved', balance: { quantity: 9_750_000 } },
    })
    expect(await count(m.db, 'stock_movements')).toBe(before)
    await w.move(counting(w.warehouse, w.flour, 3 * KG, 9_750_000))
    expect((await w.left()).flour).toBe(3 * KG)
    // What another person adjusted is seen the same way.
    const { sequence } = (await w.read()).balances.find((b) => b.ingredient_id === w.flour) ?? {}
    await w.move(adjustment(w.warehouse, w.flour, -KG), sequence ?? null)
    expect((await w.tryMove(counting(w.warehouse, w.flour, 3 * KG, 3 * KG))).status).toBe(409)
  })

  it('from below zero it ends in what was counted; what never moved starts from zero', async () => {
    const m = await createWorld()
    const w = await kitchenWorld(m, { flour: KG / 10 })
    later(m)
    w.register.sold(w.pizza)
    await w.register.upload()
    await w.move(counting(w.warehouse, w.flour, 2 * KG, -150_000))
    const { balances } = await w.read()
    expect(balances.find((b) => b.ingredient_id === w.flour)).toMatchObject({
      quantity: 2 * KG,
      value: 880_000,
    })
    const bar = { id: newId(), name: 'Barra', active: true }
    await w.edit('inventory.warehouse', bar)
    const nothing = await w.tryMove(counting(bar.id, w.flour, KG, 5))
    expect(nothing).toMatchObject({ status: 409, body: { error: 'stock_moved' } })
    await w.move(counting(bar.id, w.flour, KG, 0))
    expect((await w.left(bar.id)).flour).toBe(KG)
  })
})

describe('the history of an ingredient, by parts', () => {
  it('sales, what was done by hand, and what came back or was wasted', async () => {
    const m = await createWorld()
    const w = await kitchenWorld(m)
    later(m)
    for (const made of [false, true]) {
      const { order, item } = w.register.sold(w.pizza)
      w.register.void(order, item, 1, made)
    }
    await w.register.upload()
    await w.move(counting(w.warehouse, w.flour, 5 * KG, 9_750_000))
    const types = async (kind?: 'all' | 'sales' | 'by_hand' | 'returns') =>
      (await w.history(w.flour, undefined, undefined, kind)).movements.map((x) => x.type)
    expect(await types()).toEqual([
      'count',
      'waste',
      'consumption',
      'return',
      'consumption',
      'initial',
    ])
    expect(await types('by_hand')).toEqual(['count', 'initial'])
    // The one made and voided stops being a sale: the sales add up to what was sold.
    expect(await types('sales')).toEqual(['consumption', 'consumption', 'consumption'])
    expect(await types('returns')).toEqual(['waste', 'return'])
    expect(
      (await w.send('GET', `/v1/panel/inventory/movements?ingredient=${w.flour}&kind=x`)).status,
    ).toBe(400)
  })

  it('each part goes page by page, however many sales there are in between', async () => {
    const m = await createWorld()
    const w = await kitchenWorld(m)
    later(m)
    for (let i = 0; i < 70; i++) w.register.sold(w.pizza)
    await w.register.upload()
    const hand = await w.history(w.flour, undefined, undefined, 'by_hand')
    expect([hand.movements.length, hand.more]).toEqual([1, false])
    const first = await w.history(w.flour, undefined, undefined, 'sales')
    expect([first.movements.length, first.more]).toEqual([50, true])
    const last = first.movements.at(-1)?.sequence
    const second = await w.history(w.flour, last, undefined, 'sales')
    expect([second.movements.length, second.more]).toEqual([20, false])
  })
})

describe('what is still to be calculated', () => {
  it('says when it is tried again, and stops being a failure while it is', async () => {
    const m = await createWorld()
    const w = await kitchenWorld(m)
    later(m)
    w.register.sold(w.pizza)
    Object.assign((w.register.events[1] as { data: object }).data, { quantity: 1.5 })
    await m.cloud.receiveEvents(w.hub.hub, w.register.events)
    await settleStock(m.sql, w.hub.hub, () => m.clock.now)
    const retry_at = new Date(m.clock.now.getTime() + retryDelayMs(1)).toISOString()
    const read = async () => (await w.read()).pending
    expect(await read()).toMatchObject({ orders: 1, failing: 1, retry_at })
    m.clock.now = new Date(retry_at)
    // Its time has come: this same read is what tries it, so the screen has to look again.
    expect(await read()).toMatchObject({ orders: 1, failing: 0, retry_at: null })
    expect(await read()).toMatchObject({ orders: 1, failing: 1 })
  })
})

it('an initial stock still is only the first one by hand', async () => {
  const m = await createWorld()
  const w = await kitchenWorld(m)
  await w.move(counting(w.warehouse, w.flour, KG, 10 * KG))
  expect((await w.tryMove(initial(w.warehouse, w.flour, KG, 4000))).status).toBe(409)
})

it('says since when the register PC is silent: what it sells meanwhile is still to come', async () => {
  const m = await createWorld()
  const w = await kitchenWorld(m)
  later(m)
  w.register.sold(w.pizza)
  await w.register.upload()
  const seen = m.clock.now.toISOString()
  await m.db.query('UPDATE hubs SET last_seen_at = $1', [seen])
  later(m, 90)
  expect(await w.read()).toMatchObject({
    server_now: m.clock.now.toISOString(),
    local: { last_seen_at: seen },
  })
})
