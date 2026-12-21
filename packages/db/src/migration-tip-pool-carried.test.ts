import { describe, expect, it } from 'vitest'
import { applyMigrations } from './migrate'
import { MIGRATIONS } from './migrations'
import { openDatabase } from './node'
import { LOCAL_TABLES } from './schema'
import { seed } from './testing/utils'

describe('migration 0010: the tip pool days carried from the cloud', () => {
  it('applies after 9 with nothing in it, is local, and what it keeps does not change', () => {
    const db = openDatabase(':memory:')
    applyMigrations(
      db,
      MIGRATIONS.filter((m) => m.version <= 9),
    )
    const { restaurant } = seed(db)
    expect(
      applyMigrations(
        db,
        MIGRATIONS.filter((m) => m.version <= 10),
      ),
    ).toEqual([10])
    expect(LOCAL_TABLES).toContain('tip_pool_carried')
    const insert = db.prepare(
      'INSERT INTO tip_pool_carried (restaurant_id, business_day, pending) VALUES (?, ?, ?)',
    )
    insert.run(restaurant, '2026-12-01', 12_000)
    insert.run(restaurant, '2026-12-02', -2_000)
    // One row per day, never 0, a real day.
    expect(() => insert.run(restaurant, '2026-12-01', 1)).toThrow()
    expect(() => insert.run(restaurant, '2026-12-03', 0)).toThrow()
    expect(() => insert.run(restaurant, '1 dic', 5)).toThrow()
    expect(() => db.prepare('UPDATE tip_pool_carried SET pending = 1').run()).toThrow()
    expect(() => db.prepare('DELETE FROM tip_pool_carried').run()).toThrow()
  })
})
