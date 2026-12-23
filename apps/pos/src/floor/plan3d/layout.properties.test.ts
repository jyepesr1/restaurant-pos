import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import {
  LABEL,
  type LabelRoom,
  labelRooms,
  overlap,
  type Rect,
  roomyScale,
  seatsOf,
} from './layout'
import { labelRect } from './testing'

// Properties of the pure geometry of the 3D plan (ADR-025), for any table and any screen.

const table = fc.record({
  shape: fc.constantFrom('square', 'round', 'rectangular', 'bar' as const),
  width: fc.integer({ min: 20, max: 1000 }),
  height: fc.integer({ min: 20, max: 1000 }),
  capacity: fc.integer({ min: 1, max: 100 }),
})

describe('seats', () => {
  it('one per place, finite, with a positive width and a unit vector outwards', () => {
    fc.assert(
      fc.property(table, fc.integer({ min: -5, max: 30 }), (t, offset) => {
        const seats = seatsOf(t as never, offset)
        expect(seats).toHaveLength(t.capacity)
        for (const s of seats) {
          expect(Number.isFinite(s.x + s.y)).toBe(true)
          expect(s.width).toBeGreaterThan(0)
          expect(s.width).toBeLessThanOrEqual(42)
          expect(Math.hypot(s.outX, s.outY)).toBeCloseTo(1)
        }
      }),
    )
  })

  it('no two chairs in the same place', () => {
    fc.assert(
      fc.property(table, (t) => {
        const seats = seatsOf(t as never, 10)
        const places = new Set(seats.map((s) => `${s.x.toFixed(3)},${s.y.toFixed(3)}`))
        expect(places.size).toBe(t.capacity)
      }),
    )
  })

  it('none without capacity', () => {
    for (const capacity of [0, -1])
      expect(seatsOf({ shape: 'square', width: 80, height: 80, capacity }, 10)).toEqual([])
  })
})

const rect = fc.record({
  left: fc.integer({ min: 0, max: 1500 }),
  top: fc.integer({ min: 0, max: 1500 }),
  width: fc.integer({ min: 20, max: 160 }),
  height: fc.integer({ min: 20, max: 160 }),
})

describe('room for the plan and its labels', () => {
  it('a scale that separates every target and first line that could be separated', () => {
    fc.assert(
      fc.property(fc.array(rect, { maxLength: 25 }), (rects) => {
        const s = roomyScale(rects)
        expect(s).toBeGreaterThanOrEqual(1)
        expect(Number.isFinite(s)).toBe(true)
        const grown = (r: Rect) => {
          const [width, height] = [Math.max(LABEL.short, r.width * s), Math.max(48, r.height * s)]
          return {
            left: (r.left + r.width / 2) * s - width / 2,
            top: (r.top + r.height / 2) * s - height / 2,
            width,
            height,
          }
        }
        for (const [i, a] of rects.entries())
          for (const b of rects.slice(i + 1))
            if (!overlap(a, b, -0.5)) expect(overlap(grown(a), grown(b), 0.01)).toBe(false)
      }),
    )
  })

  it('the lines and width of two neighbors never make their labels cover each other', () => {
    // Targets that fit a finger and whose first lines already stay apart.
    const target = fc.record({
      left: fc.integer({ min: 0, max: 600 }),
      top: fc.integer({ min: 0, max: 600 }),
      width: fc.constant(60),
      height: fc.integer({ min: 48, max: 140 }),
      wants: fc.integer({ min: 0, max: 4 }),
    })
    fc.assert(
      fc.property(fc.array(target, { minLength: 2, maxLength: 8 }), (rects) => {
        fc.pre(rects.every((a, i) => rects.slice(i + 1).every((b) => !overlap(a, b, 0))))
        const rooms = labelRooms(
          new Map(rects.map((r, i) => [String(i), { rect: r, first: 60, wants: r.wants }])),
          { width: 2000, height: 2000 },
        )
        const labels = rects.map((r, i) => labelRect(r, rooms.get(String(i)) as LabelRoom))
        for (const [i, a] of labels.entries())
          for (const b of labels.slice(i + 1)) expect(overlap(a, b, 0.01)).toBe(false)
      }),
      { numRuns: 3000 },
    )
  })

  it('handles 120 targets quickly', () => {
    const rects = Array.from({ length: 120 }, (_, i) => ({
      left: (i % 12) * 30,
      top: Math.floor(i / 12) * 30,
      width: 20,
      height: 20,
    }))
    const scale = roomyScale(rects)
    expect(scale).toBeGreaterThan(1.9)
    const all = new Map(rects.map((r, i) => [String(i), { rect: r, first: 60, wants: 4 }]))
    expect(labelRooms(all, { width: 2000, height: 2000 }).size).toBe(120)
  })
})
