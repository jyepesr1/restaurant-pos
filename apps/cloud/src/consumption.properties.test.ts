import {
  newId,
  type OrderEvent,
  orderMovements,
  RecipeBook,
  type RecipeItem,
  type RecipeTarget,
} from '@pos/core'
import fc from 'fast-check'
import { beforeAll, describe, expect, it } from 'vitest'
import { shuffle } from '../../../packages/core/src/testing/freeze'
import { actionArb, Service } from '../../../packages/core/src/testing/simulator'
import { inRestaurant } from './cloud'
import { settleStock } from './consumption'
import { lockCounter, saveRecords } from './records'
import { inventoryWorld } from './testing/inventory'
import { later, ledgerMatches } from './testing/kitchen'
import { createWorld, SEED, type World } from './testing/world'

// Any service of two orders (the simulator of @pos/core: sends, voids, changes, divisions, moves,
// joins, cancellations and payments), uploaded in any order, in pieces and with repeats: the stock
// always ends as if everything had arrived at once and in its order, and as its movements say.

let m: World
beforeAll(async () => {
  m = await createWorld()
})

const [FLOUR, CHEESE] = [newId(), newId()]
const [PIZZA, SALAD, EXTRA, LESS] = [newId(), newId(), newId(), newId()]
const line = (id: string, quantity: number, waste = 0): RecipeItem => ({
  type: 'ingredient',
  id,
  quantity,
  waste,
})
const RECIPES: { target: RecipeTarget; target_id: string; yield: number; items: RecipeItem[] }[] = [
  {
    target: 'product',
    target_id: PIZZA,
    yield: 3000,
    items: [line(FLOUR, 250_001), line(CHEESE, 120_000, 1000)],
  },
  { target: 'modifier', target_id: EXTRA, yield: 1000, items: [line(CHEESE, 33_333, 700)] },
  { target: 'modifier', target_id: LESS, yield: 1000, items: [line(CHEESE, -50_000)] },
]
const BOOK = new RecipeBook(
  RECIPES.map((r) => ({
    id: newId(),
    target: r.target,
    targetId: r.target_id,
    name: null,
    unit: null,
    yield: r.yield,
    items: r.items,
  })),
)

/** The same service, with the dishes and options of this menu and at this restaurant's time. */
function onThisMenu(log: readonly OrderEvent[], at: string): OrderEvent[] {
  const last = (id: string) => id.charCodeAt(id.length - 1) % 3
  const text = JSON.stringify(log)
    .replaceAll(/"product_id":"(\w{26})"/g, (_, id) => `"product_id":"${last(id) ? PIZZA : SALAD}"`)
    .replaceAll(
      /"modifier_id":"(\w{26})"/g,
      (_, id) => `"modifier_id":"${last(id) ? EXTRA : LESS}"`,
    )
  return (JSON.parse(text) as OrderEvent[]).map((e, i) => ({
    ...e,
    sequence: i + 1,
    hub_estimated_time: at,
    received_at: at,
  }))
}

describe('whatever order they arrive in', () => {
  it('the stock ends the same, and it is the sum of its movements', async () => {
    let moved = 0
    let corrected = 0
    await fc.assert(
      fc.asyncProperty(
        fc.array(actionArb, { minLength: 25, maxLength: 60, size: 'max' }),
        fc.nat(1_000_000),
        fc.integer({ min: 1, max: 6 }),
        async (actions, order, pieces) => {
          const service = new Service()
          for (const a of actions) service.step(a)
          const w = await inventoryWorld(m)
          const { restaurantId } = w.hub
          const now = m.clock.now.toISOString()
          await inRestaurant(m.sql, restaurantId, async (tx) => {
            await lockCounter(tx, restaurantId)
            await saveRecords(
              tx,
              restaurantId,
              RECIPES.map((r) => ({
                entity: 'recipes',
                id: newId(),
                locationId: null,
                content: {
                  ...r,
                  items: JSON.stringify(r.items),
                  name: null,
                  unit: null,
                  active: 1,
                },
                before: null,
                userId: null,
                origin: 'system',
                hubId: null,
                now,
              })),
            )
          })
          later(m)
          const events = onThisMenu(service.log, m.clock.now.toISOString())
          const mixed = shuffle(events, order)
          const size = Math.ceil(mixed.length / pieces)
          for (let i = 0; i < mixed.length; i += size) {
            // Each piece comes with something that had already been uploaded.
            await m.cloud.receiveEvents(w.hub.hub, [
              ...mixed.slice(i, i + size),
              ...mixed.slice(0, i % 7),
            ])
            await settleStock(m.sql, w.hub.hub, () => m.clock.now)
          }
          const expected: Record<string, number> = {}
          for (const x of orderMovements(
            events.map((event) => ({ event, savedAt: m.clock.now.toISOString() })),
            { enabledAt: now, recipesAt: () => BOOK, warehouseFor: () => 'the only one' },
          ))
            expected[x.ingredientId] = (expected[x.ingredientId] ?? 0) + x.quantity
          const { rows } = await m.db.query<{ id: string; q: string; n: number; parts: number }>(
            `SELECT b.ingredient_id AS id, b.quantity::text AS q, count(*)::int AS n,
                    count(*) FILTER (WHERE m.part > 0)::int AS parts
             FROM stock_balances b JOIN stock_movements m USING (restaurant_id, warehouse_id, ingredient_id)
             WHERE b.restaurant_id = $1 GROUP BY b.ingredient_id, b.quantity`,
            [restaurantId],
          )
          for (const id of [FLOUR, CHEESE])
            expect(Number(rows.find((r) => r.id === id)?.q ?? 0)).toBe(expected[id] ?? 0)
          moved += rows.reduce((n, r) => n + r.n, 0)
          corrected += rows.reduce((n, r) => n + r.parts, 0)
          const { rows: left } = await m.db.query(
            'SELECT 1 FROM stock_queue WHERE restaurant_id = $1',
            [restaurantId],
          )
          expect(left).toEqual([])
        },
      ),
      { seed: SEED, numRuns: 150 },
    )
    expect(await ledgerMatches(m)).toBe(true)
    expect(moved).toBeGreaterThan(200)
    // The mixing did make some of them come out differently at first.
    expect(corrected).toBeGreaterThan(10)
  }, 600_000)
})
