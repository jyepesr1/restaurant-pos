import { describe, expect, it } from 'vitest'
import { type ShownStatus, STATUSES, tableSummaries } from '../TablesView'
import { roomOf } from './room'
import { freeSummaries, grid, placeOf, planTable, summaryWith } from './testing'

// What the 3D scene takes from each table's state (ADR-025).

const place = placeOf(grid(2, 2, 40))
const look = (extra: Parameters<typeof summaryWith>[2]) => {
  const summaries = freeSummaries(place).set('t1', summaryWith(place, 't1', extra))
  return roomOf(place, 'z', summaries, false).looks.t1
}

describe('the look of a table', () => {
  it.each(Object.keys(STATUSES) as ShownStatus[])('%s takes the tone of its status', (status) => {
    expect(look({ status })).toMatchObject({
      status,
      tone: STATUSES[status].tone,
      ring: null,
      guests: null,
    })
  })

  it('a table opened without products is drawn as such and not as free', () => {
    const order = {
      pendingConfirmation: false,
      total: 0,
      status: {
        id: 'o1',
        tableId: 't1',
        mergedTables: [],
        items: [],
        guests: 3,
        assignedWaiterId: 'w1',
        openedAt: '2026-12-23T12:00:00.000Z',
      },
    }
    const summaries = tableSummaries(place, [], 0)
    summaries.set(
      't1',
      summaryWith(place, 't1', { status: 'open', guests: 3, orders: [order as never] }),
    )
    expect(roomOf(place, 'z', summaries, false).looks.t1).toMatchObject({
      status: 'open',
      tone: 'neutral',
      guests: 3,
    })
  })

  const merged = (group: string[], guests: number, on = place) => {
    const [tableId, ...mergedTables] = group
    const orders = [{ status: { tableId, mergedTables } } as never]
    const summaries = freeSummaries(on)
    for (const id of group)
      summaries.set(id, summaryWith(on, id, { status: 'served', guests, orders }))
    return (zone: string) => roomOf(on, zone, summaries, false)
  }

  it('seats each guest once among merged tables, also those of another zone', () => {
    const on = {
      ...place,
      tables: place.tables.map((t) => (t.id === 't2' ? { ...t, zoneId: 'patio' } : t)),
    }
    const at = merged(['t1', 't2'], 5, on)
    expect(at('z').looks.t1?.guests).toBe(4)
    expect(at('patio').looks.t2?.guests).toBe(1)
    expect(at('patio').joins).toEqual([])
    expect(merged(['t1', 't2'], 3)('z').looks.t2?.guests).toBe(0)
  })

  it('draws no strip through a table of someone else', () => {
    const row = placeOf(grid(3, 3, 40))
    expect(merged(['t1', 't2'], 3, row)('z').joins).toEqual([['t1', 't2']])
    expect(merged(['t1', 't3'], 3, row)('z').joins).toEqual([])
  })

  it('looks at the table in the way turned as it is, and at the width of the strip', () => {
    const inTheWay = (extra: object) =>
      merged(
        ['t1', 't2'],
        3,
        placeOf([planTable(1), planTable(2, { x: 400 }), planTable(3, { x: 200, ...extra })]),
      )('z').joins.length
    // Centered 70 cm beside the line: turned, its edge is 30 cm away; as it was, it is on it.
    const tall = { width: 80, height: 160, y: 30 }
    expect(inTheWay({ ...tall, rotation: 90 })).toBe(1)
    expect(inTheWay(tall)).toBe(0)
    // 20 cm from the line: only the strip's width reaches it.
    expect(inTheWay({ width: 80, height: 80, y: 60 })).toBe(0)
  })

  it('a table without a summary has no look (nor seats to draw)', () => {
    expect(roomOf(place, 'z', new Map(), false).looks).toEqual({})
  })

  it('a margin wider without walls than with them', () => {
    const wall = {
      id: 'e',
      zoneId: 'z',
      type: 'wall' as const,
      text: null,
      x: 0,
      y: -20,
      width: 200,
      height: 15,
      rotation: 0,
    }
    const bare = roomOf(placeOf([planTable(1)]), 'z', new Map(), false).box
    const walled = roomOf(placeOf([planTable(1)], [wall]), 'z', new Map(), false).box
    expect(bare.x).toBe(-55)
    expect(walled.x).toBe(-6)
  })
})
