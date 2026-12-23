import { describe, expect, it } from 'vitest'
import { exampleSummaries, ROOMS } from '../../mockups/floor3d-rooms'
import { gapAround, labelRooms, nameWidth, overlap, roomyScale, seatsOf, tappable } from './layout'

const table = (id: string, x: number, y = 0, extra = {}) => ({
  id,
  zoneId: 'z',
  name: id,
  x,
  y,
  width: 80,
  height: 80,
  rotation: 0,
  shape: 'square' as const,
  capacity: 4,
  ...extra,
})

describe('geometry of the 3D plan (ADR-025)', () => {
  it('seats as many people as the capacity says, for every shape', () => {
    for (const place of Object.values(ROOMS))
      for (const t of place.tables) expect(seatsOf(t, 10)).toHaveLength(t.capacity)
  })

  it('keeps the seats outside the table when they are offset from its edge', () => {
    for (const s of seatsOf(table('1', 0), 10))
      expect(Math.max(Math.abs(s.x), Math.abs(s.y))).toBeCloseTo(50)
  })

  it('measures the gap to the nearest table, also when it is turned', () => {
    const near = table('2', 120)
    expect(gapAround(table('1', 0), [table('1', 0), near, table('3', 400)])).toBeCloseTo(40)
    expect(gapAround(table('1', 0), [{ ...near, rotation: 45 }])).toBeLessThan(40)
    expect(gapAround(table('1', 0), [])).toBe(Number.POSITIVE_INFINITY)
  })

  it('grows a small target to 48 px around its center', () => {
    expect(tappable({ left: 10, top: 10, width: 20, height: 60 })).toEqual({
      left: -4,
      top: 10,
      width: 48,
      height: 60,
    })
  })

  it('widens the plan until no 48 px target covers another', () => {
    const row = [0, 30, 60].map((left) => ({ left, top: 0, width: 20, height: 20 }))
    const scale = roomyScale(row)
    expect(scale).toBeGreaterThan(1)
    const grown = row.map((r) => tappable({ ...r, left: r.left * scale, width: r.width * scale }))
    expect(overlap(grown[0] as never, grown[1] as never)).toBe(false)
    expect(roomyScale([{ left: 0, top: 0, width: 90, height: 90 }])).toBe(1)
  })

  it('shares the room for the labels between the tables that have something to say', () => {
    const rect = { left: 0, top: 0, width: 80, height: 60 }
    const rooms = (left: number, top: number, wants: [number, number] = [3, 3]) => {
      const all = labelRooms(
        new Map([
          ['a', { rect, first: 60, wants: wants[0] }],
          ['b', { rect: { ...rect, left, top }, first: 60, wants: wants[1] }],
        ]),
      )
      return [all.get('a'), all.get('b')]
    }
    expect(rooms(500, 0)).toEqual([
      { lines: 3, width: 116 },
      { lines: 3, width: 116 },
    ])
    // One above the other: the lines are shared; a free table leaves them all to its neighbor.
    expect(rooms(0, 74).map((r) => r?.lines)).toEqual([2, 2])
    expect(rooms(0, 74, [3, 0])[0]).toEqual({ lines: 3, width: 116 })
    // Side by side: narrower while it fits; with less, one short line.
    expect(rooms(102, 0)[0]).toEqual({ lines: 3, width: 100 })
    expect(rooms(70, 0)[0]).toEqual({ lines: 1, width: 60 })
  })

  it('keeps the room for the whole name', () => {
    expect(['7', '103', 'Barra 3', 'Terraza principal'].map(nameWidth)).toEqual([60, 71, 115, 116])
  })

  it('shows an example of every state between the two floors', () => {
    const states = new Set([...exampleSummaries(ROOMS.drawn).values()].map((r) => r.status))
    expect([...states].sort()).toEqual(
      ['check', 'dirty', 'free', 'in_kitchen', 'ready', 'reserved', 'served', 'taking'].sort(),
    )
  })
})
