import { copyFileSync, existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createWorld } from '@pos/cloud/testing'
import { applyMigrations, type SqliteDatabase } from '@pos/db'
import { openDatabase } from '@pos/db/node'
import { afterEach, describe, expect, it } from 'vitest'
import { ensureAdmin, ensureRestaurant, ensureRoles } from '../access/initial'
import { AccessService } from '../access/service'
import { buildCopy, COPY_TABLES, importCopy, type LocationCopy } from '../cloud/copy'
import { readMenu } from '../seed/menu'
import { seed } from '../seed/seed'
import { cleanFolders, folder } from './testing'

// The location's copy (`buildCopy`, task 1.12, ADR-018): every row of the catalog, configuration and
// staff tables, PINs and passwords only as scrypt verifiers; what the cloud accepts; and what a new
// PC saves from it, all or nothing.

afterEach(cleanFolders)

const NOW = '2026-10-24T20:00:00.000Z'
const MENU = readFileSync(
  fileURLToPath(new URL('../../../../docs/datos/carta-la-spritzzeria.yaml', import.meta.url)),
  'utf8',
)
const MAX_COPY_BYTES = 4 * 1024 * 1024

/** A hub with the pilot's menu, floor and staff, as `pnpm seed` leaves it. */
function seededHub() {
  const db = openDatabase(':memory:')
  applyMigrations(db)
  const restaurantId = ensureRestaurant(db, NOW)
  const roles = ensureRoles(db, restaurantId, NOW)
  const access = new AccessService({
    db,
    restaurantId,
    key: Buffer.alloc(32, 3),
    clock: () => NOW,
    passwordCost: 1,
  })
  ensureAdmin(db, access, roles.admin, false)
  seed(db, access, { restaurantId, roles, menu: readMenu(MENU) }, NOW)
  return { db, restaurantId, access, roles }
}

const emptyHub = () => {
  const db = openDatabase(':memory:')
  applyMigrations(db)
  return db
}

const rowsOf = (db: SqliteDatabase, table: string, restaurantId: string) =>
  db.prepare(`SELECT * FROM ${table} WHERE restaurant_id = ? ORDER BY 1`).all(restaurantId)

/** Every table that travels is equal on both sides (the same rows, column by column). */
function expectSameData(from: SqliteDatabase, to: SqliteDatabase, restaurantId: string) {
  for (const table of COPY_TABLES)
    expect(rowsOf(to, table, restaurantId), table).toEqual(rowsOf(from, table, restaurantId))
  const credentials = `SELECT user_id, pin_hash, pin_generated_at, current, username, password_hash,
    password_changed_at FROM user_credentials WHERE restaurant_id = ? ORDER BY user_id, pin_generated_at`
  const verifiers = (db: SqliteDatabase) =>
    db
      .prepare(credentials)
      .all(restaurantId)
      .filter((c) => String(c.pin_hash).startsWith('scrypt$'))
  expect(verifiers(to)).toEqual(verifiers(from))
}

describe('the copy of a seeded location', () => {
  it('has every table that travels, only scrypt verifiers, and fits the 4 MB limit', () => {
    const { db, restaurantId } = seededHub()
    const copy = buildCopy(db, restaurantId)
    expect(Object.keys(copy.tables).sort()).toEqual([...COPY_TABLES].sort())
    expect(copy.tables.products?.length).toBeGreaterThan(20)
    expect(copy.tables.dining_tables?.length).toBeGreaterThan(0)
    expect(copy.credentials.length).toBeGreaterThan(3)
    // Format 2 (ADR-019): emails, and a PIN only for whoever signs in with one.
    expect(copy.format).toBe(2)
    for (const c of copy.credentials) {
      // Whoever signs in with an email or a username from before has no PIN.
      if (c.email || c.username) expect(c.pin_hash).toBeNull()
      else expect(c.pin_hash).toMatch(/^scrypt\$/)
      if (c.password_hash !== null) expect(c.password_hash).toMatch(/^scrypt\$/)
    }
    expect(Buffer.byteLength(JSON.stringify(copy))).toBeLessThan(MAX_COPY_BYTES)
    // Nothing of this PC's devices or sessions travels.
    const text = JSON.stringify(copy)
    for (const word of ['device_credentials', 'sessions', 'pairing', 'token']) {
      expect(text.includes(`"${word}"`), word).toBe(false)
    }
    // Every row is the restaurant's.
    for (const rows of Object.values(copy.tables))
      for (const row of rows ?? []) expect(row.restaurant_id).toBe(restaurantId)
  })

  it('the same copy twice is byte for byte the same (the cloud then does nothing)', () => {
    const { db, restaurantId } = seededHub()
    expect(JSON.stringify(buildCopy(db, restaurantId))).toBe(
      JSON.stringify(buildCopy(db, restaurantId)),
    )
  })

  it('the cloud accepts it, and a change in the menu makes a different copy that replaces it', async () => {
    const { db, restaurantId } = seededHub()
    const world = await createWorld()
    // Registered with its location, as a hub does (`CloudConnection.register`).
    const location = String(db.prepare('SELECT id FROM locations').get()?.id)
    const hub = await world.newHub(restaurantId, location)
    const put = (copy: LocationCopy, fingerprint: string) =>
      world.request('PUT', '/v1/snapshots/copy', { fingerprint, content: copy }, hub.credential)
    // The location in the copy is the hub's one in the cloud.
    const copy = buildCopy(db, restaurantId)
    const first = (copy.tables.locations ?? [])[0]
    expect(first).toBeDefined()
    expect((await put(copy, 'a')).status).toBe(204)
    db.prepare(
      "UPDATE products SET name = 'Cambiado', version = version + 1 WHERE id = (SELECT id FROM products LIMIT 1)",
    ).run()
    const changed = buildCopy(db, restaurantId)
    expect(JSON.stringify(changed)).not.toBe(JSON.stringify(copy))
    expect((await put(changed, 'b')).status).toBe(204)
    // Since 1.11b the copy becomes the cloud's records, and a new PC gets one built from them.
    const saved = (await (
      await world.request('GET', '/v1/hubs/copy', undefined, hub.credential)
    ).json()) as { fingerprint: string; content: LocationCopy }
    expect(saved.fingerprint).toMatch(/^records-\d+$/)
    expect(saved.content.tables.products?.map((p) => p.name)).toContain('Cambiado')
    // A new PC installed from it has the same rows (the versions are the cloud's), and the price
    // history starts with how each menu record is now.
    const fresh = emptyHub()
    importCopy(fresh, {
      restaurantId,
      copy: saved.content,
      events: [],
      startSequence: 0,
      historyFrom: '2026-10-25',
    })
    const plain = (d: SqliteDatabase, table: string) =>
      rowsOf(d, table, restaurantId).map(({ version: _v, ...row }) =>
        'config' in row ? { ...row, config: JSON.parse(String(row.config)) } : row,
      )
    for (const table of COPY_TABLES.filter((t) => t !== 'catalog_changes'))
      expect(plain(fresh, table), table).toEqual(plain(db, table))
    const history = fresh
      .prepare(
        "SELECT count(*) AS n FROM catalog_changes WHERE entity = 'products' AND before IS NULL",
      )
      .get()
    expect(Number(history?.n)).toBe(rowsOf(db, 'products', restaurantId).length)
    expect(
      fresh.prepare("SELECT value FROM counters WHERE name = 'history_since'").get()?.value,
    ).toBe(saved.content.history_since)
  }, 60_000)

  it('a new PC saves exactly the same rows, and building the copy again gives the same copy', () => {
    const { db, restaurantId } = seededHub()
    const copy = buildCopy(db, restaurantId)
    const fresh = emptyHub()
    const summary = importCopy(fresh, {
      restaurantId,
      copy: JSON.parse(JSON.stringify(copy)),
      events: [],
      startSequence: 0,
      historyFrom: '2026-10-25',
    })
    expect(summary.products).toBeGreaterThan(20)
    expectSameData(db, fresh, restaurantId)
    // The copy of the copy is the same (a PC installed from the cloud is a faithful source).
    expect(buildCopy(fresh, restaurantId)).toEqual(copy)
  })

  it('a PIN stored the old way stays behind, and so does a credential with an old password', () => {
    const { db, restaurantId, roles, access } = seededHub()
    const luis = access.createUser({ name: 'Luis', roleId: roles.waiter })
    const rosa = access.createUser({
      name: 'Rosa',
      roleId: roles.cashier,
      user: 'rosa',
      password: 'clave-de-rosa-1',
    })
    const before = buildCopy(db, restaurantId).credentials.length
    // Luis's PIN as the old hub stored it (an HMAC, needs that PC's key).
    db.prepare('UPDATE user_credentials SET pin_hash = ? WHERE user_id = ?').run(
      'a'.repeat(64),
      luis.userId,
    )
    // Rosa's PIN is fine but her password is from before.
    db.prepare('UPDATE user_credentials SET password_hash = ? WHERE user_id = ?').run(
      'b'.repeat(64),
      rosa.userId,
    )
    const copy = buildCopy(db, restaurantId)
    expect(copy.credentials.length).toBe(before - 2)
    expect(copy.credentials.map((c) => c.user_id)).not.toContain(luis.userId)
    expect(copy.credentials.map((c) => c.user_id)).not.toContain(rosa.userId)
    // Both people still travel (their PINs are reissued on the new PC).
    const users = (copy.tables.users ?? []).map((u) => u.id)
    expect(users).toContain(luis.userId)
    expect(users).toContain(rosa.userId)
  })
})

describe('importing a copy is all or nothing', () => {
  const clean = (db: SqliteDatabase) =>
    Object.fromEntries(
      [
        'restaurants',
        'locations',
        'users',
        'products',
        'user_credentials',
        'events',
        'counters',
        'hub_settings',
      ].map((t) => [t, Number(db.prepare(`SELECT count(*) AS n FROM ${t}`).get()?.n)]),
    )
  const zero = {
    restaurants: 0,
    locations: 0,
    users: 0,
    products: 0,
    user_credentials: 0,
    events: 0,
    counters: 0,
    hub_settings: 0,
  }
  const data = (restaurantId: string, copy: LocationCopy) => ({
    restaurantId,
    copy: JSON.parse(JSON.stringify(copy)) as LocationCopy,
    events: [],
    startSequence: 0,
    historyFrom: '2026-10-25',
  })

  it('a row of another restaurant, a PIN that is not a verifier or a broken row leaves the PC empty', () => {
    const { db, restaurantId } = seededHub()
    const copy = buildCopy(db, restaurantId)
    const cases: Record<string, (c: LocationCopy) => void> = {
      'a row of another restaurant': (c) => {
        const row = c.tables.products?.[10]
        if (row) row.restaurant_id = 'OTRO'
      },
      'a PIN that is not a verifier': (c) => {
        const x = c.credentials[1]
        if (x) x.pin_hash = 'c'.repeat(64)
      },
      'a row that breaks a constraint (late)': (c) => {
        const row = c.tables.products?.at(-1)
        if (row) row.price = -5
      },
      'a duplicate id': (c) => {
        const rows = c.tables.products
        if (rows?.[0]) rows.push({ ...rows[0] })
      },
      'a reference to something that does not exist': (c) => {
        const row = c.tables.products?.[3]
        if (row) row.category_id = '01ZZZZZZZZZZZZZZZZZZZZZZZZ'
      },
    }
    for (const [name, spoil] of Object.entries(cases)) {
      const fresh = emptyHub()
      const spoiled = JSON.parse(JSON.stringify(copy)) as LocationCopy
      spoil(spoiled)
      expect(() => importCopy(fresh, data(restaurantId, spoiled)), name).toThrow()
      expect(clean(fresh), name).toEqual(zero)
      // After the failure, a good copy goes in on the same database.
      importCopy(fresh, data(restaurantId, copy))
      expectSameData(db, fresh, restaurantId)
    }
  })

  it('a copy without the restaurant, or a PC that already has one, imports nothing', () => {
    const { db, restaurantId } = seededHub()
    const copy = buildCopy(db, restaurantId)
    const fresh = emptyHub()
    const noRestaurant = JSON.parse(JSON.stringify(copy)) as LocationCopy
    noRestaurant.tables.restaurants = []
    expect(() => importCopy(fresh, data(restaurantId, noRestaurant))).toThrow(/restaurant/)
    expect(clean(fresh)).toEqual(zero)
    importCopy(fresh, data(restaurantId, copy))
    const before = clean(fresh)
    expect(() => importCopy(fresh, data(restaurantId, copy))).toThrow(/already has a restaurant/)
    expect(clean(fresh)).toEqual(before)
  })

  it('a column this version does not know is left out, and one the copy lacks takes its default', () => {
    const { db, restaurantId } = seededHub()
    const copy = JSON.parse(JSON.stringify(buildCopy(db, restaurantId))) as LocationCopy
    for (const row of copy.tables.products ?? []) {
      row.column_from_a_newer_hub = 'x'
      delete row.photo
    }
    const fresh = emptyHub()
    importCopy(fresh, data(restaurantId, copy))
    expect(Number(fresh.prepare('SELECT count(*) AS n FROM products').get()?.n)).toBe(
      copy.tables.products?.length,
    )
  })

  it('the cloud counters it sets: the sequence start, the confirmed one and the first full day', () => {
    const { db, restaurantId } = seededHub()
    const fresh = emptyHub()
    importCopy(fresh, {
      ...data(restaurantId, buildCopy(db, restaurantId)),
      startSequence: 41,
      historyFrom: '2026-10-24',
    })
    const counter = (name: string) =>
      fresh
        .prepare('SELECT value FROM counters WHERE restaurant_id = ? AND name = ?')
        .get(restaurantId, name)?.value
    expect(counter('sequence_start')).toBe(41)
    expect(counter('cloud_confirmed')).toBe(41)
    expect(
      fresh.prepare('SELECT value FROM hub_settings WHERE name = ?').get('history_from')?.value,
    ).toBe('2026-10-24')
  })
})

// The pilot's real database, as a COPY (never the hub's folder): only `pos.sqlite` and its WAL are
// copied to a temporary folder, so neither the PIN key nor the cloud link are ever read. It runs
// only with PILOT_COPY_DIR pointing to a copy of the pilot's data folder.
const PILOT = process.env.PILOT_COPY_DIR ?? ''

describe.skipIf(!PILOT || !existsSync(join(PILOT, 'pos.sqlite')))(
  'the copy of the pilot restaurant',
  () => {
    function openPilot() {
      const dir = folder('pilot-')
      for (const file of ['pos.sqlite', 'pos.sqlite-wal', 'pos.sqlite-shm'])
        if (existsSync(join(PILOT, file))) copyFileSync(join(PILOT, file), join(dir, file))
      const db = openDatabase(join(dir, 'pos.sqlite'))
      applyMigrations(db)
      const restaurantId = String(
        db.prepare('SELECT id FROM restaurants WHERE active = 1 ORDER BY created_at LIMIT 1').get()
          ?.id,
      )
      return { db, restaurantId }
    }

    it('builds, fits the limit, the cloud accepts it, and a new PC saves the same rows', async () => {
      const { db, restaurantId } = openPilot()
      const copy = buildCopy(db, restaurantId)
      expect(Buffer.byteLength(JSON.stringify(copy))).toBeLessThan(MAX_COPY_BYTES)
      for (const c of copy.credentials) {
        expect(c.pin_hash).toMatch(/^scrypt\$/)
        if (c.password_hash !== null) expect(c.password_hash).toMatch(/^scrypt\$/)
      }
      // Every credential that is already a verifier travels, and nothing else does. (The hub turns the
      // old HMAC PINs into verifiers when it starts, with its own key: this copy never has that key,
      // so the PINs still in the old form stay behind here, as they would on a PC that was not started.)
      const verifiers = db
        .prepare(
          "SELECT user_id FROM user_credentials WHERE restaurant_id = ? AND pin_hash LIKE 'scrypt$%' AND (password_hash IS NULL OR password_hash LIKE 'scrypt$%')",
        )
        .all(restaurantId)
        .map((r) => String(r.user_id))
        .sort()
      expect(copy.credentials.map((c) => c.user_id).sort()).toEqual(verifiers)

      const world = await createWorld()
      const hub = await world.newHub(restaurantId)
      const put = await world.request(
        'PUT',
        '/v1/snapshots/copy',
        { fingerprint: 'pilot', content: copy },
        hub.credential,
      )
      expect(put.status, await put.clone().text()).toBe(204)

      const fresh = emptyHub()
      importCopy(fresh, {
        restaurantId,
        copy: JSON.parse(JSON.stringify(copy)),
        events: [],
        startSequence: 0,
        historyFrom: '2026-10-25',
      })
      expectSameData(db, fresh, restaurantId)
      expect(buildCopy(fresh, restaurantId)).toEqual(copy)
    }, 60_000)
  },
)
