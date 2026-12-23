import { newId } from '@pos/core'
import type { InventoryAnswer, PanelRecord } from './api'

// A small inventory for the panel's tests: flour at 4 pesos the gram and tomato at 5, a sauce that
// costs 10 pesos the gram, a pizza with its recipe, a wine by the glass or the bottle and a salad.

export const INVENTORY_IDS = {
  warehouse: newId(),
  station: newId(),
  tax: newId(),
  category: newId(),
  pizza: newId(),
  salad: newId(),
  wine: newId(),
  glass: newId(),
  bottle: newId(),
  flour: newId(),
  tomato: newId(),
  salt: newId(),
  sauce: newId(),
  pizzaRecipe: newId(),
}
const ID = INVENTORY_IDS

export const record = (
  entity: string,
  content: Record<string, unknown>,
  id = newId(),
): PanelRecord => ({
  entity,
  id,
  location_id: null,
  version: 1,
  content: { active: 1, ...content },
})

const ingredient = (id: string, name: string, minimum = 0) =>
  record(
    'ingredients',
    {
      name,
      unit: 'g',
      purchase_unit: 'Kilo',
      purchase_factor: 1_000_000,
      minimum_stock: minimum,
    },
    id,
  )
const product = (id: string, name: string, price: number, position: number) =>
  record('products', { name, price, position, category_id: ID.category, tax_id: ID.tax }, id)

export const inventoryAnswerOf = (over: Partial<InventoryAnswer> = {}): InventoryAnswer => ({
  enabled: true,
  version: 40,
  location_id: 'L',
  rounding_mode: 'half_up',
  records: [
    record('warehouses', { name: 'Bodega principal' }, ID.warehouse),
    record('stations', { name: 'Cocina' }, ID.station),
    record('taxes', { name: 'INC 8 %', rate: 800 }, ID.tax),
    record('categories', { name: 'Platos', position: 0 }, ID.category),
    product(ID.pizza, 'Pizza', 21_600, 0),
    product(ID.salad, 'Ensalada', 10_800, 1),
    product(ID.wine, 'Vino', 20_000, 2),
    record('variants', { product_id: ID.wine, name: 'Copa', price: 20_000, position: 0 }, ID.glass),
    record(
      'variants',
      { product_id: ID.wine, name: 'Botella', price: 90_000, position: 1 },
      ID.bottle,
    ),
    ingredient(ID.flour, 'Harina', 5_000_000),
    ingredient(ID.tomato, 'Tomate'),
    ingredient(ID.salt, 'Sal'),
    record(
      'recipes',
      {
        target: 'sub_recipe',
        target_id: null,
        name: 'Salsa',
        unit: 'g',
        yield: 1_000_000,
        items: JSON.stringify([
          { type: 'ingredient', id: ID.tomato, quantity: 2_000_000, waste: 0 },
        ]),
      },
      ID.sauce,
    ),
    record(
      'recipes',
      {
        target: 'product',
        target_id: ID.pizza,
        name: null,
        unit: null,
        yield: 1000,
        items: JSON.stringify([
          { type: 'ingredient', id: ID.flour, quantity: 250_000, waste: 0 },
          { type: 'sub_recipe', id: ID.sauce, quantity: 100_000, waste: 0 },
        ]),
      },
      ID.pizzaRecipe,
    ),
  ],
  balances: [
    {
      warehouse_id: ID.warehouse,
      ingredient_id: ID.flour,
      quantity: 4_000_000,
      value: 1_600_000,
      average: { n: '4', d: '10' },
      sequence: 7,
      cost_sequence: 7,
      by_hand: 7,
    },
    {
      warehouse_id: ID.warehouse,
      ingredient_id: ID.tomato,
      quantity: 1_000_000,
      value: 500_000,
      average: { n: '1', d: '2' },
      sequence: 8,
      cost_sequence: 8,
      by_hand: 8,
    },
  ],
  pending: {
    ...{ orders: 0, failing: 0, stuck: 0, retry_at: null },
    ...{ before_activation: 0, missed: false },
  },
  server_now: '2026-12-22T20:00:00.000Z',
  local: {
    last_seen_at: '2026-12-22T19:59:40.000Z',
    last_event_at: '2026-12-22T19:58:00.000Z',
    pending: 0,
  },
  ...over,
})
