import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { handle } from '@pos/cloud/api'
import { CloudRecords, saveRecords } from '@pos/cloud/records'
import { createWorld } from '@pos/cloud/testing'
import { MemoryBucket } from '@pos/cloud/testing/records'
import { CATALOG_OPERATIONS, EditConflict, newId, OPERATIONS } from '@pos/core'
import { applyMigrations, type SqliteDatabase } from '@pos/db'
import { openDatabase } from '@pos/db/node'
import { afterEach, describe, expect, it } from 'vitest'
import { ensureAdmin, ensureRestaurant, ensureRoles } from '../access/initial'
import { AccessService } from '../access/service'
import { editRecords } from '../records/edit'
import { readMenu } from '../seed/menu'
import { seed } from '../seed/seed'
import { importCopy } from './copy'
import { CloudRecordsSync, EditRefused, OfflineError } from './records'

// Edge cases of the records sync (task 1.11b, ADR-021): cuts in the middle of a download, records
// that cannot be applied, sessions closed by a change, conflicts, a lost answer, the seed on a
// linked hub, photos and the PIN verifiers the cloud makes.

const CLOUD = 'https://cloud.faro.test'
const NOW = '2026-12-18T15:00:00.000Z'
const MENU = readMenu(
  readFileSync(
    fileURLToPath(new URL('../../../../docs/datos/carta-la-spritzzeria.yaml', import.meta.url)),
    'utf8',
  ),
)

const folders: string[] = []
afterEach(() => {
  for (const f of folders.splice(0)) rmSync(f, { recursive: true, force: true })
})
const folder = () => {
  const f = mkdtempSync(join(tmpdir(), 'faro-records-edges-'))
  folders.push(f)
  return f
}

async function cloudWorld() {
  const cloud = await createWorld()
  const net = {
    up: true,
    copyPuts: 0,
    posts: 0,
    /** Record downloads left before the connection drops (null: never). */
    recordGetsLeft: null as number | null,
    /** The cloud saves an edit but the answer never arrives. */
    loseNextAnswer: false,
  }
  const bucket = new MemoryBucket()
  const fetchCloud: typeof fetch = async (input, init) => {
    if (!net.up) throw new TypeError('fetch failed')
    const url = String(input)
    if (init?.method === 'PUT' && url.endsWith('/v1/snapshots/copy')) net.copyPuts++
    if (init?.method === 'POST' && url.endsWith('/v1/hubs/edits')) net.posts++
    if ((!init?.method || init.method === 'GET') && url.includes('/v1/hubs/records')) {
      if (net.recordGetsLeft !== null) {
        if (net.recordGetsLeft === 0) throw new TypeError('fetch failed')
        net.recordGetsLeft--
      }
    }
    const answer = await handle(new Request(url, init), {
      sql: cloud.sql,
      clock: () => cloud.clock.now,
      photos: bucket,
    })
    if (net.loseNextAnswer && url.endsWith('/v1/hubs/edits')) {
      net.loseNextAnswer = false
      throw new TypeError('fetch failed')
    }
    return answer
  }
  return { cloud, net, bucket, fetchCloud }
}
type CloudWorld = Awaited<ReturnType<typeof cloudWorld>>

async function oldHub(w: CloudWorld, options: { passwordCost?: number } = {}) {
  const db = openDatabase(':memory:')
  applyMigrations(db)
  const restaurantId = ensureRestaurant(db, NOW)
  const roles = ensureRoles(db, restaurantId, NOW)
  const access = new AccessService({
    db,
    restaurantId,
    key: Buffer.alloc(32, 3),
    clock: () => NOW,
    passwordCost: options.passwordCost ?? 1,
  })
  ensureAdmin(db, access, roles.admin, false)
  seed(db, access, { restaurantId, roles, menu: MENU }, NOW)
  // Without variants: the cloud sets the price of one that has them to its cheapest variant's.
  const [first, second] = db
    .prepare(
      `SELECT id FROM products WHERE id NOT IN (SELECT product_id FROM variants)
       ORDER BY id LIMIT 2`,
    )
    .all()
  db.prepare("UPDATE products SET name = 'Pizza', price = 30000 WHERE id = ?").run(
    String(first?.id),
  )
  db.prepare("UPDATE products SET name = 'Lasaña', price = 28000 WHERE id = ?").run(
    String(second?.id),
  )
  const location = String(db.prepare('SELECT id FROM locations').get()?.id)
  const registered = await w.cloud.newHub(restaurantId, location)
  return {
    db,
    restaurantId,
    location,
    roles,
    access,
    hubId: registered.hub.id,
    ...attach(w, db, restaurantId, registered.credential),
  }
}

function attach(w: CloudWorld, db: SqliteDatabase, restaurantId: string, credential: string) {
  const photosDir = join(folder(), 'photos')
  const applied: { version: number; sessionIds: string[] }[] = []
  const failures: unknown[] = []
  const sync = new CloudRecordsSync({
    url: CLOUD,
    db,
    restaurantId,
    credential: () => credential,
    fetch: w.fetchCloud,
    photosDir,
    onApplied: (c) => applied.push(c),
    onFailure: (e) => failures.push(e),
    retryDelaysMs: [3_600_000],
    syncEveryMs: 3_600_000,
    pageSize: 3,
    timers: { set: () => 0, clear: () => {} },
  })
  return { sync, applied, failures, photosDir, credential }
}
type Hub = Awaited<ReturnType<typeof oldHub>>

const adminOf = (db: SqliteDatabase) =>
  String(
    db
      .prepare(
        "SELECT u.id FROM users u JOIN roles r ON r.id = u.role_id WHERE r.system_key = 'admin'",
      )
      .get()?.id,
  )
const productId = (db: SqliteDatabase, name: string) =>
  String(db.prepare('SELECT id FROM products WHERE name = ?').get(name)?.id)
const priceOf = (db: SqliteDatabase, name: string) =>
  Number(db.prepare('SELECT price FROM products WHERE name = ?').get(name)?.price)
const catalogVersion = (db: SqliteDatabase) =>
  Number(db.prepare("SELECT value FROM counters WHERE name = 'catalog'").get()?.value)

function panelEdit(w: CloudWorld, a: Hub, operation: string, data: unknown) {
  return new CloudRecords(w.cloud.sql, () => w.cloud.clock.now, {
    pinCost: 1,
    passwordCost: 1,
  }).edit({
    restaurantId: a.restaurantId,
    locationId: a.location,
    operation,
    data,
    userId: adminOf(a.db),
    origin: 'panel',
    hubId: null,
  })
}

const registerEdit = (
  a: Hub,
  name: string,
  data: unknown,
  options: { baseVersion?: number } = {},
) =>
  editRecords(
    { db: a.db, restaurantId: a.restaurantId, secrets: a.access.editSecrets(), cloud: a.sync },
    name,
    OPERATIONS[name] ?? CATALOG_OPERATIONS['catalog.changes'],
    data,
    { userId: adminOf(a.db), deviceId: null },
    options,
  )

const dump = (db: SqliteDatabase) =>
  ['products', 'categories', 'dining_tables', 'zones', 'users', 'roles'].map((t) =>
    db.prepare(`SELECT id, version FROM ${t} ORDER BY id`).all(),
  )

describe('a download cut in the middle', () => {
  it('applies nothing of the pages it got; after the reconnection everything comes, once', async () => {
    const w = await cloudWorld()
    const a = await oldHub(w)
    await a.sync.sync()
    for (let i = 0; i < 6; i++)
      await panelEdit(w, a, 'catalog.changes', {
        changes: [
          {
            entity: 'products',
            id: productId(a.db, i % 2 ? 'Pizza' : 'Lasaña'),
            data: { price: 41000 + i },
          },
          {
            entity: 'zones',
            id: newId(),
            data: { name: `Z${i}`, position: i, level: 1, active: true },
          },
        ],
      })
    const cursor = a.sync.cursor()
    const before = dump(a.db)
    // Two pages arrive and then the line drops.
    w.net.recordGetsLeft = 2
    await a.sync.sync()
    expect(a.sync.cursor()).toBe(cursor)
    expect(dump(a.db)).toEqual(before)
    expect(a.applied).toEqual([])
    w.net.recordGetsLeft = null
    await a.sync.sync()
    expect(a.sync.cursor()).toBeGreaterThan(cursor)
    expect(priceOf(a.db, 'Pizza')).toBe(41005)
    expect(priceOf(a.db, 'Lasaña')).toBe(41004)
    expect(a.db.prepare("SELECT count(*) AS n FROM zones WHERE name LIKE 'Z%'").get()?.n).toBe(6)
    expect(a.applied).toHaveLength(1)
    // Idempotent: the same download again changes nothing.
    const done = dump(a.db)
    await a.sync.sync()
    expect(dump(a.db)).toEqual(done)
  })

  it('with a page of one record, a table that comes before its zone, or a user before its role, still applies', async () => {
    const w = await cloudWorld()
    const a = await oldHub(w)
    await a.sync.sync()
    const zone = newId()
    const table = newId()
    // The table's version is made lower than its zone's, as if another edit had moved things.
    await panelEdit(w, a, 'catalog.changes', {
      changes: [
        { entity: 'zones', id: zone, data: { name: 'Patio', position: 5, level: 1, active: true } },
        {
          entity: 'dining_tables',
          id: table,
          data: {
            zone_id: zone,
            name: 'P1',
            shape: 'square',
            x: 0,
            y: 0,
            width: 8,
            height: 8,
            rotation: 0,
            capacity: 2,
            active: true,
          },
        },
      ],
    })
    await panelEdit(w, a, 'catalog.changes', {
      changes: [{ entity: 'zones', id: zone, data: { name: 'Patio 2' } }],
    })
    const role = await panelEdit(w, a, 'staff.role', {
      name: 'Runner',
      permissions: ['take_order'],
    })
    const roleId = (role as { result: { id: string } }).result.id
    await panelEdit(w, a, 'staff.person', {
      new_id: newId(),
      name: 'Rita',
      role_id: roleId,
      access: { type: 'pin' },
    })
    const one = new CloudRecordsSync({
      url: CLOUD,
      db: a.db,
      restaurantId: a.restaurantId,
      credential: () => a.credential,
      fetch: w.fetchCloud,
      pageSize: 1,
      onFailure: (e) => a.failures.push(e),
      timers: { set: () => 0, clear: () => {} },
    })
    await one.sync()
    expect(a.failures).toEqual([])
    expect(a.db.prepare('SELECT name FROM zones WHERE id = ?').get(zone)?.name).toBe('Patio 2')
    expect(a.db.prepare('SELECT zone_id FROM dining_tables WHERE id = ?').get(table)?.zone_id).toBe(
      zone,
    )
    expect(a.db.prepare("SELECT count(*) AS n FROM users WHERE name = 'Rita'").get()?.n).toBe(1)
    expect(a.db.prepare('PRAGMA foreign_key_check').all()).toEqual([])
  })
})

describe('a record this PC cannot apply', () => {
  it('is set aside and reported; the rest of the download still applies and the cursor moves', async () => {
    const w = await cloudWorld()
    const a = await oldHub(w)
    await a.sync.sync()
    // A permission the role already has here under another id (a second row for the same pair).
    const existing = a.db
      .prepare('SELECT role_id, permission FROM role_permissions WHERE active = 1 LIMIT 1')
      .get()
    await saveRecords(w.cloud.owner, a.restaurantId, [
      {
        entity: 'role_permissions',
        id: newId(),
        locationId: null,
        content: {
          created_at: NOW,
          updated_at: NOW,
          user_id: null,
          device_id: null,
          active: 1,
          role_id: String(existing?.role_id),
          permission: String(existing?.permission),
        },
        before: null,
        userId: null,
        origin: 'system',
        hubId: null,
        now: NOW,
      },
    ])
    await panelEdit(w, a, 'catalog.changes', {
      changes: [{ entity: 'products', id: productId(a.db, 'Pizza'), data: { price: 33333 } }],
    })
    await a.sync.sync()
    expect(priceOf(a.db, 'Pizza')).toBe(33333)
    expect(a.failures.length).toBeGreaterThan(0)
    // What comes later still applies, with the stuck record around.
    await panelEdit(w, a, 'catalog.changes', {
      changes: [{ entity: 'products', id: productId(a.db, 'Lasaña'), data: { price: 27777 } }],
    })
    await a.sync.sync()
    expect(priceOf(a.db, 'Lasaña')).toBe(27777)
    expect(a.db.prepare('PRAGMA foreign_key_check').all()).toEqual([])
  })
})

describe('sessions close when the person changes', () => {
  async function waiter(w: CloudWorld, a: Hub) {
    const role = (await panelEdit(w, a, 'staff.role', {
      name: 'Mesero 2',
      permissions: ['take_order'],
    })) as { result: { id: string } }
    const person = (await panelEdit(w, a, 'staff.person', {
      new_id: newId(),
      name: 'Mario',
      role_id: role.result.id,
      access: { type: 'pin' },
    })) as { result: { userId: string }; ok: boolean }
    expect(person.ok).toBe(true)
    await a.sync.sync()
    const userId = person.result.userId
    const location = a.location
    const device = newId()
    a.db
      .prepare(
        `INSERT INTO devices (id, restaurant_id, created_at, updated_at, version, user_id, device_id, active, location_id, name, type)
         VALUES (?, ?, ?, ?, 1, NULL, NULL, 1, ?, 'Cel', 'waiter')`,
      )
      .run(device, a.restaurantId, NOW, NOW, location)
    const open = () => {
      const id = newId()
      a.db
        .prepare(
          'INSERT INTO sessions (id, restaurant_id, user_id, device_id, secret_hash, start, last_used) VALUES (?, ?, ?, ?, ?, ?, ?)',
        )
        .run(id, a.restaurantId, userId, device, 'x', NOW, NOW)
      return id
    }
    const closed = (id: string) =>
      a.db.prepare('SELECT closed_at FROM sessions WHERE id = ?').get(id)?.closed_at !== null
    return { userId, role: role.result.id, open, closed }
  }

  it('another role, archived, or a new PIN closes them; an unrelated change does not', async () => {
    const w = await cloudWorld()
    const a = await oldHub(w)
    await a.sync.sync()
    const m = await waiter(w, a)
    const base = {
      new_id: undefined,
      id: m.userId,
      name: 'Mario',
      role_id: m.role,
      active: true,
    }
    // An unrelated change (a price) leaves it open.
    const s1 = m.open()
    await panelEdit(w, a, 'catalog.changes', {
      changes: [{ entity: 'products', id: productId(a.db, 'Pizza'), data: { price: 30001 } }],
    })
    await a.sync.sync()
    expect(m.closed(s1)).toBe(false)
    // The name alone leaves it open too.
    await panelEdit(w, a, 'staff.person', { ...base, name: 'Mario P.' })
    await a.sync.sync()
    expect(m.closed(s1)).toBe(false)
    // A new PIN closes it.
    await panelEdit(w, a, 'staff.person', { ...base, name: 'Mario P.', regenerate_pin: true })
    await a.sync.sync()
    expect(m.closed(s1)).toBe(true)
    // Another role closes it (the person goes to the admin's role… a role they did not have).
    const s2 = m.open()
    const other = (await panelEdit(w, a, 'staff.role', {
      name: 'Barra',
      permissions: ['take_order'],
    })) as { result: { id: string } }
    await panelEdit(w, a, 'staff.person', { ...base, name: 'Mario P.', role_id: other.result.id })
    await a.sync.sync()
    expect(m.closed(s2)).toBe(true)
    // Archived closes it, and the devices were told which sessions.
    const s3 = m.open()
    const told = a.applied.length
    await panelEdit(w, a, 'staff.person', {
      ...base,
      name: 'Mario P.',
      role_id: other.result.id,
      active: false,
    })
    await a.sync.sync()
    expect(m.closed(s3)).toBe(true)
    expect(a.applied.slice(told).flatMap((x) => x.sessionIds)).toContain(s3)
  }, 60_000)

  it('a PIN the cloud made is the one this hub looks up', async () => {
    const w = await cloudWorld()
    const a = await oldHub(w, { passwordCost: 15 })
    await a.sync.sync()
    const role = (await new CloudRecords(w.cloud.sql, () => w.cloud.clock.now).edit({
      restaurantId: a.restaurantId,
      locationId: a.location,
      operation: 'staff.role',
      data: { name: 'Mesero 2', permissions: ['take_order'] },
      userId: adminOf(a.db),
      origin: 'panel',
      hubId: null,
    })) as { ok: true; result: { id: string } }
    const person = (await new CloudRecords(w.cloud.sql, () => w.cloud.clock.now).edit({
      restaurantId: a.restaurantId,
      locationId: a.location,
      operation: 'staff.person',
      data: { new_id: newId(), name: 'Mario', role_id: role.result.id, access: { type: 'pin' } },
      userId: adminOf(a.db),
      origin: 'panel',
      hubId: null,
    })) as { ok: true; result: { userId: string; pin: string } }
    await a.sync.sync()
    const access = new AccessService({
      db: a.db,
      restaurantId: a.restaurantId,
      key: Buffer.alloc(32, 3),
      clock: () => NOW,
      passwordCost: 15,
    })
    const stored = a.db
      .prepare('SELECT pin_hash FROM user_credentials WHERE user_id = ? AND current = 1')
      .get(person.result.userId)
    expect(stored?.pin_hash).toBe(access.pinFingerprint(person.result.pin))
  }, 60_000)
})

describe('editing from the register', () => {
  it('a record this PC itself changed after the screen loaded is a conflict, before asking the cloud', async () => {
    const w = await cloudWorld()
    const a = await oldHub(w)
    await a.sync.sync()
    const pizza = productId(a.db, 'Pizza')
    const loaded = catalogVersion(a.db)
    await panelEdit(w, a, 'catalog.changes', {
      changes: [{ entity: 'products', id: pizza, data: { price: 31000 } }],
    })
    await a.sync.sync()
    const posts = w.net.posts
    await expect(
      registerEdit(
        a,
        'catalog.changes',
        { changes: [{ entity: 'products', id: pizza, data: { price: 35000 } }] },
        { baseVersion: loaded },
      ),
    ).rejects.toBeInstanceOf(EditConflict)
    expect(w.net.posts).toBe(posts)
    expect(priceOf(a.db, 'Pizza')).toBe(31000)
  })

  it('a revoked PC is refused with 401 and nothing changes', async () => {
    const w = await cloudWorld()
    const a = await oldHub(w)
    await a.sync.sync()
    await w.cloud.cloud.revokeHub(a.hubId)
    await expect(
      registerEdit(a, 'catalog.changes', {
        changes: [{ entity: 'products', id: productId(a.db, 'Pizza'), data: { price: 1 } }],
      }),
    ).rejects.toMatchObject({ status: 401 })
    await expect(
      registerEdit(a, 'catalog.changes', {
        changes: [{ entity: 'products', id: productId(a.db, 'Pizza'), data: { price: 1 } }],
      }),
    ).rejects.toBeInstanceOf(EditRefused)
    expect(priceOf(a.db, 'Pizza')).toBe(30000)
    // Downloading does not crash either.
    await a.sync.sync()
    expect(priceOf(a.db, 'Pizza')).toBe(30000)
  })

  it('without the permission in the cloud, 403 and nothing changes here', async () => {
    const w = await cloudWorld()
    const a = await oldHub(w)
    await a.sync.sync()
    // The cloud's record of the admin's role loses the permission; the hub still has it.
    const manage = a.db
      .prepare(
        "SELECT rp.id FROM role_permissions rp JOIN roles r ON r.id = rp.role_id WHERE r.system_key = 'admin' AND rp.permission = 'edit_catalog'",
      )
      .get()
    if (manage) {
      await w.cloud.owner.query(
        `UPDATE records SET content = jsonb_set(content, '{active}', '0') WHERE restaurant_id = $1 AND entity = 'role_permissions' AND id = $2`,
        [a.restaurantId, String(manage.id)],
      )
      await expect(
        registerEdit(a, 'catalog.changes', {
          changes: [{ entity: 'products', id: productId(a.db, 'Pizza'), data: { name: 'Otra' } }],
        }),
      ).rejects.toMatchObject({ status: 403 })
      expect(a.db.prepare("SELECT count(*) AS n FROM products WHERE name = 'Otra'").get()?.n).toBe(
        0,
      )
    }
  })

  it('the cloud saved but the answer was lost: the register says offline, then the next download brings the change', async () => {
    const w = await cloudWorld()
    const a = await oldHub(w)
    await a.sync.sync()
    w.net.loseNextAnswer = true
    await expect(
      registerEdit(a, 'catalog.changes', {
        changes: [{ entity: 'products', id: productId(a.db, 'Pizza'), data: { price: 36000 } }],
      }),
    ).rejects.toBeInstanceOf(OfflineError)
    expect(priceOf(a.db, 'Pizza')).toBe(30000)
    await a.sync.sync()
    expect(priceOf(a.db, 'Pizza')).toBe(36000)
    expect(a.failures).toEqual([])
  })

  it('saving a new person twice with the same id creates one', async () => {
    const w = await cloudWorld()
    const a = await oldHub(w)
    await a.sync.sync()
    const roleId = String(a.roles.waiter)
    const data = { new_id: newId(), name: 'Dora', role_id: roleId, access: { type: 'pin' } }
    const attempts = await Promise.allSettled([
      registerEdit(a, 'staff.person', data),
      registerEdit(a, 'staff.person', data),
    ])
    await a.sync.sync()
    expect(a.db.prepare("SELECT count(*) AS n FROM users WHERE name = 'Dora'").get()?.n).toBe(1)
    const inCloud = await w.cloud.owner.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM records WHERE entity = 'users' AND content->>'name' = 'Dora'",
    )
    expect(inCloud[0]?.n, JSON.stringify(attempts.map((x) => x.status))).toBe(1)
  }, 60_000)

  // The cloud's check is `after = cursor` plus what this PC already has past it (`known`): a reload
  // and a save before the download finishes do not conflict with its own save.
  it('a save right after another one, with the screen reloaded and the download still in flight, is not a conflict with itself', async () => {
    const w = await cloudWorld()
    const a = await oldHub(w)
    await a.sync.sync()
    const pizza = productId(a.db, 'Pizza')
    await registerEdit(a, 'catalog.changes', {
      changes: [{ entity: 'products', id: pizza, data: { price: 31000 } }],
    })
    // The screen reloads (its base is the hub's version now) but nothing downloaded since.
    const base = catalogVersion(a.db)
    await expect(
      registerEdit(
        a,
        'catalog.changes',
        { changes: [{ entity: 'products', id: pizza, data: { price: 32000 } }] },
        { baseVersion: base },
      ),
    ).resolves.toBeDefined()
    expect(priceOf(a.db, 'Pizza')).toBe(32000)
  })
})

describe('a reload after saving', () => {
  it('once the download finished, the next save is not a conflict', async () => {
    const w = await cloudWorld()
    const a = await oldHub(w)
    await a.sync.sync()
    const pizza = productId(a.db, 'Pizza')
    await registerEdit(a, 'catalog.changes', {
      changes: [{ entity: 'products', id: pizza, data: { price: 31000 } }],
    })
    await a.sync.idle()
    await expect(
      registerEdit(
        a,
        'catalog.changes',
        { changes: [{ entity: 'products', id: pizza, data: { price: 32000 } }] },
        { baseVersion: catalogVersion(a.db) },
      ),
    ).resolves.toBeDefined()
    expect(priceOf(a.db, 'Pizza')).toBe(32000)
  })
})

describe('a hub that wrote without the cloud', () => {
  it('the seed on a linked hub goes up once, and the cloud has it', async () => {
    const w = await cloudWorld()
    const a = await oldHub(w)
    await a.sync.sync()
    expect(w.net.copyPuts).toBe(1)
    // The seed (or a hub from before 1.11b) writes straight into the hub.
    a.db
      .prepare(
        `UPDATE products SET price = 12345, version = (SELECT value FROM counters WHERE name = 'catalog') + 1 WHERE name = 'Pizza'`,
      )
      .run()
    a.db.prepare("UPDATE counters SET value = value + 1 WHERE name = 'catalog'").run()
    expect(a.sync.inStep()).toBe(false)
    await a.sync.sync()
    expect(w.net.copyPuts).toBe(2)
    expect(a.sync.inStep()).toBe(true)
    await a.sync.sync()
    expect(w.net.copyPuts).toBe(2)
    const cloud = await w.cloud.owner.query<{ price: number }>(
      "SELECT (content->>'price')::int AS price FROM records WHERE entity = 'products' AND content->>'name' = 'Pizza'",
    )
    expect(cloud[0]?.price).toBe(12345)
  })

  it('while the internet is down the copy stays pending and goes up when it returns', async () => {
    const w = await cloudWorld()
    const a = await oldHub(w)
    w.net.up = false
    await a.sync.sync()
    expect(a.sync.inStep()).toBe(false)
    expect(w.net.copyPuts).toBe(0)
    w.net.up = true
    await a.sync.sync()
    expect(w.net.copyPuts).toBe(1)
    expect(a.sync.inStep()).toBe(true)
  })
})

describe('photos', () => {
  it('uploaded once, never again; a new PC gets them; an edit of the photo goes through', async () => {
    const w = await cloudWorld()
    const a = await oldHub(w)
    const bytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 9, 8, 7, 6])
    const name = `${createHash('sha256').update(bytes).digest('hex').slice(0, 24)}.jpg`
    mkdirSync(a.photosDir, { recursive: true })
    writeFileSync(join(a.photosDir, name), bytes)
    await a.sync.sync()
    // A photo the register saved is uploaded by name, and then the edit uses it.
    expect(await a.sync.uploadPhoto(name)).toBe(true)
    expect(w.bucket.puts).toBe(1)
    await registerEdit(a, 'catalog.photo', { product_id: productId(a.db, 'Pizza'), photo: name })
    expect(a.db.prepare('SELECT photo FROM products WHERE name = ?').get('Pizza')?.photo).toBe(name)
    await a.sync.sync()
    await a.sync.sync()
    expect(w.bucket.puts).toBe(1)
    // A photo that is not there is not uploaded.
    expect(await a.sync.uploadPhoto(`${'0'.repeat(24)}.jpg`)).toBe(false)
    // Without internet the upload says no and does not throw.
    w.net.up = false
    expect(await a.sync.uploadPhoto(name)).toBe(false)
    w.net.up = true
    expect(readFileSync(join(a.photosDir, name))).toEqual(bytes)
  })
})

describe('a new register PC installed from the cloud', () => {
  async function installed(w: CloudWorld, a: Hub) {
    // It replaces the old PC: a location has one active register PC (task 1.11c-3).
    expect(await w.cloud.cloud.revokeHub(a.hubId)).toBe(true)
    const registered = await w.cloud.newHub(a.restaurantId, a.location)
    const r = await w.fetchCloud(`${CLOUD}/v1/hubs/copy`, {
      method: 'GET',
      headers: { authorization: `Bearer ${registered.credential}` },
    })
    expect(r.status).toBe(200)
    const body = (await r.json()) as { content: Parameters<typeof importCopy>[1]['copy'] }
    const db = openDatabase(':memory:')
    applyMigrations(db)
    importCopy(db, {
      restaurantId: a.restaurantId,
      copy: body.content,
      events: [],
      startSequence: 0,
      historyFrom: '2026-12-18',
    })
    return { db, ...attach(w, db, a.restaurantId, registered.credential) }
  }

  it('has what the panel edited, goes on in step and does not send the whole copy back', async () => {
    const w = await cloudWorld()
    const a = await oldHub(w)
    await a.sync.sync()
    await panelEdit(w, a, 'catalog.changes', {
      changes: [{ entity: 'products', id: productId(a.db, 'Pizza'), data: { price: 34000 } }],
    })
    const b = await installed(w, a)
    expect(priceOf(b.db, 'Pizza')).toBe(34000)
    await b.sync.sync()
    expect(b.failures).toEqual([])
    expect(b.applied).toEqual([])
    expect(b.sync.inStep()).toBe(true)
    // And it edits through the cloud afterwards, as a normal PC.
    await expect(
      editRecords(
        { db: b.db, restaurantId: a.restaurantId, secrets: a.access.editSecrets(), cloud: b.sync },
        'catalog.changes',
        CATALOG_OPERATIONS['catalog.changes'],
        { changes: [{ entity: 'products', id: productId(b.db, 'Pizza'), data: { price: 35000 } }] },
        { userId: adminOf(b.db), deviceId: null },
        { baseVersion: catalogVersion(b.db) },
      ),
    ).resolves.toBeDefined()
    expect(priceOf(b.db, 'Pizza')).toBe(35000)
  })

  // A PC installed from the cloud's copy starts with the cursor and the in-step marker at its
  // version: its first sync does not upload the whole copy as if it had written something.
  it('does not send the whole copy back on its first sync', async () => {
    const w = await cloudWorld()
    const a = await oldHub(w)
    await a.sync.sync()
    const puts = w.net.copyPuts
    const b = await installed(w, a)
    await b.sync.sync()
    expect(w.net.copyPuts).toBe(puts)
  })
})
