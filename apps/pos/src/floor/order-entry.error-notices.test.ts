import { newId } from '@pos/core'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NotConfirmedError, RejectedError } from './engine'
import { type OrderCommandsContext, orderCommands } from './order-entry-commands'
import { openOrders } from './projection'
import { inOrder, itemData, local, opening, testCatalog } from './testing'
import { UnappliedError } from './unapplied'

// What the order screen says when a tap cannot be done, or saving it fails: an error notice, never
// the one of something done.

const record = vi.fn()
const saved = vi.fn()
const orderMoney = vi.fn()
const recordConfirmed = vi.fn()
vi.mock('./context', () => ({
  floor: {
    record: (...a: unknown[]) => record(...a),
    recordConfirmed: (...a: unknown[]) => recordConfirmed(...a),
    orderMoney: (id: string) => orderMoney(id),
    sync: { order: (id: string) => saved(id) },
  },
}))

vi.mock('../ui/route', () => ({ navigate: () => {} }))

const notify = Object.assign(vi.fn(), { error: vi.fn() })
const product = { id: newId(), name: 'Gin', variants: [] }

function commands(more: Partial<OrderCommandsContext> = {}) {
  const queue = { current: Promise.resolve() }
  const run = orderCommands({
    catalog: testCatalog(),
    session: null,
    permissions: [],
    online: true,
    notify,
    orders: [],
    order: null,
    selectedId: null,
    tableId: null,
    markingSoldOut: false,
    soldOut: () => false,
    lockedBy: null,
    lockText: 'La atiende Ana',
    opened: { current: null },
    queue,
    ...more,
  } as unknown as OrderCommandsContext)
  return { run, done: () => queue.current }
}

beforeEach(() => vi.resetAllMocks())

describe('what cannot be done', () => {
  it('a sold-out product', () => {
    commands({ soldOut: () => true }).run.tapProduct(product as never)
    expect(notify.error).toHaveBeenCalledExactlyOnceWith('Gin está agotado')
    expect(notify).not.toHaveBeenCalled()
    expect(record).not.toHaveBeenCalled()
  })

  it('a table another waiter has', () => {
    commands({ lockedBy: 'Ana' }).run.increment(newId(), 1)
    expect(notify.error).toHaveBeenCalledExactlyOnceWith('La atiende Ana')
    expect(record).not.toHaveBeenCalled()
  })

  it('a line that is gone', async () => {
    const c = commands()
    c.run.increment(newId(), 1)
    await c.done()
    expect(notify.error).toHaveBeenCalledExactlyOnceWith('Esa línea ya se envió o ya no está')
  })

  it('more than 99 on a line', async () => {
    const id = newId()
    const data = itemData({ quantity: 99 })
    const [order] = openOrders(
      inOrder([local('OrderOpened', id, opening), local('ItemAdded', id, data)]),
    )
    saved.mockResolvedValue(order?.status)
    const c = commands({ selectedId: id })
    c.run.increment(data.item_id, 1)
    await c.done()
    expect(notify.error).toHaveBeenCalledExactlyOnceWith('Una línea lleva hasta 99')
    expect(record).not.toHaveBeenCalled()
  })

  it('a save that fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    record.mockRejectedValue(new Error('No se pudo guardar en este equipo'))
    const id = newId()
    const data = itemData()
    const [order] = openOrders(
      inOrder([local('OrderOpened', id, opening), local('ItemAdded', id, data)]),
    )
    saved.mockResolvedValue(order?.status)
    const c = commands({ selectedId: id })
    c.run.increment(data.item_id, 1)
    await c.done()
    expect(notify.error).toHaveBeenCalledExactlyOnceWith('No se pudo guardar en este equipo')
    expect(notify).not.toHaveBeenCalled()
  })
})

describe('moving products with a payment set aside', () => {
  const table = newId()
  const moving = (more: Partial<OrderCommandsContext> = {}) => {
    const id = newId()
    const data = itemData()
    const orders = openOrders(
      inOrder([local('OrderOpened', id, opening), local('ItemAdded', id, data)]),
    )
    saved.mockResolvedValue(orders[0]?.status)
    const c = commands({ selectedId: id, orders, setAction: vi.fn(), ...more } as never)
    return { id, move: () => c.run.moveTo([{ itemId: data.item_id, units: 1 }], table) }
  }

  it('asked before opening the other table: nothing is opened there', async () => {
    orderMoney.mockResolvedValue({ held: [], stopped: true, behind: false })
    const { id, move } = moving()
    await expect(move()).rejects.toThrow('para revisar')
    expect(orderMoney).toHaveBeenCalledExactlyOnceWith(id)
    expect(record).not.toHaveBeenCalled()
  })

  it('the order that receives them is asked for too', async () => {
    const target = newId()
    const there = openOrders(
      inOrder([
        local('OrderOpened', target, { ...opening, table_id: table }),
        local('ItemAdded', target, itemData()),
      ]),
    )
    orderMoney.mockImplementation(async (id) => ({ stopped: id === target }))
    const { move } = moving({ orders: there })
    await expect(move()).rejects.toThrow('para revisar')
    expect(record).not.toHaveBeenCalled()
  })

  it('without the network, or if the hub cannot say it, the hub decides', async () => {
    recordConfirmed.mockRejectedValue(new Error('enviado'))
    await expect(moving({ online: false }).move()).rejects.toThrow('enviado')
    expect(orderMoney).not.toHaveBeenCalled()
    orderMoney.mockRejectedValue(new Error('Sin red'))
    await expect(moving().move()).rejects.toThrow('enviado')
    expect(recordConfirmed).toHaveBeenCalledTimes(2)
  })
})

describe('a free table that got no products', () => {
  const table = { id: newId(), name: '8' }
  const catalog = { ...testCatalog(), tables: [table] }
  const move = async (failure: unknown, target: unknown) => {
    const id = newId()
    const data = itemData()
    const [order] = openOrders(
      inOrder([local('OrderOpened', id, opening), local('ItemAdded', id, data)]),
    )
    saved.mockImplementation(async (x) => (x === id ? order?.status : target))
    orderMoney.mockResolvedValue({ stopped: false })
    recordConfirmed.mockRejectedValue(failure)
    const c = commands({ catalog, selectedId: id, orders: [], setAction: vi.fn() } as never)
    return c.run.moveTo([{ itemId: data.item_id, units: 1 }], table.id).catch((e) => e)
  }
  const open = { status: 'open', items: {} }
  const said = `La mesa ${table.name} quedó abierta sin productos`

  it('refused: it says the table was left open, and cancels nothing', async () => {
    const e = await move(new RejectedError('money_held'), open)
    expect(e.message).toContain('pago apartado para revisar')
    expect(e.message).toContain(said)
    expect(record.mock.calls.map((x) => x[0])).toEqual(['OrderOpened'])
  })

  it('it did not stay open, or somebody already uses it: it does not say so', async () => {
    for (const target of [null, { status: 'open', items: { x: {} } }])
      expect((await move(new RejectedError('money_held'), target)).message).not.toContain('abierta')
  })

  it('refused when the network is back: a notice says it then', async () => {
    const later = () => Promise.reject(new RejectedError('money_held'))
    const e = await move(new NotConfirmedError('tarde', later), open)
    expect(e.message).toContain('no lo repitas')
    expect(e.message).not.toContain('abierta')
    await vi.waitFor(() => expect(notify.error).toHaveBeenCalledOnce())
    expect(notify.error.mock.lastCall?.[0]).toContain(said)
  })

  const freeing = (more: object = {}, items: object = {}) => {
    saved.mockResolvedValue({ id: 'T', tableId: 'x', status: 'open', items, payments: {} })
    const c = commands({ selectedId: 'T', setAction: vi.fn(), ...more } as never)
    return c.run.cancelOrder({ reason: 'Se fueron', pin: null, empty: true })
  }

  it('freed by a waiter, without a PIN, and said once the hub took it', async () => {
    await freeing()
    expect(recordConfirmed).toHaveBeenCalledExactlyOnceWith(
      'OrderCanceled',
      'T',
      {},
      { reason: 'Se fueron' },
    )
    expect(notify).toHaveBeenCalledExactlyOnceWith('Liberaste la mesa')
  })

  it('not if products came meanwhile, here or at the hub', async () => {
    await expect(freeing({ permissions: ['cancel_order'] }, { x: {} })).rejects.toThrow(
      'ya le agregó productos',
    )
    expect(recordConfirmed).not.toHaveBeenCalled()
    recordConfirmed.mockRejectedValue(new RejectedError('order_not_empty'))
    await expect(freeing()).rejects.toThrow('ya le agregó productos')
    expect(notify).not.toHaveBeenCalled()
  })

  it('no answer in time: it says it is saved, and later only if the hub refuses it', async () => {
    let answer: (e: unknown) => void = () => {}
    const waiting = () => new Promise<never>((_, reject) => (answer = reject))
    for (const [late, told, dismissed] of [
      [new RejectedError('order_not_empty'), true, 1],
      [new NotConfirmedError('tarde'), false, 0],
      // The engine already shows its own notice, and the table is free: somebody closed it.
      [new UnappliedError('ya estaba cerrada'), false, 1],
    ] as const) {
      vi.clearAllMocks()
      const dismiss = vi.fn()
      notify.mockReturnValue(dismiss)
      recordConfirmed.mockRejectedValue(new NotConfirmedError('tarde', waiting))
      await freeing({ catalog: { ...testCatalog(), tables: [{ id: 'x', name: '8' }] } })
      expect(notify).toHaveBeenCalledOnce()
      expect(notify.mock.lastCall?.[0]).toContain('la mesa 8 se libera cuando la caja conteste')
      expect(notify.error).not.toHaveBeenCalled()
      answer(late)
      await new Promise((r) => setTimeout(r))
      expect(notify.error.mock.calls.map((x) => x[0])).toEqual(
        told ? [expect.stringMatching(/No se liberó la mesa 8\. .*ya le agregó productos/)] : [],
      )
      // «Guardado… No lo repitas» does not stay beside what says otherwise.
      expect(dismiss).toHaveBeenCalledTimes(dismissed)
    }
  })

  it("someone else's, with the lock by waiter: only who may cancel orders", async () => {
    await expect(freeing({ lockedBy: 'Ana' })).rejects.toThrow('La atiende Ana')
    await freeing({ lockedBy: 'Ana', permissions: ['cancel_order'] })
    expect(recordConfirmed).toHaveBeenCalledOnce()
  })
})
