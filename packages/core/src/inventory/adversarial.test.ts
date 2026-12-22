import { describe, expect, it } from 'vitest'
import { dishMargin, type Recipe, RecipeCosts, recipeCycle } from './costs'

// Adversarial numbers and shapes of the recipes (tasks 2.1 and 2.2).

const sub = (id: string, items: Recipe['items'], made = 1000): Recipe => ({
  id,
  target: 'sub_recipe',
  targetId: null,
  name: id,
  unit: 'g',
  yield: made,
  items,
})
const line = (type: 'ingredient' | 'sub_recipe', id: string, quantity: number) => ({
  type,
  id,
  quantity,
  waste: 0,
})

describe('shapes', () => {
  it('a diamond of sub-recipes is no loop and counts both paths', () => {
    const bottom = sub('bottom', [line('ingredient', 'flour', 1000)])
    const left = sub('left', [line('sub_recipe', 'bottom', 1000)])
    const right = sub('right', [line('sub_recipe', 'bottom', 1000)])
    const top = sub('top', [line('sub_recipe', 'left', 1000), line('sub_recipe', 'right', 1000)])
    const all = [top, left, right, bottom]
    expect(recipeCycle(all)).toBeNull()
    // 100 hundredths per thousandth: 1 g costs $1.000, twice.
    const costs = new RecipeCosts(all, () => ({ n: 100n, d: 1n }))
    expect(costs.dish(top).pesos).toBe(2000)
  })

  it('an option that takes away more than the dish has gives a negative cost', () => {
    const costs = new RecipeCosts([], () => ({ n: 4n, d: 10n }))
    const option = costs.dish({
      ...sub('x', [line('ingredient', 'flour', -10_000_000)]),
      target: 'modifier',
      targetId: 'm',
    })
    expect(option.pesos).toBe(-40_000)
    expect(option.lines).toEqual([-40_000])
  })

  it('a free dish has no percentage and loses what it costs', () => {
    expect(dishMargin(0, 800, { pesos: 100, exact: { n: 10_000n, d: 1n } })).toEqual({
      netPrice: 0,
      margin: -100,
      costPercent: null,
    })
  })
})

describe('extreme yields', () => {
  it('costs a dish without throwing, whatever the editor accepts', () => {
    // Every number here passes the editing rules: a yield of 0,001 g is a typing mistake the
    // screen must be able to show, not one that takes the whole «Inventario» down.
    const base = sub('base', [line('ingredient', 'flour', 10_000_000_000)], 1)
    const sauce = sub('sauce', [line('sub_recipe', 'base', 10_000_000_000)], 1)
    const costs = new RecipeCosts([base, sauce], () => ({ n: 3n, d: 1n }))
    expect(() => costs.dish(sauce)).not.toThrow()
  })
})
