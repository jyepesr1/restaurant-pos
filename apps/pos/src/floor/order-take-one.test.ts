import { newId, rebuild } from '@pos/core'
import type { LocalEvent } from '@pos/sync'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { CatalogProduct } from './order'
import { currentItems } from './projection'
import { itemData, local, opening } from './testing'

// «−» on the menu writes over what the tap before it saved (Codex review of the single look).

const saved = vi.hoisted(() => ({ events: [] as unknown[], order: '' }))
vi.mock('./context', () => ({
  floor: {
    sync: {
      order: async () =>
        rebuild(
          (saved.events as LocalEvent[]).map((l) => l.event),
          saved.order,
        ),
      locals: async () => saved.events,
    },
    record: async (type: 'ItemChanged', id: string, data: never) => {
      saved.events.push(local(type, id, data))
    },
  },
}))

const { orderCommands } = await import('./order-entry-commands')

const product = { id: newId(), name: 'Limonada' } as CatalogProduct
const setTakingFrom = vi.fn()
const commands = (guest: number | null = null) =>
  orderCommands({
    catalog: { version: 1 },
    selectedId: saved.order,
    guest,
    lockedBy: null,
    notify: vi.fn(),
    opened: { current: null },
    queue,
    setTakingFrom,
  } as never)
let queue: { current: Promise<void> }

const start = (...items: ReturnType<typeof itemData>[]) => {
  saved.events = [
    local('OrderOpened', saved.order, opening),
    ...items.map((d) => local('ItemAdded', saved.order, d)),
  ]
}
const units = async () => {
  await queue.current
  const status = rebuild(
    (saved.events as LocalEvent[]).map((l) => l.event),
    saved.order,
  )
  return status ? currentItems(status).map((i) => [i.variantId, i.guest, i.quantity]) : []
}

describe('takeOne', () => {
  beforeEach(() => {
    saved.order = newId()
    queue = { current: Promise.resolve() }
    setTakingFrom.mockClear()
  })

  it('two quick taps take two units, even from two lines', async () => {
    start(
      itemData({ product_id: product.id, variant_id: null, guest: 1 }),
      itemData({ product_id: product.id, variant_id: null, guest: 2 }),
    )
    const { takeOne } = commands(2)
    takeOne(product)
    takeOne(product)
    expect(await units()).toEqual([])
    expect(setTakingFrom).not.toHaveBeenCalled()
  })

  it('with two sizes it asks which one and takes nothing', async () => {
    const small = newId()
    const large = newId()
    start(
      itemData({ product_id: product.id, variant_id: small, guest: null, quantity: 2 }),
      itemData({ product_id: product.id, variant_id: large, guest: null }),
    )
    commands().takeOne(product)
    expect(await units()).toEqual([
      [small, null, 2],
      [large, null, 1],
    ])
    expect(setTakingFrom).toHaveBeenCalledWith({ product, orderId: saved.order })
  })
})
