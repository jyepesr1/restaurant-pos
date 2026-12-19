import { describe, expect, it, vi } from 'vitest'
import type { TableSummary } from '../floor/TablesView'
import { TIME } from '../floor/testing'
import type { FloorAnswer } from './live-floor'
import { floorAnswerOf, TABLE_1, TABLE_2, TERRACE_TABLE } from './testing'

// «Cocina demorada» on the owner's Salón (task 1.11c-3), the edges: a merged group of tables, an
// order without a table, a ticket of a hidden order, the exact minute of each threshold, two
// tickets of one order, two orders on one table, and what is ready to take.

vi.mock('../ui/theme', () => ({
  useTheme: () => ({ theme: 'system', dark: false, select: () => {} }),
}))

const { withDelays } = await import('./PanelFloor')
const { describeTable, lateOf, tableSummaries, TABLE_DELAYS } = await import('../floor/TablesView')
const { placeOf, visibleOrders } = await import('./live-floor')

const MIN = 60_000
const now = (data: FloorAnswer) => Date.parse(data.server_now)

function summarize(data: FloorAnswer, at = now(data)) {
  const orders = visibleOrders(data.orders)
  const place = placeOf(data)
  const plain = tableSummaries(place, orders, at)
  return { place, summaries: withDelays(plain, data, orders, at), plain }
}

const sentAgo = (data: FloorAnswer, minutes: number) =>
  new Date(now(data) - minutes * MIN).toISOString()

/** The only ticket of the floor, re-dated to `minutes` ago and not ready. */
function withTicketAge(minutes: number, ready = false) {
  const data = floorAnswerOf()
  const tickets = data.tickets.map((t) => ({ ...t, sent_at: sentAgo(data, minutes), ready }))
  return { ...data, tickets }
}

describe('the exact minute of each threshold (yellow 15, red 30)', () => {
  const delayAt = (minutes: number, extraMs = 0) => {
    const data = withTicketAge(minutes)
    const { summaries } = summarize(data, now(data) + extraMs)
    return summaries.get(TABLE_1)?.delay
  }
  it('one millisecond before is still on time; at the minute it is late; at red it is very late', () => {
    expect(delayAt(15, -1)).toBe('on_time')
    expect(delayAt(15)).toBe('late')
    expect(delayAt(30, -1)).toBe('late')
    expect(delayAt(30)).toBe('very_late')
    expect(delayAt(0)).toBe('on_time')
  })

  it('the minute a ticket of the future (a clock out of step) counts is on time, never late', () => {
    expect(delayAt(-10)).toBe('on_time')
    expect(delayAt(-24 * 60)).toBe('on_time')
  })

  it('the kitchen’s own times: a 60/90 kitchen has nothing late at 40 minutes', () => {
    const data = { ...withTicketAge(40), timers: { yellow: 60, red: 90 } }
    expect(summarize(data).summaries.get(TABLE_1)?.delay).toBe('on_time')
    expect(
      summarize({ ...data, timers: { yellow: 5, red: 10 } }).summaries.get(TABLE_1)?.delay,
    ).toBe('very_late')
  })
})

describe('what counts', () => {
  it('a ticket ready to take does not count, and one not ready beside it does', () => {
    const data = withTicketAge(40, true)
    expect(summarize(data).summaries.get(TABLE_1)?.delay).toBe('on_time')
    const first = data.tickets[0]
    if (!first) throw new Error('no ticket')
    const mixed = {
      ...data,
      tickets: [
        first,
        { ...first, key: 'otro', ticket_id: 'otro', ready: false, sent_at: sentAgo(data, 20) },
      ],
    }
    expect(summarize(mixed).summaries.get(TABLE_1)?.delay).toBe('late')
  })

  it('the slowest ticket of the order decides, whatever the order they come in', () => {
    const data = withTicketAge(5)
    const first = data.tickets[0]
    if (!first) throw new Error('no ticket')
    const slow = { ...first, key: 'b', ticket_id: 'b', sent_at: sentAgo(data, 45), ready: false }
    const fast = { ...first, key: 'c', ticket_id: 'c', sent_at: sentAgo(data, 1), ready: false }
    for (const tickets of [
      [first, slow, fast],
      [fast, slow, first],
      [slow, first, fast],
    ])
      expect(summarize({ ...data, tickets }).summaries.get(TABLE_1)?.delay).toBe('very_late')
  })

  it('no tickets at all, or tickets of orders that are not visible, mark nothing', () => {
    const data = floorAnswerOf()
    expect(
      [...summarize({ ...data, tickets: [] }).summaries.values()].every(
        (r) => r.delay === 'on_time',
      ),
    ).toBe(true)
    const orphan = data.tickets.map((t) => ({ ...t, order_id: 'no-existe', ready: false }))
    expect(
      [...summarize({ ...data, tickets: orphan }).summaries.values()].every(
        (r) => r.delay === 'on_time',
      ),
    ).toBe(true)
    const noItems = data.tickets.map((t) => ({ ...t, item_ids: ['no-existe'], ready: false }))
    expect(
      [...summarize({ ...data, tickets: noItems }).summaries.values()].every(
        (r) => r.delay === 'on_time',
      ),
    ).toBe(true)
  })

  it('free tables and tables of another zone are on time and never marked', () => {
    const data = withTicketAge(50)
    const { summaries } = summarize(data)
    for (const id of [TABLE_2, TERRACE_TABLE]) {
      expect(summaries.get(id)?.delay).toBe('on_time')
      expect(lateOf(summaries.get(id) as TableSummary)).toBeNull()
    }
  })
})

describe('orders that are not simply one table', () => {
  it('a takeout order late in the kitchen marks no table', () => {
    const data = floorAnswerOf()
    const takeout = data.orders.find((o) => !o.tableId)
    if (!takeout) throw new Error('no takeout order')
    const tickets = [
      {
        ...(data.tickets[0] as FloorAnswer['tickets'][number]),
        key: 'llevar',
        ticket_id: 'llevar',
        order_id: takeout.id,
        item_ids: Object.keys(takeout.items),
        sent_at: sentAgo(data, 60),
        ready: false,
      },
    ]
    const { summaries } = summarize({ ...data, tickets })
    expect([...summaries.values()].filter((r) => lateOf(r))).toEqual([])
    expect(summaries.size).toBe(3)
  })

  it('a merged group: the group is late as a whole, but only the main table carries the mark', () => {
    const data = withTicketAge(40)
    const main = data.orders.find((o) => o.tableId === TABLE_1)
    if (!main) throw new Error('no order')
    main.mergedTables = [TABLE_2]
    const { place, summaries } = summarize(data)
    const first = summaries.get(TABLE_1) as TableSummary
    const second = summaries.get(TABLE_2) as TableSummary
    expect(first.delay).toBe('very_late')
    expect(second.delay).toBe('very_late')
    expect(second.mergedIntoTable).not.toBeNull()
    expect(lateOf(first)).toBe('very_late')
    expect(lateOf(second)).toBeNull()
    const named = (id: string, r: TableSummary) =>
      describeTable(place.tables.find((t) => t.id === id) as never, r)
    expect(named(TABLE_1, first)).toContain(TABLE_DELAYS.very_late.toLowerCase())
    expect(named(TABLE_2, second)).not.toContain('demorada')
  })

  it('two orders on one table: the slower one marks the table', () => {
    const data = floorAnswerOf()
    const base = data.orders.find((o) => o.tableId === TABLE_1)
    if (!base) throw new Error('no order')
    const second = {
      ...structuredClone(base),
      id: 'segundo-pedido',
      items: { 'item-x': { ...Object.values(base.items)[0], id: 'item-x' } },
    } as typeof base
    const orders = [...data.orders, second]
    const ticket = data.tickets[0] as FloorAnswer['tickets'][number]
    const tickets = [
      { ...ticket, ready: true },
      {
        ...ticket,
        key: 'k2',
        ticket_id: 'k2',
        order_id: second.id,
        item_ids: ['item-x'],
        ready: false,
        sent_at: sentAgo(data, 31),
      },
    ]
    const { summaries } = summarize({ ...data, orders, tickets })
    expect(summaries.get(TABLE_1)?.orders).toHaveLength(2)
    expect(summaries.get(TABLE_1)?.delay).toBe('very_late')
  })

  it('it never changes what it was given: the plain summaries stay on time', () => {
    const data = withTicketAge(40)
    const { plain, summaries } = summarize(data)
    // Without the kitchen's tickets the plan has nothing late («Salón y cocina» made it required).
    expect(plain.get(TABLE_1)?.delay).toBe('on_time')
    expect(summaries.get(TABLE_1)?.delay).toBe('very_late')
    expect(summaries.get(TABLE_1)).not.toBe(plain.get(TABLE_1))
    expect({ ...summaries.get(TABLE_1), delay: undefined }).toEqual({
      ...plain.get(TABLE_1),
      delay: undefined,
    })
    // The time the tests start from, to be sure it is not the real clock.
    expect(Date.parse(TIME)).toBeLessThan(now(data))
  })
})
