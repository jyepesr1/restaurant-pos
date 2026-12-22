import { afterEach, describe, expect, it, vi } from 'vitest'
import { byText, hooks, mount, textOf, walk } from '../floor/hook-runtime'
import type { InventoryAnswer, StockBalance, StockMovement } from './api'
import {
  countText,
  dayName,
  inventoryOf,
  movementName,
  movementNote,
  newMovement,
  orderText,
} from './inventory'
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
const {
  Activation,
  EarlierNotice,
  Ingredients,
  NEGATIVE_TEXT,
  PanelInventory,
  PendingNotice,
  RegisterNotice,
  SETTLING_MS,
  SETTLING_READS,
  StockNotice,
} = await import('./PanelInventory')
const { PanelSupport } = await import('./support')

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
const silent = (last_seen_at: string | null, enabled = true) =>
  RegisterNotice({
    enabled,
    local: { ...inventoryAnswerOf().local, last_seen_at },
    server_now: '2026-12-22T20:00:00.000Z',
    timeZone: 'America/Bogota',
  })
const actions = { edit: vi.fn(), move: vi.fn(), refresh: vi.fn(), lock: null }
const PENDING = inventoryAnswerOf().pending

const order = {
  dish: 'Pizza Margarita',
  units: 2,
  table: '5',
  channel: 'dine_in',
  number: 12,
  event: 'ItemsSent',
}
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
  to_waste: false,
  ...over,
})

/** Taps a button by its text. */
const tap = (tree: unknown, text: string) => {
  const button = byText(tree, text)
  if (!button) throw new Error(`no «${text}»`)
  ;(button.props.onClick as () => void)()
}

describe('the history of an ingredient', () => {
  const read = async (movements: StockMovement[]) => {
    const model = inventoryOf(inventoryAnswerOf())
    const api = { stockMovements: vi.fn(async () => ({ movements, more: false })) }
    const m = mount(() =>
      History({
        api,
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
    expect(text).toMatch(/1:40\sp\.\sm\. · Ana · quedaron 3\.500 g/)
    // The warehouse only if there are several.
    expect(text).not.toContain('Bodega principal')
  })

  it('what came back and what was wasted, with why', async () => {
    const back = await read([
      movement({
        type: 'return',
        quantity: 250_000,
        reason: 'Se equivocó',
        order: { ...order, units: 1, event: 'ItemVoided' },
      }),
    ])
    expect(back).toContain('Devolución')
    expect(back).toContain('+250 g')
    expect(back).toContain('Motivo: Se equivocó')
    expect(back).toContain('No se preparó: los insumos volvieron a la bodega.')
    const waste = await read([movement({ type: 'waste' })])
    expect(waste).toContain('Merma')
    expect(waste).toContain('Ya se había descontado al enviarlo: lo que hay no cambia.')
  })

  it('among the sales, what became waste says so, and not what was left in between', async () => {
    const text = await read([movement({ quantity: 250_000, to_waste: true })])
    expect(text).toContain('+250 g')
    expect(text).toContain('deja de contar como venta y pasa a merma')
    expect(text).not.toContain('quedaron')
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
    expect(movementNote({ type: 'consumption', correction: true, order })).toBe(
      'Corrige algo que ya se había descontado: el pedido cambió después de enviarlo.',
    )
    expect(['initial', 'count', 'consumption', 'return', 'waste', 'x'].map(movementName)).toEqual([
      'Primer conteo',
      'Conteo',
      'Consumo',
      'Devolución',
      'Merma',
      'Movimiento',
    ])
  })
})

describe('why something came back or was taken', () => {
  const said = (type: string, event: string | null) =>
    movementNote({ type, correction: false, order: { ...order, event } })

  it('only what was voided or canceled was not made', () => {
    const notMade = 'No se preparó: los insumos volvieron a la bodega.'
    for (const event of ['ItemVoided', 'OrderCanceled', null])
      expect(said('return', event)).toBe(notMade)
    for (const event of ['ItemModifiedAfterSend', 'ItemChanged', 'ItemRemoved']) {
      expect(said('return', event)).toContain('volv')
      expect(said('return', event)).not.toContain('No se preparó')
    }
  })

  it('an option taken out of a dish that was ready is waste, and says why', () => {
    expect(said('waste', 'ItemModifiedAfterSend')).toContain('cuando ya estaba preparado')
    expect(said('waste', 'ItemVoided')).not.toContain('Cambiaron')
  })

  it('charged without being sent', () => {
    expect(said('consumption', 'OrderClosed')).toContain('Se cobró sin enviarlo a cocina')
    expect(said('consumption', 'ItemsSent')).toBeNull()
  })
})

describe('a long history', () => {
  const open = async (
    stockMovements: (...a: unknown[]) => Promise<object>,
    first?: 'sales',
    answer = inventoryAnswerOf(),
  ) => {
    const api = { stockMovements: vi.fn(stockMovements) } as never
    const model = inventoryOf(answer)
    const ingredient = named(answer, ID.flour)
    const m = mount(() =>
      History({ api, ingredient, model, timeZone: 'America/Bogota', ...(first ? { first } : {}) }),
    )
    await m.flush()
    return m
  }
  const choose = (m: { tree: unknown }, name: string) =>
    [...walk(m.tree)].find((e) => 'selected' in e.props && e.props.children === name)?.props
      .onChoose as () => void

  it('goes under its day, in the restaurant’s time: «Hoy», «Ayer» and the others by name', async () => {
    // Already the 23rd in UTC, still the 22nd in Bogotá.
    vi.useFakeTimers({ now: new Date('2026-12-23T03:00:00.000Z'), toFake: ['Date'] })
    const m = await open(async () => ({
      movements: [
        movement({ sequence: 22, at: '2026-12-22T18:40:00.000Z' }),
        // Past midnight in UTC, still the same day in Bogotá.
        movement({ sequence: 21, at: '2026-12-22T05:10:00.000Z' }),
        movement({ sequence: 20, at: '2026-12-22T04:10:00.000Z' }),
        movement({ sequence: 19, at: '2026-12-20T18:10:00.000Z' }),
      ],
      more: false,
    }))
    const days = [...walk(m.tree)].filter((e) => e.type === 'section')
    expect(days.map((d) => d.props['aria-label'])).toEqual([
      'Hoy',
      'Ayer',
      'domingo, 20 de diciembre',
    ])
    const then = '2025-12-22T18:00:00.000Z'
    expect(dayName(then, 'America/Bogota', new Date('2026-01-02T12:00:00Z'))).toMatch(/2025$/)
    expect(dayName(then, 'America/Bogota', new Date(then))).not.toContain('2025')
  })

  it('says the warehouse only if there are several', async () => {
    const answer = inventoryAnswerOf()
    const second = { ...answer.records[0], id: 'bar', content: { name: 'Barra', active: 1 } }
    const m = await open(async () => ({ movements: [movement({})], more: false }), undefined, {
      ...answer,
      records: [...answer.records, second as never],
    })
    expect(textOf(m.tree)).toContain('quedaron 3.500 g · Bodega principal')
  })

  it('each filter is asked to the cloud, also for the older ones', async () => {
    const asked: unknown[][] = []
    const m = await open(async (...a) => {
      asked.push(a)
      return { movements: [movement({})], more: true }
    }, 'sales')
    await m.act(() => tap(m.tree, 'Ver más antiguos'))
    await m.flush()
    await m.act(() => choose(m, 'Devoluciones y mermas')())
    await m.flush()
    expect(asked).toEqual([
      [ID.flour, undefined, undefined, 'sales'],
      [ID.flour, 20, undefined, 'sales'],
      [ID.flour, undefined, undefined, 'returns'],
    ])
  })

  it('the answer of a filter that was left does not show under the other one', async () => {
    const answers: ((v: object) => void)[] = []
    const m = await open(() => new Promise((done) => answers.push(done)))
    await m.act(() => choose(m, 'Ventas')())
    answers[1]?.({ movements: [], more: false })
    await m.flush()
    answers[0]?.({ movements: [movement({ type: 'adjustment', order: null })], more: false })
    await m.flush()
    expect(textOf(m.tree)).toContain('No tiene movimientos de estos')
    expect(textOf(m.tree)).not.toContain('Ajuste −')
  })
})

describe('what a count does', () => {
  const said = (there: number, counted: number, over: object = {}) => {
    const flour = named(withStock({ [ID.flour]: { quantity: there } }), ID.flour)
    return countText(counted, { ...newMovement('count', flour, ID.warehouse), ...over }, flour)
  }

  it('says what there is, what was counted and the difference', () => {
    expect(said(5_000_000, 3_000_000)).toBe('Hay 5 kilos y contaste 3: se restan 2 kilos.')
    expect(said(5_000_000, 6_000_000)).toBe('Hay 5 kilos y contaste 6: se suma 1 kilo.')
    expect(said(5_000_000, 5_000_000)).toBe('Hay 5 kilos y contaste 5: no cambia nada.')
    expect(said(-500_000, 0)).toBe('Hay −0,5 kilos y contaste 0: se suman 0,5 kilos.')
  })

  it('in grams if they were typed, or if in kilos it would not be exact', () => {
    expect(said(5_000_000, 3_000_000, { inPurchase: false })).toBe(
      'Hay 5.000 gramos y contaste 3.000: se restan 2.000 gramos.',
    )
    expect(said(4_999_999, 3_000_000)).toBe(
      'Hay 4.999,999 gramos y contaste 3.000: se restan 1.999,999 gramos.',
    )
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
      { title: 'Harina', trailing: '4.000\u00a0g', mark: 'Bajo el mínimo' },
      { title: 'Sal', trailing: 'Sin contar', mark: '' },
      { title: 'Tomate', trailing: '−300\u00a0g', mark: 'En negativo' },
    ])
    const see = s.notice()?.onSee as (filter: string) => void
    // Its explanation is the same in the notice, the list and the sheet.
    const notice = StockNotice({ negative: 1, uncounted: 0, low: 0, onSee: see })
    expect(textOf(notice)).toContain(NEGATIVE_TEXT)
    await s.m.act(() => see('negative'))
    expect(textOf(s.m.tree)).toContain(NEGATIVE_TEXT)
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
    const bar = { ...(flour as StockBalance), warehouse_id: 'bar', quantity: -5 }
    const both = (by_hand: number | null) =>
      named({ ...answer, balances: [...answer.balances, { ...bar, by_hand }] }, ID.flour)
    expect(both(9)).toMatchObject({ negative: true, soldUncounted: 0, quantity: 3_999_995 })
    // Never counted there: it only says what was sold.
    expect(both(null)).toMatchObject({ negative: false, soldUncounted: 5, counted: true })
  })

  it('what was sold from a warehouse nobody counted is not taken from what another one has', () => {
    const answer = inventoryAnswerOf()
    const [flour] = answer.balances
    const bar = { ...(flour as StockBalance), warehouse_id: 'bar', by_hand: null }
    const both = withStock(
      { [ID.flour]: { quantity: 6_000_000, value: 2_400_000 } },
      { balances: [] },
    )
    both.balances = [
      { ...(flour as StockBalance), quantity: 6_000_000, value: 2_400_000 },
      { ...bar, quantity: -2_000_000, value: -800_000 },
    ]
    // The minimum is 5 kilos: with 6 counted it is not under it.
    expect(named(both, ID.flour)).toMatchObject({
      quantity: 6_000_000,
      value: 2_400_000,
      low: false,
      soldUncounted: 2_000_000,
    })
    const row = [...walk(list(both).m.tree)].find((e) => e.props.title === 'Harina')?.props
    expect(row?.trailing).toBe('6.000\u00a0g')
    expect(row?.detail).toContain('Falta contar una bodega: vendidos 2.000 g')
  })

  it('a sheet below zero says the same and goes to its sales', () => {
    const answer = withStock({ [ID.tomato]: { quantity: -300_000 } })
    const [onMove, onSales] = [vi.fn(), vi.fn()]
    const ingredient = named(answer, ID.tomato)
    const m = mount(() => Stock({ ingredient, model: inventoryOf(answer), onMove, onSales }))
    expect(textOf(m.tree)).toContain(NEGATIVE_TEXT)
    tap(m.tree, 'Ver qué se vendió')
    expect(onSales).toHaveBeenCalledOnce()
    // What tells it from the adjustment is under the buttons.
    expect(textOf(m.tree)).toContain('Al contar escribes lo que ves y Faro calcula la diferencia.')
    tap(m.tree, 'Contar lo que hay')
    expect(onMove).toHaveBeenCalledWith('count', ID.warehouse)
  })

  it('sold before anyone said what there was: it asks for it, without calling it negative', async () => {
    const answer = withStock({
      [ID.flour]: { quantity: -250_000, value: 0, average: null, by_hand: null },
    })
    const flour = named(answer, ID.flour)
    expect(flour).toMatchObject({ counted: false, moved: true, negative: false, low: false })
    const s = list(answer)
    const row = [...walk(s.m.tree)].find((e) => e.props.title === 'Harina')
    expect(row?.props.detail).toBe('Sin contar · vendidos 250 g')
    // It is in the notice above, that takes to it.
    expect(s.notice()).toMatchObject({ uncounted: 1, negative: 0, low: 0 })
    const see = s.notice()?.onSee as (filter: string) => void
    await s.m.act(() => see('uncounted'))
    expect(s.rows().map((r) => r.title)).toEqual(['Harina'])
    const [onMove, onSales] = [vi.fn(), vi.fn()]
    const m = mount(() => Stock({ ingredient: flour, model: inventoryOf(answer), onMove, onSales }))
    expect(textOf(m.tree)).toContain(
      'Ya se vendieron 250 g (0,25 kilos). Escribe lo que hay ahora; no le sumes lo vendido.',
    )
    tap(m.tree, 'Ver qué se vendió')
    expect(onSales).toHaveBeenCalledOnce()
    const write = byText(m.tree, 'Contar lo que hay')?.props.onClick as () => void
    write()
    expect(onMove).toHaveBeenCalledWith('initial', ID.warehouse)
  })
})

describe('the sales not taken yet', () => {
  const said = (orders: number, failing: number, missed = false) =>
    textOf(PendingNotice({ orders, failing, missed }))

  it('says how many, and that the sales are safe if it could not be done', () => {
    expect(PendingNotice({ orders: 0, failing: 0, missed: false })).toBeNull()
    expect(said(1, 0)).toBe('Descontando los insumos de 1 pedido…')
    expect(said(5, 2)).toContain('No se han podido descontar los insumos de 2 pedidos.')
    expect(said(5, 2)).toContain('Las ventas están completas')
    // Nobody knows how many yet.
    expect(said(0, 0, true)).toBe('Descontando los insumos de los últimos pedidos…')
  })

  it('where it says to tell Faro, there is the way to do it', () => {
    const asks = (tree: unknown) => {
      expect(textOf(tree)).toContain('avisa a Faro')
      return [...walk(tree)].some((e) => e.type === PanelSupport)
    }
    expect(asks(PendingNotice({ orders: 2, failing: 2, missed: false }))).toBe(true)
    expect(asks(silent('2026-12-22T18:40:00.000Z'))).toBe(true)
  })

  it('the ones whose note could not be written are read again too', async () => {
    vi.useFakeTimers()
    const inventory = vi
      .fn(async () => withStock({}))
      .mockResolvedValueOnce(withStock({}, { pending: { ...PENDING, missed: true } }))
    const api = { inventory } as never
    const m = mount(() => PanelInventory({ api, timeZone: 'America/Bogota' }))
    for (const ms of [0, SETTLING_MS, SETTLING_MS * 3]) {
      await vi.advanceTimersByTimeAsync(ms)
      await m.act(() => {})
    }
    expect(inventory).toHaveBeenCalledTimes(2)
  })

  it('reads again until they are taken, and not for ever', async () => {
    vi.useFakeTimers()
    const inventory = vi.fn(async () => withStock({}, { pending: { ...PENDING, orders: 3 } }))
    const api = { inventory } as never
    const m = mount(() => PanelInventory({ api, timeZone: 'America/Bogota' }))
    await vi.advanceTimersByTimeAsync(0)
    await m.act(() => {})
    expect(inventory).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(SETTLING_MS * (SETTLING_READS + 10))
    expect(inventory).toHaveBeenCalledTimes(1 + SETTLING_READS)
  })

  it('what could not be done is read again when it is retried, and then it says nothing', async () => {
    vi.useFakeTimers()
    const later = (seconds: number) => new Date(1_800_000_000_000 + seconds * 1000).toISOString()
    // The cloud's clock says how long is left, whatever the device's says.
    const inventory = vi
      .fn(async () => withStock({}))
      .mockResolvedValueOnce(
        withStock(
          {},
          {
            server_now: later(0),
            pending: { ...PENDING, orders: 2, failing: 2, retry_at: later(60) },
          },
        ),
      )
      .mockResolvedValueOnce(
        withStock({}, { server_now: later(64), pending: { ...PENDING, orders: 2 } }),
      )
    const api = { inventory } as never
    const m = mount(() => PanelInventory({ api, timeZone: 'America/Bogota' }))
    const notice = () => [...walk(m.tree)].find((e) => e.type === PendingNotice)?.props
    const pass = async (ms: number) => {
      await vi.advanceTimersByTimeAsync(ms)
      await m.act(() => {})
    }
    await pass(0)
    expect(notice()).toMatchObject({ orders: 2, failing: 2 })
    await pass(60_000)
    expect(inventory).toHaveBeenCalledTimes(1)
    await pass(SETTLING_MS)
    expect(notice()).toMatchObject({ orders: 2, failing: 0 })
    await pass(SETTLING_MS)
    expect(notice()).toMatchObject({ orders: 0 })
    await pass(SETTLING_MS * 5)
    expect(inventory).toHaveBeenCalledTimes(3)
  })

  it('without a time to try again, it does not read again', async () => {
    vi.useFakeTimers()
    const inventory = vi.fn(async () =>
      withStock({}, { pending: { ...PENDING, orders: 2, failing: 2 } }),
    )
    const api = { inventory } as never
    const m = mount(() => PanelInventory({ api, timeZone: 'America/Bogota' }))
    await vi.advanceTimersByTimeAsync(0)
    await m.act(() => {})
    await vi.advanceTimersByTimeAsync(SETTLING_MS * 3)
    expect(inventory).toHaveBeenCalledTimes(1)
  })
})

describe('the register PC', () => {
  const said = (at: string | null, enabled = true) => textOf(silent(at, enabled))

  it('without news, says since when and that its sales will be taken', () => {
    expect(said('2026-12-22T19:59:00.000Z')).toBe('')
    expect(said(null)).toBe('')
    const today = said('2026-12-22T18:40:00.000Z')
    expect(today).toMatch(
      /^Sin noticias de la caja desde las 1:40\sp\.\sm\. Revisa que el PC de caja esté/,
    )
    expect(today).toContain('se descuenta solo cuando vuelva')
    expect(said('2026-12-21T18:40:00.000Z')).toContain('desde el lunes, 21 de diciembre, 1:40')
    // Off, nothing is being taken yet: only what it sells from now on.
    expect(said('2026-12-22T18:40:00.000Z', false)).toContain('Si activas el inventario ahora')
  })

  it('orders with a time from before are said, with what to look at', () => {
    expect(EarlierNotice({ orders: 0 })).toBeNull()
    expect(textOf(EarlierNotice({ orders: 1 }))).toContain('1 pedido no se descontó')
    const several = textOf(EarlierNotice({ orders: 3 }))
    expect(several).toContain('3 pedidos no se descontaron')
    expect(several).toContain('no hay nada que arreglar')
    expect(several).toContain('revisa la hora del PC de caja y cuenta otra vez los insumos')
    expect(several).toContain('se quita solo a los 7 días')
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
  for (const before of [true, false]) expect(text(before)).toContain('Si la caja está sin internet')
})
