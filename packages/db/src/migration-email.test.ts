import { describe, expect, it } from 'vitest'
import { applyMigrations } from './migrate'
import { MIGRATIONS } from './migrations'
import { openDatabase } from './node'
import { insertIntoTable, insertVersioned, NOW, seed } from './testing/utils'

// Migration 0004 (task 1.15, ADR-019): email sign-in, optional PIN and the built-in roles' key.

/** A database at version 3 with the pilot's people: an admin and a cashier with username, a waiter. */
function beforeEmail() {
  const db = openDatabase(':memory:')
  expect(applyMigrations(db, MIGRATIONS.slice(0, 3))).toEqual([1, 2, 3])
  const { restaurant } = seed(db)
  const role = (name: string, extra: object = {}) =>
    insertVersioned(db, 'roles', restaurant, { name, system: 1, ...extra })
  const roles = {
    admin: role('Administrador'),
    cashier: role('Cajero'),
    reports: role('Reportes'),
    waiter: role('Mesero'),
    custom: insertVersioned(db, 'roles', restaurant, { name: 'Gerente' }),
    screen: role('Pantalla de cocina', { hidden: 1 }),
  }
  const person = (name: string, roleId: string, pin: string, user?: string) => {
    const id = insertVersioned(db, 'users', restaurant, { name, role_id: roleId })
    insertIntoTable(db, 'user_credentials', {
      user_id: id,
      restaurant_id: restaurant,
      pin_hash: pin,
      pin_generated_at: NOW,
      ...(user
        ? { username: user, password_hash: `scrypt$${user}`, password_changed_at: NOW }
        : {}),
    })
    return id
  }
  const people = {
    admin: person('Administrador', roles.admin, 'pin-admin', 'admin'),
    cashier: person('Caja', roles.cashier, 'pin-caja', 'caja'),
    waiter: person('Ana', roles.waiter, 'pin-ana'),
  }
  return { db, restaurant, roles, people }
}

const credential = (db: ReturnType<typeof openDatabase>, id: string) =>
  db.prepare('SELECT * FROM user_credentials WHERE user_id = ?').get(id)

describe('migration 0004: one way to sign in', () => {
  it('keeps everyone; whoever signs in with a password loses the PIN, the waiter keeps it', () => {
    const { db, people } = beforeEmail()
    expect(applyMigrations(db, MIGRATIONS.slice(0, 4))).toEqual([4])
    expect(credential(db, people.admin)).toMatchObject({
      username: 'admin',
      password_hash: 'scrypt$admin',
      pin_hash: null,
      pin_generated_at: null,
      email: null,
      account_link: 'local',
      must_change_password: 0,
      local_override: null,
    })
    expect(credential(db, people.cashier)).toMatchObject({ username: 'caja', pin_hash: null })
    expect(credential(db, people.waiter)).toMatchObject({
      pin_hash: 'pin-ana',
      pin_generated_at: NOW,
      username: null,
      email: null,
    })
    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([])
  })

  it('recognizes the built-in roles by their old name; custom and hidden roles get no key', () => {
    const { db, roles } = beforeEmail()
    applyMigrations(db)
    const key = (id: string) =>
      db.prepare('SELECT system_key FROM roles WHERE id = ?').get(id)?.system_key ?? null
    expect(key(roles.admin)).toBe('admin')
    expect(key(roles.cashier)).toBe('cashier')
    expect(key(roles.reports)).toBe('reports')
    expect(key(roles.waiter)).toBe('waiter')
    expect(key(roles.custom)).toBeNull()
    expect(key(roles.screen)).toBeNull()
  })

  it('archiving a person still carries their credential (the trigger is back)', () => {
    const { db, people } = beforeEmail()
    applyMigrations(db)
    db.prepare('UPDATE users SET active = 0 WHERE id = ?').run(people.waiter)
    expect(credential(db, people.waiter)?.current).toBe(0)
  })

  it('whoever has an email has no PIN nor username, and their email is unique among current people', () => {
    const { db, restaurant, roles, people } = beforeEmail()
    applyMigrations(db)
    const withEmail = (id: string, email: string) =>
      db
        .prepare(
          `UPDATE user_credentials SET email = ?, account_link = 'pending', username = NULL,
             pin_hash = NULL, pin_generated_at = NULL, password_hash = 'scrypt$x' WHERE user_id = ?`,
        )
        .run(email, id)
    withEmail(people.admin, 'dueno@spritz.co')
    // With a PIN, or a username, it does not go.
    expect(() =>
      db
        .prepare(
          `UPDATE user_credentials SET email = 'ana@spritz.co', account_link = 'pending',
             password_hash = 'scrypt$y' WHERE user_id = ?`,
        )
        .run(people.waiter),
    ).toThrow(/CHECK/)
    expect(() => withEmail(people.cashier, 'dueno@spritz.co')).toThrow(/UNIQUE/)
    // Uppercase or not an email.
    expect(() => withEmail(people.cashier, 'Caja@spritz.co')).toThrow(/CHECK/)
    expect(() => withEmail(people.cashier, 'caja')).toThrow(/CHECK/)
    // An email without a password lets nobody in.
    expect(() =>
      db
        .prepare(
          `UPDATE user_credentials SET email = 'caja@spritz.co', account_link = 'pending',
             username = NULL, password_hash = NULL WHERE user_id = ?`,
        )
        .run(people.cashier),
    ).toThrow(/van juntos/)
    // A local override only for someone with an email.
    expect(() =>
      db
        .prepare("UPDATE user_credentials SET local_override = 'scrypt$z' WHERE user_id = ?")
        .run(people.waiter),
    ).toThrow(/CHECK/)
    // The built-in key is unique per restaurant.
    expect(() =>
      insertVersioned(db, 'roles', restaurant, { name: 'Otro', system: 1, system_key: 'admin' }),
    ).toThrow(/UNIQUE/)
    expect(roles.admin).toBeTruthy()
  })

  it('nobody is left without a way in', () => {
    const { db, people } = beforeEmail()
    applyMigrations(db)
    expect(() =>
      db
        .prepare(
          'UPDATE user_credentials SET pin_hash = NULL, pin_generated_at = NULL WHERE user_id = ?',
        )
        .run(people.waiter),
    ).toThrow(/CHECK/)
  })
})
