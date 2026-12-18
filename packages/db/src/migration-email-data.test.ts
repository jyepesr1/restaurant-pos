import { newId } from '@pos/core'
import { describe, expect, it } from 'vitest'
import { applyMigrations } from './migrate'
import { MIGRATIONS } from './migrations'
import { openDatabase } from './node'
import { insertIntoTable, insertVersioned, NOW, seed } from './testing/utils'

// Migration 0004 over a database with the data of version 3 (task 1.15, ADR-019): what it keeps,
// what it clears, and what still holds afterwards.

type Db = ReturnType<typeof openDatabase>

function version3() {
  const db = openDatabase(':memory:')
  applyMigrations(db, MIGRATIONS.slice(0, 3))
  const { restaurant } = seed(db)
  return { db, restaurant }
}

function person(
  db: Db,
  restaurant: string,
  roleId: string,
  name: string,
  cred: Record<string, string | number | null>,
  active = 1,
) {
  const id = insertVersioned(db, 'users', restaurant, { name, role_id: roleId, active })
  insertIntoTable(db, 'user_credentials', {
    user_id: id,
    restaurant_id: restaurant,
    ...cred,
  })
  return id
}

const row = (db: Db, id: string) =>
  db.prepare('SELECT * FROM user_credentials WHERE user_id = ?').get(id)

const TABLES_WITH_DATA = ['users', 'roles', 'user_credentials', 'restaurants'] as const
const counts = (db: Db) =>
  Object.fromEntries(
    TABLES_WITH_DATA.map((t) => [t, Number(db.prepare(`SELECT count(*) AS n FROM ${t}`).get()?.n)]),
  )

describe('migration 0004 over data from 0003', () => {
  it('loses no rows and keeps every password hash, PIN and flag of the active and the archived', () => {
    const { db, restaurant } = version3()
    const role = insertVersioned(db, 'roles', restaurant, { name: 'Mesero', system: 1 })
    const waiters = Array.from({ length: 5 }, (_, i) =>
      person(db, restaurant, role, `Mesero ${i}`, {
        pin_hash: `scrypt$pin${i}`,
        pin_generated_at: NOW,
      }),
    )
    const archived = person(
      db,
      restaurant,
      role,
      'Antiguo',
      { pin_hash: 'scrypt$old', pin_generated_at: NOW, current: 0 },
      0,
    )
    const cashier = person(db, restaurant, role, 'Caja', {
      pin_hash: 'scrypt$pincaja',
      pin_generated_at: NOW,
      username: 'caja',
      password_hash: 'scrypt$passcaja',
      password_changed_at: NOW,
    })
    const before = counts(db)
    expect(applyMigrations(db, MIGRATIONS.slice(0, 4))).toEqual([4])
    expect(counts(db)).toEqual(before)
    for (const [i, id] of waiters.entries())
      expect(row(db, id)).toMatchObject({
        pin_hash: `scrypt$pin${i}`,
        pin_generated_at: NOW,
        email: null,
        account_link: 'local',
      })
    expect(row(db, archived)).toMatchObject({ pin_hash: 'scrypt$old', current: 0 })
    expect(row(db, cashier)).toMatchObject({
      username: 'caja',
      password_hash: 'scrypt$passcaja',
      password_changed_at: NOW,
      pin_hash: null,
      pin_generated_at: null,
    })
    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([])
    expect(db.prepare('PRAGMA integrity_check').get()).toMatchObject({ integrity_check: 'ok' })
  })

  it('applying it twice is a no-op, and an empty 0003 database migrates', () => {
    const { db } = version3()
    expect(applyMigrations(db, MIGRATIONS.slice(0, 4))).toEqual([4])
    expect(applyMigrations(db, MIGRATIONS.slice(0, 4))).toEqual([])
    const empty = openDatabase(':memory:')
    applyMigrations(empty, MIGRATIONS.slice(0, 3))
    expect(applyMigrations(empty, MIGRATIONS.slice(0, 4))).toEqual([4])
  })

  it('accepts many people without PIN, but two with the same PIN still collide', () => {
    const { db, restaurant } = version3()
    const role = insertVersioned(db, 'roles', restaurant, { name: 'Rol' })
    applyMigrations(db)
    const withEmail = (n: number) =>
      person(db, restaurant, role, `P${n}`, {
        email: `p${n}@spritz.co`,
        account_link: 'pending',
        password_hash: 'scrypt$x',
        password_changed_at: NOW,
      })
    for (let n = 0; n < 6; n++) withEmail(n)
    expect(
      Number(
        db.prepare('SELECT count(*) AS n FROM user_credentials WHERE pin_hash IS NULL').get()?.n,
      ),
    ).toBe(6)
    person(db, restaurant, role, 'A', { pin_hash: 'scrypt$same', pin_generated_at: NOW })
    expect(() =>
      person(db, restaurant, role, 'B', { pin_hash: 'scrypt$same', pin_generated_at: NOW }),
    ).toThrow(/UNIQUE/)
    // An archived person's PIN is free to use again.
    const gone = person(
      db,
      restaurant,
      role,
      'C',
      { pin_hash: 'scrypt$freed', pin_generated_at: NOW },
      1,
    )
    db.prepare('UPDATE users SET active = 0 WHERE id = ?').run(gone)
    expect(() =>
      person(db, restaurant, role, 'D', { pin_hash: 'scrypt$freed', pin_generated_at: NOW }),
    ).not.toThrow()
    // A PIN without its date, or the date without the PIN, is not valid.
    expect(() =>
      person(db, restaurant, role, 'E', { pin_hash: 'scrypt$halfway', pin_generated_at: null }),
    ).toThrow(/CHECK/)
  })

  it('email is unique among active people of a restaurant; an archived person frees theirs; reactivating into a taken one fails', () => {
    const { db, restaurant } = version3()
    const role = insertVersioned(db, 'roles', restaurant, { name: 'Rol' })
    applyMigrations(db)
    const mk = (email: string, active = 1) =>
      person(
        db,
        restaurant,
        role,
        email,
        { email, account_link: 'linked', password_hash: 'scrypt$x', password_changed_at: NOW },
        active,
      )
    const first = mk('dueno@spritz.co')
    expect(() => mk('dueno@spritz.co')).toThrow(/UNIQUE/)
    db.prepare('UPDATE users SET active = 0 WHERE id = ?').run(first)
    expect(row(db, first)?.current).toBe(0)
    const second = mk('dueno@spritz.co')
    expect(second).not.toBe(first)
    // The trigger carries the credential: reactivating the first now collides with the second.
    expect(() => db.prepare('UPDATE users SET active = 1 WHERE id = ?').run(first)).toThrow(
      /UNIQUE/,
    )
  })

  it('the same email in two restaurants is fine (one person, two restaurants)', () => {
    const { db, restaurant } = version3()
    applyMigrations(db)
    const other = newId()
    insertVersioned(db, 'restaurants', other, { name: 'Otro', config: '{}' }, other)
    const roleA = insertVersioned(db, 'roles', restaurant, { name: 'Rol' })
    const roleB = insertVersioned(db, 'roles', other, { name: 'Rol' })
    const cred = {
      email: 'contadora@estudio.co',
      account_link: 'linked',
      password_hash: 'scrypt$same',
      password_changed_at: NOW,
    }
    const a = person(db, restaurant, roleA, 'Contadora', cred)
    const b = person(db, other, roleB, 'Contadora', cred)
    expect(a).not.toBe(b)
  })

  it('the triggers survive: archiving carries the credential, and a password without username or email is refused', () => {
    const { db, restaurant } = version3()
    const role = insertVersioned(db, 'roles', restaurant, { name: 'Rol' })
    const id = person(db, restaurant, role, 'Ana', { pin_hash: 'scrypt$a', pin_generated_at: NOW })
    applyMigrations(db)
    const names = db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'trigger' AND tbl_name IN ('users', 'user_credentials')",
      )
      .all()
      .map((f) => String(f.name))
    expect(names).toEqual(
      expect.arrayContaining([
        'users_pin_validity',
        'users_with_password_insert',
        'users_with_password_update',
      ]),
    )
    db.prepare('UPDATE users SET active = 0 WHERE id = ?').run(id)
    expect(row(db, id)?.current).toBe(0)
    db.prepare('UPDATE users SET active = 1 WHERE id = ?').run(id)
    expect(row(db, id)?.current).toBe(1)
    expect(() =>
      db
        .prepare("UPDATE user_credentials SET password_hash = 'scrypt$x' WHERE user_id = ?")
        .run(id),
    ).toThrow(/van juntos/)
    expect(() =>
      person(db, restaurant, role, 'Sin clave', {
        email: 'sin@spritz.co',
        account_link: 'pending',
      }),
    ).toThrow(/van juntos/)
  })

  it('the email constraints: lowercase, trimmed, shaped like an email, link matches it', () => {
    const { db, restaurant } = version3()
    const role = insertVersioned(db, 'roles', restaurant, { name: 'Rol' })
    applyMigrations(db)
    const base = { account_link: 'pending', password_hash: 'scrypt$x', password_changed_at: NOW }
    for (const bad of [
      'Ana@x.co',
      ' ana@x.co',
      'ana@x.co ',
      'ana',
      'a na@x.co',
      '@x.co',
      'ana@',
      'ana@x',
      '',
    ])
      expect(
        () => person(db, restaurant, role, bad, { ...base, email: bad }),
        JSON.stringify(bad),
      ).toThrow()
    // An email with link 'local' or a link without email.
    expect(() =>
      person(db, restaurant, role, 'L', { ...base, email: 'l@x.co', account_link: 'local' }),
    ).toThrow(/CHECK/)
    expect(() =>
      person(db, restaurant, role, 'M', {
        pin_hash: 'scrypt$m',
        pin_generated_at: NOW,
        account_link: 'linked',
      }),
    ).toThrow(/CHECK/)
    expect(() =>
      person(db, restaurant, role, 'N', { ...base, email: 'n@x.co', account_link: 'weird' }),
    ).toThrow(/CHECK/)
    expect(() =>
      person(db, restaurant, role, 'O', { ...base, email: 'o@x.co', must_change_password: 2 }),
    ).toThrow(/CHECK/)
    // An email with a username or a PIN.
    expect(() =>
      person(db, restaurant, role, 'P', { ...base, email: 'p@x.co', username: 'pepe' }),
    ).toThrow(/CHECK/)
  })

  it('built-in roles get their key from the old name; only the oldest of a duplicated name; custom or hidden ones none', () => {
    const { db, restaurant } = version3()
    const other = newId()
    insertVersioned(db, 'restaurants', other, { name: 'Otro', config: '{}' }, other)
    const mk = (r: string, name: string, extra: Record<string, number> = {}, at = NOW) =>
      insertVersioned(db, 'roles', r, { name, system: 1, created_at: at, ...extra })
    const admin = mk(restaurant, 'Administrador', {}, '2026-10-01T00:00:00.000Z')
    const dupe = mk(restaurant, 'Administrador', {}, '2026-10-02T00:00:00.000Z')
    const cashier = mk(restaurant, 'Cajero')
    const customAdmin = insertVersioned(db, 'roles', restaurant, {
      name: 'Administrador',
      system: 0,
    })
    const hiddenWaiter = mk(restaurant, 'Mesero', { hidden: 1 })
    const otherAdmin = mk(other, 'Administrador')
    applyMigrations(db)
    const key = (id: string) =>
      db.prepare('SELECT system_key AS k FROM roles WHERE id = ?').get(id)?.k
    expect(key(admin)).toBe('admin')
    expect(key(dupe)).toBeNull()
    expect(key(cashier)).toBe('cashier')
    expect(key(customAdmin)).toBeNull()
    expect(key(hiddenWaiter)).toBeNull()
    // Each restaurant has its own key for the same built-in role.
    expect(key(otherAdmin)).toBe('admin')
  })

  it('a role of the restaurant named «Supervisor» does not clash with the built-in one', () => {
    const { db, restaurant } = version3()
    const custom = insertVersioned(db, 'roles', restaurant, { name: 'Supervisor', system: 0 })
    applyMigrations(db)
    expect(db.prepare('SELECT system_key AS k FROM roles WHERE id = ?').get(custom)?.k).toBeNull()
    // The built-in one can still be created with its key next to it.
    const builtIn = insertVersioned(db, 'roles', restaurant, {
      name: 'Supervisor',
      system: 1,
      system_key: 'supervisor',
    })
    expect(builtIn).not.toBe(custom)
    // But a second one with the same key is refused, and an unknown key too.
    expect(() =>
      insertVersioned(db, 'roles', restaurant, {
        name: 'Otro',
        system: 1,
        system_key: 'supervisor',
      }),
    ).toThrow(/UNIQUE/)
    expect(() =>
      insertVersioned(db, 'roles', restaurant, { name: 'Raro', system: 1, system_key: 'owner' }),
    ).toThrow(/CHECK/)
    // Many roles without key are fine.
    for (let i = 0; i < 3; i++) insertVersioned(db, 'roles', restaurant, { name: `Propio ${i}` })
  })
})
