import { describe, expect, it } from 'vitest'
import { exampleSummaries, ROOMS } from '../../mockups/floor3d-rooms'
import { gapAround, labelRoom, overlap, roomyScale, seatsOf, tappable } from './layout'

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

  it('gives a label only the lines and the width that do not touch the next one', () => {
    const rect = { left: 0, top: 0, width: 80, height: 60 }
    const below = { ...rect, top: 80 }
    const beside = (left: number) => ({ ...rect, left })
    expect(labelRoom(rect, [rect])).toEqual({ lines: 4, width: 116 })
    expect(labelRoom(rect, [rect, below])).toEqual({ lines: 2, width: 116 })
    // Side by side: with room for the time and the total, narrower; with less, only the number.
    expect(labelRoom(rect, [rect, beside(95)])).toEqual({ lines: 4, width: 90 })
    expect(labelRoom(rect, [rect, beside(85)]).lines).toBe(0)
  })

  it('shows an example of every state between the two floors', () => {
    const states = new Set([...exampleSummaries(ROOMS.drawn).values()].map((r) => r.status))
    expect([...states].sort()).toEqual(
      ['check', 'dirty', 'free', 'in_kitchen', 'ready', 'reserved', 'served', 'taking'].sort(),
    )
  })
})
