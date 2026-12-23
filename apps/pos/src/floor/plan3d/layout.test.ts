import { describe, expect, it } from 'vitest'
import { exampleSummaries, ROOMS } from '../../mockups/floor3d-rooms'
import {
  gapAround,
  labelRooms,
  nameWidth,
  overlap,
  roomyScale,
  seatsOf,
  tappable,
  untangled,
} from './layout'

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
    const rect = { left: 500, top: 500, width: 80, height: 60 }
    const rooms = (left: number, top: number, wants: [number, number] = [3, 3]) => {
      const all = labelRooms(
        new Map([
          ['a', { rect, first: 60, wants: wants[0] }],
          [
            'b',
            { rect: { ...rect, left: 500 + left, top: 500 + top }, first: 60, wants: wants[1] },
          ],
        ]),
        { width: 2000, height: 2000 },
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

  it('never lets a label out of the drawing', () => {
    const at = (top: number) =>
      labelRooms(
        new Map([['a', { rect: { left: 60, top, width: 80, height: 48 }, first: 60, wants: 3 }]]),
        { width: 200, height: 300 },
      ).get('a')?.lines
    expect([at(120), at(10), at(0), at(250)]).toEqual([3, 1, 0, 0])
  })

  it('separates the buttons of tables that only touch in perspective', () => {
    const [a, b] = [
      { left: 0, top: 0, width: 50, height: 90 },
      { left: 40, top: 5, width: 50, height: 90 },
    ]
    const apart = [
      ...untangled(
        new Map([
          ['a', a],
          ['b', b],
        ]),
      ).values(),
    ]
    expect(overlap(apart[0] as never, apart[1] as never, 0.01)).toBe(false)
    expect(apart[0]).toMatchObject({ left: 5, width: 40, height: 90 })
    // One on top of the other on the plan: nothing to separate.
    const same = new Map([
      ['a', a],
      ['b', { ...a, left: 10 }],
    ])
    expect(untangled(same)).toEqual(same)
  })

  it('keeps the room for the whole name', () => {
    expect(nameWidth('7')).toBe(60)
    expect(nameWidth('103')).toBeGreaterThan(69)
    // Its two lines: «Terraza» and «principal»; «TERRAZA» and «PRINCIPAL 10».
    expect(nameWidth('Terraza principal')).toBe(38 + 72)
    expect(nameWidth('TERRAZA PRINCIPAL 10')).toBe(38 + 90 + 4 + 16)
    expect(nameWidth('TERRAZAPRINCIPAL10')).toBeGreaterThan(38 + 90)
  })

  it('shows an example of every state between the two floors', () => {
    const states = new Set([...exampleSummaries(ROOMS.drawn).values()].map((r) => r.status))
    expect([...states].sort()).toEqual(
      ['check', 'dirty', 'free', 'in_kitchen', 'ready', 'reserved', 'served', 'taking'].sort(),
    )
  })
})
