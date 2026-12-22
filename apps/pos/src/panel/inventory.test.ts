import { newId } from '@pos/core'
import { describe, expect, it } from 'vitest'
import type { InventoryAnswer, PanelRecord } from './api'
import {
  copiedFrom,
  draftCost,
  ingredientData,
  ingredientDraft,
  inventoryOf,
  type MovementDraft,
  movedQuantity,
  movementData,
  newIngredient,
  newMovement,
  newRecipe,
  percentText,
  recipeData,
  recipeDraft,
  typedQuantity,
} from './inventory'
import { dishDetail } from './PanelInventory'
import { INVENTORY_IDS as ID, inventoryAnswerOf, record } from './testing-inventory'

// «Inventario» in the panel (tasks 2.1 and 2.2): the cloud's answer as the screens show it, and
// what is typed as the cloud saves it.

const model = (over: Partial<InventoryAnswer> = {}, extra: PanelRecord[] = []) => {
  const a = inventoryAnswerOf(over)
  return inventoryOf({ ...a, records: [...a.records, ...extra] })
}
const named = <T extends { id: string }>(list: readonly T[], id: string) => {
  const found = list.find((x) => x.id === id)
  if (!found) throw new Error(`missing ${id}`)
  return found
}

describe('ingredients', () => {
  it('shows what there is, what it costs and which are under the minimum', () => {
    const flour = named(model().ingredients, ID.flour)
    expect([flour.quantity, flour.low, flour.moved]).toEqual([4_000_000, true, true])
    expect(flour.cost).toEqual({ n: 2n, d: 5n })
    const salt = named(model().ingredients, ID.salt)
    expect([salt.quantity, salt.low, salt.moved, salt.cost]).toEqual([0, false, false, null])
    expect(salt.stocks).toMatchObject([{ warehouseId: ID.warehouse, sequence: null }])
  })

  it('exactly at the minimum it does not warn', () => {
    const answer = inventoryAnswerOf()
    const balances = answer.balances.map((b) => ({ ...b, quantity: 5_000_000 }))
    expect(named(model({ balances }).ingredients, ID.flour).low).toBe(false)
  })

  it('an archived warehouse is not offered, and an archived ingredient does not warn', () => {
    const answer = inventoryAnswerOf()
    const records = answer.records.map((r) =>
      r.id === ID.flour || r.id === ID.warehouse
        ? { ...r, content: { ...r.content, active: 0 } }
        : r,
    )
    const flour = named(model({ records }).ingredients, ID.flour)
    expect([flour.low, flour.stocks]).toEqual([false, []])
  })
})

describe('dishes', () => {
  it('compares the cost with the price without tax, through its sub-recipe', () => {
    // Pizza: 250 g of flour at 4 pesos (1.000) and 100 g of sauce at 10 pesos (1.000); it sells
    // at 21.600 with 8 % included: 20.000 without it.
    const pizza = named(model().dishes, ID.pizza)
    expect(pizza.cost?.pesos).toBe(2_000)
    expect(pizza.margin).toEqual({ netPrice: 20_000, margin: 18_000, costPercent: 1_000 })
    expect(dishDetail(pizza)).toBe('Cuesta $2.000 · deja $18.000')
  })

  it('a size without its own recipe uses its product’s; the product itself is not sold', () => {
    const own = record('recipes', {
      ...recipeContent('variant', ID.glass),
      items: JSON.stringify([{ type: 'ingredient', id: ID.flour, quantity: 1_000, waste: 0 }]),
    })
    const wineRecipe = record('recipes', recipeContent('product', ID.wine))
    const m = model({}, [wineRecipe, own])
    const [wine, glass, bottle] = [ID.wine, ID.glass, ID.bottle].map((id) => named(m.dishes, id))
    expect([wine?.sold, wine?.margin]).toEqual([false, null])
    expect(glass?.recipe?.id).toBe(own.id)
    expect(glass?.inherited).toBeNull()
    expect(bottle?.recipe).toBeNull()
    expect(bottle?.inherited?.id).toBe(wineRecipe.id)
    expect(bottle?.cost?.pesos).toBe(400)
  })

  it('without recipe there is no cost; with an ingredient of unknown cost, it says so', () => {
    const m = model({}, [
      record('recipes', {
        ...recipeContent('product', ID.salad),
        items: JSON.stringify([{ type: 'ingredient', id: ID.salt, quantity: 1_000, waste: 0 }]),
      }),
    ])
    expect(named(model().dishes, ID.salad).cost).toBeNull()
    const salad = named(m.dishes, ID.salad)
    expect([salad.cost?.pesos, salad.cost?.missing, salad.margin]).toEqual([null, [ID.salt], null])
    expect(dishDetail(salad)).toBe('Faltan costos de sus insumos')
  })

  it('an archived recipe does not count, nor what left the menu', () => {
    const answer = inventoryAnswerOf()
    const off = (id: string) =>
      inventoryOf({
        ...answer,
        records: answer.records.map((r) =>
          r.id === id ? { ...r, content: { ...r.content, active: 0 } } : r,
        ),
      })
    expect(named(off(ID.pizzaRecipe).dishes, ID.pizza).cost).toBeNull()
    expect(off(ID.pizza).dishes.some((d) => d.id === ID.pizza)).toBe(false)
    expect(off(ID.category).dishes).toEqual([])
  })

  it('percentages have one decimal at most', () => {
    expect([2857, 1000, 0, 12_345].map(percentText)).toEqual(['28,6 %', '10 %', '0 %', '123,5 %'])
  })
})

const recipeContent = (target: string, targetId: string) => ({
  target,
  target_id: targetId,
  name: null,
  unit: null,
  yield: 1000,
  items: JSON.stringify([{ type: 'ingredient', id: ID.flour, quantity: 100_000, waste: 0 }]),
})

describe('typed quantities', () => {
  it('go to thousandths and back without changing', () => {
    for (const q of [1, 10, 999, 1_000, 1_500, 750_000, 1_234_567])
      expect(
        ingredientData({ ...newIngredient(), name: 'X', factor: typedQuantity(q) }).data
          ?.purchase_factor,
      ).toBe(q)
  })

  it('an ingredient opened and saved is the same', () => {
    const flour = named(model().ingredients, ID.flour)
    expect(ingredientData(ingredientDraft(flour)).data).toEqual({
      id: ID.flour,
      name: 'Harina',
      unit: 'g',
      purchase_unit: 'Kilo',
      purchase_factor: 1_000_000,
      minimum_stock: 5_000_000,
      active: true,
    })
  })

  it.each([
    [{ name: ' ' }, 'Falta el nombre'],
    [{ purchaseUnit: '' }, 'Escribe cómo se compra: kilo, botella…'],
    [{ factor: '0' }, 'Escribe cuánto trae cada unidad de compra'],
    [{ factor: 'mil' }, 'Escribe cuánto trae cada unidad de compra'],
    [{ minimum: '-1' }, 'Revisa la existencia mínima'],
  ])('%o: %s', (change, issue) => {
    expect(ingredientData({ ...newIngredient(), name: 'Sal', ...change }).issue).toBe(issue)
  })
})

describe('movements', () => {
  const flour = () => named(model().ingredients, ID.flour)
  const draft = (type: MovementDraft['type'], over: Partial<MovementDraft> = {}) => ({
    ...newMovement(type, flour(), ID.warehouse),
    ...over,
  })

  it('kilos become grams, rounded to a thousandth; what does not fit is refused', () => {
    expect(movedQuantity({ quantity: '3,5', inPurchase: true }, 1_000_000)).toBe(3_500_000)
    expect(movedQuantity({ quantity: '0,001', inPurchase: true }, 1_500)).toBe(2)
    expect(movedQuantity({ quantity: '12,5', inPurchase: false }, 1_000_000)).toBe(12_500)
    expect(movedQuantity({ quantity: '999999999', inPurchase: true }, 1_000_000_000)).toBeNull()
    expect(movedQuantity({ quantity: '-1', inPurchase: false }, 1_000)).toBeNull()
  })

  it('an initial stock, with or without cost; zero is a stock too', () => {
    const d = draft('initial', { quantity: '0', cost: '4.200' })
    expect(movementData(d, flour()).data).toEqual({
      id: d.id,
      warehouse_id: ID.warehouse,
      ingredient_id: ID.flour,
      type: 'initial',
      quantity: 0,
      cost: { pesos: 4200, factor: 1_000_000 },
    })
    expect(movementData({ ...d, cost: '' }, flour()).data).toMatchObject({ cost: null })
  })

  it('an adjustment takes away or adds, with its reason', () => {
    const d = draft('adjustment', { quantity: '2', reason: 'Conteo' })
    expect(movementData(d, flour()).data).toMatchObject({ quantity: -2_000_000, reason: 'Conteo' })
    expect(movementData({ ...d, takes: false }, flour()).data).toMatchObject({
      quantity: 2_000_000,
    })
  })

  it.each([
    ['initial', {}, 'Escribe cuánto hay'],
    ['initial', { quantity: '1', cost: '4,5' }, 'Escribe el costo en pesos, sin centavos'],
    ['adjustment', { quantity: '0', reason: 'Conteo' }, 'La cantidad no puede ser cero'],
    ['adjustment', { quantity: '1' }, 'Escribe el motivo'],
    ['cost_adjustment', { reason: 'Error' }, 'Escribe cuánto cuesta'],
    ['cost_adjustment', { cost: '100', reason: 'x' }, 'Escribe el motivo'],
  ] as const)('%s %o: %s', (type, over, issue) => {
    expect(movementData(draft(type, over), flour()).issue).toBe(issue)
  })
})

describe('recipes', () => {
  const name = () => 'Harina'
  const line = (over: object = {}) => ({
    id: ID.flour,
    type: 'ingredient' as const,
    quantity: '100',
    takes: false,
    waste: '',
    ...over,
  })

  it('one opened and saved is the same', () => {
    const pizza = named(model().dishes, ID.pizza)
    if (!pizza.recipe) throw new Error('no recipe')
    const { data } = recipeData(recipeDraft(pizza.recipe), name)
    expect(data).toMatchObject({ id: ID.pizzaRecipe, target_id: ID.pizza, yield: 1000 })
    expect(data?.items).toEqual(pizza.recipe.items)
  })

  it('the waste goes in basis points, with two decimals at most', () => {
    const waste = (text: string) =>
      recipeData({ ...newRecipe('product', ID.pizza), items: [line({ waste: text })] }, name)
    expect(waste('12,5').data?.items[0]?.waste).toBe(1250)
    expect(waste('99').data?.items[0]?.waste).toBe(9900)
    for (const wrong of ['99,5', '100', '-1', '1,555', 'algo'])
      expect(waste(wrong).issue).toBe('La merma de Harina va de 0 a 99 %')
  })

  it('an option can take away', () => {
    const d = { ...newRecipe('modifier', newId()), items: [line({ takes: true })] }
    expect(recipeData(d, name).data?.items[0]?.quantity).toBe(-100_000)
    expect(draftCost(d, model().costs)?.cost.pesos).toBe(-400)
  })

  it('says what is missing', () => {
    const issue = (over: object) =>
      recipeData({ ...newRecipe('product', ID.pizza), items: [line()], ...over }, name).issue
    expect(issue({ items: [] })).toBe('Agrega al menos un insumo')
    expect(issue({ yield: '' })).toBe('Escribe cuántas porciones rinde')
    expect(issue({ items: [line({ quantity: '' })] })).toBe('Escribe cuánto lleva de Harina')
    expect(recipeData(newRecipe('sub_recipe', null), name).issue).toBe('Falta el nombre')
  })

  it('costs the lines that are ready while the rest is typed', () => {
    const costed = draftCost(
      {
        ...newRecipe('product', ID.pizza),
        yield: '2',
        items: [
          line({ quantity: '' }),
          line({ id: ID.salt }),
          line({ id: ID.flour, quantity: '300' }),
        ],
      },
      model().costs,
    )
    // Salt has no known cost: the dish has none, but flour shows its own (300 g for two: 600).
    expect(costed?.cost).toMatchObject({ pesos: null, missing: [ID.salt] })
    expect(costed?.lines).toEqual([null, null, 600])
    expect(draftCost({ ...newRecipe('product', ID.pizza), yield: '0' }, model().costs)).toBeNull()
  })

  it('a sub-recipe shows what everything it yields costs', () => {
    const sauce = named(model().subRecipes, ID.sauce)
    expect(sauce.cost.pesos).toBe(10_000)
    expect(draftCost(recipeDraft(sauce.recipe), model().costs)?.cost.pesos).toBe(10_000)
  })

  it('a size starts from its product’s recipe without its id', () => {
    const recipe = named(model().dishes, ID.pizza).recipe
    if (!recipe) throw new Error('no recipe')
    const copy = { ...newRecipe('variant', ID.glass), ...copiedFrom(recipe) }
    expect(copy.id).not.toBe(recipe.id)
    expect(recipeData(copy, name).data?.items).toEqual(recipe.items)
  })
})
