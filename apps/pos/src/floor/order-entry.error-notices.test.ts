import { newId } from '@pos/core'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { type OrderCommandsContext, orderCommands } from './order-entry-commands'
import { openOrders } from './projection'
import { inOrder, itemData, local, opening, testCatalog } from './testing'

// What the order screen says when a tap cannot be done, or saving it fails: an error notice, never
// the one of something done.

const record = vi.fn()
const saved = vi.fn()
vi.mock('./context', () => ({
  floor: { record: (...a: unknown[]) => record(...a), sync: { order: () => saved() } },
}))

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
