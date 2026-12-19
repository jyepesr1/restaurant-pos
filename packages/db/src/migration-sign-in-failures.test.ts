import { newId } from '@pos/core'
import { describe, expect, it } from 'vitest'
import { applyMigrations } from './migrate'
import { MIGRATIONS } from './migrations'
import { openDatabase } from './node'
import { seed } from './testing/utils'

// Migration 0008 (task «Caja y dinero»): the failed sign-ins of this PC, so the register can warn
// about them. Only appended; what was typed is never kept.

describe('migration 0008: sign-in failures', () => {
  it('applies after 0006 (with the gap of 7) and the rows are only appended', () => {
    const db = openDatabase(':memory:')
    applyMigrations(db, MIGRATIONS.slice(0, 6))
    const { restaurant } = seed(db)
    expect(applyMigrations(db)).toEqual(MIGRATIONS.map((m) => m.version).filter((v) => v > 6))
    const insert = (fields: Record<string, unknown> = {}) => {
      const row = {
        restaurant_id: restaurant,
        id: newId(),
        at: '2026-10-24T20:00:00.000Z',
        business_day: '2026-10-24',
        kind: 'pin',
        user_id: null,
        label: 'Ana',
        device_id: null,
        locked: 0,
        ...fields,
      }
      const columns = Object.keys(row)
      db.prepare(
        `INSERT INTO sign_in_failures (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`,
      ).run(...(Object.values(row) as never[]))
      return row.id
    }
    const id = insert()
    expect(() => insert({ id })).toThrow(/no se reemplazan|UNIQUE/)
    expect(() => insert({ kind: 'otro' })).toThrow()
    expect(() => insert({ label: '' })).toThrow()
    expect(() => insert({ locked: 2 })).toThrow()
    expect(() => insert({ business_day: 'ayer' })).toThrow()
    expect(() => db.prepare('UPDATE sign_in_failures SET locked = 1').run()).toThrow(
      /no se modifican/,
    )
    expect(() => db.prepare('DELETE FROM sign_in_failures').run()).toThrow(/no se borran/)
    expect(db.prepare('SELECT count(*) AS n FROM sign_in_failures').get()).toEqual({ n: 1 })
  })
})
