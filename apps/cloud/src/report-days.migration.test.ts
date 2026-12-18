import { newId } from '@pos/core'
import { beforeEach, describe, expect, it } from 'vitest'
import { CLOUD_MIGRATIONS } from './migrations'
import { createWorld, flatEvent, type World } from './testing/world'

// Migration 9 (task 1.11c-3): the days that already have events get a row without a summary, per
// location; running that step again changes nothing.

let m: World
beforeEach(async () => {
  m = await createWorld()
})

const backfill = () => {
  const sql = CLOUD_MIGRATIONS.find((x) => x.version === 9)?.sql ?? ''
  const at = sql.indexOf('INSERT INTO report_days')
  if (at < 0) throw new Error('the backfill is not in migration 9')
  return sql.slice(at)
}

describe('the backfill of migration 9', () => {
  it('gives each location’s days with events one row, version 1 and no summary, and only those', async () => {
    const a = await m.newHub()
    const b = await m.newHub(a.restaurantId)
    const send = (h: typeof a, from: number, days: string[]) =>
      m.cloud.receiveEvents(
        h.hub,
        days.flatMap((day, i) => [
          flatEvent(from + i * 2, { business_day: day, sequence: i * 2 + 1 }),
          flatEvent(from + i * 2 + 1, { business_day: day, sequence: i * 2 + 2 }),
        ]) as never,
      )
    await send(a, 100, ['2026-11-02', '2026-11-04'])
    await send(b, 200, ['2026-11-02'])
    // As if the events were there before the table: no rows.
    await m.owner.query('DELETE FROM report_days')
    await m.owner.query(backfill())
    const rows = (
      await m.db.query<{ location_id: string; day: string; version: string; summary: unknown }>(
        `SELECT location_id, business_day::text AS day, version::text, summary FROM report_days
         ORDER BY location_id, business_day`,
      )
    ).rows
    const expected = [
      { location_id: a.hub.locationId, day: '2026-11-02' },
      { location_id: a.hub.locationId, day: '2026-11-04' },
      { location_id: b.hub.locationId, day: '2026-11-02' },
    ].sort((x, y) =>
      x.location_id === y.location_id
        ? x.day.localeCompare(y.day)
        : x.location_id.localeCompare(y.location_id),
    )
    expect(rows.map(({ location_id, day }) => ({ location_id, day }))).toEqual(expected)
    expect(rows.every((r) => r.version === '1' && r.summary === null)).toBe(true)
    // Again: nothing changes (a day with a summary keeps it).
    await m.owner.query(
      `UPDATE report_days SET version = 4, computed_version = 4, summary = '{}'::jsonb`,
    )
    await m.owner.query(backfill())
    const after = (await m.db.query<{ version: string }>('SELECT version::text FROM report_days'))
      .rows
    expect(after).toHaveLength(3)
    expect(after.every((r) => r.version === '4')).toBe(true)
  })

  it('a restaurant with no events gets no rows, and another restaurant’s days stay apart', async () => {
    const lonely = await m.newHub()
    const other = await m.newHub(newId())
    await m.cloud.receiveEvents(other.hub, [flatEvent(1)] as never)
    await m.owner.query('DELETE FROM report_days')
    await m.owner.query(backfill())
    const rows = (
      await m.db.query<{ restaurant_id: string }>('SELECT restaurant_id FROM report_days')
    ).rows
    expect(rows.map((r) => r.restaurant_id)).toEqual([other.restaurantId])
    expect(rows.some((r) => r.restaurant_id === lonely.restaurantId)).toBe(false)
  })
})
