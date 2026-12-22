import { afterEach, describe, expect, it, vi } from 'vitest'
import { byText, hooks, mount, textOf, walk } from '../floor/hook-runtime'
import type { InventoryAnswer, StockBalance, StockMovement } from './api'
import { inventoryOf, movementName, movementNote, orderText } from './inventory'
import { INVENTORY_IDS as ID, inventoryAnswerOf } from './testing-inventory'

// What the sales take from the stock (task 2.3), as the panel tells it: the history of an
// ingredient, what is below zero or under its minimum, and the sales not taken yet.

vi.mock('react', async () => ({
  ...(await vi.importActual<object>('react')),
  ...hooks,
  useId: () => 'sales',
}))
vi.mock('../ui/theme', () => ({
  useTheme: () => ({ theme: 'system', dark: false, select: () => {} }),
}))
vi.mock('../ui/toasts', () => ({ useNotify: () => vi.fn() }))

const { History, Stock } = await import('./InventoryIngredient')
const { Activation, Ingredients, PanelInventory, PendingNotice, SETTLING_MS, SETTLING_READS } =
  await import('./PanelInventory')

afterEach(() => vi.useRealTimers())

/** The inventory of the tests with other stocks. */
const withStock = (
  over: Record<string, Partial<StockBalance>>,
  more: Partial<InventoryAnswer> = {},
) => {
  const answer = inventoryAnswerOf()
  return {
    ...answer,
    balances: answer.balances.map((b) => ({ ...b, ...over[b.ingredient_id] })),
    ...more,
  }
}
const named = (answer: InventoryAnswer, id: string) => {
  const i = inventoryOf(answer).ingredients.find((x) => x.id === id)
  if (!i) throw new Error('no such ingredient')
  return i
}
const actions = { edit: vi.fn(), move: vi.fn(), lock: null }

const order = { dish: 'Pizza Margarita', units: 2, table: '5', channel: 'dine_in', number: 12 }
const movement = (over: Partial<StockMovement>): StockMovement => ({
  sequence: 20,
  id: null,
  warehouse_id: ID.warehouse,
  type: 'consumption',
  quantity: -500_000,
  value: -200_000,
  quantity_after: 3_500_000,
  value_after: 1_400_000,
  average: { n: '4', d: '10' },
  reason: null,
  user: 'Ana',
  at: '2026-12-22T18:40:00.000Z',
  order,
  correction: false,
  ...over,
})

describe('the history of an ingredient', () => {
  const read = async (movements: StockMovement[]) => {
    const model = inventoryOf(inventoryAnswerOf())
    const m = mount(() =>
      History({
        api: { stockMovements: vi.fn(async () => ({ movements, more: false })) },
        ingredient: named(inventoryAnswerOf(), ID.flour),
        model,
        timeZone: 'America/Bogota',
      }),
    )
    await m.flush()
    return textOf(m.tree)
  }

  it('says the dish, where it went and when', async () => {
    const text = await read([movement({})])
    expect(text).toContain('Consumo')
    expect(text).toContain('−500 g')
    expect(text).toContain('2 Pizza Margarita · Mesa 5')
    expect(text).toMatch(/22 de dic de 2026, 1:40/)
    expect(text).toContain('quedaron 3.500 g')
  })

  it('what came back and what was wasted, with why', async () => {
    const back = await read([
      movement({
        type: 'return',
        quantity: 250_000,
        reason: 'Se equivocó',
        order: { ...order, units: 1 },
      }),
    ])
    expect(back).toContain('Devolución')
    expect(back).toContain('+250 g')
    expect(back).toContain('Motivo: Se equivocó')
    expect(back).toContain('No se alcanzó a preparar: volvió a lo que hay.')
    const waste = await read([movement({ type: 'waste' })])
    expect(waste).toContain('Merma')
    expect(waste).toContain('Ya se había descontado al enviarlo: lo que hay no cambia.')
  })

  it('without a table it is known by its channel and its number', () => {
    const text = (over: object) => orderText({ ...order, table: null, ...over })
    expect(text({ channel: 'takeout' })).toBe('2 Pizza Margarita · Para llevar #12')
    expect(text({ channel: 'delivery', number: null })).toBe('2 Pizza Margarita · Domicilio')
    // Its table left the floor plan.
    expect(text({})).toBe('2 Pizza Margarita · Pedido #12')
    expect(text({ number: null })).toBe('2 Pizza Margarita · Mesa que ya no está en el plano')
  })

  it('a movement by hand has no such notes, and a late correction says what it is', () => {
    expect(movementNote({ type: 'adjustment', correction: false, order: null })).toBeNull()
    expect(movementNote({ type: 'consumption', correction: false, order })).toBeNull()
    expect(movementNote({ type: 'consumption', correction: true, order })).toContain('llegó tarde')
    expect(['consumption', 'return', 'waste', 'x'].map(movementName)).toEqual([
      'Consumo',
      'Devolución',
      'Merma',
      'Movimiento',
    ])
  })
})

describe('what needs a look', () => {
  const list = (answer: InventoryAnswer) => {
    const model = inventoryOf(answer)
    const m = mount(() =>
      Ingredients({ model, actions, api: {} as never, timeZone: 'America/Bogota' }),
    )
    const rows = () =>
      [...walk(m.tree)]
        .filter((e) => 'onTap' in e.props)
        .map((e) => ({
          title: e.props.title as string,
          trailing: e.props.trailing as string,
          mark: textOf(e.props.mark).trim(),
        }))
    const notice = () => [...walk(m.tree)].find((e) => 'onSee' in e.props)?.props
    return { m, rows, notice }
  }

  it('below zero or under its minimum: a notice above the list that opens each one', async () => {
    const s = list(withStock({ [ID.tomato]: { quantity: -300_000 } }))
    expect(s.notice()).toMatchObject({ negative: 1, low: 1 })
    expect(s.rows()).toEqual([
      { title: 'Harina', trailing: '4.000 g', mark: 'Bajo el mínimo' },
      { title: 'Sal', trailing: 'Sin registrar', mark: '' },
      { title: 'Tomate', trailing: '−300 g', mark: 'En negativo' },
    ])
    const see = s.notice()?.onSee as (filter: string) => void
    await s.m.act(() => see('negative'))
    expect(s.rows().map((r) => r.title)).toEqual(['Tomate'])
    expect(s.notice()).toBeUndefined()
  })

  it('below zero beats under the minimum, also in one warehouse of several', () => {
    expect(named(withStock({ [ID.flour]: { quantity: -1 } }), ID.flour)).toMatchObject({
      negative: true,
      low: true,
    })
    const answer = inventoryAnswerOf()
    const [flour] = answer.balances
    const bar = { ...(flour as StockBalance), warehouse_id: 'bar', quantity: -5, by_hand: null }
    const both = named({ ...answer, balances: [...answer.balances, bar] }, ID.flour)
    expect(both).toMatchObject({ negative: true, quantity: 3_999_995 })
  })

  it('sold before anyone said what there was: it asks for it, without calling it negative', () => {
    const answer = withStock({
      [ID.flour]: { quantity: -250_000, value: 0, average: null, by_hand: null },
    })
    const flour = named(answer, ID.flour)
    expect(flour).toMatchObject({ counted: false, moved: true, negative: false })
    expect(list(answer).rows()[0]).toMatchObject({ title: 'Harina', trailing: 'Sin registrar' })
    const onMove = vi.fn()
    const m = mount(() => Stock({ ingredient: flour, model: inventoryOf(answer), onMove }))
    expect(textOf(m.tree)).toContain('Todavía no has dicho cuánto hay.')
    expect(textOf(m.tree)).toContain('ya gastó 250 g (0,25 kilos)')
    const write = byText(m.tree, 'Escribir cuánto hay')?.props.onClick as () => void
    write()
    expect(onMove).toHaveBeenCalledWith('initial', ID.warehouse)
  })
})

describe('the sales not taken yet', () => {
  const said = (orders: number, failing: number) => textOf(PendingNotice({ orders, failing }))

  it('says how many, and that the sales are safe if it could not be done', () => {
    expect(PendingNotice({ orders: 0, failing: 0 })).toBeNull()
    expect(said(1, 0)).toBe('Descontando los insumos de 1 pedido…')
    expect(said(5, 2)).toContain('No se han podido descontar los insumos de 2 pedidos.')
    expect(said(5, 2)).toContain('Las ventas están completas')
  })

  it('reads again until they are taken, and not for ever', async () => {
    vi.useFakeTimers()
    const inventory = vi.fn(async () => withStock({}, { pending: { orders: 3, failing: 0 } }))
    const api = { inventory } as never
    const m = mount(() => PanelInventory({ api, timeZone: 'America/Bogota' }))
    await vi.advanceTimersByTimeAsync(0)
    await m.act(() => {})
    expect(inventory).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(SETTLING_MS * (SETTLING_READS + 10))
    expect(inventory).toHaveBeenCalledTimes(1 + SETTLING_READS)
  })

  it('what could not be done yet waits by itself: it does not read again', async () => {
    vi.useFakeTimers()
    const inventory = vi.fn(async () => withStock({}, { pending: { orders: 2, failing: 2 } }))
    const api = { inventory } as never
    const m = mount(() => PanelInventory({ api, timeZone: 'America/Bogota' }))
    await vi.advanceTimersByTimeAsync(0)
    await m.act(() => {})
    await vi.advanceTimersByTimeAsync(SETTLING_MS * 3)
    expect(inventory).toHaveBeenCalledTimes(1)
  })
})

it('turning it on says from when the sales count', () => {
  const text = (ingredients: boolean) => {
    const model = inventoryOf(inventoryAnswerOf({ enabled: false }))
    return textOf(
      mount(() =>
        Activation({
          model: { ...model, ingredients: ingredients ? model.ingredients : [] },
          actions,
        }),
      ).tree,
    )
  }
  expect(text(false)).toContain('Lo enviado antes no se descuenta.')
  expect(text(true)).toContain('Lo que vendas con el inventario apagado no se descuenta')
})
