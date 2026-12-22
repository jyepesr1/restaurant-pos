import { describe, expect, it } from 'vitest'
import { newId } from '../id'
import type { RecordEntity, RecordRow } from './entities'
import { operationNamed } from './index'
import {
  byCreation,
  INVENTORY_OPERATIONS,
  inventoryEnabled,
  inventoryOperationNamed,
  recipeOf,
  StockMovementData,
  warehouseOfStation,
} from './inventory'
import type { EditContext, StockFacts } from './operation'
import { EditConflict, RecordSet } from './record-set'

const LOCATION = newId()
const [CATEGORY, TAX, GROUP] = [newId(), newId(), newId()]
const [PIZZA, WINE, GLASS, EXTRA, KITCHEN, BAR] = [
  newId(),
  newId(),
  newId(),
  newId(),
  newId(),
  newId(),
]

const context = (stock?: Partial<StockFacts>): EditContext => ({
  restaurantId: newId(),
  locationId: LOCATION,
  now: '2026-12-22T15:00:00.000Z',
  userId: null,
  stock: { hasMoved: () => false, hasStock: () => false, wasInRecipe: () => false, ...stock },
  secrets: { newPin: () => '', pinVerifier: () => '', passwordHash: () => '' },
})

function menu() {
  const row = (entity: RecordEntity, id: string, fields: RecordRow) => ({
    entity,
    row: { id, active: 1, ...fields },
  })
  return new RecordSet([
    row('locations', LOCATION, { name: 'Sede' }),
    row('stations', KITCHEN, { name: 'Cocina' }),
    row('stations', BAR, { name: 'Barra' }),
    row('products', PIZZA, { name: 'Pizza', category_id: CATEGORY, tax_id: TAX, price: 40_900 }),
    row('products', WINE, { name: 'Vino', category_id: CATEGORY, tax_id: TAX, price: 90_000 }),
    row('variants', GLASS, { name: 'Copa', product_id: WINE, price: 18_000 }),
    row('modifiers', EXTRA, { name: 'Extra queso', group_id: GROUP, extra_price: 3000 }),
  ])
}

/** Runs an operation as the cloud does: the schema first, then the rules. */
function run(
  set: RecordSet,
  name: keyof typeof INVENTORY_OPERATIONS,
  data: unknown,
  ctx = context(),
) {
  const op = inventoryOperationNamed(name)
  if (!op) throw new Error(name)
  return op.apply(set, op.schema.parse(data), ctx).result as { id: string }
}

function on() {
  const set = menu()
  run(set, 'inventory.activation', { enabled: true })
  return set
}

const ingredient = (name: string, changes: object = {}) => ({
  id: newId(),
  name,
  unit: 'g',
  purchase_unit: 'Kilo',
  purchase_factor: 1_000_000,
  minimum_stock: 0,
  active: true,
  ...changes,
})
const line = (id: string, quantity = 1000, changes: object = {}) => ({
  type: 'ingredient',
  id,
  unit: 'g',
  quantity,
  waste: 0,
  ...changes,
})
/** As a recipe keeps its lines: without the unit the screen sent to check it. */
const kept = (items: object[]) => items.map(({ unit: _, ...item }: { unit?: string }) => item)
const inner = (id: string, quantity = 1000) => line(id, quantity, { type: 'sub_recipe' })
const recipe = (
  target: string,
  target_id: string | null,
  items: object[],
  changes: object = {},
) => ({
  id: newId(),
  target,
  target_id,
  name: null,
  unit: null,
  yield: 1000,
  items,
  active: true,
  ...changes,
})
const sub = (name: string, items: object[], changes: object = {}) =>
  recipe('sub_recipe', null, items, { name, unit: 'g', ...changes })

describe('turning the inventory on', () => {
  it('starts off, and nothing is edited until it is on', () => {
    const set = menu()
    expect(inventoryEnabled(set)).toBe(false)
    for (const [name, data] of [
      ['inventory.ingredient', ingredient('Harina')],
      ['inventory.warehouse', { id: newId(), name: 'Bar', active: true }],
      ['inventory.station_warehouse', { station_id: BAR, warehouse_id: null }],
      ['inventory.recipe', recipe('product', PIZZA, [line(newId())])],
    ] as const)
      expect(() => run(set, name, data), name).toThrow('está apagado')
    expect(set.writes()).toEqual([])
  })

  it('gives the location its first warehouse, once', () => {
    const set = on()
    expect(set.active('warehouses').map((w) => w.name)).toEqual(['Bodega principal'])
    run(set, 'inventory.activation', { enabled: true })
    run(set, 'inventory.activation', { enabled: false })
    expect(inventoryEnabled(set)).toBe(false)
    run(
      set,
      'inventory.activation',
      { enabled: true },
      { ...context(), now: '2027-01-01T00:00:00.000Z' },
    )
    expect(set.all('inventory_settings')).toMatchObject([
      { enabled: 1, enabled_at: '2027-01-01T00:00:00.000Z' },
    ])
    expect(set.all('warehouses')).toHaveLength(1)
  })

  it('its operations are not among the ones a hub runs or forwards', () => {
    for (const name of Object.keys(INVENTORY_OPERATIONS))
      expect(operationNamed(name)).toBeUndefined()
    expect(inventoryOperationNamed('toString')).toBeUndefined()
    for (const name of Object.keys(INVENTORY_OPERATIONS))
      expect(inventoryOperationNamed(name)?.permission({})).toBe('manage_inventory')
  })
})

describe('ingredients', () => {
  it('are created and changed, with a name of their own', () => {
    const set = on()
    const flour = ingredient('  Harina ')
    run(set, 'inventory.ingredient', flour)
    expect(set.get('ingredients', flour.id)).toMatchObject({ name: 'Harina', active: 1 })
    expect(() => run(set, 'inventory.ingredient', ingredient('HARINA'))).toThrow('«Harina»')
    run(set, 'inventory.ingredient', { ...flour, minimum_stock: 5000 })
    expect(set.get('ingredients', flour.id)?.minimum_stock).toBe(5000)
    // An archived name is free again, but cannot come back over the new one.
    run(set, 'inventory.ingredient', { ...flour, active: false })
    run(set, 'inventory.ingredient', ingredient('Harina'))
    expect(() => run(set, 'inventory.ingredient', flour)).toThrow('«Harina»')
  })

  it('refuse quantities that are not whole thousandths, an empty unit and another record’s id', () => {
    const set = on()
    for (const bad of [
      { purchase_factor: 0 },
      { purchase_factor: 1.5 },
      { purchase_factor: 10_000_000_001 },
      { minimum_stock: -1 },
      { unit: 'kg' },
      { purchase_unit: ' ' },
      { name: '' },
      { cost: 5 },
    ])
      expect(() => run(set, 'inventory.ingredient', ingredient('X', bad))).toThrow()
    expect(() => run(set, 'inventory.ingredient', ingredient('X', { id: PIZZA }))).toThrow(
      'otro tipo',
    )
  })

  it('keep their unit once used', () => {
    const set = on()
    const flour = ingredient('Harina')
    run(set, 'inventory.ingredient', flour)
    run(set, 'inventory.ingredient', { ...flour, unit: 'ml' })
    run(set, 'inventory.ingredient', flour)
    const moved = context({ hasMoved: (id) => id === flour.id })
    expect(() => run(set, 'inventory.ingredient', { ...flour, unit: 'ml' }, moved)).toThrow(
      'La unidad no se cambia',
    )
    // No recipe has it now, but one did: a sale of then may still be on its way.
    const before = context({ wasInRecipe: (id) => id === flour.id })
    expect(() => run(set, 'inventory.ingredient', { ...flour, unit: 'ml' }, before)).toThrow(
      'La unidad no se cambia',
    )
    const r = recipe('product', PIZZA, [line(flour.id)])
    run(set, 'inventory.recipe', r)
    run(set, 'inventory.recipe', { ...r, active: false })
    expect(() => run(set, 'inventory.ingredient', { ...flour, unit: 'ml' })).toThrow(
      'La unidad no se cambia',
    )
  })

  it('are not archived while a recipe uses them or there are any left', () => {
    const set = on()
    const flour = ingredient('Harina')
    run(set, 'inventory.ingredient', flour)
    const gone = { ...flour, active: false }
    const recipes = [
      recipe('product', PIZZA, [line(flour.id)]),
      recipe('variant', GLASS, [line(flour.id)]),
      recipe('modifier', EXTRA, [line(flour.id, -5)]),
      sub('Masa', [line(flour.id)]),
    ]
    for (const r of recipes) run(set, 'inventory.recipe', r)
    expect(() => run(set, 'inventory.ingredient', gone)).toThrow(
      'Pizza, Vino · Copa, Extra queso y 1 más',
    )
    for (const r of recipes) run(set, 'inventory.recipe', { ...r, active: false })
    expect(() =>
      run(set, 'inventory.ingredient', gone, context({ hasStock: (id) => id === flour.id })),
    ).toThrow('existencias')
    run(set, 'inventory.ingredient', gone)
    expect(set.get('ingredients', flour.id)?.active).toBe(0)
  })
})

describe('warehouses', () => {
  const warehouse = (name: string) => ({ id: newId(), name, active: true })

  it('a station takes from the one chosen for it, or from the first', () => {
    const set = on()
    const first = String(set.active('warehouses')[0]?.id)
    const bar = warehouse('Bodega del bar')
    run(set, 'inventory.warehouse', bar)
    const of = (station: string | null) =>
      warehouseOfStation(station, set.all('warehouses'), set.all('station_warehouses'))
    expect(of(BAR)).toBe(first)
    run(set, 'inventory.station_warehouse', { station_id: BAR, warehouse_id: bar.id })
    expect([of(BAR), of(KITCHEN), of(null)]).toEqual([bar.id, first, first])
    run(set, 'inventory.station_warehouse', { station_id: BAR, warehouse_id: null })
    expect(of(BAR)).toBe(first)
    run(set, 'inventory.station_warehouse', { station_id: BAR, warehouse_id: bar.id })
    expect(set.all('station_warehouses')).toHaveLength(1)
    // Archiving it sends its stations back to the first one.
    run(set, 'inventory.warehouse', { ...bar, active: false })
    expect(of(BAR)).toBe(first)
    expect(set.active('station_warehouses')).toEqual([])
    expect(warehouseOfStation(BAR, [], [])).toBeNull()
  })

  it('the first one is the one the cloud created first, whatever its id', () => {
    const [low, high, last] = [newId(), newId(), newId()]
    const made = (id: string, created_at: string, active = 1) => ({ id, created_at, active })
    const at = (n: number) => `2026-12-22T15:00:0${n}.000Z`
    // The device of the second one had its clock behind: its id is lower.
    const all = [made(low, at(5)), made(high, at(1)), made(last, at(1))]
    expect([...all].sort(byCreation).map((w) => w.id)).toEqual([high, last, low])
    expect(warehouseOfStation(BAR, all, [])).toBe(high)
    // At the same instant, the lowest id; archived, it is no longer the first.
    expect(warehouseOfStation(BAR, [made(high, at(1), 0), all[2] as RecordRow], [])).toBe(last)
    expect(warehouseOfStation(BAR, [{ id: low, active: 1 }, made(last, at(9))], [])).toBe(last)
  })

  it('one is put back with its stations in one edit, or nothing is', () => {
    const set = on()
    const bar = warehouse('Bar')
    run(set, 'inventory.warehouse', bar)
    const link = (warehouse_id: string) => ({
      operation: 'inventory.station_warehouse',
      data: { station_id: BAR, warehouse_id },
    })
    run(set, 'inventory.station_warehouse', link(bar.id).data)
    run(set, 'inventory.warehouse', { ...bar, active: false })
    // The order matters: the station cannot take from a warehouse that is not back yet.
    const back = { operation: 'inventory.warehouse', data: bar }
    expect(() => run(set, 'inventory.changes', { changes: [link(bar.id), back] })).toThrow(
      'no existe',
    )
    run(set, 'inventory.changes', { changes: [back, link(bar.id)] })
    expect(set.active('station_warehouses')).toMatchObject([{ warehouse_id: bar.id }])
    // It runs any other edit of the inventory, and only those.
    const flour = ingredient('Harina')
    run(set, 'inventory.changes', {
      changes: [
        { operation: 'inventory.ingredient', data: flour },
        { operation: 'inventory.recipe', data: recipe('product', PIZZA, [line(flour.id)]) },
      ],
    })
    expect(set.active('recipes')).toHaveLength(1)
    for (const changes of [
      [],
      [{ operation: 'inventory.activation', data: { enabled: false } }],
      [{ operation: 'inventory.warehouse', data: { ...bar, extra: 1 } }],
    ])
      expect(() => run(set, 'inventory.changes', { changes })).toThrow()
  })

  it('refuse the last one, one with stock, a repeated name and what does not exist', () => {
    const set = on()
    const first = set.active('warehouses')[0] as RecordRow
    const gone = { id: String(first.id), name: 'Bodega principal', active: false }
    expect(() => run(set, 'inventory.warehouse', gone)).toThrow('única bodega')
    expect(() => run(set, 'inventory.warehouse', warehouse('bodega PRINCIPAL'))).toThrow('Ya hay')
    const bar = warehouse('Bar')
    run(set, 'inventory.warehouse', bar)
    expect(() =>
      run(set, 'inventory.warehouse', gone, context({ hasStock: (id) => id === gone.id })),
    ).toThrow('existencias')
    for (const data of [
      { station_id: newId(), warehouse_id: bar.id },
      { station_id: BAR, warehouse_id: newId() },
    ])
      expect(() => run(set, 'inventory.station_warehouse', data)).toThrow('no existe')
    expect(() =>
      run(set, 'inventory.warehouse', bar, { ...context(), locationId: newId() }),
    ).toThrow('no tiene sede')
  })
})

describe('recipes', () => {
  function kitchen() {
    const set = on()
    const flour = ingredient('Harina')
    const cheese = ingredient('Queso')
    run(set, 'inventory.ingredient', flour)
    run(set, 'inventory.ingredient', cheese)
    return { set, flour: flour.id, cheese: cheese.id }
  }

  it('are one record with their lines, read back as they were saved', () => {
    const { set, flour, cheese } = kitchen()
    const r = recipe('product', PIZZA, [line(flour, 250_000), line(cheese, 1, { waste: 1000 })], {
      yield: 4000,
    })
    run(set, 'inventory.recipe', r)
    expect(recipeOf(set.get('recipes', r.id) as RecordRow)).toEqual({
      id: r.id,
      target: 'product',
      targetId: PIZZA,
      name: null,
      unit: null,
      yield: 4000,
      items: kept(r.items),
    })
    // The same content again changes nothing: the order of an object's keys does not count.
    const again = new RecordSet(
      (['inventory_settings', 'ingredients', 'recipes', 'products'] as const).flatMap((entity) =>
        set.all(entity).map((row) => ({ entity, row })),
      ),
    )
    run(again, 'inventory.recipe', {
      ...r,
      items: r.items.map((i) => Object.fromEntries(Object.entries(i).reverse())),
    })
    expect(again.writes()).toEqual([])
    expect(recipeOf({ ...(set.get('recipes', r.id) as RecordRow), items: 'x' }).items).toEqual([])
    expect(recipeOf({ ...(set.get('recipes', r.id) as RecordRow), items: '{}' }).items).toEqual([])
  })

  it('one per dish: a second one, made on another screen, is a conflict', () => {
    const { set, flour } = kitchen()
    const first = recipe('product', PIZZA, [line(flour)])
    run(set, 'inventory.recipe', first)
    const second = recipe('product', PIZZA, [line(flour, 5)])
    expect(() => run(set, 'inventory.recipe', second)).toThrow(EditConflict)
    // The variant's and the option's are others; an archived one leaves its place.
    run(set, 'inventory.recipe', recipe('variant', GLASS, [line(flour)]))
    run(set, 'inventory.recipe', { ...first, active: false })
    run(set, 'inventory.recipe', second)
    expect(() => run(set, 'inventory.recipe', first)).toThrow(EditConflict)
  })

  it('a line typed in another unit is a conflict: 250 grams are not 250 units', () => {
    const { set, flour } = kitchen()
    const dough = sub('Masa', [line(flour)])
    run(set, 'inventory.recipe', dough)
    const cheese = ingredient('Queso crema')
    run(set, 'inventory.ingredient', cheese)
    const typed = recipe('product', PIZZA, [line(cheese.id, 250_000), inner(dough.id)])
    // Nothing used them yet, so another screen could change their units.
    run(set, 'inventory.ingredient', { ...cheese, unit: 'unit' })
    expect(() => run(set, 'inventory.recipe', typed)).toThrow(EditConflict)
    run(set, 'inventory.recipe', { ...dough, unit: 'ml' })
    const inUnits = line(cheese.id, 2_000, { unit: 'unit' })
    expect(() =>
      run(set, 'inventory.recipe', { ...typed, items: [inUnits, inner(dough.id)] }),
    ).toThrow(EditConflict)
    run(set, 'inventory.recipe', {
      ...typed,
      items: [inUnits, line(dough.id, 1000, { type: 'sub_recipe', unit: 'ml' })],
    })
    const { unit: _, ...without } = line(cheese.id)
    expect(() => run(set, 'inventory.recipe', { ...typed, items: [without] })).toThrow()
  })

  it('only an option takes away', () => {
    const { set, flour } = kitchen()
    run(set, 'inventory.recipe', recipe('modifier', EXTRA, [line(flour, -5000)]))
    expect(() => run(set, 'inventory.recipe', recipe('product', PIZZA, [line(flour, -1)]))).toThrow(
      'mayor que cero',
    )
    expect(() =>
      run(set, 'inventory.recipe', recipe('modifier', EXTRA, [line(flour)], { yield: 2000 })),
    ).toThrow('una porción')
  })

  it('refuse bad lines and bad targets', () => {
    const { set, flour } = kitchen()
    const old = ingredient('Viejo')
    run(set, 'inventory.ingredient', old)
    run(set, 'inventory.ingredient', { ...old, active: false })
    const dishOf = recipe('variant', GLASS, [line(flour)])
    run(set, 'inventory.recipe', dishOf)
    const of =
      (items: object[], changes: object = {}) =>
      () =>
        run(set, 'inventory.recipe', recipe('product', PIZZA, items, changes))
    expect(of([])).toThrow('al menos un insumo')
    expect(of([line(newId())])).toThrow('no existe')
    expect(of([line(old.id)])).toThrow('está archivado')
    expect(of([line(flour), line(flour)])).toThrow('dos veces')
    // Only sub-recipes go inside another recipe.
    expect(of([inner(dishOf.id)])).toThrow('no existe')
    expect(of([line(flour, 0)])).toThrow()
    expect(of([line(flour, 0.5)])).toThrow()
    expect(of([line(flour, 1, { waste: 9901 })])).toThrow()
    expect(of([line(flour)], { yield: 0 })).toThrow()
    expect(of([line(flour)], { name: 'Pizza' })).toThrow('Escoge')
    expect(of([line(flour)], { target_id: newId() })).toThrow('ya no está en la carta')
    expect(of([line(flour)], { target_id: null })).toThrow('Escoge')
    expect(() => run(set, 'inventory.recipe', sub('Masa', [line(flour)], { unit: null }))).toThrow(
      'nombre y unidad',
    )
    expect(() =>
      run(set, 'inventory.recipe', { ...dishOf, target: 'product', target_id: PIZZA }),
    ).toThrow('no se pasa a otro plato')
  })

  it('never contain themselves, not even through others', () => {
    const { set, flour } = kitchen()
    const dough = sub('Masa', [line(flour)])
    const base = sub('Base', [line(flour), inner(dough.id)])
    for (const r of [dough, base]) run(set, 'inventory.recipe', r)
    expect(() => run(set, 'inventory.recipe', { ...dough, items: [inner(dough.id)] })).toThrow(
      'Masa → Masa',
    )
    // The set keeps what a refused edit did: each edit starts from what is stored.
    set.update('recipes', dough.id, { items: JSON.stringify(dough.items) })
    expect(() =>
      run(set, 'inventory.recipe', { ...dough, items: [line(flour), inner(base.id)] }),
    ).toThrow(/no puede contenerse a sí misma: (Masa → Base → Masa|Base → Masa → Base)/)
  })

  it('a sub-recipe keeps its name, its unit and its place while others use it', () => {
    const { set, flour } = kitchen()
    const dough = sub('Masa', [line(flour)])
    run(set, 'inventory.recipe', dough)
    expect(() => run(set, 'inventory.recipe', sub('masa', [line(flour)]))).toThrow('«Masa»')
    run(set, 'inventory.recipe', recipe('product', PIZZA, [inner(dough.id)]))
    expect(() => run(set, 'inventory.recipe', { ...dough, unit: 'ml' })).toThrow('unidad')
    expect(() => run(set, 'inventory.recipe', { ...dough, active: false })).toThrow('Pizza')
  })
})

describe('sizes of a recipe', () => {
  it('refuses the one that makes it, or another that uses it, impossible to cook', () => {
    const set = on()
    const flour = ingredient('Harina')
    run(set, 'inventory.ingredient', flour)
    const dough = sub('Masa', [line(flour.id, 1_000_000)], { yield: 1_000_000 })
    const pizza = recipe('product', PIZZA, [inner(dough.id, 1_000_000)])
    run(set, 'inventory.recipe', dough)
    run(set, 'inventory.recipe', pizza)
    // A yield of 0,01 g: each gram of dough takes 100 kg, and a pizza a hundred tonnes.
    expect(() => run(set, 'inventory.recipe', { ...dough, yield: 10 })).toThrow('«Pizza»')
    expect(() =>
      run(set, 'inventory.recipe', { ...dough, items: [line(flour.id, 10_000_000_000)], yield: 1 }),
    ).toThrow('diez toneladas')
  })

  it('refuses too many sub-recipes one inside another', () => {
    const set = on()
    const flour = ingredient('Harina')
    run(set, 'inventory.ingredient', flour)
    let items = [line(flour.id)]
    for (let i = 0; i <= 10; i++) {
      const r = sub(`Masa ${i}`, items)
      run(set, 'inventory.recipe', r)
      items = [inner(r.id)]
    }
    expect(() => run(set, 'inventory.recipe', sub('Otra', items))).toThrow('demasiadas sub-recetas')
  })
})

describe('archiving a recipe', () => {
  it('only archives it: its lines and its yield stay as they were checked', () => {
    const set = on()
    const flour = ingredient('Harina')
    run(set, 'inventory.ingredient', flour)
    const pizza = recipe('product', PIZZA, [line(flour.id)])
    run(set, 'inventory.recipe', pizza)
    run(set, 'inventory.recipe', {
      ...pizza,
      items: [line(newId(), -5)],
      yield: 7,
      active: false,
    })
    const row = set.get('recipes', pizza.id) as RecordRow
    expect(row.active).toBe(0)
    expect(recipeOf(row)).toMatchObject({ yield: 1000, items: kept(pizza.items) })
  })
})

describe('movements recorded by hand', () => {
  const base = { id: newId(), warehouse_id: newId(), ingredient_id: newId(), unit: 'g' }
  const valid = (data: object) => StockMovementData.safeParse({ ...base, ...data }).success

  it('an initial stock may be zero or of unknown cost; an adjustment always has its reason', () => {
    const cost = { pesos: 4000, factor: 1_000_000 }
    expect(valid({ type: 'initial', quantity: 0, cost })).toBe(true)
    expect(valid({ type: 'initial', quantity: 5, cost: null })).toBe(true)
    expect(valid({ type: 'initial', quantity: -5, cost })).toBe(false)
    expect(valid({ type: 'adjustment', quantity: -5, reason: 'Se regó' })).toBe(true)
    expect(valid({ type: 'adjustment', quantity: 0, reason: 'Se regó' })).toBe(false)
    expect(valid({ type: 'adjustment', quantity: 5, reason: '  ' })).toBe(false)
    expect(valid({ type: 'cost_adjustment', cost, reason: 'Mal digitado' })).toBe(true)
    // A count is what there is, never less than nothing; what the screen said may be.
    expect(valid({ type: 'count', quantity: 0, seen: -500 })).toBe(true)
    expect(valid({ type: 'count', quantity: -1, seen: 0 })).toBe(false)
    expect(valid({ type: 'count', quantity: 5 })).toBe(false)
    expect(valid({ type: 'purchase', quantity: 5, cost })).toBe(false)
    // Without the unit the screen had, nobody knows what the quantity is of.
    expect(valid({ type: 'initial', quantity: 5, cost, unit: undefined })).toBe(false)
  })
})
