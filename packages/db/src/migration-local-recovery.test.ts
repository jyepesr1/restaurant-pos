import { newId } from '@pos/core'
import { describe, expect, it } from 'vitest'
import { applyMigrations } from './migrate'
import { MIGRATIONS } from './migrations'
import { openDatabase } from './node'
import { insertIntoTable, insertVersioned, NOW, seed } from './testing/utils'
import { ALL_VERSIONS } from './testing-versions'

// Migration 0005 (task 1.15, second review): who set a temporary password of this PC alone. The
// staff's go up to the cloud when it is reachable; a recovery of `reset-admin` never does.

type Db = ReturnType<typeof openDatabase>

function version4() {
  const db = openDatabase(':memory:')
  applyMigrations(db, MIGRATIONS.slice(0, 4))
  const { restaurant } = seed(db)
  const role = insertVersioned(db, 'roles', restaurant, { name: 'Cajero', system: 1 })
  const person = (email: string, override: string | null) => {
    const id = insertVersioned(db, 'users', restaurant, { name: email, role_id: role })
    insertIntoTable(db, 'user_credentials', {
      user_id: id,
      restaurant_id: restaurant,
      email,
      account_link: 'linked',
      password_hash: 'scrypt$faro',
      password_changed_at: NOW,
      local_override: override,
    })
    return id
  }
  const withOverride = person('ana@spritz.test', 'scrypt$temporal')
  const device = insertVersioned(db, 'devices', restaurant, {
    location_id: String(db.prepare('SELECT id FROM locations LIMIT 1').get()?.id),
    name: 'Caja',
    type: 'register',
  })
  const session = newId()
  insertIntoTable(db, 'sessions', {
    id: session,
    restaurant_id: restaurant,
    user_id: withOverride,
    device_id: device,
    secret_hash: 'h',
    start: NOW,
    last_used: NOW,
  })
  return { db, withOverride, without: person('beto@spritz.test', null), session }
}

const kindOf = (db: Db, id: string) =>
  db.prepare('SELECT local_override_kind AS kind FROM user_credentials WHERE user_id = ?').get(id)
    ?.kind ?? null

describe('migration 0005: where a temporary password of this PC came from', () => {
  it('the ones that existed have no known origin: they stay on this PC; nobody else gets one', () => {
    const { db, withOverride, without } = version4()
    expect(applyMigrations(db)).toEqual(ALL_VERSIONS.filter((v) => v >= 5))
    expect(kindOf(db, withOverride)).toBe('recovery')
    expect(kindOf(db, without)).toBeNull()
    expect(applyMigrations(db)).toEqual([])
  })

  it('only takes staff and recovery', () => {
    const { db, withOverride } = version4()
    applyMigrations(db)
    const set = (kind: string) =>
      db
        .prepare('UPDATE user_credentials SET local_override_kind = ? WHERE user_id = ?')
        .run(kind, withOverride)
    expect(() => set('otra')).toThrow(/CHECK/)
    set('recovery')
    expect(kindOf(db, withOverride)).toBe('recovery')
  })

  it('marks the sessions opened with one: those from before were not marked (0011 does it)', () => {
    const { db, session } = version4()
    applyMigrations(
      db,
      MIGRATIONS.filter((m) => m.version <= 9),
    )
    const mark = () =>
      db.prepare('SELECT local_override AS v FROM sessions WHERE id = ?').get(session)?.v
    expect(mark()).toBe(0)
    const set = (v: number) =>
      db.prepare('UPDATE sessions SET local_override = ? WHERE id = ?').run(v, session)
    expect(() => set(2)).toThrow(/CHECK/)
    set(1)
    expect(mark()).toBe(1)
  })
})
