import { newId } from '@pos/core'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { hooks, mount, textOf, walk } from './hook-runtime'
import { openOrders, type VisibleOrder } from './projection'
import { inOrder, itemData, local, opening, testCatalog } from './testing'

// The phone's bottom bar on the order (owner, 22-dec-2026): with dishes in the kitchen and nothing
// to send, «Entregar» keeps its place and «Cuenta» goes on its own row above.

const state: {
  catalog: ReturnType<typeof testCatalog>
  orders: VisibleOrder[]
  permissions: string[]
} = { catalog: testCatalog(), orders: [], permissions: [] }
const navigate = vi.fn()
const serve = vi.fn()
const fire = vi.fn()
const send = vi.fn()

vi.mock('react', async () => ({ ...(await vi.importActual<object>('react')), ...hooks }))
vi.mock('./context', () => ({
  floor: { hubNow: (now: number) => now },
  useFloor: () => ({
    catalog: state.catalog,
    session: { permissions: state.permissions, user: { id: newId() } },
    connection: 'connected',
  }),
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
  useRoute: () => ({
    route: '/order',
    params: new URLSearchParams(`order=${state.orders[0]?.status.id}`),
  }),
  navigate,
}))
vi.mock('../ui/toasts', () => ({
  useNotify: () => Object.assign(() => {}, { error: () => {} }),
}))
vi.mock('./order-entry-commands', () => ({ orderCommands: () => ({ serve, fire, send }) }))

const { OrderEntry } = await import('./OrderEntry')

type El = { type: unknown; props: Record<string, unknown> }
const all = (tree: unknown) => [...walk(tree)] as El[]

/** An order with those lines, and what happened to them (`sent`, `served`, `held`). */
function load(channel: 'dine_in' | 'takeout', lines: ('pending' | 'sent' | 'served' | 'held')[]) {
  const id = newId()
  const items = lines.map((status) => ({ status, data: itemData({ course: 'main' }) }))
  const ids = (...wanted: string[]) =>
    items.filter((i) => wanted.includes(i.status)).map((i) => i.data.item_id)
  const held = ids('held')
  const sent = ids('sent', 'served')
  const events = [
    local('OrderOpened', id, { ...opening, channel, table_id: null }, 'confirmed'),
    ...items
      .filter((i) => i.status === 'held')
      .map((i) => local('ItemAdded', id, i.data, 'confirmed')),
    ...(held.length > 0 ? [local('CourseHeld', id, { course: 'main' }, 'confirmed')] : []),
    ...items
      .filter((i) => i.status !== 'held')
      .map((i) => local('ItemAdded', id, { ...i.data, course: null }, 'confirmed')),
    ...(sent.length > 0
      ? [
          local(
            'ItemsSent',
            id,
            { tickets: [{ ticket_id: newId(), station_id: newId(), item_ids: sent }] },
            'confirmed',
          ),
        ]
      : []),
    ...(ids('served').length > 0
      ? [local('ItemServed', id, { item_ids: ids('served') }, 'confirmed')]
      : []),
  ]
  state.orders = openOrders(inOrder(events))
}

/** The rows of the bar, each with what its buttons say. */
function bar() {
  const tree = mount(() => OrderEntry()).tree
  const el = all(tree).find((e) => String(e.props.className).includes('fixed inset-x-0 bottom-0'))
  const [above, row] = (el?.props.children ?? []) as [El | false, El]
  const buttons = (n: unknown) => all(n).filter((e) => typeof e.props.onClick === 'function')
  const names = (n: unknown) =>
    buttons(n).map((b) => textOf(b.props.children).replace(/\$.*/, '').trim())
  return {
    tall: el?.props['data-tall-bar'],
    above: names(above),
    row: names(row),
    tap: (name: string) =>
      (
        buttons(el).find((b) => textOf(b.props.children).startsWith(name))?.props.onClick as
          | (() => void)
          | undefined
      )?.(),
    padding: all(tree).some((e) => String(e.props.className).includes('pb-40')),
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubGlobal('window', { addEventListener: () => {}, removeEventListener: () => {} })
  state.permissions = ['mark_preparation']
  state.catalog = testCatalog()
})

describe('the phone’s bar on the order', () => {
  it('with dishes in the kitchen: «Entregar» in its place and «Cuenta» above', () => {
    load('dine_in', ['sent', 'sent'])
    const b = bar()
    expect(b.above).toEqual(['Cuenta'])
    expect(b.row).toEqual(['Pedido (2)', 'Entregar 2'])
    // The page and the notices leave room for the second row.
    expect(b.tall).toBe(true)
    expect(b.padding).toBe(true)
    b.tap('Cuenta')
    expect(navigate).toHaveBeenCalledWith(`/check?order=${state.orders[0]?.status.id}`)
    expect(serve).not.toHaveBeenCalled()
  })

  it('with a course waiting and dishes already out: «Marchar» and «Cuenta» above', () => {
    load('dine_in', ['served', 'held'])
    const b = bar()
    expect(b.above).toEqual(['Cuenta'])
    expect(b.row[1]).toMatch(/^Marchar/)
    b.tap('Marchar')
    expect(fire).toHaveBeenCalledWith('main')
  })

  it('at a table where nothing has gone to the kitchen there is no check yet', () => {
    load('dine_in', ['held'])
    const b = bar()
    expect(b.above).toEqual([])
    expect(b.tall).toBeUndefined()
    expect(b.row[1]).toMatch(/^Marchar/)
  })

  it('with something to send the bar has one row and sends', () => {
    load('dine_in', ['sent', 'pending'])
    const b = bar()
    expect(b.above).toEqual([])
    expect(b.row).toEqual(['Pedido (2)', 'Enviar 1'])
    expect(b.padding).toBe(false)
    b.tap('Enviar')
    expect(send).toHaveBeenCalledOnce()
  })

  it('with everything delivered, or without the permission to deliver, «Cuenta» is once', () => {
    load('dine_in', ['served'])
    expect(bar()).toMatchObject({ above: [], row: ['Pedido (1)', 'Cuenta'] })
    state.permissions = []
    load('dine_in', ['sent'])
    expect(bar()).toMatchObject({ above: [], row: ['Pedido (1)', 'Cuenta'], tall: undefined })
  })
})

describe('the phone’s bar, other orders', () => {
  it('an order without a table: «Cuenta» above «Marchar»', () => {
    load('takeout', ['held'])
    const b = bar()
    expect(b.above).toEqual(['Cuenta'])
    expect(b.row[1]).toMatch(/^Marchar/)
  })

  it('an order without a table with something to send keeps one row', () => {
    load('takeout', ['pending'])
    expect(bar()).toMatchObject({ above: [], row: ['Pedido (1)', 'Enviar 1'], padding: false })
  })

  it('without the permission to deliver, a course waiting still offers «Marchar»', () => {
    state.permissions = []
    load('dine_in', ['sent', 'held'])
    const b = bar()
    expect(b.above).toEqual(['Cuenta'])
    expect(b.row[1]).toMatch(/^Marchar/)
  })

  it('a table with nothing yet has one row and nothing to charge', () => {
    load('dine_in', [])
    expect(bar()).toMatchObject({ above: [], tall: undefined, padding: false })
  })
})
