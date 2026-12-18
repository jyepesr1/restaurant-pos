import { describe, expect, it } from 'vitest'
import { applyMigrations } from './migrate'
import { MIGRATIONS } from './migrations'
import { openDatabase } from './node'
import { insertVersioned, seed } from './testing/utils'
import { ALL_VERSIONS } from './testing-versions'

// Migration 0006 (task 1.11d): blocking a person, and the panel's commands and remote
// authorization requests as they reach the register PC.

describe('migration 0006: remote actions', () => {
  it('adds the block to users and its two local tables; a reason is 1 to 200 characters', () => {
    const db = openDatabase(':memory:')
    applyMigrations(db, MIGRATIONS.slice(0, 5))
    const { restaurant } = seed(db)
    const role = insertVersioned(db, 'roles', restaurant, { name: 'Mesero', system: 1 })
    const person = insertVersioned(db, 'users', restaurant, { name: 'Luis', role_id: role })
    expect(applyMigrations(db)).toEqual(ALL_VERSIONS.filter((v) => v >= 6))
    // Whoever existed is not blocked.
    expect(db.prepare('SELECT blocked_at FROM users WHERE id = ?').get(person)).toEqual({
      blocked_at: null,
    })
    expect(() =>
      db.prepare("UPDATE users SET blocked_reason = '' WHERE id = ?").run(person),
    ).toThrow()
    const columns = db
      .prepare('PRAGMA table_info(users)')
      .all()
      .map((c) => String(c.name))
    expect(columns).toEqual(expect.arrayContaining(['blocked_at', 'blocked_by', 'blocked_reason']))
    for (const table of ['remote_commands', 'remote_authorizations'])
      expect(db.prepare('SELECT 1 FROM sqlite_master WHERE name = ?').get(table)).toBeTruthy()
    const check = db.prepare("SELECT sql FROM sqlite_master WHERE name = 'users'").get() as {
      sql: string
    }
    expect(check.sql).toMatch(/blocked_reason.*BETWEEN 1 AND 200/s)
    const auth = db
      .prepare('PRAGMA table_info(authorizations)')
      .all()
      .map((c) => String(c.name))
    expect(auth).toContain('remote_request_id')
  })
})
