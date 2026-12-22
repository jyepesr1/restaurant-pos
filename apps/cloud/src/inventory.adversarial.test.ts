import { newId, STOCK_LIMIT } from '@pos/core'
import { describe, expect, it } from 'vitest'
import { Inventory } from './inventory'
import type { Sql } from './sql'
import {
  adjustment,
  ingredientData,
  initial,
  inventoryWorld,
  KG,
  recipeData,
} from './testing/inventory'
import { panelRequest } from './testing/panel'
import { count, createWorld, type World } from './testing/world'

// Adversarial cases of the inventory (tasks 2.1 and 2.2): references across locations and
// restaurants, a closed session, a failure halfway through a transaction, the limits of the
// numbers and turning it off and on.

async function stocked(m: World) {
  const w = await inventoryWorld(m)
  const flour = ingredientData('Harina')
  await w.edit('inventory.ingredient', flour)
  const warehouse = (await w.read()).records.find((r) => r.entity === 'warehouses')?.id as string
  return { ...w, flour: flour.id, flourData: flour, warehouse }
}

/** A second location of the same restaurant, with its own warehouse. */
async function twoLocations(m: World) {
  const north = await stocked(m)
  m.clock.now = new Date(m.clock.now.getTime() + 60_000)
  const south = await inventoryWorld(m, { hub: await m.newHub(north.hub.restaurantId) })
  const own = (await south.read()).records.find((r) => r.entity === 'warehouses')?.id as string
  return { north, south, southWarehouse: own }
}

describe('the id of another location’s warehouse', () => {
  it('cannot be used to archive it, stock and all', async () => {
    const m = await createWorld()
    const { north, south } = await twoLocations(m)
    await north.move(initial(north.warehouse, north.flour, 5 * KG, 4000))
    // The same session cookie can end up on another location (another tab changes it) while the
    // warehouse's sheet is open: it then saves with the other location's scope.
    await south.tryEdit('inventory.warehouse', {
      id: north.warehouse,
      name: 'Cambiada desde otra sede',
      active: false,
    })
    const [row] = (
      await m.db.query<{ name: string; active: number }>(
        `SELECT content->>'name' AS name, (content->>'active')::int AS active FROM records
         WHERE entity = 'warehouses' AND id = $1`,
        [north.warehouse],
      )
    ).rows
    expect(row).toEqual({ name: 'Bodega principal', active: 1 })
  })

  it('is not accepted for a station, a movement or a history', async () => {
    const m = await createWorld()
    const { north, south, southWarehouse } = await twoLocations(m)
    const start = initial(north.warehouse, north.flour, KG, 4000)
    await north.move(start)
    const link = await south.tryEdit('inventory.station_warehouse', {
      station_id: south.ids.station,
      warehouse_id: north.warehouse,
    })
    expect(link.status).toBe(400)
    expect((await south.tryMove(adjustment(north.warehouse, north.flour, 5))).status).toBe(400)
    expect((await south.history(north.flour)).movements).toEqual([])
    expect((await south.history(north.flour, undefined, start.id)).movements).toEqual([])
    await south.move(initial(southWarehouse, north.flour, 2 * KG, 5000))
    expect((await north.read()).balances.map((b) => b.quantity)).toEqual([KG])
    expect((await south.read()).balances.map((b) => b.quantity)).toEqual([2 * KG])
  })
})

describe('references to another restaurant', () => {
  it('a recipe, a station’s warehouse and a sub-recipe refuse them all', async () => {
    const m = await createWorld()
    const a = await stocked(m)
    const b = await stocked(m)
    const sub = {
      ...recipeData(a.ids.product, [a.flour]),
      target: 'sub_recipe',
      target_id: null,
      name: 'Masa',
      unit: 'g',
    }
    await a.edit('inventory.recipe', sub)
    const before = await count(m.db, 'records')
    const tries = [
      b.tryEdit('inventory.recipe', recipeData(a.ids.product, [b.flour])),
      b.tryEdit('inventory.recipe', {
        ...recipeData(b.ids.product, [b.flour]),
        items: [{ type: 'sub_recipe', id: sub.id, unit: 'g', quantity: 1000, waste: 0 }],
      }),
      b.tryEdit('inventory.station_warehouse', {
        station_id: a.ids.station,
        warehouse_id: b.warehouse,
      }),
      b.tryEdit('inventory.station_warehouse', {
        station_id: b.ids.station,
        warehouse_id: a.warehouse,
      }),
    ]
    expect((await Promise.all(tries)).map((r) => r.status)).toEqual([400, 400, 400, 400])
    expect(await count(m.db, 'records')).toBe(before)
  })
})

describe('a closed session', () => {
  it('no longer reads or writes the inventory', async () => {
    const m = await createWorld()
    const w = await stocked(m)
    const out = await panelRequest(m, 'POST', '/v1/panel/sign-out', { cookie: w.cookie })
    expect(out.status).toBeLessThan(300)
    const statuses = [
      (await w.send('GET', '/v1/panel/inventory')).status,
      (await w.send('GET', `/v1/panel/inventory/movements?ingredient=${w.flour}`)).status,
      (await w.tryMove(initial(w.warehouse, w.flour, KG, 1))).status,
      (await w.tryEdit('inventory.ingredient', ingredientData('Sal'))).status,
    ]
    expect(statuses).toEqual([401, 401, 401, 401])
    expect(await count(m.db, 'stock_movements')).toBe(0)
  })
})

describe('a failure halfway through', () => {
  it('leaves no movement without its balance, and the retry counts once', async () => {
    const m = await createWorld()
    const w = await stocked(m)
    const broken = (s: Sql): Sql => ({
      query: (text, params) => {
        if (text.includes('INSERT INTO stock_balances')) throw new Error('connection lost')
        return s.query(text, params)
      },
      execute: (script) => s.execute(script),
      transaction: (job) => s.transaction((tx) => job(broken(tx))),
    })
    const movement = initial(w.warehouse, w.flour, KG, 4000)
    const scope = {
      restaurantId: w.hub.restaurantId,
      locationId: w.hub.hub.locationId,
      userId: w.ids.admin,
    }
    await expect(new Inventory(broken(m.sql)).move(scope, movement as never, null)).rejects.toThrow(
      'connection lost',
    )
    expect(await count(m.db, 'stock_movements')).toBe(0)
    expect((await w.move(movement)).repeated).toBe(false)
    expect(await count(m.db, 'stock_movements')).toBe(1)
  })
})

describe('numbers at the limit', () => {
  it('refuses what does not fit and stores nothing of it', async () => {
    const m = await createWorld()
    const w = await stocked(m)
    const tries = [
      initial(w.warehouse, w.flour, STOCK_LIMIT + 1, 1),
      initial(w.warehouse, w.flour, -1, 1),
      initial(w.warehouse, w.flour, 0.5, 1),
      // Within the quantity's limit, beyond the value's.
      {
        ...initial(w.warehouse, w.flour, STOCK_LIMIT, 1),
        cost: { pesos: 100_000_000, factor: 1 },
      },
    ]
    for (const t of tries) expect((await w.tryMove(t)).status).toBe(400)
    expect(await count(m.db, 'stock_movements')).toBe(0)
    const full = await w.move(initial(w.warehouse, w.flour, STOCK_LIMIT, 4000))
    const over = await w.tryMove(adjustment(w.warehouse, w.flour, 1), full.balance.sequence)
    expect(over.status).toBe(400)
    expect(await count(m.db, 'stock_movements')).toBe(1)
  })
})

describe('off and on again', () => {
  it('keeps what there was; off, nothing is written; no second initial stock', async () => {
    const m = await createWorld()
    const w = await stocked(m)
    const first = await w.move(initial(w.warehouse, w.flour, KG, 4000))
    await w.edit('inventory.activation', { enabled: false })
    const off = [
      (await w.tryMove(adjustment(w.warehouse, w.flour, 5), first.balance.sequence)).status,
      (await w.tryEdit('inventory.recipe', recipeData(w.ids.product, [w.flour]))).status,
      (await w.tryEdit('inventory.warehouse', { id: newId(), name: 'Barra', active: true })).status,
    ]
    expect(off).toEqual([400, 400, 400])
    await w.edit('inventory.activation', { enabled: false })
    await w.edit('inventory.activation', { enabled: true })
    const view = await w.read()
    expect(view.balances).toEqual([{ ...first.balance, by_hand: first.balance.sequence }])
    expect(view.records.filter((r) => r.entity === 'warehouses')).toHaveLength(1)
    expect((await w.tryMove(initial(w.warehouse, w.flour, KG, 1))).status).toBe(409)
  })
})

describe('archiving a recipe', () => {
  it('does not store lines that point at nothing', async () => {
    const m = await createWorld()
    const w = await stocked(m)
    const recipe = recipeData(w.ids.product, [w.flour])
    await w.edit('inventory.recipe', recipe)
    const ghost = newId()
    await w.tryEdit('inventory.recipe', {
      ...recipe,
      active: false,
      items: [{ type: 'ingredient', id: ghost, unit: 'g', quantity: -5, waste: 0 }],
    })
    const stored = (await w.read()).records.find((r) => r.id === recipe.id)
    expect(String(stored?.content.items)).not.toContain(ghost)
  })
})
