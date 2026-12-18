import { describe, expect, it } from 'vitest'
import { applyMigrations } from './migrate'
import { MIGRATIONS } from './migrations'
import { openDatabase } from './node'
import { insertVersioned, seed } from './testing/utils'

// Edge cases of migration 0006 (task 1.11d): what its CHECKs refuse, that it runs once, and that
// what was already in the database comes through it.

const ULID = (n: number) => String(n).padStart(26, '0')

function migrated() {
  const db = openDatabase(':memory:')
  applyMigrations(db)
  const { restaurant } = seed(db)
  return { db, restaurant }
}

const command = (restaurant: string, over: Record<string, unknown> = {}) => ({
  id: ULID(1),
  restaurant_id: restaurant,
  kind: 'close_sessions',
  data: '{}',
  requested_by: ULID(2),
  requested_by_name: 'Ana',
  issued_at: '2026-12-18T15:00:00.000Z',
  expires_at: '2026-12-18T15:02:00.000Z',
  received_at: '2026-12-18T15:00:01.000Z',
  ...over,
})
const insertCommand = (db: ReturnType<typeof openDatabase>, row: Record<string, unknown>) =>
  db
    .prepare(
      `INSERT INTO remote_commands (id, restaurant_id, kind, data, requested_by, requested_by_name,
         issued_at, expires_at, received_at ${'status' in row ? ', status' : ''})
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ? ${'status' in row ? ', ?' : ''})`,
    )
    .run(
      ...([
        row.id,
        row.restaurant_id,
        row.kind,
        row.data,
        row.requested_by,
        row.requested_by_name,
        row.issued_at,
        row.expires_at,
        row.received_at,
        ...('status' in row ? [row.status] : []),
      ] as never[]),
    )

describe('migration 0006: edges', () => {
  it('runs once: applying again does nothing, and the hash of the file is kept', () => {
    const { db } = migrated()
    expect(applyMigrations(db)).toEqual([])
    expect(db.prepare('SELECT count(*) AS n FROM migrations WHERE version = 6').get()?.n).toBe(1)
    expect(MIGRATIONS.at(5)?.name).toBe('remote_actions')
  })

  it('a command: the id is a 26-character id and the status is one of three; «received» by default', () => {
    const { db, restaurant } = migrated()
    insertCommand(db, command(restaurant))
    expect(db.prepare('SELECT status FROM remote_commands').get()).toEqual({ status: 'received' })
    expect(() => insertCommand(db, command(restaurant, { id: 'corto' }))).toThrow()
    expect(() => insertCommand(db, command(restaurant, { id: ULID(3), status: 'sent' }))).toThrow()
    expect(() =>
      insertCommand(db, command(restaurant, { id: ULID(4), status: 'applied' })),
    ).not.toThrow()
    // The same id twice is refused (the hub applies a command once).
    expect(() => insertCommand(db, command(restaurant))).toThrow()
  })

  it('a command of a restaurant that does not exist is refused', () => {
    const { db } = migrated()
    expect(() => insertCommand(db, command(ULID(99)))).toThrow()
  })

  it('a request only accepts the five authorizable actions and the five statuses', () => {
    const { db, restaurant } = migrated()
    db.exec('PRAGMA foreign_keys = OFF')
    const insert = (id: number, action: string, status = 'pending') =>
      db
        .prepare(
          `INSERT INTO remote_authorizations (id, restaurant_id, session_id, requested_by, device_id,
             action, aggregate_id, event_id, content_hash, summary, created_at, expires_at, status,
             updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, '{}', 'a', 'b', ?, 'c')`,
        )
        .run(ULID(id), restaurant, ULID(1), ULID(2), ULID(3), action, ULID(4), ULID(5), 'h', status)
    for (const [i, action] of [
      'void_sent_item',
      'cancel_order',
      'apply_discount',
      'comp',
      'reassign_table',
    ].entries())
      expect(() => insert(10 + i, action), action).not.toThrow()
    for (const bad of ['void_payment', 'open_register_shift', '', 'COMP'])
      expect(() => insert(30, bad), bad).toThrow()
    for (const [i, status] of ['approved', 'rejected', 'canceled', 'expired'].entries())
      expect(() => insert(40 + i, 'comp', status), status).not.toThrow()
    for (const bad of ['done', 'cancelled', 'received', ''])
      expect(() => insert(60, 'comp', bad), bad).toThrow()
  })

  it('a block reason is stored as is, between 1 and 200 characters; 201 is refused', () => {
    const { db, restaurant } = migrated()
    const role = insertVersioned(db, 'roles', restaurant, { name: 'Mesero', system: 1 })
    const person = insertVersioned(db, 'users', restaurant, { name: 'Luis', role_id: role })
    const set = (reason: string | null) =>
      db.prepare('UPDATE users SET blocked_reason = ? WHERE id = ?').run(reason, person)
    expect(() => set('x')).not.toThrow()
    expect(() => set('x'.repeat(200))).not.toThrow()
    expect(() => set('x'.repeat(201))).toThrow()
    expect(() => set(null)).not.toThrow()
  })

  it('who blocked must be a person that exists', () => {
    const { db, restaurant } = migrated()
    const role = insertVersioned(db, 'roles', restaurant, { name: 'Mesero', system: 1 })
    const person = insertVersioned(db, 'users', restaurant, { name: 'Luis', role_id: role })
    expect(() =>
      db.prepare('UPDATE users SET blocked_by = ? WHERE id = ?').run(ULID(77), person),
    ).toThrow()
    expect(() =>
      db.prepare('UPDATE users SET blocked_by = ? WHERE id = ?').run(person, person),
    ).not.toThrow()
  })

  it('everyone and every approval that existed before come through: nobody blocked, no remote request', () => {
    const db = openDatabase(':memory:')
    applyMigrations(db, MIGRATIONS.slice(0, 5))
    const { restaurant } = seed(db)
    const role = insertVersioned(db, 'roles', restaurant, { name: 'Mesero', system: 1 })
    const ids = [1, 2, 3].map((n) =>
      insertVersioned(db, 'users', restaurant, { name: `Persona ${n}`, role_id: role }),
    )
    applyMigrations(db)
    const rows = db
      .prepare('SELECT id, name, blocked_at, blocked_by, blocked_reason FROM users')
      .all()
    expect(rows).toHaveLength(3)
    expect(
      rows.every(
        (r) => r.blocked_at === null && r.blocked_by === null && r.blocked_reason === null,
      ),
    ).toBe(true)
    expect(rows.map((r) => String(r.id)).sort()).toEqual([...ids].sort())
    expect(db.prepare('SELECT count(*) AS n FROM remote_commands').get()?.n).toBe(0)
    expect(db.prepare('SELECT count(*) AS n FROM remote_authorizations').get()?.n).toBe(0)
  })
})
