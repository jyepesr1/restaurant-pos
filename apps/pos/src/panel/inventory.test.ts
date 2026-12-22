import { newId } from '@pos/core'
import { describe, expect, it } from 'vitest'
import type { InventoryAnswer, PanelRecord } from './api'
import {
  averageText,
  bothUnits,
  copiedFrom,
  draftCost,
  expire,
  ingredientData,
  ingredientDraft,
  inventoryOf,
  isTyped,
  knownOf,
  lostNotice,
  type MovementDraft,
  movedQuantity,
  movementData,
  newIngredient,
  newMovement,
  newRecipe,
  percentText,
  presentationOf,
  previewText,
  purchaseText,
  quantityDoubt,
  rebaseRecipe,
  recipeData,
  recipeDraft,
  typedQuantity,
  warehouseValue,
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

describe('warehouses', () => {
  it('the first one is the one the cloud created first, as for the cloud', () => {
    const at = (name: string, created_at: string) =>
      record('warehouses', { name, created_at }, newId())
    // Made on a device with its clock behind: the lowest id, and the last one saved.
    const late = at('Barra', '2026-12-22T15:00:05.000Z')
    const m = model({}, [late, at('Cava', '2026-12-22T15:00:01.000Z')])
    expect(m.warehouses.map((w) => w.name).slice(0, 2)).toEqual(['Cava', 'Barra'])
  })
})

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

  it('a minimum of zero never warns, not even below zero', () => {
    const answer = inventoryAnswerOf()
    const records = answer.records.map((r) =>
      r.id === ID.flour ? { ...r, content: { ...r.content, minimum_stock: 0 } } : r,
    )
    const balances = answer.balances.map((b) => ({ ...b, quantity: -1_000 }))
    const flour = named(model({ records, balances }).ingredients, ID.flour)
    expect([flour.quantity, flour.low]).toEqual([-1_000, false])
  })

  it('without stock, it costs what was said last, not what the last warehouse moved had', () => {
    const answer = inventoryAnswerOf()
    const flour = answer.balances.find((b) => b.ingredient_id === ID.flour)
    if (!flour) throw new Error('no flour')
    const other = record('warehouses', { name: 'Barra', active: 1 })
    const at = (warehouse_id: string, pesos: string, sequence: number, cost_sequence: number) => ({
      ...flour,
      warehouse_id,
      quantity: 0,
      value: 0,
      average: { n: pesos, d: '1' },
      sequence,
      cost_sequence,
    })
    const m = model({ balances: [at(ID.warehouse, '6', 10, 10), at(other.id, '5', 12, 4)] }, [
      other,
    ])
    expect(named(m.ingredients, ID.flour).cost).toEqual({ n: 6n, d: 1n })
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
    expect(pizza.margin).toEqual({ netPrice: 20_000, margin: 18_000, costPercent: 100 })
    expect(dishDetail(pizza)).toBe('Cuesta $2.000 · te deja $18.000')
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

  it('an archived recipe does not count; what left the menu stays only while it has one', () => {
    const answer = inventoryAnswerOf()
    const off = (id: string) =>
      inventoryOf({
        ...answer,
        records: answer.records.map((r) =>
          r.id === id ? { ...r, content: { ...r.content, active: 0 } } : r,
        ),
      })
    expect(named(off(ID.pizzaRecipe).dishes, ID.pizza).cost).toBeNull()
    expect(named(off(ID.pizza).dishes, ID.pizza)).toMatchObject({ archived: true, sold: true })
    // Everything in the category left: only the one with a recipe is still here.
    expect(off(ID.category).dishes.map((d) => [d.id, d.archived])).toEqual([[ID.pizza, true]])
  })

  it('percentages have one decimal at most', () => {
    expect([286, 100, 0, 1_235].map(percentText)).toEqual(['28,6 %', '10 %', '0 %', '123,5 %'])
  })

  it('rounds the percentage once, from the exact cost', () => {
    // 1.494,54 pesos of 10.000: 14,9454 % → 14,9. Through basis points (14,95) it would be 15,0.
    const m = withTax(0, 10_000, [
      { type: 'ingredient', id: ID.flour, quantity: 373_635, waste: 0 },
    ])
    expect(named(m.dishes, ID.pizza).margin?.costPercent).toBe(149)
  })

  it('without the product’s tax its margin is not known: it is not 0 %', () => {
    const answer = inventoryAnswerOf()
    const m = inventoryOf({
      ...answer,
      records: answer.records.filter((r) => r.entity !== 'taxes'),
    })
    const pizza = named(m.dishes, ID.pizza)
    expect([pizza.taxRate, pizza.cost?.pesos, pizza.margin]).toEqual([null, 2_000, null])
    expect(dishDetail(pizza)).toBe('Cuesta $2.000')
  })

  it('the price without tax follows the restaurant’s rounding, down to the margin', () => {
    // 13 at 4 % is exactly 12,5: half_up 13, half_even 12.
    const items = [{ type: 'ingredient', id: ID.flour, quantity: 1_000, waste: 0 }]
    const margin = (mode: 'half_up' | 'half_even') =>
      named(withTax(4, 13, items, mode).dishes, ID.pizza).margin
    expect(margin('half_up')).toMatchObject({ netPrice: 13, margin: 9 })
    expect(margin('half_even')).toMatchObject({ netPrice: 12, margin: 8 })
  })

  it('a size has the margin of its own price', () => {
    const m = model({}, [record('recipes', recipeContent('product', ID.wine))])
    const [glass, bottle] = [ID.glass, ID.bottle].map((id) => named(m.dishes, id))
    for (const d of [glass, bottle]) {
      if (!d?.margin) throw new Error('no margin')
      // The same 400 pesos of ingredients against two prices.
      expect(d.margin.margin).toBe(d.margin.netPrice - 400)
    }
    expect(glass?.margin?.netPrice).not.toBe(bottle?.margin?.netPrice)
  })

  it('an option that is charged is compared with its price without the tax of its dishes', () => {
    const [group, extra, free] = [newId(), newId(), newId()]
    const option = (id: string, name: string, extra_price: number) => ({
      ...record('modifiers', { group_id: group, name, extra_price, position: 1, active: 1 }),
      id,
    })
    const offered = (product_id: string) =>
      record('product_modifier_groups', { group_id: group, product_id, position: 1, active: 1 })
    const base = [
      { ...record('modifier_groups', { name: 'Adiciones', active: 1 }), id: group },
      option(extra, 'Más harina', 2_160),
      option(free, 'Sin harina', 0),
      record('recipes', recipeContent('modifier', extra)),
      record('recipes', recipeContent('modifier', free)),
    ]
    const withLinks = model({}, [...base, offered(ID.pizza)])
    // 2.160 with 8 % included is 2.000; 100 g of flour are 400.
    expect(named(withLinks.options, extra).margin).toMatchObject({ netPrice: 2_000, margin: 1_600 })
    expect(named(withLinks.options, free).margin).toBeNull()
    // Its tax is not known, and why: nobody offers it, a dish has none, or they are different.
    const why = (...links: PanelRecord[]) => {
      const o = named(model({}, [...base, ...links]).options, extra)
      expect([o.margin, o.taxRate]).toEqual([null, null])
      return o.taxUnknown
    }
    const dish = (tax_id: string) =>
      record('products', { name: 'X', price: 1, position: 9, category_id: ID.category, tax_id })
    const [untaxed, tax] = [dish(newId()), record('taxes', { name: 'IVA', rate: 1900 })]
    const other = dish(tax.id)
    expect(why()).toBe('not_offered')
    expect(why(untaxed, offered(untaxed.id), offered(ID.pizza))).toBe('missing')
    expect(why(tax, other, offered(other.id), offered(ID.pizza))).toBe('different')
  })

  it('a recipe that costs too much to be true says so, and the rest still shows', () => {
    const answer = inventoryAnswerOf()
    const m = inventoryOf({
      ...answer,
      // Saved before the limits: a price of many millions per gram.
      balances: answer.balances.map((b) => ({
        ...b,
        average: { n: '900000000000000', d: '1' },
      })),
    })
    const pizza = named(m.dishes, ID.pizza)
    expect([pizza.cost?.tooLarge, pizza.cost?.pesos, pizza.margin]).toEqual([true, null, null])
    expect(dishDetail(pizza)).toBe('Demasiado grande: revisa las cantidades')
    expect(m.ingredients).toHaveLength(3)
  })
})

/** The menu with the pizza at another tax and price, with another recipe. */
const withTax = (
  percent: number,
  price: number,
  items: object[],
  rounding_mode: 'half_up' | 'half_even' = 'half_up',
) => {
  const answer = inventoryAnswerOf({ rounding_mode })
  const content = (r: PanelRecord) =>
    r.entity === 'taxes'
      ? { ...r.content, rate: percent * 100 }
      : r.id === ID.pizza
        ? { ...r.content, price }
        : r.id === ID.pizzaRecipe
          ? { ...r.content, items: JSON.stringify(items) }
          : r.content
  return inventoryOf({
    ...answer,
    records: answer.records.map((r) => ({ ...r, content: content(r) })),
  })
}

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
    [{ name: ' ' }, 'Escribe el nombre del insumo'],
    [{ purchaseUnit: '' }, 'Escribe cómo se compra: kilo, botella…'],
    [{ factor: '0' }, 'Escribe cuánto trae en gramos, con números: 1.000 o 1,5'],
    [{ factor: 'mil' }, 'Escribe cuánto trae en gramos, con números: 1.000 o 1,5'],
    [{ factor: '99999999' }, 'Es demasiada cantidad: revísala'],
    [
      { minimum: '-1' },
      'Escribe con números cuándo avisar: 1.200 o 1,5. Déjalo vacío si no quieres aviso',
    ],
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
      unit: 'g',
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
    ['initial', {}, 'Escribe la cantidad con números: 1.200 o 1,5'],
    ['initial', { quantity: 'mucho' }, 'Escribe la cantidad con números: 1.200 o 1,5'],
    ['initial', { quantity: '1', cost: '4,5' }, 'Escribe el costo en pesos, sin centavos: 4.500'],
    ['initial', { quantity: '1.250' }, 'Escoge cuál es: 1.250 kilos o 1,25 kilos'],
    ['initial', { quantity: '999999999' }, 'Es demasiada cantidad: revísala'],
    ['adjustment', { quantity: '0' }, 'Escribe una cantidad mayor que cero'],
    ['adjustment', { quantity: '1', reason: 'x' }, 'Escribe el motivo (al menos 3 letras)'],
    ['cost_adjustment', { reason: 'Error' }, 'Escribe el costo en pesos, sin centavos: 4.500'],
    ['cost_adjustment', { cost: '100', reason: 'x' }, 'Escribe el motivo (al menos 3 letras)'],
  ] as const)('%s %o: %s', (type, over, issue) => {
    expect(movementData(draft(type, over), flour()).issue).toBe(issue)
  })

  it('nobody chose the reason of an adjustment yet: something broken is not a count', () => {
    const d = draft('adjustment', { quantity: '1' })
    expect([d.reason, isTyped(draft('adjustment'))]).toEqual(['', false])
    expect(movementData(d, flour()).issue).toBe('Escoge o escribe el motivo')
    expect(movementData({ ...d, reason: 'Se dañó' }, flour()).data).toMatchObject({
      reason: 'Se dañó',
    })
    for (const typed of [{ reason: 'Conteo' }, { quantity: '1' }])
      expect(isTyped(draft('adjustment', typed))).toBe(true)
  })

  it('«1.250» by the kilo asks which one, and each answer is read in only one way', () => {
    const d = draft('initial', { quantity: '1.250' })
    const doubt = quantityDoubt(d, flour())
    expect(doubt?.map((x) => x.text)).toEqual(['1.250 kilos', '1,25 kilos'])
    const moved = doubt?.map((x) => movementData({ ...d, quantity: x.typed }, flour()).data)
    expect(moved).toMatchObject([{ quantity: 1_250_000_000 }, { quantity: 1_250_000 }])
    // In grams it is what the scale says, and with the comma there is no doubt.
    expect(quantityDoubt({ ...d, inPurchase: false }, flour())).toBeNull()
    expect(quantityDoubt({ ...d, quantity: '1,250' }, flour())).toBeNull()
  })

  describe('typed before the ingredient changed', () => {
    const sack = () => ({ ...flour(), purchaseUnit: 'Bulto', factor: 50_000_000 })

    it('how it is bought: the quantity and the cost leave the draft, and it says why', () => {
      const d = draft('initial', { quantity: '2', cost: '4.000' })
      expect(expire(d, flour())).toBe(d)
      expect(lostNotice(d, flour())).toBeNull()
      const left = expire(d, sack())
      expect(left).toMatchObject({ id: d.id, quantity: '', cost: '' })
      expect(expire(left, sack())).toBe(left)
      expect(lostNotice(left, sack())).toBe(
        'Cambió cómo se compra: antes por kilo de 1.000 gramos, ahora por Bulto de 50.000 gramos. Habías escrito 2 y $4.000: escribe de nuevo la cantidad y el costo. Si no sabes el costo, déjalo vacío.',
      )
      expect(movementData(left, sack()).issue).toBe('Escribe de nuevo la cantidad')
      expect(isTyped(left)).toBe(true)
      // Back to how it was, it does not come back by itself either.
      expect(expire(left, flour())).toBe(left)
      expect(lostNotice(left, flour())).toContain('Cambió cómo se compra mientras escribías.')
      // Only its name: «Bulto» of a kilo is not what was on the screen either.
      expect(expire(d, { ...flour(), purchaseUnit: 'Bulto' }).quantity).toBe('')
    })

    it('with the quantity typed again, the initial cost can stay empty: it is optional', () => {
      const left = expire(draft('initial', { quantity: '2', cost: '4.000' }), sack())
      const again = {
        ...left,
        quantity: '1',
        quantityAs: presentationOf(sack()),
        lostQuantity: null,
      }
      expect(movementData(again, sack())).toMatchObject({
        issue: null,
        data: { quantity: 50_000_000, cost: null },
      })
      expect(lostNotice(again, sack())).toContain('escribe de nuevo el costo. Si no sabes')
    })

    it('a correction of the cost does need it', () => {
      const left = expire(draft('cost_adjustment', { cost: '4.000', reason: 'Mal' }), sack())
      expect(movementData(left, sack()).issue).toBe('Escribe de nuevo el costo')
      expect(lostNotice(left, sack())).not.toContain('déjalo vacío')
    })

    it('2 kilos are not 2 grams either, by changing how it is typed', () => {
      const left = expire(draft('adjustment', { quantity: '2', reason: 'Conteo' }), sack())
      const inGrams = expire({ ...left, inPurchase: false }, sack())
      expect(movementData(inGrams, sack()).issue).toBe('Escribe de nuevo la cantidad')
    })

    it('a quantity in grams is still what it was, however it is bought', () => {
      const d = draft('adjustment', { quantity: '500', inPurchase: false, reason: 'Conteo' })
      expect(expire(d, sack())).toBe(d)
      expect(movementData(d, sack()).data).toMatchObject({ quantity: -500_000 })
    })

    it('how it is measured: grams are not sent as millilitres', () => {
      const oil = { ...flour(), unit: 'ml' as const }
      const left = expire(draft('initial', { quantity: '5', inPurchase: false }), oil)
      expect(left.quantity).toBe('')
      expect(lostNotice(left, oil)).toContain('Cambió cómo se mide: antes en gramos, ahora en')
    })
  })
})

describe('recipes', () => {
  const known = knownOf(model())
  const line = (over: object = {}) => ({
    id: ID.flour,
    type: 'ingredient' as const,
    unit: 'g' as const,
    quantity: '100',
    takes: false,
    waste: '',
    ...over,
  })

  it('one opened and saved is the same', () => {
    const pizza = named(model().dishes, ID.pizza)
    if (!pizza.recipe) throw new Error('no recipe')
    const { data } = recipeData(recipeDraft(pizza.recipe, known), known)
    expect(data).toMatchObject({ id: ID.pizzaRecipe, target_id: ID.pizza, yield: 1000 })
    expect(data?.items).toEqual(pizza.recipe.items.map((x) => ({ ...x, unit: 'g' })))
  })

  it('the waste goes in basis points, with two decimals at most', () => {
    const waste = (text: string) =>
      recipeData({ ...newRecipe('product', ID.pizza), items: [line({ waste: text })] }, known)
    expect(waste('12,5').data?.items[0]?.waste).toBe(1250)
    expect(waste('99').data?.items[0]?.waste).toBe(9900)
    for (const wrong of ['99,5', '100', '-1', '1,555', 'algo'])
      expect(waste(wrong).issue).toBe('La merma de Harina va de 0 a 99: escribe 10 o 12,5')
  })

  it('a line typed for another unit is typed again', () => {
    const units = { ...known, unitOf: () => 'unit' as const }
    const d = { ...newRecipe('product', ID.pizza), items: [line()] }
    expect(recipeData(d, units).issue).toBe(
      'Harina ahora se mide en unidades: escribe de nuevo la cantidad',
    )
    expect(draftCost(d, model().costs, units)).toMatchObject({ cost: null, waiting: [ID.flour] })
    const again = { ...d, items: [line({ unit: 'unit', quantity: '2' })] }
    expect(recipeData(again, units).data?.items[0]).toMatchObject({ unit: 'unit', quantity: 2000 })
  })

  it('joined with what someone else saved, a quantity keeps the unit it was typed for', () => {
    const of = (...items: object[]) => ({
      ...newRecipe('product', ID.pizza),
      items: items as never,
    })
    const base = of(line(), line({ id: ID.salt }))
    // They took the flour out, measured it in units and put it back; and the salt too.
    const theirs = of(
      line({ unit: 'unit', quantity: '3', waste: '5' }),
      line({ id: ID.salt, unit: 'unit', quantity: '1' }),
    )
    const mine = of(line({ quantity: '250' }), line({ id: ID.salt }))
    expect(rebaseRecipe(base, mine, theirs).items).toEqual([
      line({ quantity: '250', waste: '5' }),
      line({ id: ID.salt, unit: 'unit', quantity: '1' }),
    ])
    // Typed again here for the new unit, with the same number as before.
    const again = of(line({ unit: 'unit' }), line({ id: ID.salt }))
    expect(rebaseRecipe(base, again, theirs).items[0]).toMatchObject({
      unit: 'unit',
      quantity: '100',
    })
  })

  it('an option can take away', () => {
    const d = { ...newRecipe('modifier', newId()), items: [line({ takes: true })] }
    expect(recipeData(d, known).data?.items[0]?.quantity).toBe(-100_000)
    expect(draftCost(d, model().costs, known)?.cost?.pesos).toBe(-400)
  })

  it('says what is missing', () => {
    const issue = (over: object) =>
      recipeData({ ...newRecipe('product', ID.pizza), items: [line()], ...over }, known).issue
    expect(issue({ items: [] })).toBe('Agrega al menos un insumo')
    expect(issue({ yield: '' })).toBe('Escribe cuántas porciones salen: 1 o 4')
    expect(issue({ items: [line({ quantity: '' })] })).toBe('Falta la cantidad de Harina')
    expect(issue({ items: [line({ quantity: 'x' })] })).toBe(
      'La cantidad de Harina va con números: 1.200 o 1,5',
    )
    expect(recipeData(newRecipe('sub_recipe', null), known).issue).toBe(
      'Escribe el nombre de la sub-receta',
    )
  })

  it('with something missing there is no total, only the lines that are ready', () => {
    const typed = (items: object[]) =>
      draftCost(
        { ...newRecipe('product', ID.pizza), yield: '2', items: items as never },
        model().costs,
        known,
      )
    // The sauce has no quantity yet: a total would be only the flour's (300 g for two: 600).
    const waiting = typed([
      line({ id: ID.sauce, type: 'sub_recipe', quantity: '' }),
      line({ quantity: '300' }),
    ])
    expect(waiting).toEqual({
      cost: null,
      waiting: [ID.sauce],
      wrongWaste: [],
      lines: [null, 600],
    })
    // Salt has no known cost: the dish has none, but flour shows its own.
    const unknown = typed([line({ id: ID.salt }), line({ quantity: '300' })])
    expect(unknown?.cost).toMatchObject({ pesos: null, missing: [ID.salt] })
    expect([unknown?.waiting, unknown?.lines]).toEqual([[], [null, 600]])
    expect(
      draftCost({ ...newRecipe('product', ID.pizza), yield: '0' }, model().costs, known),
    ).toBeNull()
    // Its waste is what is wrong, not its quantity.
    expect(
      typed([line({ waste: '120' }), line({ id: ID.salt, quantity: 'x', waste: '120' })]),
    ).toEqual({
      cost: null,
      waiting: [ID.salt],
      wrongWaste: [ID.flour],
      lines: [null, null],
    })
  })

  it('a sub-recipe shows what everything it yields costs', () => {
    const sauce = named(model().subRecipes, ID.sauce)
    expect(sauce.cost.pesos).toBe(10_000)
    expect(draftCost(recipeDraft(sauce.recipe, known), model().costs, known)?.cost?.pesos).toBe(
      10_000,
    )
  })

  it('a size starts from its product’s recipe without its id', () => {
    const recipe = named(model().dishes, ID.pizza).recipe
    if (!recipe) throw new Error('no recipe')
    const copy = { ...newRecipe('variant', ID.glass), ...copiedFrom(recipe, known) }
    expect(copy.id).not.toBe(recipe.id)
    expect(recipeData(copy, known).data?.items).toEqual(
      recipe.items.map((x) => ({ ...x, unit: 'g' })),
    )
  })
})

describe('reading quantities and values', () => {
  const flour = { unit: 'g' as const, factor: 1_000_000, purchaseUnit: 'Kilo' }

  it.each([
    [12_500_000, '12.500 g (12,5 kilos)'],
    [1_000_000, '1.000 g (1 kilo)'],
    [-2_500_000, '−2.500 g (−2,5 kilos)'],
    // A tie at the third decimal goes away from zero, once: 1,005 → 1,01.
    [1_005_000, '1.005 g (1,01 kilos)'],
    [-1_005_000, '−1.005 g (−1,01 kilos)'],
    [1_004_999, '1.004,999 g (1 kilo)'],
    [2_000, '2 g'],
    [0, '0 g'],
  ])('%s thousandths: %s', (quantity, text) => {
    expect(bothUnits(quantity, flour)).toBe(text)
  })

  it.each([
    [250_000_000, '250 kilos (250.000 gramos)'],
    [-1_250_000, '−1,25 kilos (−1.250 gramos)'],
    [1_000, '0,001 kilos (1 gramo)'],
    // Not an exact amount of kilos: only the grams.
    [1_500, '1,5 gramos'],
    [0, '0 gramos'],
  ])('before saving, %s thousandths: %s', (quantity, text) => {
    expect(previewText(quantity, flour)).toBe(text)
    expect(previewText(4_000, { unit: 'unit', factor: 12_000, purchaseUnit: 'Docena' })).toBe(
      '4 unidades',
    )
  })

  it('names the purchase unit as it was typed if it is not a usual one', () => {
    expect(purchaseText(3_000, 'Bulto de 50 kilos')).toBe('3 de «Bulto de 50 kilos»')
    expect(purchaseText(2_000, 'Botella 750 ml')).toBe('2 botellas de 750 ml')
    expect(bothUnits(5_000, { unit: 'unit', factor: 1_000, purchaseUnit: 'Unidad' })).toBe(
      '5 unidades',
    )
  })

  it('an average is read per purchase unit, rounded once', () => {
    expect(averageText({ n: 2n, d: 5n }, flour)).toBe('$4.000 por kilo')
    // A third of a peso per thousandth of a gram: 333.333,33… a kilo.
    expect(averageText({ n: 100n, d: 3n }, flour)).toBe('$333.333 por kilo')
    expect(averageText(null, flour)).toBe('Sin costo')
  })

  it('what a warehouse holds is added in hundredths and rounded once', () => {
    const holding = (...values: number[]) => ({
      ingredients: values.map((value) => ({ stocks: [{ warehouseId: 'w', value }] })) as never,
    })
    // 0,30 + 0,20 is exactly half a peso; rounding each one first it would be nothing.
    expect(warehouseValue(holding(30, 20), 'w')).toBe(1)
    expect(warehouseValue(holding(-30, -20), 'w')).toBe(-1)
    expect(warehouseValue(holding(149), 'w')).toBe(1)
    expect(warehouseValue(holding(100), 'other')).toBe(0)
    expect(warehouseValue({ ingredients: [] }, 'w')).toBe(0)
  })
})
