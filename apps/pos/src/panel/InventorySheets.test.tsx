import { beforeEach, describe, expect, it, vi } from 'vitest'
import { hooks, mount, textOf, walk } from '../floor/hook-runtime'
import { COUNT_MOVED, type InventoryAnswer, type StockMovement } from './api'
import { type InventoryModel, inventoryOf, newMovement } from './inventory'
import { INVENTORY_IDS as ID, inventoryAnswerOf } from './testing-inventory'

// The sheets of «Inventario» (review of 2.1 and 2.2): what is typed is not lost nor saved over
// someone else's, and nothing shows a cost with something missing.

const notify = Object.assign(vi.fn(), { error: vi.fn() })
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
  refresh: vi.fn(),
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

function openIngredient(id: string, over: object = {}, stockMovements: unknown = vi.fn()) {
  let model = inventoryOf(inventoryAnswerOf())
  const actions = actionsOf(over)
  const onClose = vi.fn()
  const api = { stockMovements }
  const m = mount(() =>
    IngredientSheet({
      ingredient: model.ingredients.find((i) => i.id === id) ?? null,
      model,
      actions: actions as never,
      api: api as never,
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

  it('a new one has nothing to undo', async () => {
    const s = openIngredient('new')
    await s.m.act(() =>
      (find(s.m.tree, (p) => 'fixedUnit' in p).patch as (p: object) => void)({ name: 'Queso' }),
    )
    await s.m.act(() => footerOf(s.m.tree).onSave())
    expect(s.actions.edit.mock.calls[0]).toEqual([
      'inventory.ingredient',
      expect.objectContaining({ name: 'Queso' }),
      'Guardaste Queso',
      undefined,
    ])
  })

  it('without internet the sheet keeps what was typed and cannot save', async () => {
    const s = openIngredient(ID.flour, { lock: 'Sin internet' })
    await s.tab('data')
    expect(footerOf(s.m.tree).locked).toBe(true)
    // Its fields stay alive: nothing typed is lost.
    expect((s.m.tree as { props: Props }).props.lockFields).toBe(false)
  })
})

describe('a movement half typed when the way it is bought changes', () => {
  const sack = { purchase_unit: 'Bulto', purchase_factor: 50_000_000 }
  async function typing(id: string, type: string, typed: object) {
    const s = openIngredient(id)
    await s.m.act(() =>
      (find(s.m.tree, (p) => 'onMove' in p).onMove as (...a: string[]) => void)(type, ID.warehouse),
    )
    const form = () => find(s.m.tree, (p) => 'onBack' in p)
    const type_ = (p: object) => s.m.act(() => (form().patch as (p: object) => void)(p))
    await type_(typed)
    s.reads(inventoryOf(changed(id, sack)))
    await s.m.act(() => {})
    return { ...s, form, type: type_ }
  }

  it('the old quantity does not come back by choosing grams', async () => {
    const s = await typing(ID.flour, 'adjustment', { quantity: '2', reason: 'Conteo' })
    await s.type({ inPurchase: false })
    expect(s.form().draft).toMatchObject({ quantity: '', lostQuantity: { text: '2' } })
    expect(footerOf(s.m.tree).issues).toEqual(['Escribe de nuevo la cantidad'])
    // Nor when it goes back to be bought by the kilo.
    s.reads(inventoryOf(inventoryAnswerOf()))
    await s.m.act(() => {})
    await s.type({ inPurchase: true })
    await s.m.act(() => footerOf(s.m.tree).onSave())
    expect(s.actions.move).not.toHaveBeenCalled()
  })

  it('an initial stock is saved without its old cost, by leaving it empty', async () => {
    const s = await typing(ID.salt, 'initial', { quantity: '2', cost: '4000' })
    const inner = mount(() => MovementForm(s.form() as never))
    const [quantity] = [...walk(inner.tree)].filter(
      (e) => 'value' in e.props && 'onChange' in e.props,
    )
    if (!quantity) throw new Error('no quantity')
    await s.m.act(() => (quantity.props.onChange as (t: string) => void)('1'))
    expect(footerOf(s.m.tree).issues).toEqual([])
    await s.m.act(() => footerOf(s.m.tree).onSave())
    expect(s.actions.move.mock.calls[0]?.[0]).toMatchObject({ quantity: 50_000_000, cost: null })
  })
})

describe('a stock that moved while a movement was being typed', () => {
  const moved = (over: object = {}) => {
    const answer = inventoryAnswerOf()
    return {
      ...answer,
      balances: answer.balances.map((b) =>
        b.ingredient_id === ID.flour
          ? { ...b, quantity: 2_000_000, sequence: 9, by_hand: 9, ...over }
          : b,
      ),
    }
  }
  const row = (id: string | null): StockMovement => ({
    sequence: 9,
    id,
    warehouse_id: ID.warehouse,
    type: 'adjustment',
    quantity: -2_000_000,
    value: -800_000,
    quantity_after: 2_000_000,
    value_after: 800_000,
    average: { n: '4', d: '10' },
    reason: 'Conteo',
    user: 'Ana',
    at: '2026-12-22T15:00:00.000Z',
    order: null,
    correction: false,
    to_waste: false,
  })
  async function typing(stockMovements: unknown, over: object = {}) {
    const s = openIngredient(ID.flour, over, stockMovements)
    await s.m.act(() =>
      (find(s.m.tree, (p) => 'onMove' in p).onMove as (...a: string[]) => void)(
        'adjustment',
        ID.warehouse,
      ),
    )
    const form = () => find(s.m.tree, (p) => 'onBack' in p)
    await s.m.act(() => (form().patch as (p: object) => void)({ quantity: '2', reason: 'Conteo' }))
    return { ...s, form, id: (form().draft as { id: string }).id }
  }

  it('by itself, with its answer lost: it is recognized and closed, not blamed on anybody', async () => {
    let id = ''
    const lookUp = vi.fn(async () => ({ movements: [row('other'), row(id)], more: false }))
    const s = await typing(lookUp, { move: vi.fn(async () => 'Sin conexión a internet.') })
    id = s.id
    await s.m.act(() => footerOf(s.m.tree).onSave())
    expect(footerOf(s.m.tree).error).toBe('Sin conexión a internet.')
    // It had been saved; the connection comes back and the panel reads again.
    s.reads(inventoryOf(moved()))
    await s.m.act(() => {})
    expect(s.form().news).toBe('checking')
    await s.m.flush()
    expect(lookUp).toHaveBeenCalledExactlyOnceWith(ID.flour, undefined, id)
    expect(s.form()).toEqual({})
    expect(textOf(s.m.tree)).toContain(
      'Lo que enviaste ya había quedado guardado: Ajuste, −2.000 g. No lo registres otra vez.',
    )
    expect(textOf(s.m.tree)).not.toContain('Otra persona')
  })

  it.each([
    ['someone else’s', async () => ({ movements: [row('other')], more: false }), 'other'],
    ['nobody knows whose', async () => Promise.reject(new Error('caído')), 'unknown'],
  ])('%s: what was typed stays, to look at it', async (_, answer, news) => {
    const s = await typing(vi.fn(answer))
    s.reads(inventoryOf(moved()))
    await s.m.act(() => {})
    await s.m.flush()
    expect(s.form()).toMatchObject({ news, draft: { quantity: '2' } })
  })

  it('by the sales: nobody else fixed anything, and there is nothing to look up', async () => {
    const lookUp = vi.fn()
    const move = vi.fn(async () => null)
    const s = await typing(lookUp, { move })
    s.reads(inventoryOf(moved({ sequence: 12, by_hand: 7 })))
    await s.m.act(() => {})
    expect(s.form()).toMatchObject({ news: null, draft: { quantity: '2' } })
    await s.m.act(() => footerOf(s.m.tree).onSave())
    // It goes with what is on screen, sales included.
    expect(move).toHaveBeenCalledWith(expect.anything(), 12, 'Ajuste: Harina')
    expect(lookUp).not.toHaveBeenCalled()
  })

  it('opening a form reads what there is again', async () => {
    const refresh = vi.fn()
    await typing(vi.fn(), { refresh })
    expect(refresh).toHaveBeenCalledOnce()
  })

  it('a count refused because of a sale keeps what was typed and goes with the new quantity', async () => {
    const move = vi.fn(async (_: { seen?: number }): Promise<string | null> => {
      if (move.mock.calls.length > 1) return null
      s.reads(inventoryOf(moved({ quantity: 3_750_000, sequence: 12, by_hand: 7 })))
      return COUNT_MOVED
    })
    const s = openIngredient(ID.flour, { move })
    await s.m.act(() =>
      (find(s.m.tree, (p) => 'onMove' in p).onMove as (...a: string[]) => void)(
        'count',
        ID.warehouse,
      ),
    )
    const form = () => find(s.m.tree, (p) => 'onBack' in p)
    await s.m.act(() => (form().patch as (p: object) => void)({ quantity: '3' }))
    await s.m.act(() => footerOf(s.m.tree).onSave())
    // Its notice says it with the figures: the footer does not say it again.
    expect(footerOf(s.m.tree).error).toBeNull()
    expect(form()).toMatchObject({
      news: null,
      draft: { quantity: '3', seenQuantity: 4_000_000 },
      ingredient: { quantity: 3_750_000 },
    })
    await s.m.act(() => footerOf(s.m.tree).onSave())
    expect(move.mock.calls.map(([m]) => m)).toMatchObject([
      { type: 'count', quantity: 3_000_000, seen: 4_000_000 },
      { type: 'count', quantity: 3_000_000, seen: 3_750_000 },
    ])
    expect(form()).toEqual({})
  })

  it('«Volver» keeps what was typed: it says so, goes on with it and asks before closing', async () => {
    const move = vi.fn(async () => null)
    const s = await typing(vi.fn(), { move })
    const back = () => s.m.act(() => (s.form().onBack as () => void)())
    const start = (type: string) =>
      s.m.act(() =>
        (find(s.m.tree, (p) => 'onMove' in p).onMove as (...a: string[]) => void)(
          type,
          ID.warehouse,
        ),
      )
    await back()
    expect(s.form()).toEqual({})
    expect(textOf(s.m.tree)).toContain('Dejaste sin guardar «Ajuste».')
    // Another form in between, with nothing typed, leaves nothing behind.
    await start('count')
    expect(s.form().draft).toMatchObject({ type: 'count', quantity: '' })
    await back()
    expect(textOf(s.m.tree)).not.toContain('«Contar lo que hay»')
    await s.m.act(() => click(s.m.tree, 'Seguir'))
    expect(s.form().draft).toMatchObject({ id: s.id, type: 'adjustment', quantity: '2' })
    await back()
    // Its own button goes on with it too.
    await start('adjustment')
    expect(s.form().draft).toMatchObject({ id: s.id, quantity: '2' })
    await back()
    await s.m.act(() => (find(s.m.tree, (p) => 'lockFooter' in p).onClose as () => void)())
    expect(footerOf(s.m.tree).confirmingClose).toBe(true)
    await s.m.act(() => click(s.m.tree, 'Seguir'))
    await s.m.act(() => footerOf(s.m.tree).onSave())
    expect(move).toHaveBeenCalledOnce()
    expect(textOf(s.m.tree)).not.toContain('Dejaste sin guardar')
  })

  it('by saving it, there is nothing to look up', async () => {
    const lookUp = vi.fn()
    const s = await typing(lookUp, {
      move: vi.fn(async () => {
        s.reads(inventoryOf(moved()))
        return null
      }),
    })
    await s.m.act(() => footerOf(s.m.tree).onSave())
    expect([s.form(), lookUp.mock.calls]).toEqual([{}, []])
  })
})

describe('a movement', () => {
  const model = inventoryOf(inventoryAnswerOf())
  const flour = model.ingredients.find((i) => i.id === ID.flour)
  if (!flour) throw new Error('no flour')
  const form = (
    over: object,
    type: 'initial' | 'count' | 'adjustment' | 'cost_adjustment' = 'adjustment',
    news: 'checking' | 'other' | 'unknown' | null = null,
  ) => {
    const patch = vi.fn()
    const m = mount(() =>
      MovementForm({
        ingredient: flour,
        model,
        draft: { ...newMovement(type, flour, ID.warehouse), ...over },
        news,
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
    const said = (news: 'checking' | 'other' | 'unknown' | null) =>
      textOf(form({}, 'adjustment', news).m.tree)
    expect(said(null)).not.toContain('mientras escribías')
    expect(said('checking')).toContain('Revisando quién lo registró…')
    expect(said('unknown')).toContain('Cambió cuánto hay mientras escribías')
    expect(said('other')).toContain(
      'Otra persona registró un movimiento mientras escribías: ahora hay 4.000 g (4 kilos).',
    )
    for (const news of ['checking', 'unknown'] as const)
      expect(said(news)).not.toContain('Otra persona')
  })

  it('a count says what it will add or take away, and does not ask why', () => {
    const { m } = form({ quantity: '3' }, 'count')
    const text = textOf(m.tree)
    const labels = [...walk(m.tree)].flatMap((e) => (e.props.label ? [e.props.label] : []))
    // Neither its reason nor its cost: a count only says what there is.
    expect(labels).toEqual(['En qué lo escribes', 'Cuánto contaste'])
    expect(text).toContain('Hay 4 kilos y contaste 3: se resta 1 kilo.')
    expect(text).toContain('Las ventas que la caja todavía no ha subido se restan cuando lleguen.')
    expect(text).not.toContain('Las ventas cambiaron')
  })

  it('what was sold since it opened is said before saving an adjustment', () => {
    expect(textOf(form({ quantity: '3', seenQuantity: 5_000_000 }).m.tree)).toContain(
      'Las ventas cambiaron lo que hay: antes 5.000 g (5 kilos), ahora 4.000 g (4 kilos).',
    )
    // Someone's movement has its own notice.
    expect(textOf(form({ seenQuantity: 5_000_000 }, 'adjustment', 'other').m.tree)).not.toContain(
      'Las ventas cambiaron',
    )
  })

  it('a count over what changed has one notice, with what it is going to do', () => {
    const notices = (over: object, news: 'other' | 'unknown' | null = null) => {
      const tree = form({ seenQuantity: 5_000_000, ...over }, 'count', news).m.tree
      const said = [...walk(tree)].filter(
        (e) => e.type === 'p' && String(e.props.className).includes('bg-progress-soft'),
      )
      expect(said).toHaveLength(1)
      expect(textOf(tree)).not.toContain('y contaste')
      return textOf(said[0])
    }
    const again = 'Si contaste antes de ese cambio, cuenta otra vez.'
    expect(notices({ quantity: '3' })).toBe(
      `Mientras contabas se vendió: ahora hay 4 kilos. Tu conteo es 3 kilos: se resta 1 kilo. ${again}`,
    )
    expect(notices({})).toBe(`Mientras contabas se vendió: ahora hay 4 kilos. ${again}`)
    expect(notices({ quantity: '4', seenQuantity: 3_000_000 })).toBe(
      `Mientras contabas volvió algo de un pedido: ahora hay 4 kilos. Tu conteo es 4 kilos: no cambia nada. ${again}`,
    )
    expect(notices({ quantity: '3' }, 'other')).toContain('otra persona registró un movimiento')
  })

  it('with orders that could not be taken, a count says it before saving; an adjustment does not', () => {
    const said = (type: 'initial' | 'count' | 'adjustment', stuck: number) =>
      textOf(
        mount(() =>
          MovementForm({
            ingredient: flour,
            model: { ...model, stuck },
            draft: newMovement(type, flour, ID.warehouse),
            patch: () => {},
            onBack: () => {},
          }),
        ).tree,
      )
    for (const type of ['initial', 'count'] as const) {
      expect(said(type, 0)).not.toContain('sin descontar')
      expect(said(type, 1)).toContain(
        'Hay 1 pedido sin descontar. Puedes guardar tu conteo, pero si se descuenta después, se restará de lo que contaste.',
      )
      expect(said(type, 3)).toContain('Hay 3 pedidos sin descontar.')
      expect(said(type, 3)).toContain('se restarán de lo que contaste')
    }
    expect(said('adjustment', 3)).not.toContain('sin descontar')
  })

  it('counting has one name, the first time and the others, and its field is ready to type', () => {
    for (const type of ['initial', 'count'] as const) {
      const { m } = form({}, type)
      expect(textOf([...walk(m.tree)].find((e) => e.type === 'h3'))).toBe('Contar lo que hay')
      expect(find(m.tree, (p) => 'focused' in p).focused).toBe(true)
    }
    const { m } = form({})
    expect(find(m.tree, (p) => 'focused' in p).focused).toBe(false)
    expect(textOf(m.tree)).toContain('Si contaste, usa «Contar lo que hay».')
  })

  it('a new price is not a correction of the cost', () => {
    const text = textOf(form({}, 'cost_adjustment').m.tree)
    expect(text).toContain('Si el proveedor subió el precio, déjalo como está')
    // There are no purchases yet (2.4): none is promised.
    expect(text).not.toContain('siguiente compra')
  })

  it('shows how it ends as it is bought, and no reason is chosen beforehand', () => {
    const { m } = form({ quantity: '2' })
    expect(textOf(m.tree)).toContain('Queda en 2 kilos (2.000 gramos)')
    const reasons = [...walk(m.tree)].filter((e) => 'selected' in e.props && !e.props.radio)
    expect(reasons.map((e) => [e.props.children, e.props.selected])).toEqual([
      ['Se dañó', false],
      ['Consumo interno', false],
      ['Error al registrar', false],
    ])
  })

  it('bought another way since, its fields are empty and it says why', () => {
    const before = { unit: 'g', factor: 500_000, purchaseUnit: 'Libra' }
    const { m, patch } = form(
      {
        lostQuantity: { text: '2', as: before },
        lostCost: { text: '4000', as: before },
      },
      'initial',
    )
    expect(textOf(m.tree)).toContain(
      'antes por libra de 500 gramos, ahora por kilo de 1.000 gramos. Habías escrito 2 y $4000',
    )
    expect(textOf(m.tree)).not.toContain('Son')
    const fields = [...walk(m.tree)].filter((e) => 'value' in e.props && 'onChange' in e.props)
    expect(fields.map((e) => e.props.value)).toEqual(['', ''])
    // Typed again, it is for how it is bought now.
    const [quantity] = fields
    if (!quantity) throw new Error('no quantity')
    ;(quantity.props.onChange as (t: string) => void)('2')
    expect(patch).toHaveBeenLastCalledWith({
      quantity: '2',
      quantityAs: { unit: 'g', factor: 1_000_000, purchaseUnit: 'Kilo' },
      lostQuantity: null,
    })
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

describe('a sub-recipe that is archived', () => {
  const open = (first: InventoryAnswer) => {
    let model = inventoryOf(first)
    const actions = actionsOf()
    const m = mount(() =>
      RecipeSheet({
        target: { kind: 'sub_recipe', id: ID.sauce },
        model,
        actions: actions as never,
        onClose: () => {},
      }),
    )
    const rename = (value: string) =>
      m.act(() =>
        (find(m.tree, (p) => p.placeholder === 'Salsa de tomate').onChange as (e: object) => void)({
          target: { value },
        }),
      )
    const editable = () =>
      ![...walk(m.tree)].some((e) => e.type === 'fieldset' && e.props.disabled === true)
    return {
      m,
      actions,
      rename,
      editable,
      reads: (a: InventoryAnswer) => {
        model = inventoryOf(a)
      },
    }
  }
  const archived = () => changed(ID.sauce, { active: 0 })

  it('is only read until it is used again; then what is typed is saved', async () => {
    const s = open(archived())
    expect([s.editable(), footerOf(s.m.tree).noChanges]).toEqual([false, true])
    await s.m.act(() => click(s.m.tree, 'Volver a usarla'))
    expect(s.editable()).toBe(true)
    await s.rename('Salsa nueva')
    await s.m.act(() => footerOf(s.m.tree).onSave())
    expect(s.actions.edit.mock.calls[0]?.[1]).toMatchObject({ name: 'Salsa nueva', active: true })
  })

  it('by someone else while it is edited: nothing is saved nor lost until it is used again', async () => {
    const s = open(inventoryAnswerOf())
    await s.rename('Salsa nueva')
    s.reads(archived())
    await s.m.act(() => {})
    expect(s.editable()).toBe(false)
    expect(textOf(s.m.tree)).toContain('Lo que escribiste sigue aquí, sin guardar')
    expect(footerOf(s.m.tree)).toMatchObject({
      noChanges: false,
      issues: ['Está archivada: toca «Volver a usarla» para guardar lo que escribiste'],
    })
    await s.m.act(() => footerOf(s.m.tree).onSave())
    expect(s.actions.edit).not.toHaveBeenCalled()
    await s.m.act(() => click(s.m.tree, 'Volver a usarla'))
    await s.m.act(() => footerOf(s.m.tree).onSave())
    expect(s.actions.edit.mock.calls[0]?.[1]).toMatchObject({ name: 'Salsa nueva', active: true })
  })
})

describe('a recipe open while someone else changes it', () => {
  it('a line typed in grams is typed again if it is now measured in units', async () => {
    const s = openRecipe(ID.salad)
    const add = find(s.m.tree, (p) => 'onAdd' in p).onAdd as (p: object, q: string) => void
    await s.m.act(() => add({ id: ID.salt, type: 'ingredient', unit: 'g' }, '250'))
    s.reads(changed(ID.salt, { unit: 'unit' }))
    await s.m.act(() => {})
    expect(footerOf(s.m.tree).issues).toEqual([
      'Sal ahora se mide en unidades: escribe de nuevo la cantidad',
    ])
    const line = mount(() => Line(s.lines()[0] as never))
    expect(textOf(line.tree)).toContain('Habías escrito 250 gramos')
    const field = find(line.tree, (p) => 'onEnter' in p)
    expect(field.value).toBe('')
    await s.m.act(() => (field.onChange as (t: string) => void)('2'))
    await s.m.act(() => footerOf(s.m.tree).onSave())
    const sent = s.actions.edit.mock.calls[0]?.[1] as { items: object[] }
    expect(sent.items).toMatchObject([{ id: ID.salt, unit: 'unit', quantity: 2_000 }])
  })

  it('300 grams typed here are not 300 units, if they took it out and put it back in units', async () => {
    const s = openRecipe(ID.pizza)
    await s.m.act(() => s.lines()[0]?.onChange({ quantity: '300' }))
    s.reads(changed(ID.flour, { unit: 'unit' }))
    await s.m.act(() => {})
    const [first] = s.lines()
    expect([first?.outdated, first?.line]).toMatchObject([true, { quantity: '300', unit: 'g' }])
    await s.m.act(() => footerOf(s.m.tree).onSave())
    expect(s.actions.edit).not.toHaveBeenCalled()
  })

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
    expect(notify.mock.lastCall?.[0]).toBe('Quitaste Harina (falta Guardar)')
    await s.m.act(() => notify.mock.lastCall?.[1]())
    expect(s.lines().map((l) => l.line)).toEqual(before)
  })

  it('its notice goes away with the sheet: there would be nothing to put it back in', async () => {
    const dismiss = vi.fn()
    notify.mockReturnValueOnce(dismiss)
    const s = openRecipe(ID.pizza)
    await s.m.act(() => s.lines()[0]?.onRemove())
    expect(dismiss).not.toHaveBeenCalled()
    s.m.unmount()
    expect(dismiss).toHaveBeenCalledOnce()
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
    ['harina 250 ml', [], ''],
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
    expect(onAdd).toHaveBeenLastCalledWith(expect.objectContaining(picks[2]), '30')
    expect(field.current.focus).toHaveBeenCalledTimes(6)
    // Enter here never saves the recipe.
    expect(key.stopPropagation).toHaveBeenCalledTimes(6)
  })

  it('read in two ways, Enter adds nothing until one is tapped', async () => {
    const onAdd = vi.fn()
    const pound = [{ ...picks[0], factor: 500_000, purchaseUnit: 'Libra' }]
    const m = mount(() => AddLine({ field: { current: null }, picks: pound, empty: false, onAdd }))
    const input = find(m.tree, (p) => p.type === 'search')
    await m.act(() =>
      (input.onChange as (e: object) => void)({ target: { value: 'harina 1.250' } }),
    )
    expect(textOf(m.tree)).toContain('¿1.250 gramos o 1,25 libras? Toca la que es.')
    const key = { key: 'Enter', preventDefault: vi.fn(), stopPropagation: vi.fn() }
    const typed = find(m.tree, (p) => p.type === 'search')
    await m.act(() => (typed.onKeyDown as (e: object) => void)(key))
    expect(onAdd).not.toHaveBeenCalled()
    await m.act(() => click(m.tree, 'Harina1,25 libras (625 gramos)'))
    expect(onAdd).toHaveBeenCalledExactlyOnceWith(expect.objectContaining(pound[0] ?? {}), '625')
  })

  it('what is already in the recipe is not said to be missing', async () => {
    const s = openRecipe(ID.pizza)
    const { unavailable } = find(s.m.tree, (p) => 'onAdd' in p) as {
      unavailable: { name: string; why: string }[]
    }
    expect(unavailable).toEqual([
      { name: 'Harina', why: 'Harina ya está en la receta: cambia su cantidad arriba.' },
      { name: 'Salsa', why: 'Salsa ya está en la receta: cambia su cantidad arriba.' },
    ])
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
    const pending = (waiting: string[], wrongWaste: string[] = []) =>
      text({ cost: null, waiting, wrongWaste, lines: [] })
    expect(pending([ID.flour])).toBe('Falta la cantidad de Harina.')
    expect(pending([ID.flour, ID.salt])).toBe('Falta la cantidad de Harina y Sal.')
    expect(pending([], [ID.flour])).toBe('Revisa la merma de Harina: va de 0 a 99.')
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
    // Of an option, which one of the three.
    const option = (taxUnknown: string) =>
      text(
        { cost, waiting: [], lines: [] },
        pizza && ({ ...pizza, target: 'modifier', taxRate: null, taxUnknown } as never),
      )
    expect(option('not_offered')).toContain('ningún plato de la carta la ofrece')
    expect(option('missing')).toContain('le falta su impuesto')
    expect(option('different')).toContain('no tienen todos el mismo impuesto')
  })
})
