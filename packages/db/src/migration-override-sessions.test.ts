import { newId } from '@pos/core'
import { describe, expect, it } from 'vitest'
import { applyMigrations } from './migrate'
import { MIGRATIONS } from './migrations'
import { openDatabase } from './node'
import { insertIntoTable, insertVersioned, NOW, seed } from './testing/utils'

// Migration 0011 (task 1.15, fourth review): the sessions open from before 0005 of someone with a
// temporary password of this PC are marked, so forgetting that password closes them.

const LATER = '2026-11-20T10:00:00.000Z'

function version4() {
  const db = openDatabase(':memory:')
  applyMigrations(db, MIGRATIONS.slice(0, 4))
  const { restaurant } = seed(db)
  const role = insertVersioned(db, 'roles', restaurant, { name: 'Cajero', system: 1 })
  const device = insertVersioned(db, 'devices', restaurant, {
    location_id: String(db.prepare('SELECT id FROM locations LIMIT 1').get()?.id),
    name: 'Caja',
    type: 'register',
  })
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
  const session = (userId: string, start = NOW, closed: string | null = null) => {
    const id = newId()
    insertIntoTable(db, 'sessions', {
      id,
      restaurant_id: restaurant,
      user_id: userId,
      device_id: device,
      secret_hash: 'h',
      start,
      last_used: start,
      closed_at: closed,
    })
    return id
  }
  return { db, person, session }
}

const mark = (db: ReturnType<typeof openDatabase>, id: string) =>
  db.prepare('SELECT local_override AS v FROM sessions WHERE id = ?').get(id)?.v

describe('migration 0011: sessions from before 0005', () => {
  it('updating from version 4: the open sessions of whoever has a temporary password are marked', () => {
    const { db, person, session } = version4()
    const ana = person('ana@spritz.test', 'scrypt$temporal')
    const beto = person('beto@spritz.test', null)
    const open = session(ana)
    const closed = session(ana, NOW, NOW)
    const other = session(beto)
    applyMigrations(db, MIGRATIONS, () => LATER)
    expect(mark(db, open)).toBe(1)
    expect(mark(db, closed)).toBe(0)
    expect(mark(db, other)).toBe(0)
  })

  it('a hub already past 0005: what was opened after it keeps its own mark', () => {
    const { db, person, session } = version4()
    const ana = person('ana@spritz.test', 'scrypt$temporal')
    applyMigrations(
      db,
      MIGRATIONS.filter((m) => m.version <= 9),
      () => NOW,
    )
    // Opened after 0005 with the real password (the hub marks those opened with the temporary).
    const after = session(ana, LATER)
    applyMigrations(db, MIGRATIONS, () => LATER)
    expect(mark(db, after)).toBe(0)
  })

  it('applies once', () => {
    const { db } = version4()
    applyMigrations(db)
    expect(applyMigrations(db)).toEqual([])
  })
})
