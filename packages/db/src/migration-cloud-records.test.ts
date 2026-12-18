import { describe, expect, it } from 'vitest'
import { applyMigrations } from './migrate'
import { MIGRATIONS } from './migrations'
import { openDatabase } from './node'
import { LOCAL_TABLES } from './schema'
import { seed } from './testing/utils'

describe('migration 0009: the cloud version of each record', () => {
  it('applies after 6 with nothing in it, and is local to this PC', () => {
    const db = openDatabase(':memory:')
    applyMigrations(
      db,
      MIGRATIONS.filter((m) => m.version <= 6),
    )
    const { restaurant } = seed(db)
    expect(applyMigrations(db)).toContain(9)
    expect(db.prepare('SELECT count(*) AS n FROM cloud_records').get()?.n).toBe(0)
    expect(LOCAL_TABLES).toContain('cloud_records')
    const insert = db.prepare(
      'INSERT INTO cloud_records (restaurant_id, entity, id, version) VALUES (?, ?, ?, ?)',
    )
    insert.run(restaurant, 'products', '01HZY0000000000000000000AA', 3)
    // One row per record, and a version from 1.
    expect(() => insert.run(restaurant, 'products', '01HZY0000000000000000000AA', 4)).toThrow()
    expect(() => insert.run(restaurant, 'products', '01HZY0000000000000000000AB', 0)).toThrow()
  })
})
