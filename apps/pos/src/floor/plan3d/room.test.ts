import { describe, expect, it } from 'vitest'
import { exampleSummaries, ROOMS } from '../../mockups/floor3d-rooms'
import type { FloorPlace, TableSummary } from '../TablesView'
import { roomOf } from './room'

const place: FloorPlace = ROOMS.drawn
const ZONE = 'd-room'
const summaries = exampleSummaries(place)
const id = (name: string) => place.tables.find((t) => t.name === name)?.id as string
const withTable = (name: string, extra: Partial<TableSummary>) =>
  new Map(summaries).set(id(name), { ...(summaries.get(id(name)) as TableSummary), ...extra })

describe('what the 3D plan draws of a zone (ADR-025)', () => {
  it('takes only the zone on view, with a look for each of its tables', () => {
    const room = roomOf(place, ZONE, summaries, false)
    expect(room.tables.every((t) => t.zoneId === ZONE)).toBe(true)
    expect(room.elements.every((e) => e.zoneId === ZONE)).toBe(true)
    expect(Object.keys(room.looks)).toEqual(room.tables.map((t) => t.id))
  })

  it('does not change when only the time, the total or the waiter do', () => {
    const before = JSON.stringify(roomOf(place, ZONE, summaries, false))
    const later = withTable('7', { minutes: 36, total: 200_000, waiter: 'Otra persona' })
    expect(JSON.stringify(roomOf(place, ZONE, later, false))).toBe(before)
    for (const change of [{ guests: 1 }, { status: 'served' as const }, { delay: 'late' as const }])
      expect(JSON.stringify(roomOf(place, ZONE, withTable('7', change), false))).not.toBe(before)
  })

  it('rings a late table with or without the kitchen’s minutes (the panel does not have them)', () => {
    const ring = (extra: Partial<TableSummary>) =>
      roomOf(place, ZONE, withTable('7', extra), false).looks[id('7')]?.ring
    expect(ring({ delay: 'very_late', kitchenMinutes: 30 })).toBe('warning')
    expect(ring({ delay: 'very_late', kitchenMinutes: null })).toBe('warning')
    expect(ring({ delay: 'late', kitchenMinutes: null })).toBe('progress')
    expect(ring({ delay: 'on_time' })).toBeNull()
    // The group's delay is said once, on its main table.
    expect(ring({ delay: 'late', mergedIntoTable: '4' })).toBeNull()
  })

  it('joins merged tables of the zone, and none whose main table is in another one', () => {
    const main = summaries.get(id('13')) as TableSummary
    const zoneOf = (t: string) => place.tables.find((x) => x.id === t)?.zoneId as string
    const here = roomOf(place, zoneOf(id('13')), summaries, false)
    expect(here.joins).toEqual([[id('13'), id('14')]])
    expect(here.looks[id('14')]?.group).toEqual([id('13'), id('14')])
    const moved: FloorPlace = {
      ...place,
      tables: place.tables.map((t) => (t.id === id('13') ? { ...t, zoneId: 'other' } : t)),
    }
    expect(main.orders).toHaveLength(1)
    expect(roomOf(moved, zoneOf(id('14')), summaries, false).joins).toEqual([])
  })

  it('has a floor to draw in a zone without tables', () => {
    const { box, tables } = roomOf(place, 'nothing-here', summaries, false)
    expect(tables).toEqual([])
    expect(box.width).toBeGreaterThan(0)
  })
})
