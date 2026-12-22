import { describe, expect, it } from 'vitest'
import { inventoryOf } from './inventory'
import { INVENTORY_IDS as ID, inventoryAnswerOf } from './testing-inventory'

// Whatever keeps an ingredient from being archived must be reachable on the screen: the cloud
// refuses with «Lo usan estas recetas: …. Quítalo de ellas primero».

const reachable = (answer: ReturnType<typeof inventoryAnswerOf>) => {
  const model = inventoryOf(answer)
  return [
    ...[...model.dishes, ...model.options].flatMap((d) => (d.recipe ? [d.recipe.id] : [])),
    ...model.subRecipes.map((s) => s.id),
  ]
}

const changed = (id: string, content: object) => {
  const answer = inventoryAnswerOf()
  return {
    ...answer,
    records: answer.records.map((r) =>
      r.id === id ? { ...r, content: { ...r.content, ...content } } : r,
    ),
  }
}

describe('the recipe of something taken off the menu', () => {
  it('can be opened while the dish is on the menu', () => {
    expect(reachable(inventoryAnswerOf())).toContain(ID.pizzaRecipe)
  })

  it('can still be opened when its product is archived', () => {
    expect(reachable(changed(ID.pizza, { active: 0 }))).toContain(ID.pizzaRecipe)
  })

  it('can still be opened when its category is archived', () => {
    expect(reachable(changed(ID.category, { active: 0 }))).toContain(ID.pizzaRecipe)
  })
})
