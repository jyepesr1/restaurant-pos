import {
  addFractions,
  BASIS_POINTS,
  type Fraction,
  ORDER_TOTAL_LIMIT,
  type RoundingMode,
  reduceFraction,
  roundDiv,
  roundSigned,
  toInteger,
} from '../money/arithmetic'
import { type BaseUnit, RECIPE_QUANTITY_LIMIT, THOUSANDTHS } from './quantities'

// What a dish costs and what it leaves (ADR-022, docs/DINERO.md#costo-de-un-plato): exact fractions
// from end to end, sub-recipes included, and a single rounding per dish.

export const RECIPE_TARGETS = ['product', 'variant', 'modifier', 'sub_recipe'] as const
export type RecipeTarget = (typeof RECIPE_TARGETS)[number]

export interface RecipeItem {
  type: 'ingredient' | 'sub_recipe'
  id: string
  /** Thousandths of the ingredient's (or sub-recipe's) unit, clean; negative only in an option. */
  quantity: number
  /** The part of what is bought that is thrown away, in basis points. */
  waste: number
}

export interface Recipe {
  id: string
  target: RecipeTarget
  /** The product, variant or option it is for; null in a sub-recipe. */
  targetId: string | null
  /** Only a sub-recipe has its own name and unit. */
  name: string | null
  unit: BaseUnit | null
  /** Thousandths it makes: of portions, or of its unit in a sub-recipe. */
  yield: number
  items: readonly RecipeItem[]
}

/** The most that can be thrown away: with 100 % nothing would be left to cook. */
export const WASTE_LIMIT = 9_900

const ZERO: Fraction = { n: 0n, d: 1n }
const times = (a: Fraction, b: Fraction): Fraction => reduceFraction({ n: a.n * b.n, d: a.d * b.d })

/** What has to be taken from the shelf for a clean quantity, exact, in thousandths. */
export const grossQuantity = (item: Pick<RecipeItem, 'quantity' | 'waste'>): Fraction => ({
  n: BigInt(item.quantity) * BigInt(BASIS_POINTS),
  d: BigInt(BASIS_POINTS - item.waste),
})

/**
 * The sub-recipes that make a loop, in order («Salsa → Base → Salsa»), or null. A recipe must not
 * contain itself, directly or through others.
 */
export function recipeCycle(recipes: readonly Recipe[]): Recipe[] | null {
  const byId = new Map(recipes.map((r) => [r.id, r]))
  const done = new Set<string>()
  for (const start of recipes) {
    if (done.has(start.id)) continue
    // Depth first, without recursion: a long chain must not exhaust the stack.
    const path: { recipe: Recipe; next: number }[] = [{ recipe: start, next: 0 }]
    const open = new Set([start.id])
    while (path.length > 0) {
      const step = path[path.length - 1] as { recipe: Recipe; next: number }
      const item = step.recipe.items[step.next++]
      if (!item) {
        done.add(step.recipe.id)
        open.delete(step.recipe.id)
        path.pop()
        continue
      }
      if (item.type !== 'sub_recipe' || done.has(item.id)) continue
      const inner = byId.get(item.id)
      if (!inner) continue
      if (open.has(inner.id)) {
        const from = path.findIndex((s) => s.recipe.id === inner.id)
        return [...path.slice(from).map((s) => s.recipe), inner]
      }
      open.add(inner.id)
      path.push({ recipe: inner, next: 0 })
    }
  }
  return null
}

/** The most sub-recipes one inside another: a kitchen has two or three. */
export const NESTING_LIMIT = 10
/** The most a portion costs, in pesos: beyond it, some number of the recipe is mistyped. */
export const DISH_COST_LIMIT = ORDER_TOTAL_LIMIT

/**
 * Why a recipe cannot be cooked as written: a portion (or a unit of a sub-recipe) takes more than
 * ten tonnes, or it has too many sub-recipes one inside another. Null if it is fine. The recipes
 * must have no loop (`recipeCycle`).
 */
export function recipeSizes(
  recipes: readonly Recipe[],
): (recipe: Recipe) => 'too_much' | 'too_deep' | null {
  const byId = new Map(recipes.map((r) => [r.id, r]))
  const known = new Map<string, { taken: Fraction; depth: number }>()
  const sizeOf = (recipe: Recipe): { taken: Fraction; depth: number } => {
    const before = known.get(recipe.id)
    if (before) return before
    let taken = ZERO
    let depth = 0
    for (const item of recipe.items) {
      const inner = item.type === 'sub_recipe' ? byId.get(item.id) : undefined
      const size = inner && sizeOf(inner)
      const gross = grossQuantity({ quantity: Math.abs(item.quantity), waste: item.waste })
      // `taken` of a sub-recipe is for a whole unit: a thousand thousandths.
      taken = addFractions(
        taken,
        size ? times(times(gross, size.taken), { n: 1n, d: BigInt(THOUSANDTHS) }) : gross,
      )
      if (size) depth = Math.max(depth, size.depth + 1)
    }
    const out = {
      taken: times(taken, { n: BigInt(THOUSANDTHS), d: BigInt(recipe.yield) }),
      depth,
    }
    known.set(recipe.id, out)
    return out
  }
  return (recipe) => {
    const { taken, depth } = sizeOf(recipe)
    if (depth > NESTING_LIMIT) return 'too_deep'
    return taken.n > BigInt(RECIPE_QUANTITY_LIMIT) * taken.d ? 'too_much' : null
  }
}

/** What one thousandth of something costs, or which ingredients have no known cost. */
export type Cost = { cost: Fraction; missing: null } | { cost: null; missing: string[] }

export interface DishCost {
  /** Whole pesos (the single rounding), or null if it cannot be known (`missing`, `tooLarge`). */
  pesos: number | null
  /** Exact, in hundredths of a peso. */
  exact: Fraction | null
  /** Each line's pesos, which add up to `pesos` (largest remainder); empty if unknown. */
  lines: number[]
  /** Ingredients with no known cost. */
  missing: string[]
  /** It costs more than `DISH_COST_LIMIT`: a number of the recipe is mistyped. */
  tooLarge: boolean
}

const unknownCost = (missing: string[], tooLarge = false): DishCost => ({
  pesos: null,
  exact: null,
  lines: [],
  missing,
  tooLarge,
})

const floorDiv = (n: bigint, d: bigint) => (n < 0n && n % d !== 0n ? n / d - 1n : n / d)

/** Whole parts that add up to the rounded total of exact amounts, by largest remainder. */
function shareRounded(amounts: readonly Fraction[], total: bigint): number[] {
  const floors = amounts.map((a) => floorDiv(a.n, a.d))
  let left = total - floors.reduce((a, b) => a + b, 0n)
  const order = amounts
    .map((a, i) => ({ i, rest: { n: a.n - (floors[i] as bigint) * a.d, d: a.d } }))
    .sort((x, y) => {
      const difference = y.rest.n * x.rest.d - x.rest.n * y.rest.d
      return difference > 0n ? 1 : difference < 0n ? -1 : x.i - y.i
    })
  for (const { i } of order) {
    if (left <= 0n) break
    floors[i] = (floors[i] as bigint) + 1n
    left--
  }
  return floors.map(toInteger)
}

/**
 * Costs recipes with a location's ingredient costs. It remembers each sub-recipe, so a menu whose
 * dishes share the same sauces does not cost them again for each one.
 */
export class RecipeCosts {
  private readonly subRecipes: ReadonlyMap<string, Recipe>
  private readonly known = new Map<string, Cost>()
  private readonly open = new Set<string>()
  private readonly ingredientCost: (id: string) => Fraction | null

  constructor(recipes: readonly Recipe[], ingredientCost: (id: string) => Fraction | null) {
    this.ingredientCost = ingredientCost
    this.subRecipes = new Map(
      recipes.filter((r) => r.target === 'sub_recipe').map((r) => [r.id, r]),
    )
  }

  /** What each line of a recipe costs for the whole batch, in hundredths of a peso. */
  private lines(recipe: Recipe): { amounts: Fraction[]; missing: string[] } {
    const missing = new Set<string>()
    const amounts = recipe.items.map((item) => {
      const unit = this.unit(item)
      if (!unit.cost) {
        for (const id of unit.missing) missing.add(id)
        return ZERO
      }
      return times(grossQuantity(item), unit.cost)
    })
    return { amounts, missing: [...missing] }
  }

  /** What a thousandth of a line's ingredient or sub-recipe costs. */
  unit(item: Pick<RecipeItem, 'type' | 'id'>): Cost {
    if (item.type === 'ingredient') {
      const cost = this.ingredientCost(item.id)
      return cost ? { cost, missing: null } : { cost: null, missing: [item.id] }
    }
    return this.subRecipe(item.id)
  }

  private subRecipe(id: string): Cost {
    const known = this.known.get(id)
    if (known) return known
    const recipe = this.subRecipes.get(id)
    // Editing refuses loops and missing sub-recipes; if one were stored, its cost is unknown.
    if (!recipe || this.open.has(id)) return { cost: null, missing: [id] }
    this.open.add(id)
    const { amounts, missing } = this.lines(recipe)
    this.open.delete(id)
    const batch = amounts.reduce(addFractions, ZERO)
    const out: Cost =
      missing.length > 0
        ? { cost: null, missing }
        : { cost: times(batch, { n: 1n, d: BigInt(recipe.yield) }), missing: null }
    this.known.set(id, out)
    return out
  }

  /** What a portion of the recipe costs (or a whole unit, if it is a sub-recipe). */
  dish(recipe: Recipe): DishCost {
    const { amounts, missing } = this.lines(recipe)
    if (missing.length > 0) return unknownCost(missing)
    const portion = { n: BigInt(THOUSANDTHS), d: BigInt(recipe.yield) }
    const inPesos = amounts.map((a) => times(a, { n: portion.n, d: portion.d * 100n }))
    const exactPesos = inPesos.reduce(addFractions, ZERO)
    const pesos = roundSigned(exactPesos.n, exactPesos.d)
    // Each line too: an option may add a lot and take away as much.
    const limit = BigInt(DISH_COST_LIMIT)
    const beyond = (f: Fraction) => f.n > limit * f.d || f.n < -limit * f.d
    if (beyond({ n: pesos, d: 1n }) || inPesos.some(beyond)) return unknownCost([], true)
    return {
      pesos: toInteger(pesos),
      exact: reduceFraction({ n: exactPesos.n * 100n, d: exactPesos.d }),
      lines: shareRounded(inPesos, pesos),
      missing: [],
      tooLarge: false,
    }
  }
}

export interface Margin {
  /** The price without its tax, in whole pesos. */
  netPrice: number
  /** What is left after the ingredients; negative if the dish loses money. */
  margin: number
  /**
   * How much of the price without tax goes in ingredients, in tenths of a percent, as it is shown:
   * the exact one is rounded once. Null at price 0.
   */
  costPercent: number | null
}

/** What a dish leaves (docs/DINERO.md#margen): menu prices include the tax, the margin does not. */
export function dishMargin(
  price: number,
  taxRate: number,
  cost: { pesos: number; exact: Fraction },
  mode: RoundingMode = 'half_up',
): Margin {
  const n = BigInt(price) * BigInt(BASIS_POINTS)
  const d = BigInt(BASIS_POINTS + taxRate)
  const netPrice = toInteger(roundDiv(n, d, mode))
  return {
    netPrice,
    margin: netPrice - cost.pesos,
    costPercent:
      price === 0
        ? null
        : // The exact cost is in hundredths of a peso: hence the 100.
          toInteger(roundSigned(cost.exact.n * d * 1000n, cost.exact.d * 100n * n)),
  }
}
