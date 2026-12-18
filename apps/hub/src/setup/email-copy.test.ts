import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { newId } from '@pos/core'
import { applyMigrations, type SqliteDatabase } from '@pos/db'
import { openDatabase } from '@pos/db/node'
import { afterEach, describe, expect, it } from 'vitest'
import { Attempts } from '../access/attempts'
import { ensureRoles } from '../access/initial'
import { loadKey, passwordHash, passwordMatches } from '../access/secrets'
import { AccessService } from '../access/service'
import { setupAccess } from '../access/setup'
import { buildCopy, type CopyCredential, importCopy, type LocationCopy } from '../cloud/copy'
import { install, PENDING_FILE, readPending, resume, type SetupCloud, SetupError } from './install'

// The location's copy with emails (format 2) and the copy from before (format 1), and installing
// a new restaurant's first admin with the email of their Faro account (task 1.15, ADR-019).

const folders: string[] = []
afterEach(() => {
  for (const f of folders.splice(0)) rmSync(f, { recursive: true, force: true })
})
const folder = () => {
  const dir = mkdtempSync(join(tmpdir(), 'hub-email-'))
  folders.push(dir)
  return dir
}

const emptyDb = () => {
  const db = openDatabase(':memory:')
  applyMigrations(db)
  return db
}

/** A hub copy as it would be uploaded: the setup's people, one with a temporary password for this PC. */
function sourceCopy() {
  const m = setupAccess()
  m.access.applyCloudPassword(m.people.cashier.userId, {
    verifier: passwordHash('clave-de-la-nube', 1),
    changedAt: '2026-10-24T10:00:00.000Z',
    mustChange: false,
  })
  m.access.setLocalOverride(m.people.manager.userId, 'solo-este-pc-12')
  return { m, copy: buildCopy(m.db, m.restaurantId) }
}

const download = (copy: LocationCopy, restaurantId: string, db = emptyDb()) => {
  importCopy(db, { restaurantId, copy, events: [], startSequence: 0, historyFrom: '2026-10-24' })
  return db
}

const credentials = (db: SqliteDatabase) =>
  db.prepare('SELECT * FROM user_credentials ORDER BY user_id').all()

describe('the copy of the location, format 2', () => {
  it('carries the email, the link and the flag; a PIN only for who has one; never the PC-only password', () => {
    const { m, copy } = sourceCopy()
    expect(copy.format).toBe(2)
    const by = (id: string) => copy.credentials.find((c) => c.user_id === id) as CopyCredential
    expect(by(m.people.admin.userId)).toMatchObject({
      email: 'admin@spritz.test',
      pin_hash: null,
      pin_generated_at: null,
      username: null,
      account_link: 'pending',
      must_change_password: 1,
    })
    expect(by(m.people.cashier.userId)).toMatchObject({
      email: 'carlos@spritz.test',
      account_link: 'linked',
      cloud_password_at: '2026-10-24T10:00:00.000Z',
      pin_hash: null,
    })
    expect(by(m.people.waiter.userId)).toMatchObject({ email: null, account_link: 'local' })
    expect(by(m.people.waiter.userId).pin_hash).toMatch(/^scrypt\$/)
    expect(by(m.people.supervisor.userId).pin_hash).toMatch(/^scrypt\$/)
    // The PC-only password is nowhere in the copy.
    const override = String(
      m.db
        .prepare('SELECT local_override AS o FROM user_credentials WHERE user_id = ?')
        .get(m.people.manager.userId)?.o,
    )
    expect(override).toMatch(/^scrypt\$/)
    expect(JSON.stringify(copy)).not.toContain(override)
    expect(JSON.stringify(copy)).not.toContain('local_override')
    // No plain PIN or password either.
    for (const p of Object.values(m.people)) {
      if (p.pin) expect(JSON.stringify(copy.credentials)).not.toContain(`"${p.pin}"`)
      if (p.password) expect(JSON.stringify(copy)).not.toContain(p.password)
    }
  })

  it('a new PC gets the same people: same emails, links, hashes and PINs, and they sign in', () => {
    const { m, copy } = sourceCopy()
    const db = download(copy, m.restaurantId)
    const fields = [
      'user_id',
      'pin_hash',
      'pin_generated_at',
      'current',
      'username',
      'password_hash',
      'email',
      'account_link',
      'must_change_password',
      'cloud_password_at',
    ]
    const pick = (rows: Record<string, unknown>[]) =>
      rows.map((r) => Object.fromEntries(fields.map((f) => [f, r[f]])))
    expect(pick(credentials(db))).toEqual(pick(credentials(m.db)))
    // The PC-only password stayed behind.
    expect(
      db
        .prepare('SELECT count(*) AS n FROM user_credentials WHERE local_override IS NOT NULL')
        .get()?.n,
    ).toBe(0)

    const access = new AccessService({
      db,
      restaurantId: m.restaurantId,
      key: Buffer.alloc(32, 9),
      attempts: new Attempts(Date.now, () => {}),
      passwordCost: 1,
    })
    expect(
      access.signIn(
        { email: 'CARLOS@spritz.test', password: 'clave-de-la-nube' },
        null,
        '10.0.0.1',
      ),
    ).toMatchObject({ ok: true, mustChangePassword: false })
    expect(
      access.signIn(
        { email: 'admin@spritz.test', password: m.people.admin.password as string },
        null,
        '10.0.0.2',
      ),
    ).toMatchObject({ ok: true, mustChangePassword: true })
    // The waiter's and the supervisor's PIN (a verifier from the restaurant's salt) work too.
    const { connection } = (() => {
      const r = access.signIn(
        { email: 'admin@spritz.test', password: m.people.admin.password as string },
        null,
        '10.0.0.3',
      )
      if (!r.ok || !r.device) throw new Error('no device')
      return { connection: access.authenticate(r.device.token) }
    })()
    if (!connection) throw new Error('no connection')
    expect(access.startSession(connection, m.people.waiter.pin)).toMatchObject({ ok: true })
    expect(access.startSession(connection, m.people.supervisor.pin)).toMatchObject({ ok: true })
    // And the one with the PC-only password only has their own back.
    expect(
      access.signIn({ email: 'gloria@spritz.test', password: 'solo-este-pc-12' }, null, '10.0.0.4'),
    ).toMatchObject({ ok: false })
  })

  it('a copy with a person who has an email and a PIN keeps the email and drops the PIN', () => {
    const { m, copy } = sourceCopy()
    const bad: LocationCopy = {
      ...copy,
      credentials: copy.credentials.map((c) =>
        c.user_id === m.people.cashier.userId
          ? { ...c, pin_hash: 'scrypt$1234', pin_generated_at: '2026-10-24T10:00:00.000Z' }
          : c,
      ),
    }
    const db = download(bad, m.restaurantId)
    expect(
      db
        .prepare('SELECT pin_hash, email FROM user_credentials WHERE user_id = ?')
        .get(m.people.cashier.userId),
    ).toMatchObject({ pin_hash: null, email: 'carlos@spritz.test' })
  })

  it('an email without a stated link comes in as pending; a PIN that is not a verifier stops the whole import', () => {
    const { m, copy } = sourceCopy()
    const lacks: LocationCopy = {
      ...copy,
      credentials: copy.credentials.map((c) => {
        const { account_link: _l, ...rest } = c
        return rest
      }),
    }
    const db = download(lacks, m.restaurantId)
    expect(
      db
        .prepare('SELECT account_link AS l FROM user_credentials WHERE user_id = ?')
        .get(m.people.cashier.userId)?.l,
    ).toBe('pending')

    const plain: LocationCopy = {
      ...copy,
      credentials: copy.credentials.map((c) =>
        c.user_id === m.people.waiter.userId ? { ...c, pin_hash: '1234' } : c,
      ),
    }
    const target = emptyDb()
    expect(() => download(plain, m.restaurantId, target)).toThrow(/not a verifier/)
    // All or nothing: no restaurant, no people.
    expect(target.prepare('SELECT count(*) AS n FROM restaurants').get()?.n).toBe(0)
    expect(target.prepare('SELECT count(*) AS n FROM user_credentials').get()?.n).toBe(0)
  })

  it('a malformed email in the copy (capitals) is refused by the database and nothing is imported', () => {
    const { m, copy } = sourceCopy()
    const bad: LocationCopy = {
      ...copy,
      credentials: copy.credentials.map((c) =>
        c.user_id === m.people.cashier.userId ? { ...c, email: 'Carlos@Spritz.test' } : c,
      ),
    }
    const target = emptyDb()
    expect(() => download(bad, m.restaurantId, target)).toThrow()
    expect(target.prepare('SELECT count(*) AS n FROM restaurants').get()?.n).toBe(0)
  })

  it('importing into a hub that already has a restaurant is refused', () => {
    const { m, copy } = sourceCopy()
    expect(() => download(copy, m.restaurantId, m.db)).toThrow(/already has a restaurant/)
  })
})

describe('the copy from before (format 1) still imports', () => {
  /** What a hub from before ADR-019 uploaded: no email columns, a PIN for everyone, no role key. */
  function oldCopy() {
    const { m, copy } = sourceCopy()
    const verifier = (pin: string) => String(pin)
    const adminHash = passwordHash('clave-del-admin-1', 1)
    const credentials = copy.credentials.map((c): CopyCredential => {
      const base: CopyCredential = {
        user_id: c.user_id,
        pin_hash: c.pin_hash,
        pin_generated_at: c.pin_generated_at,
        current: c.current,
        username: null,
        password_hash: null,
        password_changed_at: null,
      }
      if (c.user_id === m.people.admin.userId)
        return {
          ...base,
          pin_hash: verifier(
            String(
              m.db
                .prepare('SELECT pin_hash FROM user_credentials WHERE user_id = ?')
                .get(m.people.waiter.userId)?.pin_hash,
            ),
          ),
          pin_generated_at: '2026-09-01T00:00:00.000Z',
          username: 'admin',
          password_hash: adminHash,
          password_changed_at: '2026-09-01T00:00:00.000Z',
        }
      return base
    })
    // The admin's PIN equals the waiter's here only to have a verifier at hand: it is dropped anyway.
    const tables = {
      ...copy.tables,
      roles: (copy.tables.roles ?? []).map(({ system_key: _k, ...r }) => r),
    }
    return {
      m,
      copy: {
        ...copy,
        format: 1 as const,
        tables,
        credentials: credentials.filter(
          (c) => c.user_id !== m.people.manager.userId && c.user_id !== m.people.cashier.userId,
        ),
        adminHash,
      },
    }
  }

  it('whoever had a username keeps it and loses the PIN; a PIN-only person keeps theirs; all are "local"', () => {
    const { m, copy } = oldCopy()
    const { adminHash, ...rest } = copy
    const db = download(rest as LocationCopy, m.restaurantId)
    const admin = db
      .prepare('SELECT * FROM user_credentials WHERE user_id = ?')
      .get(m.people.admin.userId)
    expect(admin).toMatchObject({
      username: 'admin',
      password_hash: adminHash,
      pin_hash: null,
      pin_generated_at: null,
      email: null,
      account_link: 'local',
      must_change_password: 0,
    })
    expect(
      db.prepare('SELECT * FROM user_credentials WHERE user_id = ?').get(m.people.waiter.userId),
    ).toMatchObject({ email: null, account_link: 'local' })
    expect(
      String(
        db
          .prepare('SELECT pin_hash AS p FROM user_credentials WHERE user_id = ?')
          .get(m.people.waiter.userId)?.p,
      ),
    ).toMatch(/^scrypt\$/)
  })

  it('then the startup gives the built-in roles their key and renames «Administrador»; the old admin signs in with the username', () => {
    const { m, copy } = oldCopy()
    const { adminHash: _h, ...rest } = copy
    // The old copy had «Administrador» (before the rename).
    rest.tables.roles = (rest.tables.roles ?? []).map((r) =>
      r.name === 'Administrador del sistema' ? { ...r, name: 'Administrador' } : r,
    )
    const db = download(rest as LocationCopy, m.restaurantId)
    const roles = ensureRoles(db, m.restaurantId, '2026-10-25T00:00:00.000Z')
    const name = (id: string) => db.prepare('SELECT name FROM roles WHERE id = ?').get(id)?.name
    expect(name(roles.admin)).toBe('Administrador del sistema')
    expect(name(roles.supervisor)).toBe('Supervisor')
    const keys = db
      .prepare('SELECT system_key AS k FROM roles WHERE system_key IS NOT NULL')
      .all()
      .map((f) => f.k)
    expect(new Set(keys).size).toBe(keys.length)
    expect(keys).toHaveLength(5)
    const access = new AccessService({
      db,
      restaurantId: m.restaurantId,
      key: Buffer.alloc(32, 9),
      attempts: new Attempts(Date.now, () => {}),
      passwordCost: 1,
    })
    expect(
      access.signIn({ user: 'admin', password: 'clave-del-admin-1' }, null, '10.0.0.1'),
    ).toMatchObject({ ok: true, mustChangePassword: false })
    expect(access.takesUsernames()).toBe(true)
  })

  it('a format 1 copy with a PIN that is not a verifier is refused as well', () => {
    const { m, copy } = oldCopy()
    const { adminHash: _h, ...rest } = copy
    rest.credentials = rest.credentials.map((c, i) =>
      i === 0 ? { ...c, pin_hash: 'abcdef', username: null } : c,
    )
    expect(() => download(rest as LocationCopy, m.restaurantId)).toThrow()
  })
})

// ── Installing a new restaurant ──────────────────────────────────────

const RESTAURANT = newId()
const ADMIN_ID = newId()

function pretendSetup(claimed: Record<string, unknown>, fail: { claim: number } = { claim: 0 }) {
  const calls: string[] = []
  const cloud = {
    request: async (method: string, route: string) => {
      calls.push(`${method} ${route}`)
      if (route === '/v1/hubs/claim') {
        if (fail.claim > 0) {
          fail.claim -= 1
          throw new SetupError(503, 'offline', 'No hay conexión con la nube.')
        }
        return {
          credential: 'cred-new',
          restaurant: { id: RESTAURANT, name: 'La Spritzzería', slug: null },
          location_id: newId(),
          start_sequence: 0,
          new_restaurant: true,
          admin: null,
          ...claimed,
        }
      }
      throw new Error(`unexpected ${route}`)
    },
  } as unknown as SetupCloud
  return { cloud, calls }
}

const CHOICE = {
  restaurantId: RESTAURANT,
  locationId: null,
  replace: false,
  restaurantName: 'La Spritzzería',
}

function newAdmin(extra: Record<string, unknown> = {}) {
  return {
    name: 'Johan Dueño',
    email: 'dueno@spritz.co',
    verifier: passwordHash('clave-de-la-cuenta-1', 1),
    user_id: ADMIN_ID,
    password_changed_at: '2026-12-17T10:00:00.000Z',
    ...extra,
  }
}

describe('installing a new restaurant: its first admin', () => {
  it("is the account's email, with no username and no PIN, already linked, with the account's password", async () => {
    const db = emptyDb()
    const dataDir = folder()
    const admin = newAdmin()
    const { cloud } = pretendSetup({ admin })
    const done = await install({ db, dataDir, cloud, instance: 'hub-x' }, 'ticket', CHOICE)

    expect(done).toMatchObject({
      newRestaurant: true,
      admin: { name: 'Johan Dueño', email: 'dueno@spritz.co' },
    })
    const rows = credentials(db)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      user_id: ADMIN_ID,
      email: 'dueno@spritz.co',
      username: null,
      pin_hash: null,
      pin_generated_at: null,
      account_link: 'linked',
      must_change_password: 0,
      local_override: null,
      password_hash: admin.verifier,
      cloud_password_at: '2026-12-17T10:00:00.000Z',
    })
    const role = db
      .prepare(
        'SELECT r.name, r.system_key AS k FROM users u JOIN roles r ON r.id = u.role_id WHERE u.id = ?',
      )
      .get(ADMIN_ID)
    expect(role).toMatchObject({ name: 'Administrador del sistema', k: 'admin' })

    // They sign in at the register with the account's email and password, and nothing else.
    const { key } = loadKey(dataDir)
    const access = new AccessService({
      db,
      restaurantId: RESTAURANT,
      key,
      attempts: new Attempts(Date.now, () => {}),
      passwordCost: 1,
    })
    const r = access.signIn(
      { email: ' Dueno@Spritz.CO', password: 'clave-de-la-cuenta-1' },
      null,
      '10.0.0.1',
    )
    expect(r).toMatchObject({
      ok: true,
      mustChangePassword: false,
      user: { id: ADMIN_ID, role: 'Administrador del sistema' },
    })
    if (r.ok)
      expect(r.permissions).toEqual(
        expect.arrayContaining(['manage_users', 'manage_devices', 'edit_catalog']),
      )
    expect(
      access.signIn({ user: 'dueno', password: 'clave-de-la-cuenta-1' }, null, '10.0.0.2'),
    ).toMatchObject({ ok: false })
    expect(
      access.signIn({ user: 'admin', password: 'clave-de-la-cuenta-1' }, null, '10.0.0.3'),
    ).toMatchObject({ ok: false })
    expect(access.takesUsernames()).toBe(false)
    expect(passwordMatches('clave-de-la-cuenta-1', String(rows[0]?.password_hash))).toBe(true)
    // The system admin has no PIN: they cannot authorize.
    expect(access.signsInWithPin(ADMIN_ID)).toBe(false)
    // The installation file is gone once it is finished.
    expect(readPending(dataDir)).toBeNull()
  })

  it('a cloud from before (no user id) still installs, with a new id for the admin', async () => {
    const db = emptyDb()
    const { user_id: _u, password_changed_at: _p, ...old } = newAdmin()
    const { cloud } = pretendSetup({ admin: old })
    await install({ db, dataDir: folder(), cloud, instance: 'hub-x' }, 'ticket', CHOICE)
    const row = credentials(db)[0]
    expect(row?.user_id).toMatch(/^[0-9A-Z]{26}$/)
    expect(row?.account_link).toBe('linked')
    expect(row?.cloud_password_at).toBeTruthy()
  })

  it('an account email in capitals is stored in lowercase; an empty name becomes «Administrador del sistema»', async () => {
    const db = emptyDb()
    const { cloud } = pretendSetup({ admin: newAdmin({ email: 'Dueno@Spritz.CO', name: '   ' }) })
    await install({ db, dataDir: folder(), cloud, instance: 'hub-x' }, 'ticket', CHOICE)
    expect(credentials(db)[0]?.email).toBe('dueno@spritz.co')
    expect(db.prepare('SELECT name FROM users').get()?.name).toBe('Administrador del sistema')
  })

  it('a restaurant with no admin from the cloud has no people at all (and still can be finished from the panel)', async () => {
    const db = emptyDb()
    const { cloud } = pretendSetup({ admin: null })
    const done = await install(
      { db, dataDir: folder(), cloud, instance: 'hub-x' },
      'ticket',
      CHOICE,
    )
    expect(done.admin).toBeNull()
    expect(credentials(db)).toEqual([])
    expect(
      Number(db.prepare('SELECT count(*) AS n FROM roles WHERE system_key IS NOT NULL').get()?.n),
    ).toBe(5)
  })

  it('an admin the database refuses (a bad email) rolls everything back: no restaurant without its admin', async () => {
    const db = emptyDb()
    const dataDir = folder()
    const { cloud } = pretendSetup({ admin: newAdmin({ email: 'no-es-un-correo' }) })
    await expect(
      install({ db, dataDir, cloud, instance: 'hub-x' }, 'ticket', CHOICE),
    ).rejects.toThrow()
    for (const table of ['restaurants', 'locations', 'roles', 'users', 'user_credentials'])
      expect(db.prepare(`SELECT count(*) AS n FROM ${table}`).get()?.n, table).toBe(0)
    // The next start is still the installation.
    expect(readPending(dataDir)).toMatchObject({ stage: 'claim' })
  })

  it('a cut while registering installs nothing, and signing in again finishes it', async () => {
    const db = emptyDb()
    const dataDir = folder()
    const fail = { claim: 1 }
    const { cloud } = pretendSetup({ admin: newAdmin() }, fail)
    const o = { db, dataDir, cloud, instance: 'hub-x' }
    await expect(install(o, 'ticket', CHOICE)).rejects.toMatchObject({ code: 'offline' })
    expect(db.prepare('SELECT count(*) AS n FROM restaurants').get()?.n).toBe(0)
    expect(readPending(dataDir)).toMatchObject({ stage: 'claim' })
    // Without a ticket it asks to sign in again.
    await expect(resume(o)).rejects.toMatchObject({ code: 'invalid_ticket' })
    const done = await resume(o, 'ticket-2')
    expect(done.admin).toMatchObject({ email: 'dueno@spritz.co' })
    expect(credentials(db)).toHaveLength(1)
    expect(readPending(dataDir)).toBeNull()
    expect(() => readPending(dataDir)).not.toThrow()
    await expect(resume(o, 'ticket-3')).rejects.toMatchObject({ code: 'nothing_pending' })
    expect(PENDING_FILE).toBe('setup-pending.json')
  })

  it('installing twice is refused and leaves the first admin alone', async () => {
    const db = emptyDb()
    const { cloud } = pretendSetup({ admin: newAdmin() })
    const o = { db, dataDir: folder(), cloud, instance: 'hub-x' }
    await install(o, 'ticket', CHOICE)
    await expect(install(o, 'ticket', CHOICE)).rejects.toMatchObject({ code: 'already_installed' })
    expect(credentials(db)).toHaveLength(1)
  })
})
