import {
  ambiguousQuantity,
  type BaseUnit,
  byCreation,
  costInLocation,
  type DishCost,
  dishMargin,
  type Fraction,
  formatQuantity,
  type IngredientData,
  isBaseUnit,
  type LocatedStock,
  type Margin,
  newId,
  pesosPerUnit,
  quantityText,
  RECIPE_QUANTITY_LIMIT,
  type Recipe,
  RecipeCosts,
  type RecipeData,
  type RecipeTarget,
  type RoundingMode,
  readQuantity,
  recipeOf,
  roundSigned,
  STOCK_LIMIT,
  type StockMovementData,
  THOUSANDTHS,
  WASTE_LIMIT,
} from '@pos/core'
import { readPesos, rebase } from '../floor/drafts'
import { CHANNELS } from '../floor/order'
import { pesos } from '../ui/format'
import type { FractionText, InventoryAnswer, PanelRecord, StockMovement } from './api'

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
  /** The last one that is not a sale's: null while nobody has said what there is. */
  byHand: number | null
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
  /**
   * Over the warehouses where someone has said how much there is: what was sold from another one is
   * `soldUncounted`, and says nothing of what these have.
   */
  quantity: number
  value: number
  /** Hundredths of a peso per thousandth, or null while nobody has said it. */
  cost: Fraction | null
  /** It already has movements, someone's or the sales'. */
  moved: boolean
  /** Someone has said how much there is of it, in some warehouse. */
  counted: boolean
  /** Below its minimum; without one (0) it never warns, not even below zero: that is `negative`. */
  low: boolean
  /** A counted warehouse has less than nothing: more was sold than what was recorded. */
  negative: boolean
  /** What was sold of it from warehouses where nobody has said how much there is. */
  soldUncounted: number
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

export type TaxUnknown = 'missing' | 'not_offered' | 'different'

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
  /** It, its category or its group left the menu: here only because it still has a recipe. */
  archived: boolean
  price: number
  /**
   * Null if it is not known (`taxUnknown` says why). Its margin is not known either.
   */
  taxRate: number | null
  /** Why it is not known: it is missing, or for an option, nobody offers it or its dishes differ. */
  taxUnknown: TaxUnknown | null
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
  /** Orders the cloud could not take after many tries (`pending.stuck`): a count has to say it. */
  stuck: number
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
    .map((r) => ({ id: r.id, name: nameOf(r), active: on(r), created_at: r.content.created_at }))
    // The first one the cloud created is the one the stations use if nobody chose another.
    .sort(byCreation)
    .map(({ created_at: _, ...w }) => w)
  type Known = WarehouseStock & LocatedStock & { sequence: number }
  const stocksOf = new Map<string, Known[]>()
  for (const b of answer.balances) {
    const list = stocksOf.get(b.ingredient_id) ?? []
    list.push({
      warehouseId: b.warehouse_id,
      quantity: b.quantity,
      value: b.value,
      average: fraction(b.average),
      sequence: b.sequence,
      byHand: b.by_hand,
      costSequence: b.cost_sequence,
    })
    stocksOf.set(b.ingredient_id, list)
  }
  const ingredients = of('ingredients')
    .map((r): IngredientView => {
      const known = stocksOf.get(r.id) ?? []
      const told = known.filter((s) => s.byHand !== null)
      const quantity = told.reduce((n, s) => n + s.quantity, 0)
      const minimum = Number(r.content.minimum_stock ?? 0)
      const counted = told.length > 0
      const soldUncounted = known.reduce(
        (n, s) => n + (s.byHand === null && s.quantity < 0 ? -s.quantity : 0),
        0,
      )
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
                byHand: null,
              },
          ),
        quantity,
        value: told.reduce((n, s) => n + s.value, 0),
        cost: costInLocation(known),
        moved: known.length > 0,
        counted,
        // Until someone says what there is, below zero only says what was sold.
        low: on(r) && minimum > 0 && quantity < minimum && (counted || soldUncounted === 0),
        negative: on(r) && told.some((s) => s.quantity < 0),
        soldUncounted,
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
  const rateOf = (p: PanelRecord) => rates.get(String(p.content.tax_id)) ?? null
  type Tax = Pick<DishView, 'taxRate' | 'taxUnknown'>
  const unknownTax = (taxUnknown: TaxUnknown): Tax => ({ taxRate: null, taxUnknown })
  const taxOf = (taxRate: number | null): Tax =>
    taxRate === null ? unknownTax('missing') : { taxRate, taxUnknown: null }
  const dish = (
    d: Omit<DishView, 'recipe' | 'inherited' | 'cost' | 'margin'>,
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
      margin: cost && isPriced(d) ? marginOf(d, cost, answer.rounding_mode) : null,
    }
  }
  // What left the menu is only here while it has a recipe: that one still uses its ingredients.
  const shown = (d: DishView) => !d.archived || d.recipe !== null
  const products = of('products')
  const variants = of('variants').sort(place)
  const dishes = of('categories')
    .sort(place)
    .flatMap((c) =>
      products
        .filter((p) => p.content.category_id === c.id)
        .sort(place)
        .flatMap((p) => {
          const archived = !on(c) || !on(p)
          const sizes = variants.filter((v) => v.content.product_id === p.id)
          const common = { section: nameOf(c), ...taxOf(rateOf(p)) }
          const product = dish({
            ...common,
            target: 'product',
            id: p.id,
            name: nameOf(p),
            sold: !sizes.some(on),
            archived,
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
                  archived: archived || !on(v),
                  price: Number(v.content.price ?? 0),
                },
                product.recipe,
              ),
            ),
          ]
        }),
    )
    .filter(shown)
  /** The tax of the dishes that offer a group, if it is the same in all of them. */
  const groupTax = (groupId: string): Tax => {
    const offered = new Set(
      of('product_modifier_groups')
        .filter((l) => on(l) && l.content.group_id === groupId)
        .map((l) => String(l.content.product_id)),
    )
    const found = new Set(products.filter((p) => on(p) && offered.has(p.id)).map(rateOf))
    if (found.size === 0) return unknownTax('not_offered')
    if (found.has(null)) return unknownTax('missing')
    return found.size > 1 ? unknownTax('different') : taxOf([...found][0] ?? null)
  }
  const options = of('modifier_groups')
    .sort((a, b) => nameOf(a).localeCompare(nameOf(b), 'es'))
    .flatMap((g) => {
      const tax = groupTax(g.id)
      return of('modifiers')
        .filter((m) => m.content.group_id === g.id)
        .sort(place)
        .map((m) =>
          dish({
            target: 'modifier',
            id: m.id,
            name: nameOf(m),
            section: nameOf(g),
            sold: false,
            archived: !on(g) || !on(m),
            price: Number(m.content.extra_price ?? 0),
            ...tax,
          }),
        )
    })
    .filter(shown)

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
    stuck: answer.pending.stuck,
  }
}

/** What everything a recipe yields costs, instead of one portion or one unit. */
export const batchCost = (costs: RecipeCosts, recipe: Recipe): DishCost =>
  costs.dish({ ...recipe, yield: THOUSANDTHS })

/** Whether it has its own price to compare the cost with: a dish, or an option that is charged. */
export const isPriced = (d: Pick<DishView, 'target' | 'sold' | 'price'>) =>
  d.sold || (d.target === 'modifier' && d.price > 0)

export const marginOf = (
  d: Pick<DishView, 'price' | 'taxRate'>,
  cost: DishCost,
  mode: RoundingMode,
): Margin | null =>
  cost.pesos === null || cost.exact === null || d.taxRate === null
    ? null
    : dishMargin(d.price, d.taxRate, { pesos: cost.pesos, exact: cost.exact }, mode)

/** Tenths of a percent as the person reads them: 286 → «28,6 %». */
export const percentText = (tenths: number) => `${formatQuantity(tenths * 100)} %`

/** What a dish or a recipe costs could not be said, in the person's words. */
export const TOO_LARGE = 'Demasiado grande: revisa las cantidades'

// ── Units in words ─────────────────────────────────────────────────────────────────────────────

/** The unit written out, for the labels: «Cuánto lleva (gramos)». */
export const UNIT_WORDS: Record<BaseUnit, string> = {
  g: 'gramos',
  ml: 'mililitros',
  unit: 'unidades',
}

const ONE_UNIT: Record<BaseUnit, string> = { g: 'gramo', ml: 'mililitro', unit: 'unidad' }
/** A quantity with its unit written out: «1.250 gramos», «1 unidad». */
export const quantityWords = (quantity: number, unit: BaseUnit) =>
  `${formatQuantity(quantity)} ${(Math.abs(quantity) === THOUSANDTHS ? ONE_UNIT : UNIT_WORDS)[unit]}`

/** The usual purchase units inside a sentence, one and many; the rest go as they were typed. */
const PURCHASE_WORDS: Record<string, readonly [one: string, many: string]> = {
  Kilo: ['kilo', 'kilos'],
  Libra: ['libra', 'libras'],
  Gramo: ['gramo', 'gramos'],
  Litro: ['litro', 'litros'],
  'Botella 750 ml': ['botella de 750 ml', 'botellas de 750 ml'],
  Mililitro: ['mililitro', 'mililitros'],
  Unidad: ['unidad', 'unidades'],
  Docena: ['docena', 'docenas'],
  'Cubeta de 30': ['cubeta de 30', 'cubetas de 30'],
}
/** «kilo», or «Bulto de 50 kilos» as it was typed. */
export const purchaseWord = (name: string) => PURCHASE_WORDS[name]?.[0] ?? name

/** So many of a purchase unit, in thousandths: «12,5 kilos», «3 de «Bulto de 50 kilos»». */
export function purchaseText(quantity: number, name: string): string {
  const words = PURCHASE_WORDS[name]
  const amount = formatQuantity(quantity)
  if (!words) return `${amount} de «${name}»`
  return `${amount} ${words[Math.abs(quantity) === THOUSANDTHS ? 0 : 1]}`
}

/**
 * «12.500 g», and in purchase units when they are not the same: «12.500 g (12,5 kilos)». These are
 * only to read them: rounded once, to a hundredth.
 */
export function bothUnits(
  quantity: number,
  i: Pick<IngredientView, 'unit' | 'factor' | 'purchaseUnit'>,
): string {
  const base = quantityText(quantity, i.unit)
  if (i.factor === THOUSANDTHS || quantity === 0) return base
  const hundredths = Number(roundSigned(BigInt(quantity) * 100n, BigInt(i.factor)))
  // Too little of a purchase unit to say anything: «2 g (0 kilos)».
  return hundredths === 0 ? base : `${base} (${purchaseText(hundredths * 10, i.purchaseUnit)})`
}

/**
 * What was just typed, to check it before saving: first as it is bought, «250 kilos (250.000
 * gramos)», unless it is not an exact amount of it (4 units are a third of a dozen).
 */
export function previewText(
  quantity: number,
  i: Pick<IngredientView, 'unit' | 'factor' | 'purchaseUnit'>,
): string {
  const base = quantityWords(quantity, i.unit)
  const bought = BigInt(quantity) * BigInt(THOUSANDTHS)
  if (i.factor === THOUSANDTHS || quantity === 0 || bought % BigInt(i.factor) !== 0n) return base
  return `${purchaseText(Number(bought / BigInt(i.factor)), i.purchaseUnit)} (${base})`
}

/** An average in pesos per purchase unit, «$4.000 por kilo», or that nobody has said it. */
export const averageText = (
  average: Fraction | null,
  i: Pick<IngredientView, 'factor' | 'purchaseUnit'>,
) =>
  average
    ? `${pesos(pesosPerUnit(average, i.factor))} por ${purchaseWord(i.purchaseUnit)}`
    : 'Sin costo'

/** Whole pesos of everything in a warehouse (its values are in hundredths), rounded once. */
export function warehouseValue(model: Pick<InventoryModel, 'ingredients'>, id: string): number {
  const hundredths = model.ingredients.reduce(
    (n, i) => n + BigInt(i.stocks.find((s) => s.warehouseId === id)?.value ?? 0),
    0n,
  )
  return Number(roundSigned(hundredths, 100n))
}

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
const TOO_MUCH = 'Es demasiada cantidad: revísala'
const BAD_QUANTITY = 'Escribe la cantidad con números: 1.200 o 1,5'
const NO_REASON = 'Escoge o escribe el motivo'
const BAD_REASON = 'Escribe el motivo (al menos 3 letras)'
const BAD_COST = 'Escribe el costo en pesos, sin centavos: 4.500'

export function ingredientData(d: IngredientDraft): Ready<IngredientData> {
  const factor = readQuantity(d.factor)
  const minimum = d.minimum.trim() === '' ? 0 : readQuantity(d.minimum)
  const words = UNIT_WORDS[d.unit]
  if (!d.name.trim()) return missing('Escribe el nombre del insumo')
  if (!d.purchaseUnit.trim()) return missing('Escribe cómo se compra: kilo, botella…')
  if (factor === null || factor <= 0)
    return missing(`Escribe cuánto trae en ${words}, con números: 1.000 o 1,5`)
  if (factor > RECIPE_QUANTITY_LIMIT) return missing(TOO_MUCH)
  if (minimum === null || minimum < 0)
    return missing(
      'Escribe con números cuándo avisar: 1.200 o 1,5. Déjalo vacío si no quieres aviso',
    )
  if (minimum > STOCK_LIMIT) return missing(TOO_MUCH)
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

/** How the ingredient was measured and bought when something of a movement was typed. */
export type Presentation = Pick<IngredientView, 'unit' | 'factor' | 'purchaseUnit'>
export const presentationOf = ({ unit, factor, purchaseUnit }: IngredientView): Presentation => ({
  unit,
  factor,
  purchaseUnit,
})

/** Something typed that does not hold any more, and what it was typed for. */
interface Lost {
  text: string
  as: Presentation
}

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
  /** What the quantity and the cost were typed for: with another one they mean something else. */
  quantityAs: Presentation
  costAs: Presentation
  /** What `expire` took out, until it is typed again. */
  lostQuantity: Lost | null
  lostCost: Lost | null
  /** Someone's last movement of the stock when the form opened: if there is a newer one, it says so. */
  seen: number | null
  /** What there was when the form opened: the sales may change it meanwhile. */
  seenQuantity: number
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
  // Nobody chose it yet: something broken must not go down as a count.
  reason: '',
  quantityAs: presentationOf(i),
  costAs: presentationOf(i),
  lostQuantity: null,
  lostCost: null,
  seen: i.stocks.find((s) => s.warehouseId === warehouseId)?.byHand ?? null,
  seenQuantity: stockIn(i, warehouseId),
})

/** What there is in a warehouse, as it was read last. */
export const stockIn = (i: IngredientView, warehouseId: string): number =>
  i.stocks.find((s) => s.warehouseId === warehouseId)?.quantity ?? 0

/** Whether something was typed: what would be lost by closing. */
export const isTyped = (d: MovementDraft | null): boolean =>
  d !== null &&
  (d.quantity.trim() !== '' ||
    d.cost.trim() !== '' ||
    d.reason.trim() !== '' ||
    d.lostQuantity !== null ||
    d.lostCost !== null)

/** Several things in a sentence: «Harina, Queso y Sal». */
export const listed = new Intl.ListFormat('es-CO', { type: 'conjunction' })

/**
 * Takes out of the draft what was typed before the ingredient changed how it is measured or bought
 * («Datos», or someone else): 2 kilos would be saved as 2 sacks. It is kept aside only to say what
 * it was. The same draft if everything still holds.
 */
export function expire(d: MovementDraft, i: IngredientView): MovementDraft {
  const bought = (as: Presentation) =>
    as.unit === i.unit && as.factor === i.factor && as.purchaseUnit === i.purchaseUnit
  const quantity =
    d.quantity.trim() !== '' &&
    // Typed in grams, how it is bought does not change it.
    (d.inPurchase ? !bought(d.quantityAs) : d.quantityAs.unit !== i.unit)
  const cost = d.cost.trim() !== '' && !bought(d.costAs)
  if (!quantity && !cost) return d
  return {
    ...d,
    ...(quantity ? { quantity: '', lostQuantity: { text: d.quantity, as: d.quantityAs } } : {}),
    ...(cost ? { cost: '', lostCost: { text: d.cost, as: d.costAs } } : {}),
  }
}

/** What `expire` took out and was not typed again: what changed and what there was, or null. */
export function lostNotice(d: MovementDraft, i: IngredientView): string | null {
  const { lostQuantity: quantity, lostCost: cost } = d
  const as = (quantity ?? cost)?.as
  if (!as) return null
  const [before, now] = [as, i].map((x) =>
    as.unit === i.unit
      ? `por ${purchaseWord(x.purchaseUnit)} de ${quantityWords(x.factor, x.unit)}`
      : `en ${UNIT_WORDS[x.unit]}`,
  )
  const changed = `Cambió cómo se ${as.unit === i.unit ? 'compra' : 'mide'}`
  const fields = listed.format([
    ...(quantity ? ['la cantidad'] : []),
    ...(cost ? ['el costo'] : []),
  ])
  const typed = listed.format([
    ...(quantity ? [quantity.text] : []),
    ...(cost ? [`$${cost.text.replace(/^\s*\$\s*/, '')}`] : []),
  ])
  return [
    // It may have gone back to how it was.
    before === now
      ? `${changed} mientras escribías.`
      : `${changed}: antes ${before}, ahora ${now}.`,
    `Habías escrito ${typed}: escribe de nuevo ${fields}.`,
    ...(cost && d.type === 'initial' ? ['Si no sabes el costo, déjalo vacío.'] : []),
  ].join(' ')
}

/**
 * «1.250» by the kilo: a thousand and a quarter kilos, or one and a quarter. The screen asks, and
 * each answer writes the quantity so that it is read in only one way. Null if there is no doubt.
 */
export function quantityDoubt(
  d: Pick<MovementDraft, 'quantity' | 'inPurchase'>,
  i: IngredientView,
) {
  const both = d.inPurchase && i.factor !== THOUSANDTHS ? ambiguousQuantity(d.quantity) : null
  return (
    both &&
    [both.thousands, both.decimal].map((q) => ({
      typed: typedQuantity(q),
      text: purchaseText(q, i.purchaseUnit),
    }))
  )
}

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

/** `d` as `expire` leaves it: what is typed in it is for how the ingredient is now. */
export function movementData(d: MovementDraft, i: IngredientView): Ready<StockMovementData> {
  const base = { id: d.id, warehouse_id: d.warehouseId, ingredient_id: i.id, unit: i.unit }
  const typed = d.cost.trim() === '' ? null : readPesos(d.cost)
  const reason = d.reason.trim()
  if (d.cost.trim() !== '' && typed === null) return missing(BAD_COST)
  const cost = typed === null ? null : { pesos: typed, factor: i.factor }
  if (d.type === 'cost_adjustment') {
    if (!cost) return missing(d.lostCost ? 'Escribe de nuevo el costo' : BAD_COST)
    if (reason.length < 3) return missing(reason === '' ? NO_REASON : BAD_REASON)
    return { data: { ...base, type: 'cost_adjustment', cost, reason }, issue: null }
  }
  const doubt = quantityDoubt(d, i)
  if (doubt) return missing(`Escoge cuál es: ${doubt.map((x) => x.text).join(' o ')}`)
  const quantity = movedQuantity(d, i.factor)
  if (quantity === null) {
    if (d.lostQuantity) return missing('Escribe de nuevo la cantidad')
    const read = readQuantity(d.quantity)
    return missing(read === null || read < 0 ? BAD_QUANTITY : TOO_MUCH)
  }
  if (d.type === 'initial')
    return { data: { ...base, type: 'initial', quantity, cost }, issue: null }
  // The cloud takes the difference from what there is, only if it is still what this screen shows.
  if (d.type === 'count')
    return {
      data: { ...base, type: 'count', quantity, seen: stockIn(i, d.warehouseId) },
      issue: null,
    }
  if (quantity === 0) return missing('Escribe una cantidad mayor que cero')
  if (reason.length < 3) return missing(reason === '' ? NO_REASON : BAD_REASON)
  return {
    data: { ...base, type: 'adjustment', quantity: d.takes ? -quantity : quantity, reason },
    issue: null,
  }
}

/**
 * What there is, what was counted and what is added or taken away. In purchase units if it was
 * typed in them and they say it exactly.
 */
function countParts(counted: number, d: MovementDraft, i: IngredientView) {
  const there = stockIn(i, d.warehouseId)
  const difference = counted - there
  const bought = (q: number) => BigInt(q) * BigInt(THOUSANDTHS)
  const purchase =
    d.inPurchase &&
    i.factor !== THOUSANDTHS &&
    [there, counted].every((q) => bought(q) % BigInt(i.factor) === 0n)
  const inUnit = (q: number) => (purchase ? Number(bought(q) / BigInt(i.factor)) : q)
  const text = (q: number) =>
    purchase ? purchaseText(inUnit(q), i.purchaseUnit) : quantityWords(q, i.unit)
  // «se resta 1 kilo», «se restan 2 kilos».
  const many = Math.abs(inUnit(difference)) === THOUSANDTHS ? '' : 'n'
  return {
    there: text(there),
    counted: text(counted),
    figure: formatQuantity(inUnit(counted)),
    change:
      difference === 0
        ? 'no cambia nada'
        : `se ${difference < 0 ? 'resta' : 'suma'}${many} ${text(Math.abs(difference))}`,
  }
}

/** Before saving a count, with orders that could not be taken (`stuck`): what it may do to it. */
export const stuckNotice = (orders: number): string =>
  orders === 1
    ? 'Hay 1 pedido sin descontar. Puedes guardar tu conteo, pero si se descuenta después, se restará de lo que contaste.'
    : `Hay ${orders} pedidos sin descontar. Puedes guardar tu conteo, pero si se descuentan después, se restarán de lo que contaste.`

/** What a count is going to do: «Hay 5 kilos y contaste 3: se restan 2 kilos.» */
export function countText(counted: number, d: MovementDraft, i: IngredientView): string {
  const { there, figure, change } = countParts(counted, d, i)
  return `Hay ${there} y contaste ${figure}: ${change}.`
}

/**
 * The same when what there is changed while it was being counted, in one notice: what happened,
 * what there is now, what the count does over it, and that a count from before is not good any more.
 */
export function countNotice(
  counted: number | null,
  d: MovementDraft,
  i: IngredientView,
  by: 'sales' | 'other' | 'unknown',
): string {
  const now = stockIn(i, d.warehouseId)
  const what = {
    sales:
      now < d.seenQuantity
        ? 'Mientras contabas se vendió'
        : 'Mientras contabas volvió algo de un pedido',
    other: 'Mientras contabas, otra persona registró un movimiento',
    unknown: 'Mientras contabas cambió cuánto hay',
  }[by]
  const parts = countParts(counted ?? now, d, i)
  return [
    `${what}: ahora hay ${parts.there}.`,
    ...(counted === null ? [] : [`Tu conteo es ${parts.counted}: ${parts.change}.`]),
    'Si contaste antes de ese cambio, cuenta otra vez.',
  ].join(' ')
}

const MOVEMENT_NAMES: Record<string, string> = {
  initial: 'Primer conteo',
  count: 'Conteo',
  adjustment: 'Ajuste',
  cost_adjustment: 'Corrección del costo',
  consumption: 'Consumo',
  return: 'Devolución',
  waste: 'Merma',
}
/** What the button that does it says, and its form: one name for the first count and the others. */
export const COUNT_NAME = 'Contar lo que hay'
export const formName = (type: StockMovementData['type']) =>
  type === 'initial' || type === 'count' ? COUNT_NAME : movementName(type)
export const movementName = (type: string) => MOVEMENT_NAMES[type] ?? 'Movimiento'

/**
 * What an order's movement was of: «2 Pizza Margarita · Mesa 5», «1 Pizza Margarita · Para llevar
 * #12».
 */
export function orderText(o: NonNullable<StockMovement['order']>): string {
  const number = o.number ? ` #${o.number}` : ''
  const channel = CHANNELS[o.channel as keyof typeof CHANNELS]
  const where = o.table
    ? `Mesa ${o.table}`
    : channel
      ? `${channel}${number}`
      : number
        ? `Pedido${number}`
        : 'Mesa que ya no está en el plano'
  return `${o.units} ${o.dish} · ${where}`
}

/** «martes, 22 de diciembre», with its year if it is not this one. */
export function dayName(at: string, timeZone: string, now = new Date()): string {
  const year = (d: Date) =>
    new Intl.DateTimeFormat('es-CO', { year: 'numeric', timeZone }).format(d)
  const day = new Date(at)
  return new Intl.DateTimeFormat('es-CO', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    ...(year(day) === year(now) ? {} : { year: 'numeric' }),
    timeZone,
  }).format(day)
}

/**
 * The history split by day, in the order it was recorded: a sale uploaded late goes where it was
 * taken, so what was left always follows from one to the next.
 */
export function movementDays(
  movements: readonly StockMovement[],
  timeZone: string,
  now = new Date(),
) {
  const today = dayName(now.toISOString(), timeZone, now)
  const yesterday = dayName(new Date(now.getTime() - 86_400_000).toISOString(), timeZone, now)
  const days: { name: string; movements: StockMovement[] }[] = []
  for (const m of movements) {
    const day = dayName(m.at, timeZone, now)
    const name = day === today ? 'Hoy' : day === yesterday ? 'Ayer' : day
    const last = days.at(-1)
    if (last?.name === name) last.movements.push(m)
    else days.push({ name, movements: [m] })
  }
  return days
}

/** Why something came back, by the event that did it: only a voided dish was not made. */
const RETURN_NOTES: Record<string, string> = {
  ItemModifiedAfterSend:
    'Cambiaron el plato después de enviarlo: lo que ya no lleva volvió a la bodega.',
  ItemChanged: 'Cambiaron el plato al reabrir la cuenta: lo que ya no lleva volvió a la bodega.',
  ItemRemoved: 'Lo quitaron al reabrir la cuenta: los insumos volvieron a la bodega.',
}

/** What its name does not say of an order's movement, or null. */
export function movementNote(
  m: Pick<StockMovement, 'type' | 'correction' | 'order'> &
    Partial<Pick<StockMovement, 'to_waste'>>,
) {
  if (!m.order) return null
  if (m.to_waste)
    return 'Ya estaba preparado: deja de contar como venta y pasa a merma. Lo que hay no cambia.'
  if (m.correction)
    return 'Corrige algo que ya se había descontado: el pedido cambió después de enviarlo.'
  const event = m.order.event ?? ''
  if (m.type === 'waste' && event === 'ItemModifiedAfterSend')
    return 'Cambiaron el plato cuando ya estaba preparado: lo que ya no lleva es merma. Lo que hay no cambia.'
  if (m.type === 'waste') return 'Ya se había descontado al enviarlo: lo que hay no cambia.'
  if (m.type === 'return')
    return RETURN_NOTES[event] ?? 'No se preparó: los insumos volvieron a la bodega.'
  if (event === 'OrderClosed')
    return 'Se cobró sin enviarlo a cocina: se descontó al cerrar la cuenta.'
  return null
}

// ── Recipe ─────────────────────────────────────────────────────────────────────────────────────

export interface RecipeLineDraft {
  /** The ingredient or the sub-recipe. */
  id: string
  type: 'ingredient' | 'sub_recipe'
  /** What it was measured in when the quantity was typed. */
  unit: BaseUnit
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

/** What the ingredients and the sub-recipes of a recipe are now. */
export interface Known {
  nameOf: (id: string) => string
  /** Undefined: it does not exist any more. */
  unitOf: (id: string) => BaseUnit | undefined
}
export const knownOf = (model: Pick<InventoryModel, 'ingredients' | 'subRecipes'>): Known => {
  const all = new Map([...model.ingredients, ...model.subRecipes].map((x) => [x.id, x]))
  return {
    nameOf: (id) => all.get(id)?.name ?? 'un insumo',
    unitOf: (id) => all.get(id)?.unit,
  }
}

/** A saved recipe's units are the ones there are now: they do not change while it uses them. */
const lineDrafts = (recipe: Recipe, { unitOf }: Known): RecipeLineDraft[] =>
  recipe.items.map((x) => ({
    id: x.id,
    type: x.type,
    unit: unitOf(x.id) ?? 'unit',
    quantity: typedQuantity(Math.abs(x.quantity)),
    takes: x.quantity < 0,
    // Basis points are hundredths of a percent: ten thousandths each.
    waste: x.waste === 0 ? '' : typedQuantity(x.waste * 10),
  }))

export const recipeDraft = (recipe: Recipe, known: Known, active = true): RecipeDraft => ({
  id: recipe.id,
  fresh: false,
  target: recipe.target,
  targetId: recipe.targetId,
  name: recipe.name ?? '',
  unit: recipe.unit ?? 'g',
  yield: typedQuantity(recipe.yield),
  items: lineDrafts(recipe, known),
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

/**
 * A recipe's draft brought up to what someone else saved meanwhile. A line's quantity goes with the
 * unit it was typed for: with the other person's unit, 250 grams would be saved as 250 units.
 */
export function rebaseRecipe(
  base: RecipeDraft,
  mine: RecipeDraft,
  theirs: RecipeDraft,
): RecipeDraft {
  const out = rebase(base, mine, theirs)
  return {
    ...out,
    items: out.items.map((x) => {
      const before = base.items.find((l) => l.id === x.id)
      const typed = mine.items.find((l) => l.id === x.id)
      return before && typed && (typed.quantity !== before.quantity || typed.unit !== before.unit)
        ? { ...x, quantity: typed.quantity, unit: typed.unit }
        : x
    }),
  }
}

/** The lines and the yield of another recipe, to start from (a size from its product's). */
export const copiedFrom = (recipe: Recipe, known: Known) => ({
  items: lineDrafts(recipe, known),
  yield: typedQuantity(recipe.yield),
})

const wasteOf = (text: string): number | null => {
  if (text.trim() === '') return 0
  const thousandths = readQuantity(text)
  if (thousandths === null || thousandths < 0 || thousandths % 10 !== 0) return null
  return thousandths / 10 <= WASTE_LIMIT ? thousandths / 10 : null
}

/** Whether what it is measured in changed since its quantity was typed. */
export const lineOutdated = (x: RecipeLineDraft, { unitOf }: Known) =>
  x.quantity.trim() !== '' && (unitOf(x.id) ?? x.unit) !== x.unit

function lineOf(x: RecipeLineDraft, known: Known) {
  const quantity = lineOutdated(x, known) ? null : readQuantity(x.quantity)
  const waste = wasteOf(x.waste)
  if (quantity === null || quantity <= 0 || waste === null) return null
  return { type: x.type, id: x.id, unit: x.unit, quantity: x.takes ? -quantity : quantity, waste }
}

export function recipeData(d: RecipeDraft, known: Known): Ready<RecipeData> {
  const sub = d.target === 'sub_recipe'
  if (sub && !d.name.trim()) return missing('Escribe el nombre de la sub-receta')
  if (d.items.length === 0) return missing('Agrega al menos un insumo')
  const items = []
  for (const x of d.items) {
    const line = lineOf(x, known)
    const name = known.nameOf(x.id)
    if (!line)
      return missing(
        lineOutdated(x, known)
          ? `${name} ahora se mide en ${UNIT_WORDS[known.unitOf(x.id) ?? x.unit]}: escribe de nuevo la cantidad`
          : wasteOf(x.waste) === null
            ? `La merma de ${name} va de 0 a 99: escribe 10 o 12,5`
            : x.quantity.trim() === ''
              ? `Falta la cantidad de ${name}`
              : `La cantidad de ${name} va con números: 1.200 o 1,5`,
      )
    if (Math.abs(line.quantity) > RECIPE_QUANTITY_LIMIT) return missing(TOO_MUCH)
    items.push(line)
  }
  const amount = readQuantity(d.yield)
  if (amount === null || amount <= 0)
    return missing(
      sub
        ? 'Escribe cuánto sale en total, con números: 2.000'
        : 'Escribe cuántas porciones salen: 1 o 4',
    )
  if (amount > RECIPE_QUANTITY_LIMIT) return missing(TOO_MUCH)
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
 * What the draft costs while it is typed: a portion of a dish, or everything a sub-recipe yields.
 * With a line that is not ready there is no total, only the lines that are (docs/DINERO.md: a
 * partial cost is never shown as the whole one). Null without a yield.
 */
export function draftCost(
  d: RecipeDraft,
  costs: RecipeCosts,
  known: Known,
): {
  /** Null while a line is not ready. */
  cost: DishCost | null
  lines: (number | null)[]
  /** The lines without a quantity yet. */
  waiting: string[]
  /** The lines with their quantity and a waste that cannot be. */
  wrongWaste: string[]
} | null {
  const amount = readQuantity(d.yield)
  if (amount === null || amount <= 0) return null
  const ready = d.items.map((x) => lineOf(x, known))
  const recipe: Recipe = {
    id: d.id,
    target: d.target,
    targetId: d.targetId,
    name: d.name,
    unit: d.unit,
    yield: d.target === 'sub_recipe' ? THOUSANDTHS : amount,
    items: ready.filter((x) => x !== null).map(({ unit: _, ...x }) => x),
  }
  const pending = d.items.filter((_, at) => !ready[at])
  // Without its waste, is the line ready? Then the waste is what is wrong.
  const wasteOnly = (x: RecipeLineDraft) => lineOf({ ...x, waste: '' }, known) !== null
  const cost = pending.length > 0 ? null : costs.dish(recipe)
  let next = 0
  return {
    cost,
    waiting: pending.filter((x) => !wasteOnly(x)).map((x) => x.id),
    wrongWaste: pending.filter(wasteOnly).map((x) => x.id),
    lines: ready.map((x) => {
      if (!x) return null
      // With another line's cost unknown, the ones that are known still show theirs.
      const { unit: _, ...item } = x
      return cost?.lines[next++] ?? costs.dish({ ...recipe, items: [item] }).pesos
    }),
  }
}
