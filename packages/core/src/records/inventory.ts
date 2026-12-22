import { z } from 'zod'
import { canonicalJson } from '../canonical'
import { Price } from '../events/common'
import { isValidId, newId } from '../id'
import {
  BASE_UNITS,
  isBaseUnit,
  RECIPE_QUANTITY_LIMIT,
  RECIPE_TARGETS,
  type Recipe,
  type RecipeItem,
  type RecipeTarget,
  recipeCycle,
  recipeSizes,
  STOCK_LIMIT,
  THOUSANDTHS,
  WASTE_LIMIT,
} from '../inventory'
import type { RecordEntity, RecordRow } from './entities'
import { type AnyOperation, type EditContext, operation, type StockFacts } from './operation'
import { EditConflict, EditError, type RecordSet } from './record-set'

// Editing the inventory's records (tasks 2.1 and 2.2, ADR-022): what the restaurant buys, where
// each location keeps it and what each dish takes. They live only in the cloud and are edited
// from the panel. The stock itself is not a record: it comes from the movements (`stock_movements`).
// Nothing is deleted: it is archived.

const Id = z.string().refine(isValidId, 'Debe ser un ULID')
const Name = z.string().trim().min(1).max(80)

export const InventoryActivation = z.strictObject({ enabled: z.boolean() })

export const IngredientData = z.strictObject({
  id: Id,
  name: Name,
  /** What recipes measure it in. */
  unit: z.enum(BASE_UNITS),
  /** What it is bought by: «Kilo», «Botella 750 ml». */
  purchase_unit: z.string().trim().min(1).max(40),
  /** Thousandths of the base unit in one purchase unit. */
  purchase_factor: z.int().min(1).max(RECIPE_QUANTITY_LIMIT),
  /** Below this, the panel warns; 0 never does. */
  minimum_stock: z.int().min(0).max(STOCK_LIMIT),
  active: z.boolean(),
})
export type IngredientData = z.infer<typeof IngredientData>

export const WarehouseData = z.strictObject({ id: Id, name: Name, active: z.boolean() })
export type WarehouseData = z.infer<typeof WarehouseData>

export const StationWarehouseData = z.strictObject({
  station_id: Id,
  /** Null: back to the location's first warehouse. */
  warehouse_id: Id.nullable(),
})

const RecipeQuantity = z
  .int()
  .min(-RECIPE_QUANTITY_LIMIT)
  .max(RECIPE_QUANTITY_LIMIT)
  .refine((q) => q !== 0, 'No puede ser cero')

export const RecipeItemData = z.strictObject({
  type: z.enum(['ingredient', 'sub_recipe']),
  id: Id,
  /** What it was measured in on that screen: with another unit now, the quantity means something else. */
  unit: z.enum(BASE_UNITS),
  quantity: RecipeQuantity,
  waste: z.int().min(0).max(WASTE_LIMIT),
})

/** The most lines of a recipe. */
export const RECIPE_LINES = 100

export const RecipeData = z.strictObject({
  id: Id,
  target: z.enum(RECIPE_TARGETS),
  target_id: Id.nullable(),
  name: Name.nullable(),
  unit: z.enum(BASE_UNITS).nullable(),
  yield: z.int().min(1).max(RECIPE_QUANTITY_LIMIT),
  items: z.array(RecipeItemData).max(RECIPE_LINES),
  active: z.boolean(),
})
export type RecipeData = z.infer<typeof RecipeData>

// ── Stock movements ────────────────────────────────────────────────────────────────────────────
// They are not records, but the screen sends them with the same rules everywhere.

/** Why someone adjusts a stock by hand. */
export const MovementReason = z.string().trim().min(3).max(200)

const MovementBase = {
  /** Made by the screen when the form opens: sent twice, it counts once. */
  id: Id,
  warehouse_id: Id,
  ingredient_id: Id,
  /** The ingredient's unit on that screen: another one now means the quantity is of something else. */
  unit: z.enum(BASE_UNITS),
}

/** What the panel records by hand; purchases, waste and the count of a whole warehouse, in 2.4. */
export const StockMovementData = z.discriminatedUnion('type', [
  z.strictObject({
    ...MovementBase,
    type: z.literal('initial'),
    quantity: z.int().min(0).max(STOCK_LIMIT),
    /** Pesos per purchase unit, and how much that unit was when it was typed; null: not known. */
    cost: z
      .strictObject({ pesos: Price, factor: z.int().min(1).max(RECIPE_QUANTITY_LIMIT) })
      .nullable(),
  }),
  z.strictObject({
    ...MovementBase,
    type: z.literal('adjustment'),
    quantity: z
      .int()
      .min(-STOCK_LIMIT)
      .max(STOCK_LIMIT)
      .refine((q) => q !== 0, 'No puede ser cero'),
    reason: MovementReason,
  }),
  z.strictObject({
    ...MovementBase,
    /** «Contar lo que hay ahora»: the cloud works out the difference with what there is then. */
    type: z.literal('count'),
    /** What the person counted. */
    quantity: z.int().min(0).max(STOCK_LIMIT),
    /** What the screen said there was: if it is another by now, the person sees it first. */
    seen: z.int().min(-STOCK_LIMIT).max(STOCK_LIMIT),
  }),
  z.strictObject({
    ...MovementBase,
    type: z.literal('cost_adjustment'),
    cost: z.strictObject({ pesos: Price, factor: z.int().min(1).max(RECIPE_QUANTITY_LIMIT) }),
    reason: MovementReason,
  }),
])
export type StockMovementData = z.infer<typeof StockMovementData>

// ── Reading the records ────────────────────────────────────────────────────────────────────────

/** Whether the restaurant has its inventory on: it starts off. */
export const inventoryEnabled = (set: RecordSet): boolean =>
  set.all('inventory_settings').some((s) => s.enabled === 1)

const readItems = (text: unknown): RecipeItem[] => {
  try {
    const items: unknown = JSON.parse(String(text))
    return Array.isArray(items) ? (items as RecipeItem[]) : []
  } catch {
    return []
  }
}

/** A stored recipe as the costs use it. */
export const recipeOf = (row: Readonly<RecordRow>): Recipe => ({
  id: String(row.id),
  target: row.target as RecipeTarget,
  targetId: row.target_id === null ? null : String(row.target_id),
  name: row.name === null ? null : String(row.name),
  unit: isBaseUnit(row.unit) ? row.unit : null,
  yield: Number(row.yield),
  items: readItems(row.items),
})

type Created = { id?: unknown; created_at?: unknown }
/**
 * The order the cloud created them in, by its clock; at the same instant, by id. The id alone does
 * not say it: the screen that makes it may have its clock behind, or be saved much later.
 */
export function byCreation(a: Readonly<Created>, b: Readonly<Created>): number {
  const at = (r: Readonly<Created>) => (typeof r.created_at === 'string' ? r.created_at : '~')
  const order = (x: string, y: string) => (x < y ? -1 : x > y ? 1 : 0)
  return order(at(a), at(b)) || order(String(a.id), String(b.id))
}

/**
 * The warehouse a station takes from: the one chosen for it, or the location's first, the oldest
 * of the ones in use (`byCreation`). Null if the location has none.
 */
export function warehouseOfStation(
  stationId: string | null,
  warehouses: readonly Readonly<RecordRow>[],
  links: readonly Readonly<RecordRow>[],
): string | null {
  const active = warehouses
    .filter((w) => w.active === 1)
    .sort(byCreation)
    .map((w) => String(w.id))
  const chosen = links.find((l) => l.active === 1 && l.station_id === stationId)?.warehouse_id
  if (typeof chosen === 'string' && active.includes(chosen)) return chosen
  return active[0] ?? null
}

// ── Rules ──────────────────────────────────────────────────────────────────────────────────────

const NO_FACTS: StockFacts = {
  hasMoved: () => false,
  hasStock: () => false,
  wasInRecipe: () => false,
}

const sameName = (a: unknown, b: unknown) =>
  String(a).normalize('NFC').toLocaleLowerCase('es') ===
  String(b).normalize('NFC').toLocaleLowerCase('es')

function requireEnabled(set: RecordSet) {
  if (!inventoryEnabled(set))
    throw new EditError('El inventario está apagado: actívalo antes de editarlo')
}

function requireFreeName(
  set: RecordSet,
  entity: RecordEntity,
  data: { id: string; name: string | null },
  what: string,
) {
  const other = set
    .active(entity)
    .find((r) => r.id !== data.id && r.name !== null && sameName(r.name, data.name))
  if (other) throw new EditError(`Ya hay ${what} que se llama «${other.name}»`)
}

/** Creates or updates a record of that id, refusing an id that is something else's. */
function save(set: RecordSet, entity: RecordEntity, id: string, fields: RecordRow) {
  const kind = set.kindOf(id)
  if (kind !== undefined && kind !== entity)
    throw new EditError('Ese id ya es de otro tipo de registro')
  if (kind) set.update(entity, id, fields)
  else set.insert(entity, id, fields)
  return { result: { id }, effects: {} }
}

const activeRecipes = (set: RecordSet) => set.active('recipes').map(recipeOf)

/** What the recipe is called in a message: its own name, or its dish's. */
export function recipeName(set: RecordSet, recipe: Recipe): string {
  if (recipe.target === 'sub_recipe') return recipe.name ?? 'Sub-receta'
  const id = recipe.targetId ?? ''
  if (recipe.target === 'product') return String(set.get('products', id)?.name ?? 'un producto')
  if (recipe.target === 'modifier') return String(set.get('modifiers', id)?.name ?? 'una opción')
  const variant = set.get('variants', id)
  const product = set.get('products', String(variant?.product_id))
  return product ? `${product.name} · ${variant?.name}` : 'una variante'
}

/** The recipes that use an ingredient or a sub-recipe, named («Pizza, Salsa y 3 más»). */
function usedBy(set: RecordSet, id: string, recipes: readonly Recipe[]): string | null {
  const names = recipes
    .filter((r) => r.id !== id && r.items.some((i) => i.id === id))
    .map((r) => recipeName(set, r))
  if (names.length === 0) return null
  const shown = names.slice(0, 3).join(', ')
  return names.length > 3 ? `${shown} y ${names.length - 3} más` : shown
}

function saveIngredient(set: RecordSet, data: IngredientData, ctx: EditContext) {
  requireEnabled(set)
  const facts = ctx.stock ?? NO_FACTS
  const current = set.get('ingredients', data.id)
  if (data.active) requireFreeName(set, 'ingredients', data, 'un insumo')
  if (current && current.unit !== data.unit) {
    // Every quantity stored of it would mean something else: archived recipes' too, and the ones
    // recipes had before, which a sale that has not arrived yet still takes (task 2.3).
    if (
      facts.hasMoved(data.id) ||
      facts.wasInRecipe(data.id) ||
      usedBy(set, data.id, set.all('recipes').map(recipeOf))
    )
      throw new EditError(
        'La unidad no se cambia después de usar el insumo: archívalo y crea otro con la unidad correcta',
      )
  }
  if (current && !data.active) {
    const used = usedBy(set, data.id, activeRecipes(set))
    if (used) throw new EditError(`Lo usan estas recetas: ${used}. Quítalo de ellas primero`)
    if (facts.hasStock(data.id))
      throw new EditError('Todavía tiene existencias: ajústalas a cero antes de archivarlo')
  }
  const { id, active, ...fields } = data
  return save(set, 'ingredients', id, { ...fields, active: active ? 1 : 0 })
}

function saveWarehouse(set: RecordSet, data: WarehouseData, ctx: EditContext) {
  requireEnabled(set)
  if (set.get('locations', ctx.locationId)?.active !== 1)
    throw new EditError('El restaurante no tiene sede')
  if (data.active) requireFreeName(set, 'warehouses', data, 'una bodega')
  const current = set.get('warehouses', data.id)
  if (current && !data.active && current.active === 1) {
    if (set.active('warehouses').length === 1)
      throw new EditError('Es la única bodega de la sede: crea otra antes de archivarla')
    if ((ctx.stock ?? NO_FACTS).hasStock(data.id))
      throw new EditError('Todavía tiene existencias: ajústalas a cero antes de archivarla')
    // Its stations go back to the location's first warehouse.
    for (const link of set.active('station_warehouses'))
      if (link.warehouse_id === data.id)
        set.update('station_warehouses', String(link.id), { active: 0 })
  }
  return save(set, 'warehouses', data.id, { name: data.name, active: data.active ? 1 : 0 })
}

function saveStationWarehouse(set: RecordSet, data: z.infer<typeof StationWarehouseData>) {
  requireEnabled(set)
  if (set.get('stations', data.station_id)?.active !== 1)
    throw new EditError('Esa estación no existe')
  if (data.warehouse_id && set.get('warehouses', data.warehouse_id)?.active !== 1)
    throw new EditError('Esa bodega no existe')
  const link = set.all('station_warehouses').find((l) => l.station_id === data.station_id)
  if (!data.warehouse_id) {
    if (link) set.update('station_warehouses', String(link.id), { active: 0 })
    return { result: {}, effects: {} }
  }
  save(set, 'station_warehouses', link ? String(link.id) : newId(), {
    station_id: data.station_id,
    warehouse_id: data.warehouse_id,
    active: 1,
  })
  return { result: {}, effects: {} }
}

const TARGET_ENTITY = {
  product: 'products',
  variant: 'variants',
  modifier: 'modifiers',
} as const satisfies Record<Exclude<RecipeTarget, 'sub_recipe'>, RecordEntity>

function checkTarget(set: RecordSet, data: RecipeData) {
  if (data.target === 'sub_recipe') {
    if (data.target_id !== null || !data.name || !data.unit)
      throw new EditError('Una sub-receta lleva nombre y unidad')
    if (data.active) {
      const other = set
        .active('recipes')
        .find((r) => r.id !== data.id && r.target === 'sub_recipe' && sameName(r.name, data.name))
      if (other) throw new EditError(`Ya hay una sub-receta que se llama «${other.name}»`)
    }
    return
  }
  if (!data.target_id || data.name !== null || data.unit !== null)
    throw new EditError('Escoge de qué plato, variante u opción es la receta')
  if (!set.get(TARGET_ENTITY[data.target], data.target_id))
    throw new EditError('Eso ya no está en la carta')
  // An option adds or takes away from one portion of its dish.
  if (data.target === 'modifier' && data.yield !== THOUSANDTHS)
    throw new EditError('La receta de una opción es de una porción')
  // Another screen made one meanwhile: whoever saves must see it before replacing it.
  if (
    data.active &&
    set.active('recipes').some((r) => r.id !== data.id && r.target_id === data.target_id)
  )
    throw new EditConflict()
}

function checkItems(set: RecordSet, data: RecipeData) {
  if (data.items.length === 0) throw new EditError('Agrega al menos un insumo')
  const seen = new Set<string>()
  for (const item of data.items) {
    const row = set.get(item.type === 'ingredient' ? 'ingredients' : 'recipes', item.id)
    if (!row || (item.type === 'sub_recipe' && row.target !== 'sub_recipe'))
      throw new EditError('Uno de los insumos no existe')
    if (row.active !== 1) throw new EditError(`«${row.name}» está archivado: quítalo de la receta`)
    if (seen.has(item.id)) throw new EditError(`«${row.name}» está dos veces: déjalo en una línea`)
    seen.add(item.id)
    // Nothing used it yet and someone changed its unit: 250 grams would become 250 units.
    if (row.unit !== item.unit) throw new EditConflict()
    if (item.quantity < 0 && data.target !== 'modifier')
      throw new EditError(`La cantidad de «${row.name}» debe ser mayor que cero`)
  }
}

function saveRecipe(set: RecordSet, data: RecipeData) {
  requireEnabled(set)
  const current = set.get('recipes', data.id)
  if (current && (current.target !== data.target || current.target_id !== data.target_id))
    throw new EditError('Una receta no se pasa a otro plato: crea una nueva')
  if (current && !data.active) return archiveRecipe(set, data.id)
  checkTarget(set, data)
  checkItems(set, data)
  if (
    current &&
    current.unit !== data.unit &&
    usedBy(set, data.id, set.all('recipes').map(recipeOf))
  )
    throw new EditError('La unidad no se cambia mientras otras recetas usan esta sub-receta')
  const { id, active, items, ...fields } = data
  const out = save(set, 'recipes', id, {
    ...fields,
    // One record per recipe, lines included: its history is what the dish took at each moment.
    // Without the units: what a recipe uses never changes its own.
    items: canonicalJson(items.map(({ unit: _, ...item }) => item)),
    active: active ? 1 : 0,
  })
  const recipes = activeRecipes(set)
  const loop = recipeCycle(recipes)
  if (loop)
    throw new EditError(
      `Una receta no puede contenerse a sí misma: ${loop.map((r) => recipeName(set, r)).join(' → ')}`,
    )
  requireCookable(set, recipes, data.id)
  return out
}

/** Its lines stay as they were: only what was checked when it was saved is ever kept. */
function archiveRecipe(set: RecordSet, id: string) {
  const used = usedBy(set, id, activeRecipes(set))
  if (used) throw new EditError(`La usan estas recetas: ${used}. Quítala de ellas primero`)
  return save(set, 'recipes', id, { active: 0 })
}

/** Refuses a recipe that leaves itself, or one that uses it, with an impossible size. */
function requireCookable(set: RecordSet, recipes: readonly Recipe[], id: string) {
  const affected = new Set([id])
  for (let before = 0; before < affected.size; ) {
    before = affected.size
    for (const r of recipes) if (r.items.some((i) => affected.has(i.id))) affected.add(r.id)
  }
  const sizeOf = recipeSizes(recipes)
  for (const r of recipes) {
    const problem = affected.has(r.id) ? sizeOf(r) : null
    if (problem === 'too_deep')
      throw new EditError(
        `«${recipeName(set, r)}» tiene demasiadas sub-recetas una dentro de otra: junta algunas`,
      )
    if (problem === 'too_much')
      throw new EditError(
        `Una porción de «${recipeName(set, r)}» lleva más de diez toneladas: revisa las cantidades y para cuánto rinde`,
      )
  }
}

/** The name of the warehouse each location starts with. */
export const FIRST_WAREHOUSE = 'Bodega principal'

const permission = () => 'manage_inventory' as const

/** Several edits that are one: «Deshacer» of a warehouse puts it back with its stations. */
export const InventoryChanges = z.strictObject({
  changes: z
    .array(
      z.discriminatedUnion('operation', [
        z.strictObject({ operation: z.literal('inventory.ingredient'), data: IngredientData }),
        z.strictObject({ operation: z.literal('inventory.warehouse'), data: WarehouseData }),
        z.strictObject({
          operation: z.literal('inventory.station_warehouse'),
          data: StationWarehouseData,
        }),
        z.strictObject({ operation: z.literal('inventory.recipe'), data: RecipeData }),
      ]),
    )
    .min(1)
    .max(200),
})

/** One after another over the same records: they are saved all together, or none is. */
function saveChanges(
  set: RecordSet,
  { changes }: z.infer<typeof InventoryChanges>,
  ctx: EditContext,
) {
  for (const c of changes) {
    if (c.operation === 'inventory.ingredient') saveIngredient(set, c.data, ctx)
    else if (c.operation === 'inventory.warehouse') saveWarehouse(set, c.data, ctx)
    else if (c.operation === 'inventory.station_warehouse') saveStationWarehouse(set, c.data)
    else saveRecipe(set, c.data)
  }
  return { result: {}, effects: {} }
}

/**
 * The inventory's edits. Apart from `OPERATIONS`: only the cloud runs them, from the panel. A hub
 * neither has these records nor forwards these edits.
 */
export const INVENTORY_OPERATIONS = {
  /**
   * Turns the restaurant's inventory on or off. The first time, the location gets a warehouse; an
   * edit only has its own location's records, so the cloud gives the others theirs.
   */
  'inventory.activation': operation({
    schema: InventoryActivation,
    permission,
    apply: (set, data, ctx) => {
      const current = set.all('inventory_settings')[0]
      if (inventoryEnabled(set) !== data.enabled)
        save(set, 'inventory_settings', current ? String(current.id) : newId(), {
          enabled: data.enabled ? 1 : 0,
          // Sales from before this moment never take from the stock (task 2.3).
          enabled_at: data.enabled ? ctx.now : (current?.enabled_at ?? null),
        })
      if (
        data.enabled &&
        set.active('warehouses').length === 0 &&
        set.get('locations', ctx.locationId)?.active === 1
      )
        set.insert('warehouses', newId(), { name: FIRST_WAREHOUSE })
      return { result: { enabled: data.enabled }, effects: {} }
    },
  }),
  'inventory.ingredient': operation({
    schema: IngredientData,
    permission,
    apply: saveIngredient,
  }),
  'inventory.warehouse': operation({ schema: WarehouseData, permission, apply: saveWarehouse }),
  'inventory.station_warehouse': operation({
    schema: StationWarehouseData,
    permission,
    apply: saveStationWarehouse,
  }),
  'inventory.recipe': operation({ schema: RecipeData, permission, apply: saveRecipe }),
  'inventory.changes': operation({ schema: InventoryChanges, permission, apply: saveChanges }),
} satisfies Record<string, AnyOperation>

export const inventoryOperationNamed = (name: string): AnyOperation | undefined =>
  Object.hasOwn(INVENTORY_OPERATIONS, name)
    ? INVENTORY_OPERATIONS[name as keyof typeof INVENTORY_OPERATIONS]
    : undefined
