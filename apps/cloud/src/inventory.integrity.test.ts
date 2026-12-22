import { correctCost, enterStock, initialStock, moveStock, newId, unitCost } from '@pos/core'
import { describe, expect, it } from 'vitest'
import { inRestaurant } from './cloud'
import { type NewMovement, saveMovements } from './inventory'
import { lockCounter } from './records'
import {
  adjustment,
  ingredientData,
  initial,
  inventoryWorld,
  KG,
  recipeData,
} from './testing/inventory'
import { copyIds, copyOf, putCopy } from './testing/records'
import { createWorld, type World } from './testing/world'

// What the reviews of tasks 2.1 and 2.2 found: units that changed while a form was open, retries
// that were not the same thing, locations without a warehouse and movements that must add up.

const CONFLICT = 'Otra persona guardó antes. Revisa lo que cambió y toca Guardar de nuevo.'

async function stocked(m: World) {
  const w = await inventoryWorld(m)
  const flour = ingredientData('Harina')
  await w.edit('inventory.ingredient', flour)
  const warehouse = (await w.read()).records.find((r) => r.entity === 'warehouses')?.id as string
  return { ...w, flour: flour.id, flourData: flour, warehouse }
}

describe('the unit a movement was typed in', () => {
  it('is the ingredient’s now, or nothing is saved', async () => {
    const m = await createWorld()
    const w = await stocked(m)
    // Another screen turns grams into millilitres while this one has «5.000 g» typed.
    await w.edit('inventory.ingredient', { ...w.flourData, unit: 'ml' })
    const typed = initial(w.warehouse, w.flour, 5 * KG, 4000)
    expect(await w.tryMove(typed)).toMatchObject({
      status: 409,
      body: { error: 'conflict', message: CONFLICT },
    })
    expect((await w.read()).balances).toEqual([])
    expect((await w.tryMove({ ...typed, unit: 'ml' })).status).toBe(200)
    // Without it the server cannot tell: it is badly formed.
    const { unit: _, ...without } = adjustment(w.warehouse, w.flour, 5)
    expect((await w.tryMove(without)).status).toBe(400)
  })
})

describe('the unit a recipe’s line was typed in', () => {
  it('is what the ingredient has now, or the recipe is not saved', async () => {
    const m = await createWorld()
    const w = await stocked(m)
    const typed = recipeData(w.ids.product, [w.flour])
    const { version } = await w.read()
    await w.edit('inventory.ingredient', { ...w.flourData, unit: 'unit' })
    expect(await w.tryEdit('inventory.recipe', typed, version)).toMatchObject({
      status: 409,
      body: { error: 'conflict', message: CONFLICT },
    })
    expect((await w.read()).records.some((r) => r.entity === 'recipes')).toBe(false)
    const items = [{ type: 'ingredient', id: w.flour, unit: 'unit', quantity: 2000, waste: 0 }]
    await w.edit('inventory.recipe', { ...typed, items })
    const saved = (await w.read()).records.find((r) => r.entity === 'recipes')
    expect(JSON.parse(String(saved?.content.items))).toEqual([
      { type: 'ingredient', id: w.flour, quantity: 2000, waste: 0 },
    ])
  })
})

describe('«Deshacer» of an archived warehouse', () => {
  async function archived(m: World) {
    const w = await stocked(m)
    const [bar, cellar] = ['Barra', 'Cava'].map((name) => ({ id: newId(), name, active: true }))
    if (!bar || !cellar) throw new Error('two warehouses')
    for (const x of [bar, cellar]) await w.edit('inventory.warehouse', x)
    const link = (warehouse_id: string) => ({ station_id: w.ids.station, warehouse_id })
    await w.edit('inventory.station_warehouse', link(bar.id))
    const { version } = await w.edit('inventory.warehouse', { ...bar, active: false })
    const undo = () =>
      w.tryEdit(
        'inventory.changes',
        {
          changes: [
            { operation: 'inventory.warehouse', data: bar },
            { operation: 'inventory.station_warehouse', data: link(bar.id) },
          ],
        },
        version,
      )
    const now = async () => {
      const { records } = await w.read()
      return [bar.id, records.find((r) => r.entity === 'station_warehouses')?.id].map(
        (id) => records.find((r) => r.id === id)?.content,
      )
    }
    return { ...w, bar, cellar, link, undo, now }
  }

  it('puts back the warehouse and its stations', async () => {
    const m = await createWorld()
    const w = await archived(m)
    expect((await w.undo()).status).toBe(200)
    expect(await w.now()).toMatchObject([{ active: 1 }, { active: 1, warehouse_id: w.bar.id }])
  })

  it('does nothing at all if someone moved one of its stations since', async () => {
    const m = await createWorld()
    const w = await archived(m)
    await w.edit('inventory.station_warehouse', w.link(w.cellar.id))
    expect(await w.undo()).toMatchObject({ status: 409, body: { message: CONFLICT } })
    // Not half of it: the warehouse stays archived too.
    expect(await w.now()).toMatchObject([{ active: 0 }, { active: 1, warehouse_id: w.cellar.id }])
  })
})

describe('the same id again', () => {
  it('with another reason or from another location is a conflict, not a repeat', async () => {
    const m = await createWorld()
    const w = await stocked(m)
    const first = await w.move(initial(w.warehouse, w.flour, 5 * KG, 4000))
    const less = adjustment(w.warehouse, w.flour, -1000)
    await w.move(less, first.balance.sequence)
    expect((await w.tryMove({ ...less, reason: 'Se dañó' })).status).toBe(409)
    expect((await w.move(less)).repeated).toBe(true)
    // The same number of something else: 1 millilitre is not 1 gram.
    expect((await w.tryMove({ ...less, unit: 'ml' })).status).toBe(409)
    // The session moved to another location: the answer is not about this one's stock.
    m.clock.now = new Date(m.clock.now.getTime() + 60_000)
    const south = await inventoryWorld(m, { hub: await m.newHub(w.hub.restaurantId) })
    expect((await south.tryMove(less)).status).toBe(409)
  })
})

describe('a warehouse in every location', () => {
  const warehouses = async (m: World) =>
    (
      await m.db.query<{ location_id: string; name: string }>(
        `SELECT location_id, content->>'name' AS name FROM records WHERE entity = 'warehouses'
         ORDER BY version`,
      )
    ).rows

  it('is there as soon as the inventory is turned on, and once', async () => {
    const m = await createWorld()
    const north = await inventoryWorld(m, { on: false })
    m.clock.now = new Date(m.clock.now.getTime() + 60_000)
    const south = await inventoryWorld(m, {
      on: false,
      hub: await m.newHub(north.hub.restaurantId),
    })
    const { version } = await north.edit('inventory.activation', { enabled: true })
    const both = await warehouses(m)
    expect(both.map((w) => w.name)).toEqual(['Bodega principal', 'Bodega principal'])
    expect(new Set(both.map((w) => w.location_id))).toEqual(
      new Set([north.hub.hub.locationId, south.hub.hub.locationId]),
    )
    // The version covers what it created: saving next is not a conflict with one's own.
    expect((await north.read()).version).toBe(version)
    for (const enabled of [false, true]) await south.edit('inventory.activation', { enabled })
    expect(await warehouses(m)).toHaveLength(2)
  })

  it('arrives with a location opened later; with the inventory off there is none', async () => {
    const m = await createWorld()
    const north = await inventoryWorld(m)
    const later = await m.newHub(north.hub.restaurantId)
    const copy = copyOf(copyIds(later.restaurantId, later.hub.locationId))
    await putCopy(m, later, copy)
    await putCopy(m, later, copy)
    expect((await warehouses(m)).map((w) => w.location_id)).toEqual([
      north.hub.hub.locationId,
      later.hub.locationId,
    ])
    const other = await m.newHub()
    await putCopy(m, other, copyOf(copyIds(other.restaurantId, other.hub.locationId)))
    expect(await warehouses(m)).toHaveLength(2)
  })
})

describe('the count of the movements', () => {
  it('is each restaurant’s: it says nothing of how much the others move', async () => {
    const m = await createWorld()
    const a = await stocked(m)
    const b = await stocked(m)
    let after = (await a.move(initial(a.warehouse, a.flour, KG, 4000))).balance.sequence
    for (let i = 0; i < 3; i++)
      after = (await a.move(adjustment(a.warehouse, a.flour, -1), after)).balance.sequence
    expect(after).toBe(4)
    expect((await b.move(initial(b.warehouse, b.flour, KG, 4000))).balance.sequence).toBe(1)
    expect((await b.history(b.flour)).movements.map((x) => x.sequence)).toEqual([1])
  })
})

describe('a recipe nobody could cook', () => {
  it('is refused with what to check, and «Inventario» still opens', async () => {
    const m = await createWorld()
    const w = await stocked(m)
    const answer = await w.tryEdit('inventory.recipe', {
      ...recipeData(w.ids.product, [w.flour]),
      yield: 1,
      items: [
        { type: 'ingredient', id: w.flour, unit: 'g', quantity: 10_000_000_000, waste: 9900 },
      ],
    })
    expect(answer.status).toBe(400)
    expect(answer.body.message).toContain('«Pizza» lleva más de diez toneladas')
    expect((await w.read()).records.some((r) => r.entity === 'recipes')).toBe(false)
  })
})

describe('for any movements', () => {
  it('the balances are the sum of their movements, and the cost is the one recorded last', async () => {
    const m = await createWorld()
    const w = await stocked(m)
    // The same sequence every time (mulberry32).
    let seed = 20261222
    const random = (max: number) => {
      seed = (seed + 0x6d2b79f5) | 0
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
      return Math.floor((((t ^ (t >>> 14)) >>> 0) / 2 ** 32) * max)
    }
    const stocks = Array.from({ length: 6 }, (_, i) => ({
      warehouseId: i % 2 ? w.warehouse : newId(),
      ingredientId: newId(),
    }))
    const at = m.clock.now.toISOString()
    const movement = (
      stock: (typeof stocks)[number],
      type: NewMovement['type'] | 'purchase' | 'consumption',
      change: NewMovement['change'],
    ): NewMovement => ({
      ...stock,
      type: type as NewMovement['type'],
      source: 'panel',
      sourceId: newId(),
      reason: 'Prueba',
      cost: null,
      at,
      change,
    })
    const all: NewMovement[] = stocks.map((s) =>
      movement(s, 'initial', () => initialStock(random(9 * KG), unitCost(random(50_000), KG))),
    )
    for (let i = 0; i < 300; i++) {
      const s = stocks[random(stocks.length)] as (typeof stocks)[number]
      const [q, c, kind] = [1 + random(3 * KG), random(5_000_000), random(4)]
      all.push(
        kind === 0
          ? movement(s, 'purchase', (b) => enterStock(b, q, c))
          : kind === 1
            ? movement(s, 'cost_adjustment', (b) => correctCost(b, unitCost(c, 453_592)))
            : movement(s, kind === 2 ? 'consumption' : 'adjustment', (b) =>
                moveStock(b, kind === 2 ? -q : q - KG),
              ),
      )
    }
    const scope = { restaurantId: w.hub.restaurantId, locationId: w.hub.hub.locationId }
    for (let from = 0; from < all.length; from += 37)
      await inRestaurant(m.sql, scope.restaurantId, async (tx) => {
        await lockCounter(tx, scope.restaurantId)
        await saveMovements(tx, { ...scope, userId: null }, all.slice(from, from + 37), at)
      })
    const { rows } = await m.db.query<Record<string, unknown>>(
      `SELECT b.quantity = sum(m.quantity) AS quantity, b.value = sum(m.value) AS value,
              b.sequence = max(m.sequence) AS last,
              b.cost_sequence = max(m.sequence) FILTER
                (WHERE m.type IN ('initial', 'cost_adjustment', 'purchase')) AS cost,
              b.value = (array_agg(m.value_after ORDER BY m.sequence DESC))[1] AS value_after
       FROM stock_balances b JOIN stock_movements m USING (restaurant_id, warehouse_id, ingredient_id)
       GROUP BY b.restaurant_id, b.warehouse_id, b.ingredient_id`,
    )
    expect(rows).toEqual(
      stocks.map(() => ({
        quantity: true,
        value: true,
        last: true,
        cost: true,
        value_after: true,
      })),
    )
    // One after another, without gaps.
    const [count] = (
      await m.db.query('SELECT max(sequence)::int AS last, count(*)::int AS n FROM stock_movements')
    ).rows
    expect(count).toEqual({ last: all.length, n: all.length })
  })
})
