import {
  type BaseUnit,
  costInLocation,
  type DishCost,
  dishMargin,
  type Fraction,
  type IngredientData,
  isBaseUnit,
  type LocatedStock,
  type Margin,
  newId,
  type Recipe,
  RecipeCosts,
  type RecipeData,
  type RecipeTarget,
  type RoundingMode,
  readQuantity,
  recipeOf,
  STOCK_LIMIT,
  type StockMovementData,
  THOUSANDTHS,
  WASTE_LIMIT,
} from '@pos/core'
import { readPesos } from '../floor/drafts'
import type { FractionText, InventoryAnswer, PanelRecord } from './api'

// «Inventario» in the owner's panel (tasks 2.1 and 2.2, ADR-022): the cloud's answer turned into
// what the screens show, and the drafts of its sheets turned into what the cloud saves. The money
// is @pos/core's (docs/DINERO.md): nothing is calculated here with decimals.

export interface WarehouseStock {
  warehouseId: string
  quantity: number
  value: number
  average: Fraction | null
  /** Its last movement: null if it never had one. */
  sequence: number | null
}

export interface IngredientView {
  id: string
  name: string
  unit: BaseUnit
  purchaseUnit: string
  /** Thousandths of the unit in one purchase unit. */
  factor: number
  minimum: number
  active: boolean
  /** One per warehouse in use, also without movements. */
  stocks: WarehouseStock[]
  /** Over all the warehouses. */
  quantity: number
  value: number
  /** Hundredths of a peso per thousandth, or null while nobody has said it. */
  cost: Fraction | null
  /** Someone has already recorded a movement of it. */
  moved: boolean
  low: boolean
}

export interface WarehouseView {
  id: string
  name: string
  active: boolean
}

export interface StationView {
  id: string
  name: string
  /** The warehouse chosen for it, or null: the first one. */
  warehouseId: string | null
}

/** Something of the menu that can have a recipe. */
export interface DishView {
  target: Exclude<RecipeTarget, 'sub_recipe'>
  id: string
  name: string
  /** Its category, or the group of an option. */
  section: string
  /**
   * Whether it is sold as it is: a product with sizes is not (each size is), but its recipe serves
   * the sizes without their own.
   */
  sold: boolean
  price: number
  /** Null in an option: its tax is its dish's. */
  taxRate: number | null
  recipe: Recipe | null
  /** A size without its own recipe uses its product's. */
  inherited: Recipe | null
  cost: DishCost | null
  margin: Margin | null
}

export interface SubRecipeView {
  id: string
  name: string
  unit: BaseUnit
  active: boolean
  recipe: Recipe
  /** What its whole yield costs. */
  cost: DishCost
}

export interface InventoryModel {
  enabled: boolean
  version: number
  mode: RoundingMode
  ingredients: IngredientView[]
  warehouses: WarehouseView[]
  stations: StationView[]
  dishes: DishView[]
  options: DishView[]
  subRecipes: SubRecipeView[]
  costs: RecipeCosts
}

const on = (r: PanelRecord) => r.content.active === 1
const nameOf = (r: PanelRecord | undefined) => String(r?.content.name ?? '')
const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name, 'es')
const fraction = (f: FractionText | null): Fraction | null =>
  f && { n: BigInt(f.n), d: BigInt(f.d) }

export function inventoryOf(answer: InventoryAnswer): InventoryModel {
  const of = (entity: string) => answer.records.filter((r) => r.entity === entity)
  const place = (a: PanelRecord, b: PanelRecord) =>
    Number(a.content.position ?? 0) - Number(b.content.position ?? 0) || (a.id < b.id ? -1 : 1)

  const warehouses = of('warehouses')
    .map((r) => ({ id: r.id, name: nameOf(r), active: on(r) }))
    // The oldest first: it is the one the stations use if nobody chose another.
    .sort((a, b) => (a.id < b.id ? -1 : 1))
  const stocksOf = new Map<string, (WarehouseStock & LocatedStock)[]>()
  for (const b of answer.balances) {
    const list = stocksOf.get(b.ingredient_id) ?? []
    list.push({
      warehouseId: b.warehouse_id,
      quantity: b.quantity,
      value: b.value,
      average: fraction(b.average),
      sequence: b.sequence,
    })
    stocksOf.set(b.ingredient_id, list)
  }
  const ingredients = of('ingredients')
    .map((r): IngredientView => {
      const known = stocksOf.get(r.id) ?? []
      const quantity = known.reduce((n, s) => n + s.quantity, 0)
      const minimum = Number(r.content.minimum_stock ?? 0)
      return {
        id: r.id,
        name: nameOf(r),
        unit: isBaseUnit(r.content.unit) ? r.content.unit : 'unit',
        purchaseUnit: String(r.content.purchase_unit ?? ''),
        factor: Number(r.content.purchase_factor ?? THOUSANDTHS),
        minimum,
        active: on(r),
        stocks: warehouses
          .filter((w) => w.active)
          .map(
            (w) =>
              known.find((s) => s.warehouseId === w.id) ?? {
                warehouseId: w.id,
                quantity: 0,
                value: 0,
                average: null,
                sequence: null,
              },
          ),
        quantity,
        value: known.reduce((n, s) => n + s.value, 0),
        cost: costInLocation(known),
        moved: known.length > 0,
        low: on(r) && quantity < minimum,
      }
    })
    .sort(byName)

  const costOf = new Map(ingredients.map((i) => [i.id, i.cost]))
  const recipes = of('recipes').map((r) => ({
    active: on(r),
    recipe: recipeOf({ ...r.content, id: r.id }),
  }))
  const costs = new RecipeCosts(
    recipes.map((r) => r.recipe),
    (id) => costOf.get(id) ?? null,
  )
  const recipeFor = new Map(
    recipes.filter((r) => r.active && r.recipe.targetId).map((r) => [r.recipe.targetId, r.recipe]),
  )

  const rates = new Map(of('taxes').map((r) => [r.id, Number(r.content.rate ?? 0)]))
  const dish = (
    d: Pick<DishView, 'target' | 'id' | 'name' | 'section' | 'sold' | 'price' | 'taxRate'>,
    inherited: Recipe | null = null,
  ): DishView => {
    const recipe = recipeFor.get(d.id) ?? null
    const used = recipe ?? inherited
    const cost = used && costs.dish(used)
    return {
      ...d,
      recipe,
      inherited: recipe ? null : inherited,
      cost,
      margin: d.sold && cost ? marginOf(d, cost, answer.rounding_mode) : null,
    }
  }
  const categories = of('categories').filter(on).sort(place)
  const products = of('products').filter(on)
  const variants = of('variants').filter(on).sort(place)
  const dishes = categories.flatMap((c) =>
    products
      .filter((p) => p.content.category_id === c.id)
      .sort(place)
      .flatMap((p) => {
        const sizes = variants.filter((v) => v.content.product_id === p.id)
        const common = { section: nameOf(c), taxRate: rates.get(String(p.content.tax_id)) ?? 0 }
        const product = dish({
          ...common,
          target: 'product',
          id: p.id,
          name: nameOf(p),
          sold: sizes.length === 0,
          price: Number(p.content.price ?? 0),
        })
        return [
          product,
          ...sizes.map((v) =>
            dish(
              {
                ...common,
                target: 'variant',
                id: v.id,
                name: `${nameOf(p)} · ${nameOf(v)}`,
                sold: true,
                price: Number(v.content.price ?? 0),
              },
              product.recipe,
            ),
          ),
        ]
      }),
  )
  const options = of('modifier_groups')
    .filter(on)
    .sort((a, b) => nameOf(a).localeCompare(nameOf(b), 'es'))
    .flatMap((g) =>
      of('modifiers')
        .filter((m) => on(m) && m.content.group_id === g.id)
        .sort(place)
        .map((m) =>
          dish({
            target: 'modifier',
            id: m.id,
            name: nameOf(m),
            section: nameOf(g),
            sold: false,
            price: Number(m.content.extra_price ?? 0),
            taxRate: null,
          }),
        ),
    )

  const links = of('station_warehouses').filter(on)
  return {
    enabled: answer.enabled,
    version: answer.version,
    mode: answer.rounding_mode,
    ingredients,
    warehouses,
    stations: of('stations')
      .filter(on)
      .map((s) => {
        const chosen = links.find((l) => l.content.station_id === s.id)?.content.warehouse_id
        return {
          id: s.id,
          name: nameOf(s),
          warehouseId: warehouses.some((w) => w.active && w.id === chosen) ? String(chosen) : null,
        }
      })
      .sort(byName),
    dishes,
    options,
    subRecipes: recipes
      .filter((r) => r.recipe.target === 'sub_recipe')
      .map((r) => ({
        id: r.recipe.id,
        name: r.recipe.name ?? '',
        unit: r.recipe.unit ?? 'unit',
        active: r.active,
        recipe: r.recipe,
        cost: batchCost(costs, r.recipe),
      }))
      .sort(byName),
    costs,
  }
}

/** What everything a recipe yields costs, instead of one portion or one unit. */
export const batchCost = (costs: RecipeCosts, recipe: Recipe): DishCost =>
  costs.dish({ ...recipe, yield: THOUSANDTHS })

export const marginOf = (
  d: Pick<DishView, 'price' | 'taxRate'>,
  cost: DishCost,
  mode: RoundingMode,
): Margin | null =>
  cost.pesos === null || cost.exact === null || d.taxRate === null
    ? null
    : dishMargin(d.price, d.taxRate, { pesos: cost.pesos, exact: cost.exact }, mode)

/** Basis points as the person reads them: 2857 → «28,6 %». */
export const percentText = (basisPoints: number) =>
  `${(Math.round(basisPoints / 10) / 10).toLocaleString('es-CO')} %`

// ── Ingredient ─────────────────────────────────────────────────────────────────────────────────

export interface IngredientDraft {
  id: string
  fresh: boolean
  name: string
  unit: BaseUnit
  purchaseUnit: string
  /** As typed: units in one purchase unit. */
  factor: string
  minimum: string
  active: boolean
}

/** How each unit is usually bought, to fill both fields with one tap. */
export const PURCHASE_UNITS: Record<BaseUnit, readonly { name: string; factor: number }[]> = {
  g: [
    { name: 'Kilo', factor: 1_000_000 },
    { name: 'Libra', factor: 500_000 },
    { name: 'Gramo', factor: 1_000 },
  ],
  ml: [
    { name: 'Litro', factor: 1_000_000 },
    { name: 'Botella 750 ml', factor: 750_000 },
    { name: 'Mililitro', factor: 1_000 },
  ],
  unit: [
    { name: 'Unidad', factor: 1_000 },
    { name: 'Docena', factor: 12_000 },
    { name: 'Cubeta de 30', factor: 30_000 },
  ],
}

/** A quantity as a field shows it: without the dots of the thousands, easier to correct. */
export const typedQuantity = (quantity: number): string => {
  const whole = Math.trunc(quantity / THOUSANDTHS)
  const rest = String(quantity % THOUSANDTHS)
    .padStart(3, '0')
    .replace(/0+$/, '')
  return rest ? `${whole},${rest}` : String(whole)
}

export const newIngredient = (): IngredientDraft => ({
  id: newId(),
  fresh: true,
  name: '',
  unit: 'g',
  purchaseUnit: 'Kilo',
  factor: '1000',
  minimum: '',
  active: true,
})

export const ingredientDraft = (i: IngredientView): IngredientDraft => ({
  id: i.id,
  fresh: false,
  name: i.name,
  unit: i.unit,
  purchaseUnit: i.purchaseUnit,
  factor: typedQuantity(i.factor),
  minimum: i.minimum === 0 ? '' : typedQuantity(i.minimum),
  active: i.active,
})

export type Ready<T> = { data: T; issue: null } | { data: null; issue: string }
const missing = (issue: string) => ({ data: null, issue }) as const

export function ingredientData(d: IngredientDraft): Ready<IngredientData> {
  const factor = readQuantity(d.factor)
  const minimum = d.minimum.trim() === '' ? 0 : readQuantity(d.minimum)
  if (!d.name.trim()) return missing('Falta el nombre')
  if (!d.purchaseUnit.trim()) return missing('Escribe cómo se compra: kilo, botella…')
  if (factor === null || factor <= 0) return missing('Escribe cuánto trae cada unidad de compra')
  if (minimum === null || minimum < 0) return missing('Revisa la existencia mínima')
  return {
    data: {
      id: d.id,
      name: d.name.trim(),
      unit: d.unit,
      purchase_unit: d.purchaseUnit.trim(),
      purchase_factor: factor,
      minimum_stock: minimum,
      active: d.active,
    },
    issue: null,
  }
}

// ── Movements ──────────────────────────────────────────────────────────────────────────────────

export interface MovementDraft {
  /** Made when the form opens: sent twice, it counts once. */
  id: string
  type: StockMovementData['type']
  warehouseId: string
  /** An adjustment that takes away. */
  takes: boolean
  quantity: string
  /** The quantity is typed in purchase units (kilos) and not in the recipe's (grams). */
  inPurchase: boolean
  /** Pesos per purchase unit; empty: not known. */
  cost: string
  reason: string
}

export const newMovement = (
  type: StockMovementData['type'],
  i: IngredientView,
  warehouseId: string,
): MovementDraft => ({
  id: newId(),
  type,
  warehouseId,
  takes: true,
  quantity: '',
  inPurchase: i.factor !== THOUSANDTHS,
  cost: '',
  reason: '',
})

/** What was typed, in thousandths of the ingredient's unit, or null. */
export function movedQuantity(
  d: Pick<MovementDraft, 'quantity' | 'inPurchase'>,
  factor: number,
): number | null {
  const typed = readQuantity(d.quantity)
  if (typed === null || typed < 0) return null
  if (!d.inPurchase) return typed <= STOCK_LIMIT ? typed : null
  // Half up: it is not money, and what is typed has three decimals at most.
  const n = (BigInt(typed) * BigInt(factor) * 2n + BigInt(THOUSANDTHS)) / BigInt(2 * THOUSANDTHS)
  return n <= BigInt(STOCK_LIMIT) ? Number(n) : null
}

export function movementData(d: MovementDraft, i: IngredientView): Ready<StockMovementData> {
  const base = { id: d.id, warehouse_id: d.warehouseId, ingredient_id: i.id }
  const pesos = d.cost.trim() === '' ? null : readPesos(d.cost)
  const reason = d.reason.trim()
  if (d.cost.trim() !== '' && pesos === null)
    return missing('Escribe el costo en pesos, sin centavos')
  const cost = pesos === null ? null : { pesos, factor: i.factor }
  if (d.type === 'cost_adjustment') {
    if (!cost) return missing('Escribe cuánto cuesta')
    if (reason.length < 3) return missing('Escribe el motivo')
    return { data: { ...base, type: 'cost_adjustment', cost, reason }, issue: null }
  }
  const quantity = movedQuantity(d, i.factor)
  if (d.quantity.trim() === '')
    return missing(d.type === 'initial' ? 'Escribe cuánto hay' : 'Escribe cuánto')
  if (quantity === null) return missing('Revisa la cantidad')
  if (d.type === 'initial')
    return { data: { ...base, type: 'initial', quantity, cost }, issue: null }
  if (quantity === 0) return missing('La cantidad no puede ser cero')
  if (reason.length < 3) return missing('Escribe el motivo')
  return {
    data: { ...base, type: 'adjustment', quantity: d.takes ? -quantity : quantity, reason },
    issue: null,
  }
}

const MOVEMENT_NAMES: Record<string, string> = {
  initial: 'Existencia inicial',
  adjustment: 'Ajuste',
  cost_adjustment: 'Corrección del costo',
}
export const movementName = (type: string) => MOVEMENT_NAMES[type] ?? 'Movimiento'

// ── Recipe ─────────────────────────────────────────────────────────────────────────────────────

export interface RecipeLineDraft {
  /** The ingredient or the sub-recipe. */
  id: string
  type: 'ingredient' | 'sub_recipe'
  quantity: string
  /** Only in an option: it takes away from the dish instead of adding. */
  takes: boolean
  /** Percent, as typed; empty: none. */
  waste: string
}

export interface RecipeDraft {
  id: string
  fresh: boolean
  target: RecipeTarget
  targetId: string | null
  name: string
  unit: BaseUnit
  yield: string
  items: RecipeLineDraft[]
  active: boolean
}

const lineDrafts = (recipe: Recipe): RecipeLineDraft[] =>
  recipe.items.map((x) => ({
    id: x.id,
    type: x.type,
    quantity: typedQuantity(Math.abs(x.quantity)),
    takes: x.quantity < 0,
    // Basis points are hundredths of a percent: ten thousandths each.
    waste: x.waste === 0 ? '' : typedQuantity(x.waste * 10),
  }))

export const recipeDraft = (recipe: Recipe, active = true): RecipeDraft => ({
  id: recipe.id,
  fresh: false,
  target: recipe.target,
  targetId: recipe.targetId,
  name: recipe.name ?? '',
  unit: recipe.unit ?? 'g',
  yield: typedQuantity(recipe.yield),
  items: lineDrafts(recipe),
  active,
})

export const newRecipe = (target: RecipeTarget, targetId: string | null): RecipeDraft => ({
  id: newId(),
  fresh: true,
  target,
  targetId,
  name: '',
  unit: 'g',
  yield: target === 'sub_recipe' ? '' : '1',
  items: [],
  active: true,
})

/** The lines and the yield of another recipe, to start from (a size from its product's). */
export const copiedFrom = (recipe: Recipe) => ({
  items: lineDrafts(recipe),
  yield: typedQuantity(recipe.yield),
})

const wasteOf = (text: string): number | null => {
  if (text.trim() === '') return 0
  const thousandths = readQuantity(text)
  if (thousandths === null || thousandths < 0 || thousandths % 10 !== 0) return null
  return thousandths / 10 <= WASTE_LIMIT ? thousandths / 10 : null
}

function lineOf(x: RecipeLineDraft) {
  const quantity = readQuantity(x.quantity)
  const waste = wasteOf(x.waste)
  if (quantity === null || quantity <= 0 || waste === null) return null
  return { type: x.type, id: x.id, quantity: x.takes ? -quantity : quantity, waste }
}

export function recipeData(d: RecipeDraft, nameOfLine: (id: string) => string): Ready<RecipeData> {
  const sub = d.target === 'sub_recipe'
  if (sub && !d.name.trim()) return missing('Falta el nombre')
  const amount = readQuantity(d.yield)
  if (amount === null || amount <= 0)
    return missing(sub ? 'Escribe cuánto rinde' : 'Escribe cuántas porciones rinde')
  if (d.items.length === 0) return missing('Agrega al menos un insumo')
  const items = []
  for (const x of d.items) {
    const line = lineOf(x)
    if (!line)
      return missing(
        wasteOf(x.waste) === null
          ? `La merma de ${nameOfLine(x.id)} va de 0 a 99 %`
          : `Escribe cuánto lleva de ${nameOfLine(x.id)}`,
      )
    items.push(line)
  }
  return {
    data: {
      id: d.id,
      target: d.target,
      target_id: d.targetId,
      name: sub ? d.name.trim() : null,
      unit: sub ? d.unit : null,
      yield: amount,
      items,
      active: d.active,
    },
    issue: null,
  }
}

/**
 * What the draft costs while it is typed, without the lines that are not ready (their places keep
 * `null`): a portion of a dish, or everything a sub-recipe yields. Null without a yield.
 */
export function draftCost(
  d: RecipeDraft,
  costs: RecipeCosts,
): { cost: DishCost; lines: (number | null)[] } | null {
  const amount = readQuantity(d.yield)
  if (amount === null || amount <= 0) return null
  const ready = d.items.map(lineOf)
  const recipe: Recipe = {
    id: d.id,
    target: d.target,
    targetId: d.targetId,
    name: d.name,
    unit: d.unit,
    yield: d.target === 'sub_recipe' ? THOUSANDTHS : amount,
    items: ready.filter((x) => x !== null),
  }
  const cost = costs.dish(recipe)
  let next = 0
  return {
    cost,
    lines: ready.map((x) => {
      if (!x) return null
      // With another line's cost unknown, the ones that are known still show theirs.
      return cost.lines[next++] ?? costs.dish({ ...recipe, items: [x] }).pesos
    }),
  }
}
