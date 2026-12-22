import { beforeEach, describe, expect, it, vi } from 'vitest'
import { hooks, mount, textOf, walk } from '../floor/hook-runtime'
import type { InventoryAnswer } from './api'
import { type InventoryModel, inventoryOf, newMovement } from './inventory'
import { INVENTORY_IDS as ID, inventoryAnswerOf } from './testing-inventory'

// The sheets of «Inventario» (review of 2.1 and 2.2): what is typed is not lost nor saved over
// someone else's, and nothing shows a cost with something missing.

const notify = vi.fn()
vi.mock('react', async () => ({
  ...(await vi.importActual<object>('react')),
  ...hooks,
  useId: () => 'sheet',
}))
vi.mock('../ui/theme', () => ({
  useTheme: () => ({ theme: 'system', dark: false, select: () => {} }),
}))
vi.mock('../ui/toasts', () => ({ useNotify: () => notify }))

const { IngredientSheet, MovementForm } = await import('./InventoryIngredient')
const { AddLine, Cost, findChoices, Line, RecipeSheet } = await import('./InventoryRecipe')

beforeEach(() => notify.mockClear())

type Props = { [k: string]: unknown }
const find = (tree: unknown, test: (props: Props) => boolean) =>
  ([...walk(tree)].find((e) => test(e.props as Props))?.props ?? {}) as Props
const click = (tree: unknown, label: string) => {
  const button = [...walk(tree)].find(
    (e) => 'onClick' in e.props && textOf(e.props.children).trim() === label,
  )
  if (!button) throw new Error(`no button «${label}»`)
  return (button.props.onClick as () => unknown)()
}
const footerOf = (tree: unknown) =>
  (tree as { props: { footer?: { props: Props } } }).props.footer?.props as Props & {
    onSave: () => Promise<void>
    issues: string[]
    noChanges: boolean
    locked: boolean
  }
const actionsOf = (over: object = {}) => ({
  edit: vi.fn(async (..._: unknown[]) => null as string | null),
  move: vi.fn(async (..._: unknown[]) => null as string | null),
  lock: null as string | null,
  ...over,
})
const changed = (id: string, content: object): InventoryAnswer => {
  const answer = inventoryAnswerOf()
  return {
    ...answer,
    records: answer.records.map((r) =>
      r.id === id ? { ...r, content: { ...r.content, ...content } } : r,
    ),
  }
}

function openIngredient(id: string, over: object = {}) {
  let model = inventoryOf(inventoryAnswerOf())
  const actions = actionsOf(over)
  const onClose = vi.fn()
  const m = mount(() =>
    IngredientSheet({
      ingredient: model.ingredients.find((i) => i.id === id) ?? null,
      model,
      actions: actions as never,
      api: { stockMovements: vi.fn() },
      timeZone: 'America/Bogota',
      onCreated: () => {},
      onClose,
    }),
  )
  return {
    m,
    actions,
    onClose,
    reads: (next: InventoryModel) => {
      model = next
    },
    tab: (key: string) =>
      m.act(() => (find(m.tree, (p) => 'tabs' in p).onSelect as (k: string) => void)(key)),
  }
}

describe('an ingredient', () => {
  it('saving «Datos» with a movement half typed keeps it and goes back to it', async () => {
    const s = openIngredient(ID.flour)
    await s.m.act(() =>
      (find(s.m.tree, (p) => 'onMove' in p).onMove as (...a: string[]) => void)(
        'adjustment',
        ID.warehouse,
      ),
    )
    await s.m.act(() =>
      (find(s.m.tree, (p) => 'onBack' in p).patch as (p: object) => void)({ quantity: '2' }),
    )
    await s.tab('data')
    await s.m.act(() =>
      (find(s.m.tree, (p) => 'fixedUnit' in p).patch as (p: object) => void)({
        name: 'Harina fina',
      }),
    )
    s.reads(inventoryOf(changed(ID.flour, { name: 'Harina fina' })))
    await s.m.act(() => footerOf(s.m.tree).onSave())
    expect(s.actions.edit).toHaveBeenCalledOnce()
    expect(s.onClose).not.toHaveBeenCalled()
    expect(find(s.m.tree, (p) => 'onBack' in p).draft).toMatchObject({ quantity: '2' })
    // The data is saved: only the movement is left, and it is not somebody else's change.
    await s.tab('data')
    expect(footerOf(s.m.tree).noChanges).toBe(true)
  })

  it('without a movement half typed, saving «Datos» closes; archiving can be undone', async () => {
    const s = openIngredient(ID.flour)
    await s.tab('data')
    await s.m.act(() =>
      (find(s.m.tree, (p) => 'fixedUnit' in p).patch as (p: object) => void)({ active: false }),
    )
    await s.m.act(() => footerOf(s.m.tree).onSave())
    expect(s.onClose).toHaveBeenCalledOnce()
    const [operation, data, done, undo] = s.actions.edit.mock.calls[0] ?? []
    expect([operation, done]).toEqual(['inventory.ingredient', 'Archivaste Harina'])
    expect(data).toMatchObject({ active: false })
    expect(undo).toEqual([{ operation, data: { ...(data as object), active: true } }])
  })

  it('without internet the sheet keeps what was typed and cannot save', async () => {
    const s = openIngredient(ID.flour, { lock: 'Sin internet' })
    await s.tab('data')
    expect(footerOf(s.m.tree).locked).toBe(true)
    // Its fields stay alive: nothing typed is lost.
    expect((s.m.tree as { props: Props }).props.lockFields).toBe(false)
  })
})

describe('a movement', () => {
  const model = inventoryOf(inventoryAnswerOf())
  const flour = model.ingredients.find((i) => i.id === ID.flour)
  if (!flour) throw new Error('no flour')
  const form = (
    over: object,
    type: 'initial' | 'adjustment' | 'cost_adjustment' = 'adjustment',
  ) => {
    const patch = vi.fn()
    const m = mount(() =>
      MovementForm({
        ingredient: flour,
        model,
        draft: { ...newMovement(type, flour, ID.warehouse), ...over },
        patch,
        onBack: () => {},
      }),
    )
    return { m, patch }
  }

  it('asks which «1.250» it is, with a button for each', () => {
    const { m, patch } = form({ quantity: '1.250' })
    expect(textOf(m.tree)).toContain('¿1.250 kilos o 1,25 kilos?')
    click(m.tree, '1,25 kilos')
    expect(patch).toHaveBeenLastCalledWith({ quantity: '1,25' })
    click(m.tree, '1.250 kilos')
    expect(patch).toHaveBeenLastCalledWith({ quantity: '1250' })
    expect(textOf(m.tree)).not.toContain('Queda en')
  })

  it('says it if someone else moved it meanwhile', () => {
    expect(textOf(form({}).m.tree)).not.toContain('Otra persona')
    expect(textOf(form({ seen: 3 }).m.tree)).toContain('ahora hay 4.000 g (4 kilos)')
  })

  it('a new price is not a correction of the cost', () => {
    const text = textOf(form({}, 'cost_adjustment').m.tree)
    expect(text).toContain('el precio nuevo entra con la siguiente compra')
    expect(text).not.toContain('Cambió el precio')
  })

  it('warns that it is recorded', () => {
    expect(textOf(form({}).m.tree)).toContain(
      'Esto queda registrado. Para corregirlo, haz otro ajuste.',
    )
  })
})

function openRecipe(id: string) {
  let model = inventoryOf(inventoryAnswerOf())
  const actions = actionsOf()
  const onClose = vi.fn()
  const m = mount(() =>
    RecipeSheet({ target: { kind: 'dish', id }, model, actions: actions as never, onClose }),
  )
  const lines = () =>
    [...walk(m.tree)].flatMap((e) =>
      e.type === Line ? [e.props as unknown as Parameters<typeof Line>[0]] : [],
    )
  return {
    m,
    actions,
    onClose,
    lines,
    reads: (answer: InventoryAnswer) => {
      model = inventoryOf(answer)
    },
  }
}

describe('a recipe open while someone else changes it', () => {
  it('taken away by them, saving does not put it back until it is asked for', async () => {
    const s = openRecipe(ID.pizza)
    await s.m.act(() => s.lines()[0]?.onChange({ quantity: '300' }))
    s.reads(changed(ID.pizzaRecipe, { active: 0 }))
    await s.m.act(() => {})
    expect(textOf(s.m.tree)).toContain('Otra persona quitó esta receta')
    expect(footerOf(s.m.tree).issues).toHaveLength(1)
    await s.m.act(() => click(s.m.tree, 'Volver a poner la receta'))
    expect(footerOf(s.m.tree)).toMatchObject({ issues: [], noChanges: false })
    await s.m.act(() => footerOf(s.m.tree).onSave())
    expect(s.actions.edit.mock.calls[0]?.[1]).toMatchObject({ id: ID.pizzaRecipe, active: true })
  })

  it('a line they took out and was changed here stays, marked', async () => {
    const s = openRecipe(ID.pizza)
    const [first, second] = s.lines()
    if (!first || !second) throw new Error('two lines expected')
    await s.m.act(() => first.onChange({ quantity: '300' }))
    s.reads(changed(ID.pizzaRecipe, { items: '[]' }))
    await s.m.act(() => {})
    expect(s.lines().map((l) => [l.line.id, l.outside])).toEqual([[first.line.id, true]])
    expect(textOf(mount(() => Line(s.lines()[0] as never)).tree)).toContain('Otra persona lo quitó')
  })
})

describe('what a recipe takes', () => {
  it('a removed line can be put back where it was', async () => {
    const s = openRecipe(ID.pizza)
    const before = s.lines().map((l) => l.line)
    await s.m.act(() => s.lines()[0]?.onRemove())
    expect(s.lines()).toHaveLength(before.length - 1)
    await s.m.act(() => notify.mock.lastCall?.[1]())
    expect(s.lines().map((l) => l.line)).toEqual(before)
  })

  it('taking the recipe away can be undone', async () => {
    const s = openRecipe(ID.pizza)
    await s.m.act(() => click(s.m.tree, 'Quitar esta receta'))
    await s.m.act(() => footerOf(s.m.tree).onSave())
    const [operation, data, , undo] = s.actions.edit.mock.calls[0] ?? []
    expect(data).toMatchObject({ active: false })
    expect(undo).toEqual([{ operation, data: { ...(data as object), active: true } }])
  })

  const picks = [
    { id: 'flour', type: 'ingredient', name: 'Harina', unit: 'g', active: true },
    { id: 'fine', type: 'ingredient', name: 'Harina 000', unit: 'g', active: true },
    { id: 'oil', type: 'ingredient', name: 'Aceite', unit: 'ml', active: true },
  ] as const

  it.each([
    ['harina 250', ['flour', 'fine'], '250'],
    ['harina 1.200', ['flour', 'fine'], '1200'],
    ['harina 2,5 g', ['flour', 'fine'], '2,5'],
    ['aceite 30ml', ['oil'], '30'],
    // Millilitres of something measured in grams: nothing, never a guess.
    ['harina 250 ml', [], '250'],
    // A name that ends in a number is the name.
    ['harina 000', ['fine'], ''],
    ['harina 000 250', ['fine'], '250'],
    ['harina', ['flour', 'fine'], ''],
    ['harina 0', ['fine'], ''],
    ['250', [], ''],
    ['', [], ''],
  ])('«%s»', (text, ids, quantity) => {
    const r = findChoices(picks, text)
    expect([r.found.map((p) => p.id), r.quantity]).toEqual([ids, quantity])
  })

  it('six ingredients with their quantities: one tap, six Enters and «Guardar»', async () => {
    const field = { current: { focus: vi.fn() } }
    const onAdd = vi.fn()
    const m = mount(() => AddLine({ field: field as never, picks, empty: false, onAdd }))
    const input = () => find(m.tree, (p) => p.type === 'search')
    const key = { key: 'Enter', preventDefault: vi.fn(), stopPropagation: vi.fn() }
    for (let i = 0; i < 6; i++) {
      await m.act(() =>
        (input().onChange as (e: object) => void)({ target: { value: 'aceite 30' } }),
      )
      await m.act(() => (input().onKeyDown as (e: object) => void)(key))
    }
    expect(onAdd).toHaveBeenCalledTimes(6)
    expect(onAdd).toHaveBeenLastCalledWith(picks[2], '30')
    expect(field.current.focus).toHaveBeenCalledTimes(6)
    // Enter here never saves the recipe.
    expect(key.stopPropagation).toHaveBeenCalledTimes(6)
  })

  it('picked without its quantity, that is where the focus goes, and Enter returns to the search', async () => {
    const s = openRecipe(ID.salad)
    const add = find(s.m.tree, (p) => 'onAdd' in p).onAdd as (p: object, q: string) => void
    await s.m.act(() => add({ id: ID.flour, type: 'ingredient' }, ''))
    expect(s.lines()[0]?.fresh).toBe(true)
    await s.m.act(() => add({ id: ID.salt, type: 'ingredient' }, '5'))
    expect(s.lines().map((l) => [l.line.quantity, l.fresh])).toEqual([
      ['', false],
      ['5', false],
    ])
    const line = mount(() => Line(s.lines()[0] as never))
    const quantity = find(line.tree, (p) => 'onEnter' in p)
    expect(quantity.onEnter).toBe(s.lines()[0]?.onNext)
  })

  it('the waste is behind «+ merma» until there is one', async () => {
    const props = { ...openRecipe(ID.pizza).lines()[0], onChange: vi.fn() } as never
    const line = mount(() => Line(props))
    expect(textOf(line.tree)).not.toContain('Lo que se pierde')
    await line.act(() => click(line.tree, '+ merma'))
    expect(textOf(line.tree)).toContain('Lo que se pierde al pelar, cortar o quemar.')
  })
})

describe('what it costs', () => {
  const model = inventoryOf(inventoryAnswerOf())
  const pizza = model.dishes.find((d) => d.id === ID.pizza) ?? null
  const names = (id: string) => ({ [ID.flour]: 'Harina', [ID.salt]: 'Sal' })[id] ?? '?'
  const text = (costed: object | null, dish = pizza) =>
    textOf(
      mount(() => Cost({ model, dish, costed: costed as never, sub: false, nameOf: names })).tree,
    )
  const cost = {
    pesos: 2_000,
    exact: { n: 200_000n, d: 1n },
    lines: [],
    missing: [],
    tooLarge: false,
  }

  it('says what is missing instead of a total', () => {
    expect(text({ cost: null, waiting: [ID.flour], lines: [] })).toBe(
      'Falta la cantidad de Harina.',
    )
    expect(text({ cost: null, waiting: [ID.flour, ID.salt], lines: [] })).toBe(
      'Falta la cantidad de Harina y Sal.',
    )
    expect(
      text({ cost: { ...cost, pesos: null, exact: null, missing: [ID.salt] }, waiting: [] }),
    ).toBe('Falta el costo de Sal. Se escribe en Insumos.')
    expect(text({ cost: { ...cost, pesos: null, exact: null, tooLarge: true }, waiting: [] })).toBe(
      'Demasiado grande: revisa las cantidades.',
    )
  })

  it('what it leaves is explained, and without its tax it is not said', () => {
    const shown = text({ cost, waiting: [], lines: [] })
    expect(shown).toContain('Te deja$18.000')
    expect(shown).toContain('sin descontar arriendo ni sueldos. No incluye las opciones.')
    const unknown = text({ cost, waiting: [], lines: [] }, pizza && { ...pizza, taxRate: null })
    expect(unknown).not.toContain('Te deja$')
    expect(unknown).toContain('el producto no tiene su impuesto')
  })
})
