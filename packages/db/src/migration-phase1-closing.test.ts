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

describe('migration 0011: several conflicts per event, one of each type', () => {
  it('keeps the conflicts there were; an event takes one of each type, sold_out included', () => {
    const { db } = version4()
    applyMigrations(
      db,
      MIGRATIONS.filter((m) => m.version <= 9),
    )
    const restaurant = String(db.prepare('SELECT id FROM restaurants').get()?.id)
    const event = newId()
    const add = (type: string, id = newId()) =>
      db
        .prepare(
          `INSERT INTO conflicts (id, restaurant_id, type, event_id, aggregate_id, description, detected_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(id, restaurant, type, event, newId(), 'algo', NOW)
    const old = newId()
    add('table_locked', old)
    expect(() => add('price_mismatch')).toThrow(/UNIQUE/)
    applyMigrations(db)
    expect(db.prepare('SELECT id, type FROM conflicts').all()).toEqual([
      { id: old, type: 'table_locked' },
    ])
    add('price_mismatch')
    add('sold_out')
    expect(() => add('price_mismatch')).toThrow(/UNIQUE/)
    expect(() => add('otro')).toThrow(/CHECK/)
    expect(db.prepare('SELECT count(*) AS n FROM conflicts').get()?.n).toBe(3)
    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([])
  })
})
