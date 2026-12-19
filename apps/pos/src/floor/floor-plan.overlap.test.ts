import { describe, expect, it } from 'vitest'
import {
  type FloorPlanTable,
  overlappingTables,
  overlapWarning,
  type ZoneDraft,
} from './floor-plan'

// The warning for tables drawn one on top of another (closing of phase 1): geometry in cm, turned
// around the center, round tables that look the same turned, and touching edges that do not count.

let n = 0
const table = (name: string, fields: Partial<FloorPlanTable> = {}): FloorPlanTable => ({
  id: `T${++n}`.padEnd(26, '0'),
  fresh: true,
  name,
  shape: 'square',
  capacity: 4,
  active: true,
  x: 0,
  y: 0,
  width: 100,
  height: 100,
  rotation: 0,
  ...fields,
})
const zone = (...tables: FloorPlanTable[]): ZoneDraft => ({
  id: 'Z'.padEnd(26, '0'),
  fresh: true,
  name: 'Salón',
  level: 1,
  position: 0,
  active: true,
  tables,
  elements: [],
})

describe('overlappingTables', () => {
  it('apart, or touching along an edge, are not overlapping', () => {
    expect(overlappingTables(zone(table('1'), table('2', { x: 200 })))).toEqual([])
    expect(overlappingTables(zone(table('1'), table('2', { x: 100 })))).toEqual([])
    expect(overlappingTables(zone(table('1'), table('2', { x: 100, y: 100 })))).toEqual([])
  })

  it('a sliver of 1 cm is tolerated (a drawing, not a blueprint); 2 cm is a warning', () => {
    expect(overlappingTables(zone(table('1'), table('2', { x: 99 })))).toEqual([])
    expect(overlappingTables(zone(table('1'), table('2', { x: 98 })))).toEqual([['1', '2']])
  })

  it('one inside the other, and identical tables, overlap', () => {
    expect(
      overlappingTables(zone(table('1'), table('2', { x: 20, y: 20, width: 40, height: 40 }))),
    ).toEqual([['1', '2']])
    expect(overlappingTables(zone(table('1'), table('2')))).toEqual([['1', '2']])
  })

  it('archived tables do not count, and a single table has nobody to overlap', () => {
    expect(overlappingTables(zone(table('1'), table('2', { active: false })))).toEqual([])
    expect(overlappingTables(zone(table('1')))).toEqual([])
    expect(overlappingTables(zone())).toEqual([])
  })

  it('turning a long table 90° makes it reach where it did not (rotates around its center)', () => {
    // 200 × 40 at the origin: it occupies x 0–200, y 0–40. Another table under it, at y 100.
    const long = table('1', { width: 200, height: 40 })
    const below = table('2', { x: 80, y: 100, width: 40, height: 40 })
    expect(overlappingTables(zone(long, below))).toEqual([])
    // Turned 90° around its center (100, 20) it occupies x 80–120, y −80–120: now it reaches it.
    expect(overlappingTables(zone({ ...long, rotation: 90 }, below))).toEqual([['1', '2']])
    // 180° is the same box as 0°.
    expect(overlappingTables(zone({ ...long, rotation: 180 }, below))).toEqual([])
  })

  it('45° makes the box of a square bigger by √2: a neighbor that was apart now touches it', () => {
    const a = table('1')
    // The square's diagonal box spans 141 cm around its center (50): −20.7 to 120.7.
    const near = table('2', { x: 110 })
    expect(overlappingTables(zone(a, near))).toEqual([])
    expect(overlappingTables(zone({ ...a, rotation: 45 }, near))).toEqual([['1', '2']])
  })

  it('a round table does not grow when turned', () => {
    const a = table('1', { shape: 'round' })
    const near = table('2', { x: 110 })
    expect(overlappingTables(zone({ ...a, rotation: 45 }, near))).toEqual([])
    expect(overlappingTables(zone({ ...a, rotation: 45 }, { ...near, rotation: 0 }))).toEqual([])
  })

  it('reports every pair once, in the order of the tables', () => {
    const a = table('1')
    const b = table('2', { x: 10 })
    const c = table('3', { x: 20 })
    const far = table('4', { x: 500 })
    expect(overlappingTables(zone(a, b, c, far))).toEqual([
      ['1', '2'],
      ['1', '3'],
      ['2', '3'],
    ])
  })
})

describe('overlapWarning', () => {
  it('nothing to say without overlaps', () => {
    expect(overlapWarning(zone(table('1'), table('2', { x: 300 })))).toBeNull()
  })

  it('names the first pair, and counts the rest', () => {
    expect(overlapWarning(zone(table('3'), table('4', { x: 10 })))).toBe(
      'La mesa 3 y la 4 quedan una encima de otra: sepáralas para que se vean bien en el salón.',
    )
    const w = overlapWarning(zone(table('1'), table('2', { x: 10 }), table('3', { x: 20 })))
    expect(w).toContain('La mesa 1 y la 2 quedan una encima de otra (y 2 más)')
  })
})
