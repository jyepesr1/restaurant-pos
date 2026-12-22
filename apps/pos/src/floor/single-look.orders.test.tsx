import { newId, type OrderItem } from '@pos/core'
import type { LocalEvent } from '@pos/sync'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { hooks, mount, textOf, walk } from './hook-runtime'
import { openOrders, type VisibleOrder } from './projection'
import { inOrder, itemData, local, opening, testCatalog } from './testing'

// The open orders cards (ADR-024): which orders get one, in which order, the row above the menu on
// the register's order screen, and the panel «−» opens when it can be several lines. No DOM.

const state: {
  catalog: ReturnType<typeof testCatalog>
  orders: VisibleOrder[]
  search: string
} = { catalog: testCatalog(), orders: [], search: '' }

vi.mock('react', async () => ({
  ...(await vi.importActual<object>('react')),
  ...hooks,
}))
vi.mock('./context', () => ({
  floor: { hubNow: (now: number) => now },
  useFloor: () => ({ catalog: state.catalog, session: null, connection: 'connected' }),
  useLocalView: () => ({
    orders: state.orders,
    soldOut: new Set<string>(),
    tableMarks: new Map(),
    moreOrders: [],
    tickets: [],
  }),
}))
vi.mock('../ui/now', () => ({ useNow: () => Date.parse('2026-12-22T18:30:00.000Z') }))
vi.mock('../ui/route', () => ({
  useRoute: () => ({ route: '/order', params: new URLSearchParams(state.search) }),
  navigate: vi.fn(),
}))
vi.mock('../ui/toasts', () => ({ useNotify: () => Object.assign(() => {}, { error: () => {} }) }))
vi.mock('./order-entry-commands', () => ({ orderCommands: () => ({}) }))

const { OrderCard, openOrdersOf } = await import('./OrderCard')
const { OrderEntry } = await import('./OrderEntry')
const { TakeOnePanel } = await import('./OrderLinePanels')

type El = { type: unknown; props: Record<string, unknown> }
const all = (tree: unknown) => [...walk(tree)] as El[]

const tableId = newId()
const product = newId()
/** Opened at that hour: a confirmed event counts from when the hub received it. */
const opened = (
  time: string,
  id: string,
  table: string | null,
  status: 'confirmed' | 'pending',
) => {
  const l = local('OrderOpened', id, { ...opening, table_id: table }, status, {
    hub_estimated_time: time,
    device_time: time,
  })
  if (status === 'confirmed') Object.assign(l.event, { received_at: time })
  return l
}

function order(
  time: string,
  table: string | null,
  items: Record<string, unknown>[],
  status: 'confirmed' | 'pending' = 'confirmed',
): { id: string; events: LocalEvent[] } {
  const id = newId()
  return {
    id,
    events: [
      opened(time, id, table, status),
      ...items.map((i) => local('ItemAdded', id, itemData(i), status)),
    ],
  }
}

const load = (...orders: { events: LocalEvent[] }[]) => {
  state.orders = openOrders(inOrder(orders.flatMap((o) => o.events)))
}

beforeEach(() => {
  vi.stubGlobal('window', { addEventListener: () => {}, removeEventListener: () => {} })
  state.search = ''
  state.orders = []
  state.catalog = testCatalog({
    tables: [
      {
        id: tableId,
        zoneId: newId(),
        name: '4',
        x: 0,
        y: 0,
        width: 80,
        height: 80,
        rotation: 0,
        shape: 'square',
        capacity: 4,
      },
    ],
  })
})

describe('which orders get a card', () => {
  it('leaves out an empty order on a table, keeps an empty one without a table, newest first', () => {
    const old = order('2026-12-22T17:00:00.000Z', null, [{}])
    const emptyAtTable = order('2026-12-22T18:20:00.000Z', tableId, [])
    const emptyTakeout = order('2026-12-22T18:10:00.000Z', null, [])
    const atTable = order('2026-12-22T18:00:00.000Z', tableId, [{}])
    load(old, emptyAtTable, emptyTakeout, atTable)
    expect(openOrdersOf(state.orders).map((p) => p.status.id)).toEqual([
      emptyTakeout.id,
      atTable.id,
      old.id,
    ])
  })

  it('does not reorder the list it was given', () => {
    load(
      order('2026-12-22T17:00:00.000Z', null, [{}]),
      order('2026-12-22T18:00:00.000Z', null, [{}]),
    )
    const before = state.orders.map((p) => p.status.id)
    openOrdersOf(state.orders)
    expect(state.orders.map((p) => p.status.id)).toEqual(before)
  })
})

describe('the card', () => {
  const card = () => {
    const p = state.orders[0] as VisibleOrder
    return OrderCard({ catalog: state.catalog, order: p, now: Date.parse(p.status.openedAt) })
  }

  it('counts units, not lines, and says it with one and with several', () => {
    load(order('2026-12-22T18:00:00.000Z', tableId, [{ quantity: 1 }]))
    expect(textOf(card())).toContain('1 producto')
    expect(textOf(card())).not.toContain('1 productos')
    load(order('2026-12-22T18:00:00.000Z', tableId, [{ quantity: 2 }, { quantity: 3 }]))
    expect(textOf(card())).toContain('5 productos')
  })

  it('says «sin confirmar» while the hub has not answered, and never a negative time', () => {
    load(order('2026-12-22T18:00:00.000Z', tableId, [{}], 'pending'))
    const label = (tree: unknown) => all(tree).find((e) => e.props.main === true)
    expect(textOf(label(card()))).toContain('sin confirmar')
    expect(label(card())?.props.icon).toBe('clock')
    // A device clock behind the hour of the order: 0 min, not «-n min».
    const behind = OrderCard({
      catalog: state.catalog,
      order: state.orders[0] as VisibleOrder,
      now: Date.parse('2026-12-22T17:00:00.000Z'),
    })
    expect(textOf(behind)).not.toMatch(/-\d/)
  })
})

describe('«Pedidos abiertos» above the menu', () => {
  const section = (tree: unknown) =>
    all(tree).find((e) => e.type === 'section' && e.props['aria-labelledby'] === 'title-open')
  const cards = (tree: unknown) => all(section(tree)).filter((e) => e.type === OrderCard)

  it('is not there without any order to show', () => {
    state.search = `table=${tableId}`
    expect(section(mount(() => OrderEntry()).tree)).toBeUndefined()
    load(order('2026-12-22T18:00:00.000Z', tableId, []))
    expect(section(mount(() => OrderEntry()).tree)).toBeUndefined()
  })

  it('with a single order shows it, marked as the one open here; only on the register', () => {
    const only = order('2026-12-22T18:00:00.000Z', tableId, [{}])
    load(only)
    state.search = `table=${tableId}`
    const tree = mount(() => OrderEntry()).tree
    expect(cards(tree).map((c) => c.props.current)).toEqual([true])
    expect(section(tree)?.props.className).toContain('hidden lg:block')
  })

  it('shows the others newest first and marks only the open one', () => {
    const mine = order('2026-12-22T17:00:00.000Z', tableId, [{}])
    const other = order('2026-12-22T18:00:00.000Z', null, [{}])
    load(mine, other)
    state.search = `table=${tableId}`
    const found = cards(mount(() => OrderEntry()).tree)
    expect(found.map((c) => (c.props.order as VisibleOrder).status.id)).toEqual([other.id, mine.id])
    expect(found.map((c) => c.props.current)).toEqual([false, true])
  })
})

describe('«¿Cuál quitas?», the lines «−» can mean', () => {
  const line = (over: Partial<OrderItem>): OrderItem => ({
    id: newId(),
    productId: product,
    variantId: null,
    name: 'Limonada',
    unitPrice: 9000,
    taxType: 'inc',
    rate: 800,
    quantity: 1,
    voidedQuantity: 0,
    guest: null,
    course: null,
    status: 'pending',
    addedBy: 'u',
    notes: null,
    modifiers: [],
    position: 1,
    ...over,
  })
  const rows = (lines: OrderItem[], onTake = vi.fn()) =>
    all(
      TakeOnePanel({
        product: { id: product, name: 'Limonada' } as never,
        lines,
        onClose: () => {},
        onTake,
      }),
    ).filter((e) => e.type === 'button')

  it('names whose each line is and its note, and takes from the one tapped', () => {
    const onTake = vi.fn()
    const table = line({})
    const guest = line({ guest: 2, notes: 'sin hielo', quantity: 3 })
    const found = rows([table, guest], onTake)
    expect(textOf(found[0])).toContain('1x Limonada')
    expect(textOf(found[0])).toContain('Mesa')
    expect(textOf(found[1])).toContain('3x Limonada')
    expect(textOf(found[1])).toContain('«sin hielo»')
    ;(found[1]?.props.onClick as (() => void) | undefined)?.()
    expect(onTake.mock.calls).toEqual([[guest.id]])
  })

  it('two lines that differ only by course do not read the same', () => {
    const found = rows([line({ course: 'starter' }), line({ course: 'main' })])
    expect(textOf(found[0])).not.toBe(textOf(found[1]))
  })

  it('says so when another device sent or removed them all meanwhile', () => {
    const panel = TakeOnePanel({
      product: { id: product, name: 'Limonada' } as never,
      lines: [],
      onClose: () => {},
      onTake: vi.fn(),
    })
    expect(textOf(panel)).toContain('Ya se enviaron o ya no están')
    expect(textOf(panel)).not.toContain('Toca uno')
  })

  it('a held line does not read the same as one about to be sent', () => {
    const found = rows([line({}), line({ status: 'held' })])
    expect(textOf(found[0])).not.toBe(textOf(found[1]))
  })
})
