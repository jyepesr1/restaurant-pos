import { describe, expect, it } from 'vitest'
import { applyMigrations } from './migrate'
import { MIGRATIONS } from './migrations'
import { openDatabase } from './node'

// Migrations numbered with gaps (task 1.11b): each missing one is applied once when it arrives,
// whatever is already applied after it.

const tables = (db: ReturnType<typeof openDatabase>) =>
  db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
    .all()
    .map((r) => String(r.name))

describe('migrations with gaps', () => {
  it('a repeated number is refused', () => {
    const db = openDatabase(':memory:')
    expect(() =>
      applyMigrations(db, [
        { version: 1, name: 'a', sql: 'SELECT 1;' },
        { version: 1, name: 'b', sql: 'SELECT 1;' },
      ]),
    ).toThrow(/numbered/)
    expect(() => applyMigrations(db, [{ version: 0, name: 'zero', sql: 'SELECT 1;' }])).toThrow(
      /numbered/,
    )
    expect(() => applyMigrations(db, [{ version: 1.5, name: 'half', sql: 'SELECT 1;' }])).toThrow(
      /numbered/,
    )
  })

  it('the real list applies on a database that had 1-6 and 9, and then gets the ones in between once', () => {
    const real = MIGRATIONS.map((m) => m.version)
    // A PC that had 1-6 and 9 (task 1.11b) gets 8 (and what came after 9) once.
    const missing = real.filter((v) => v > 6 && v !== 9)
    const db = openDatabase(':memory:')
    const without = MIGRATIONS.filter((m) => !missing.includes(m.version))
    applyMigrations(db, without)
    // Nothing was applied twice and the later tables exist.
    expect(tables(db)).toContain('cloud_records')
    const applied = applyMigrations(db)
    expect(applied).toEqual(missing)
    expect(applyMigrations(db)).toEqual([])
    const rows = db.prepare('SELECT version FROM migrations ORDER BY version').all()
    expect(rows.map((r) => Number(r.version))).toEqual(real)
  })

  it('an edited migration is detected even when it is not the last one applied', () => {
    const db = openDatabase(':memory:')
    const one = { version: 1, name: 'uno', sql: 'CREATE TABLE a (x INTEGER) STRICT;' }
    const three = { version: 3, name: 'tres', sql: 'CREATE TABLE c (x INTEGER) STRICT;' }
    applyMigrations(db, [one, three])
    expect(() =>
      applyMigrations(db, [{ ...one, sql: 'CREATE TABLE a (x INTEGER, y TEXT) STRICT;' }, three]),
    ).toThrow()
    expect(() =>
      applyMigrations(db, [one, { ...three, sql: 'CREATE TABLE c (z INTEGER) STRICT;' }]),
    ).toThrow()
  })

  it('a database with a number this app does not know (newer, with a gap) is refused', () => {
    const db = openDatabase(':memory:')
    const one = { version: 1, name: 'uno', sql: 'CREATE TABLE a (x INTEGER) STRICT;' }
    const three = { version: 3, name: 'tres', sql: 'CREATE TABLE c (x INTEGER) STRICT;' }
    applyMigrations(db, [one, three])
    expect(() => applyMigrations(db, [one])).toThrow(/newer than this app/)
  })

  it('a late migration that fails leaves the later ones in place and is tried again next time', () => {
    const db = openDatabase(':memory:')
    const one = { version: 1, name: 'uno', sql: 'CREATE TABLE a (x INTEGER) STRICT;' }
    const three = { version: 3, name: 'tres', sql: 'CREATE TABLE c (x INTEGER) STRICT;' }
    applyMigrations(db, [one, three])
    const broken = {
      version: 2,
      name: 'dos',
      sql: 'CREATE TABLE b (x INTEGER) STRICT; SELECT * FROM nope;',
    }
    expect(() => applyMigrations(db, [one, broken, three])).toThrow()
    expect(tables(db)).not.toContain('b')
    const fixed = { version: 2, name: 'dos', sql: 'CREATE TABLE b (x INTEGER) STRICT;' }
    expect(applyMigrations(db, [one, fixed, three])).toEqual([2])
  })
})
