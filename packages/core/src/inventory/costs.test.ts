import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import type { Fraction } from '../money'
import {
  DISH_COST_LIMIT,
  dishMargin,
  NESTING_LIMIT,
  type Recipe,
  RecipeCosts,
  type RecipeItem,
  recipeCycle,
  recipeSizes,
} from './costs'
import { unitCost } from './stock'

// The cases of docs/DINERO.md#costo-de-un-plato (R1 to R10).

const KG = 1_000_000
const COSTS: Record<string, Fraction> = {
  flour: unitCost(4400, KG),
  cheese: unitCost(28_000, KG),
  tomato: unitCost(3000, KG),
  oil: unitCost(20_000, KG),
  salt: unitCost(2000, KG),
  meat: unitCost(10_000, KG),
}
const costOf = (id: string) => COSTS[id] ?? null

const item = (id: string, units: number, waste = 0): RecipeItem => ({
  type: 'ingredient',
  id,
  quantity: Math.round(units * 1000),
  waste,
})
const inner = (id: string, units: number, waste = 0): RecipeItem => ({
  ...item(id, units, waste),
  type: 'sub_recipe',
})
const dish = (items: RecipeItem[], portions = 1, id = 'dish'): Recipe => ({
  id,
  target: 'product',
  targetId: 'p',
  name: null,
  unit: null,
  yield: portions * 1000,
  items,
})
const sub = (id: string, items: RecipeItem[], makes = 1000): Recipe => ({
  id,
  target: 'sub_recipe',
  targetId: null,
  name: id,
  unit: 'g',
  yield: makes * 1000,
  items,
})

const sauce = sub('sauce', [item('tomato', 2500), item('oil', 100)], 2000)
const pizzaItems = [item('flour', 250), item('cheese', 120, 1000), inner('sauce', 80)]
const cost = (r: Recipe, all: Recipe[] = [sauce]) => new RecipeCosts(all, costOf).dish(r)

describe('what a dish costs', () => {
  it('R1: a sub-recipe costs its batch over what it makes', () => {
    const costs = new RecipeCosts([sauce], costOf)
    expect(costs.dish({ ...sauce, yield: 1000 }).pesos).toBe(9500)
    // 4,75 pesos a gram: 0,475 hundredths a thousandth.
    expect(costs.unit(inner('sauce', 1))).toEqual({ cost: { n: 19n, d: 40n }, missing: null })
  })

  it('R2: a single rounding, and lines that add up to it', () => {
    const c = cost(dish(pizzaItems))
    expect(c.pesos).toBe(5213)
    expect(c.lines).toEqual([1100, 3733, 380])
    expect(c.exact).toEqual({ n: 1_564_000n, d: 3n })
  })

  it('R3 and R9: the margin is over the price without tax', () => {
    const { pesos, exact } = cost(dish(pizzaItems))
    const c = { pesos: pesos as number, exact: exact as Fraction }
    expect(dishMargin(40_900, 800, c)).toEqual({
      netPrice: 37_870,
      margin: 32_657,
      costPercent: 138,
    })
    expect(dishMargin(5000, 800, c)).toEqual({ netPrice: 4630, margin: -583, costPercent: 1126 })
    // Exempt: the price is the net price. At price 0 there is no percentage.
    expect(dishMargin(40_900, 0, c).netPrice).toBe(40_900)
    expect(dishMargin(0, 800, c)).toEqual({ netPrice: 0, margin: -5213, costPercent: null })
  })

  it('the net price uses the restaurant’s rounding mode', () => {
    const free = { pesos: 0, exact: { n: 0n, d: 1n } }
    // 5 / 2 = 2,5
    expect(dishMargin(5, 10_000, free, 'half_up').netPrice).toBe(3)
    expect(dishMargin(5, 10_000, free, 'half_even').netPrice).toBe(2)
  })

  it('R4 and R5: tiny amounts are rounded in the dish, not in each line', () => {
    expect(cost(dish([item('salt', 0.2)])).pesos).toBe(0)
    const c = cost(dish([item('salt', 0.2), item('salt', 0.2), item('salt', 0.2)]))
    expect(c.pesos).toBe(1)
    expect(c.lines).toEqual([1, 0, 0])
  })

  it('R6: an option that takes something away costs less than nothing', () => {
    const without: Recipe = { ...dish([item('cheese', -120, 1000)]), target: 'modifier' }
    expect(cost(without)).toMatchObject({ pesos: -3733, lines: [-3733] })
    const swap: Recipe = { ...without, items: [item('cheese', -120, 1000), item('meat', 100)] }
    expect(cost(swap)).toMatchObject({ pesos: -2733, lines: [-3733, 1000] })
  })

  it('R7 and R8: portions and waste', () => {
    expect(cost(dish(pizzaItems, 4)).pesos).toBe(1303)
    expect(cost(dish([item('meat', 100, 2000)])).pesos).toBe(1250)
  })

  it('R10: without the cost of an ingredient the cost is unknown, never partial', () => {
    const base = sub('base', [item('saffron', 1), item('salt', 1)])
    const r = dish([item('flour', 250), inner('base', 10), item('truffle', 1)])
    expect(cost(r, [base])).toEqual({
      pesos: null,
      exact: null,
      lines: [],
      missing: ['saffron', 'truffle'],
      tooLarge: false,
    })
  })

  it('R11: the waste of an ingredient and of the sub-recipe it is in, both', () => {
    // 1.000 g clean of meat take 1.250 g: 12,50 pesos a gram. 90 g clean of it take 100 g.
    const stew = sub('stew', [item('meat', 1000, 2000)], 1000)
    expect(cost(dish([inner('stew', 90, 1000)]), [stew]).pesos).toBe(1250)
  })

  it('says it is too large instead of failing or giving a wrong number', () => {
    const gold = (n: bigint) => new RecipeCosts([], () => ({ n, d: 1n }))
    // 1 g at a hundredth of a peso × 100.000 per thousandth: a million pesos.
    const most = gold(BigInt(DISH_COST_LIMIT) * 100n)
    const one = dish([{ ...item('gold', 1), quantity: 1 }], 0.001)
    expect(most.dish({ ...one, yield: 1000 }).pesos).toBe(DISH_COST_LIMIT)
    expect(gold(BigInt(DISH_COST_LIMIT) * 100n + 100n).dish({ ...one, yield: 1000 })).toEqual({
      pesos: null,
      exact: null,
      lines: [],
      missing: [],
      tooLarge: true,
    })
    // Two huge lines that cancel out are not a cost of zero.
    const swap = { ...dish([]), items: [{ ...item('gold', 1) }, { ...item('gold', -1) }] }
    expect(most.dish(swap)).toMatchObject({ pesos: null, tooLarge: true })
  })

  it('goes through several levels without losing the exact amount', () => {
    // A third of a third of a third: 0,1 / 27 hundredths of a peso per thousandth.
    const a = sub('a', [item('meat', 1)], 3)
    const b = sub('b', [inner('a', 1)], 3)
    const c = sub('c', [inner('b', 1)], 3)
    expect(cost(dish([inner('c', 2700)]), [a, b, c])).toMatchObject({ pesos: 1000 })
  })

  it('costs each shared sub-recipe once', () => {
    // Each level uses the one below twice: without remembering, 2^40 visits.
    const levels = [sub('l0', [item('salt', 1000)])]
    for (let i = 1; i <= 40; i++)
      levels.push(sub(`l${i}`, [inner(`l${i - 1}`, 500), inner(`l${i - 1}`, 500)]))
    expect(cost(dish([inner('l40', 1000)]), levels).pesos).toBe(2000)
  })

  it('a stored loop or a missing sub-recipe has an unknown cost, not an endless one', () => {
    const a = sub('a', [inner('b', 1)])
    const b = sub('b', [inner('a', 1)])
    expect(cost(dish([inner('a', 1)]), [a, b]).pesos).toBeNull()
    expect(cost(dish([inner('gone', 1)]), []).pesos).toBeNull()
  })

  it('for any lines, their pesos add up to the dish', () => {
    const line = fc.record({
      pesos: fc.integer({ min: 0, max: 10 ** 6 }),
      factor: fc.integer({ min: 1, max: 10 ** 6 }),
      quantity: fc.integer({ min: -(10 ** 6), max: 10 ** 6 }),
      waste: fc.integer({ min: 0, max: 9900 }),
    })
    fc.assert(
      fc.property(fc.array(line, { minLength: 1, maxLength: 12 }), (lines) => {
        const costs = new RecipeCosts([], (id) => {
          const l = lines[Number(id)] as (typeof lines)[number]
          return unitCost(l.pesos, l.factor)
        })
        const r: Recipe = {
          ...dish([], 3),
          target: 'modifier',
          items: lines.map((l, i) => ({
            type: 'ingredient',
            id: String(i),
            quantity: l.quantity,
            waste: l.waste,
          })),
        }
        const c = costs.dish(r)
        if (c.tooLarge) expect(c.lines).toEqual([])
        else expect(c.lines.reduce((a, b) => a + b, 0)).toBe(c.pesos)
      }),
      { seed: 20261222, numRuns: 300 },
    )
  })
})

describe('sizes a kitchen can cook', () => {
  const problem = (r: Recipe, all: Recipe[] = []) => recipeSizes([r, ...all])(r)

  it('up to ten tonnes a portion, counting the sub-recipes', () => {
    expect(problem(dish(pizzaItems), [sauce])).toBeNull()
    expect(problem(dish([item('flour', 10_000_000)]))).toBeNull()
    expect(problem(dish([item('flour', 10_000_000), item('salt', 0.001)]))).toBe('too_much')
    expect(problem(dish([item('flour', 10_000_000, 1)]))).toBe('too_much')
    expect(problem(dish([item('flour', -10_000_000), item('salt', 1)]))).toBe('too_much')
    // A yield of 0,001 g, a typing mistake, makes each gram take a thousand times more.
    const base = sub('base', [item('flour', 10_001)], 0.001)
    expect(problem(base)).toBe('too_much')
    expect(problem(dish([inner('base', 0.001)]), [base])).toBeNull()
    expect(problem(dish([inner('base', 1)]), [base])).toBe('too_much')
  })

  it('up to ten sub-recipes one inside another', () => {
    const chain = [sub('s0', [item('salt', 1)])]
    for (let i = 1; i <= NESTING_LIMIT; i++) chain.push(sub(`s${i}`, [inner(`s${i - 1}`, 1)]))
    const last = chain.at(-1) as Recipe
    expect(problem(last, chain)).toBeNull()
    expect(problem(dish([inner(last.id, 1)]), chain)).toBe('too_deep')
  })
})

describe('loops of recipes', () => {
  const names = (recipes: Recipe[]) => recipeCycle(recipes)?.map((r) => r.id) ?? null

  it('finds one directly and through others', () => {
    expect(names([sub('a', [inner('a', 1)])])).toEqual(['a', 'a'])
    expect(
      names([
        dish([inner('a', 1)]),
        sub('a', [item('salt', 1), inner('b', 1)]),
        sub('b', [inner('c', 1)]),
        sub('c', [inner('a', 1)]),
      ]),
    ).toEqual(['a', 'b', 'c', 'a'])
  })

  it('sharing a sub-recipe is not a loop', () => {
    expect(
      names([sub('a', [inner('b', 1), inner('c', 1)]), sub('b', [inner('c', 1)]), sub('c', [])]),
    ).toBeNull()
  })

  it('walks a very long chain', () => {
    const chain = Array.from({ length: 20_000 }, (_, i) => sub(`s${i}`, [inner(`s${i + 1}`, 1)]))
    expect(recipeCycle(chain)).toBeNull()
  })
})
