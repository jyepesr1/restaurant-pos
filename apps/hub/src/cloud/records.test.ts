import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { handle } from '@pos/cloud/api'
import { CloudRecords } from '@pos/cloud/records'
import { createWorld, type World } from '@pos/cloud/testing'
import { MemoryBucket } from '@pos/cloud/testing/records'
import { CATALOG_OPERATIONS, EditConflict, newId, STAFF_OPERATIONS } from '@pos/core'
import { applyMigrations, type SqliteDatabase } from '@pos/db'
import { openDatabase } from '@pos/db/node'
import { afterEach, describe, expect, it } from 'vitest'
import { ensureAdmin, ensureRestaurant, ensureRoles } from '../access/initial'
import { AccessService } from '../access/service'
import { NO_SECRETS } from '../printing/routes'
import { editRecords } from '../records/edit'
import { readMenu } from '../seed/menu'
import { seed } from '../seed/seed'
import { buildCopy, importCopy } from './copy'
import { applyCloudRecords, CloudRecordsSync, OfflineError, RECORDS_CURSOR } from './records'

// The restaurant's data comes down from the cloud and the register edits through it (task 1.11b,
// ADR-021): against the real cloud API on PGlite, with the internet cut when the test says.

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
  const f = mkdtempSync(join(tmpdir(), 'faro-records-'))
  folders.push(f)
  return f
}

async function cloudWorld() {
  const cloud = await createWorld()
  const net = { up: true, puts: 0 }
  const bucket = new MemoryBucket()
  const fetchCloud: typeof fetch = async (input, init) => {
    if (!net.up) throw new TypeError('fetch failed')
    if (init?.method === 'PUT' && String(input).endsWith('/v1/snapshots/copy')) net.puts++
    return handle(new Request(String(input), init), {
      sql: cloud.sql,
      clock: () => cloud.clock.now,
      photos: bucket,
    })
  }
  return { cloud, net, bucket, fetchCloud }
}
type CloudWorld = Awaited<ReturnType<typeof cloudWorld>>

/** A hub from before 1.11b with the menu, its floor plan and its staff, registered in the cloud. */
async function oldHub(w: CloudWorld) {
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
  seed(db, access, { restaurantId, roles, menu: MENU }, NOW)
  // Two products with names the tests use. Without variants: the cloud sets the price of one that
  // has them to its cheapest variant's.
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
  return { db, restaurantId, location, ...attach(w, db, restaurantId, registered.credential) }
}

/** The records sync of a hub, with the waits out of the way (the test calls `sync`). */
function attach(
  w: CloudWorld,
  db: SqliteDatabase,
  restaurantId: string,
  credential: string,
  occupied: Set<string> = new Set(),
) {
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
    pageSize: 7,
    occupiedTable: (id) => occupied.has(id),
  })
  return { sync, applied, failures, photosDir, credential, occupied }
}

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

/** An edit made in the owner's panel (the cloud alone). */
function panelEdit(
  cloud: World,
  hub: { restaurantId: string; location: string; db: SqliteDatabase },
  operation: string,
  data: unknown,
) {
  return new CloudRecords(cloud.sql, () => cloud.clock.now, { pinCost: 1, passwordCost: 1 }).edit({
    restaurantId: hub.restaurantId,
    locationId: hub.location,
    operation,
    data,
    userId: adminOf(hub.db),
    origin: 'panel',
    hubId: null,
  })
}

describe('a hub from before 1.11b', () => {
  it('uploads its copy once, downloads the records, and is then in step with the cloud', async () => {
    const w = await cloudWorld()
    const a = await oldHub(w)
    expect(a.sync.inStep()).toBe(false)
    await a.sync.sync()
    expect(w.net.puts).toBe(1)
    expect(a.sync.cursor()).toBeGreaterThan(0)
    expect(a.sync.inStep()).toBe(true)
    // Its own data came back as it was: nothing changed here.
    expect(a.applied).toEqual([])
    // Again: nothing goes up, nothing changes.
    await a.sync.sync()
    expect(w.net.puts).toBe(1)
    expect(a.failures).toEqual([])
  })
})

describe('what changes in the cloud comes down', () => {
  it('a price from the panel: applied here with its history, and the devices are told', async () => {
    const w = await cloudWorld()
    const a = await oldHub(w)
    await a.sync.sync()
    const r = await panelEdit(w.cloud, a, 'catalog.changes', {
      changes: [{ entity: 'products', id: productId(a.db, 'Pizza'), data: { price: 32000 } }],
    })
    expect(r.ok).toBe(true)
    await a.sync.sync()
    expect(priceOf(a.db, 'Pizza')).toBe(32000)
    expect(a.applied).toHaveLength(1)
    // The copied-price check knows the new price from that version on.
    const history = a.db
      .prepare(
        "SELECT version, after FROM catalog_changes WHERE entity = 'products' AND record_id = ? ORDER BY version DESC",
      )
      .get(productId(a.db, 'Pizza'))
    expect(JSON.parse(String(history?.after)).price).toBe(32000)
    expect(Number(history?.version)).toBe(a.applied[0]?.version)
    // Still in step: nothing to send back.
    expect(a.sync.inStep()).toBe(true)
  })

  it('days without internet: the hub keeps serving what it had, and then gets everything at once', async () => {
    const w = await cloudWorld()
    const a = await oldHub(w)
    await a.sync.sync()
    w.net.up = false
    // Many changes meanwhile, more than a page.
    for (const [i, name] of ['Pizza', 'Lasaña', 'Pizza'].entries())
      expect(
        (
          await panelEdit(w.cloud, a, 'catalog.changes', {
            changes: [
              { entity: 'products', id: productId(a.db, name), data: { price: 40000 + i } },
            ],
          })
        ).ok,
      ).toBe(true)
    const zone = newId()
    const tables = Array.from({ length: 12 }, () => newId())
    const floor = await panelEdit(w.cloud, a, 'catalog.changes', {
      changes: [
        {
          entity: 'zones',
          id: zone,
          data: { name: 'Terraza', position: 2, level: 1, active: true },
        },
        ...tables.map((id, n) => ({
          entity: 'dining_tables',
          id,
          data: {
            zone_id: zone,
            name: `T${n + 1}`,
            shape: 'square',
            x: n * 10,
            y: 0,
            width: 8,
            height: 8,
            rotation: 0,
            capacity: 2,
            active: true,
          },
        })),
      ],
    })
    expect(floor, JSON.stringify(floor)).toMatchObject({ ok: true })
    const before = a.sync.cursor()
    await a.sync.sync()
    // Without internet nothing changed here, and the menu is still there.
    expect(a.sync.cursor()).toBe(before)
    expect(priceOf(a.db, 'Pizza')).toBe(30000)
    w.net.up = true
    await a.sync.sync()
    expect(priceOf(a.db, 'Pizza')).toBe(40002)
    expect(priceOf(a.db, 'Lasaña')).toBe(40001)
    // A table came in a page before its zone's version would allow: all arrived together.
    expect(
      a.db.prepare('SELECT count(*) AS n FROM dining_tables WHERE zone_id = ?').get(zone)?.n,
    ).toBe(12)
    expect(a.failures).toEqual([])
  })
})

describe('what this PC knows and the cloud could not see', () => {
  it('a table the panel archived while it has an open order here stays until the order closes', async () => {
    const w = await cloudWorld()
    const a = await oldHub(w)
    await a.sync.sync()
    const table = String(
      a.db.prepare('SELECT id FROM dining_tables WHERE active = 1 ORDER BY id LIMIT 1').get()?.id,
    )
    // The register opened an order without internet: the cloud does not know it.
    a.occupied.add(table)
    const r = await panelEdit(w.cloud, a, 'catalog.changes', {
      changes: [{ entity: 'dining_tables', id: table, data: { active: false } }],
    })
    expect(r).toMatchObject({ ok: true })
    const active = () =>
      Number(a.db.prepare('SELECT active FROM dining_tables WHERE id = ?').get(table)?.active)
    await a.sync.sync()
    expect(active()).toBe(1)
    // Each download asks again from just before it…
    await a.sync.sync()
    expect(active()).toBe(1)
    // …and once the order is closed, it applies.
    a.occupied.delete(table)
    await a.sync.sync()
    expect(active()).toBe(0)
    expect(a.failures).toEqual([])
  })
})

describe('credentials from the cloud', () => {
  it('another email leaves nothing of the old one on this PC, and a temporary password asks to change it', async () => {
    const w = await cloudWorld()
    const a = await oldHub(w)
    const admin = adminOf(a.db)
    a.db
      .prepare(
        `UPDATE user_credentials SET email = 'antes@prueba.co', username = NULL, password_hash = 'scrypt$x',
           account_link = 'linked', local_override = 'scrypt$solo-este-pc', local_override_kind = 'staff',
           must_change_password = 0 WHERE user_id = ?`,
      )
      .run(admin)
    applyCloudRecords(a.db, a.restaurantId, [
      {
        entity: 'user_credentials',
        id: admin,
        version: 10_000,
        content: {
          email: 'despues@prueba.co',
          password_hash: 'scrypt$temporal',
          password_changed_at: NOW,
          account_link: 'linked',
          must_change_password: 1,
        },
      } as never,
    ])
    const row = a.db
      .prepare(
        'SELECT email, password_hash, local_override, local_override_kind, must_change_password FROM user_credentials WHERE user_id = ?',
      )
      .get(admin)
    expect(row).toMatchObject({
      email: 'despues@prueba.co',
      password_hash: 'scrypt$temporal',
      local_override: null,
      local_override_kind: null,
      must_change_password: 1,
    })
  })
})

describe('two locations of one restaurant', () => {
  it('the menu reaches both; the floor plan of one stays in it', async () => {
    const w = await cloudWorld()
    const a = await oldHub(w)
    await a.sync.sync()
    // The second location: a PC installed from the first one's copy, with its own location.
    const second = newId()
    const copy = buildCopy(a.db, a.restaurantId)
    const location = { ...(copy.tables.locations?.[0] ?? {}), id: second, name: 'Laureles' }
    const restaurant = copy.tables.restaurants?.[0] ?? {}
    const db = openDatabase(':memory:')
    applyMigrations(db)
    importCopy(db, {
      restaurantId: a.restaurantId,
      copy: {
        ...copy,
        tables: {
          ...copy.tables,
          restaurants: [{ ...restaurant, config: JSON.stringify({ suggested_tip: 1000 }) }],
          locations: [location],
          zones: [],
          dining_tables: [],
          floor_plan_elements: [],
          printers: [],
          card_terminals: [],
          catalog_changes: [],
        },
      },
      events: [],
      startSequence: 0,
      historyFrom: '2026-12-18',
    })
    const hub = await w.cloud.newHub(a.restaurantId, second)
    const b = { db, ...attach(w, db, a.restaurantId, hub.credential) }
    await b.sync.sync()
    expect(b.failures).toEqual([])
    // A price edited at the first location's register reaches the second.
    await editRecords(
      { db: a.db, restaurantId: a.restaurantId, secrets: NO_SECRETS, cloud: a.sync },
      'catalog.changes',
      CATALOG_OPERATIONS['catalog.changes'],
      { changes: [{ entity: 'products', id: productId(a.db, 'Lasaña'), data: { price: 29000 } }] },
      { userId: adminOf(a.db), deviceId: null },
    )
    expect(priceOf(a.db, 'Lasaña')).toBe(29000)
    await b.sync.sync()
    expect(priceOf(b.db, 'Lasaña')).toBe(29000)
    // The first one's floor plan never came to the second.
    expect(b.db.prepare('SELECT count(*) AS n FROM dining_tables').get()?.n).toBe(0)
    expect(b.db.prepare('SELECT count(*) AS n FROM locations').get()?.n).toBe(1)
  })
})

describe('editing from the register through the cloud', () => {
  it('a record the panel changed after what this PC had is a conflict: nothing saved, the new one comes down', async () => {
    const w = await cloudWorld()
    const a = await oldHub(w)
    await a.sync.sync()
    const pizza = productId(a.db, 'Pizza')
    await panelEdit(w.cloud, a, 'catalog.changes', {
      changes: [{ entity: 'products', id: pizza, data: { price: 31000 } }],
    })
    const loaded = Number(
      a.db.prepare("SELECT value FROM counters WHERE name = 'catalog'").get()?.value,
    )
    const attempt = editRecords(
      { db: a.db, restaurantId: a.restaurantId, secrets: NO_SECRETS, cloud: a.sync },
      'catalog.changes',
      CATALOG_OPERATIONS['catalog.changes'],
      { changes: [{ entity: 'products', id: pizza, data: { price: 35000 } }] },
      { userId: adminOf(a.db), deviceId: null },
      { baseVersion: loaded },
    )
    await expect(attempt).rejects.toBeInstanceOf(EditConflict)
    await expect(attempt).rejects.toThrow(
      'Otra persona guardó antes. Revisa lo que cambió y toca Guardar de nuevo.',
    )
    // What the panel saved is here now, for the screen to show.
    expect(priceOf(a.db, 'Pizza')).toBe(31000)
  })

  it('without internet nothing is saved, here or in the cloud', async () => {
    const w = await cloudWorld()
    const a = await oldHub(w)
    await a.sync.sync()
    w.net.up = false
    const before = Number(
      a.db.prepare("SELECT value FROM counters WHERE name = 'catalog'").get()?.value,
    )
    await expect(
      editRecords(
        { db: a.db, restaurantId: a.restaurantId, secrets: NO_SECRETS, cloud: a.sync },
        'catalog.changes',
        CATALOG_OPERATIONS['catalog.changes'],
        { changes: [{ entity: 'products', id: productId(a.db, 'Pizza'), data: { price: 1000 } }] },
        { userId: adminOf(a.db), deviceId: null },
      ),
    ).rejects.toBeInstanceOf(OfflineError)
    expect(priceOf(a.db, 'Pizza')).toBe(30000)
    expect(
      Number(a.db.prepare("SELECT value FROM counters WHERE name = 'catalog'").get()?.value),
    ).toBe(before)
    w.net.up = true
    await a.sync.sync()
    expect(priceOf(a.db, 'Pizza')).toBe(30000)
  })

  it('the rules refuse here first: an invalid change never reaches the cloud', async () => {
    const w = await cloudWorld()
    const a = await oldHub(w)
    await a.sync.sync()
    const cursor = a.db.prepare('SELECT value FROM counters WHERE name = ?').get(RECORDS_CURSOR)
    await expect(
      editRecords(
        { db: a.db, restaurantId: a.restaurantId, secrets: NO_SECRETS, cloud: a.sync },
        'catalog.changes',
        CATALOG_OPERATIONS['catalog.changes'],
        { changes: [{ entity: 'products', id: productId(a.db, 'Pizza'), data: { name: '' } }] },
        { userId: adminOf(a.db), deviceId: null },
      ),
    ).rejects.toThrow()
    await a.sync.sync()
    expect(a.db.prepare('SELECT value FROM counters WHERE name = ?').get(RECORDS_CURSOR)).toEqual(
      cursor,
    )
  })
})

describe('photos', () => {
  it('this PC’s photos go up once; a PC without them downloads them', async () => {
    const w = await cloudWorld()
    const a = await oldHub(w)
    const bytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4])
    const name = `${createHash('sha256').update(bytes).digest('hex').slice(0, 24)}.jpg`
    mkdirSync(a.photosDir, { recursive: true })
    writeFileSync(join(a.photosDir, name), bytes)
    a.db.prepare('UPDATE products SET photo = ? WHERE name = ?').run(name, 'Pizza')
    await a.sync.sync()
    expect([...w.bucket.objects.keys()]).toEqual([`restaurants/${a.restaurantId}/photos/${name}`])
    // A PC of the same location that has the data but not the photo (a new one) gets it.
    const db = openDatabase(':memory:')
    applyMigrations(db)
    importCopy(db, {
      restaurantId: a.restaurantId,
      copy: buildCopy(a.db, a.restaurantId),
      events: [],
      startSequence: 0,
      historyFrom: '2026-12-18',
    })
    const b = attach(w, db, a.restaurantId, a.credential)
    await b.sync.sync()
    expect(b.failures).toEqual([])
    expect(readFileSync(join(b.photosDir, name))).toEqual(bytes)
    expect(w.bucket.puts).toBe(1)
  })
})

describe('the inventory stays in the cloud (tasks 2.1 and 2.2, ADR-022)', () => {
  const permissionsOfAdmin = (db: SqliteDatabase) =>
    db
      .prepare(
        `SELECT rp.permission FROM role_permissions rp JOIN roles r ON r.id = rp.role_id
         WHERE r.system_key = 'admin' AND rp.active = 1`,
      )
      .all()
      .map((r) => String(r.permission))

  it('nothing of it comes down, the cursor goes past it and the next menu change arrives', async () => {
    const w = await cloudWorld()
    const a = await oldHub(w)
    await a.sync.sync()
    const edit = async (operation: string, data: unknown) => {
      const r = await panelEdit(w.cloud, a, operation, data)
      if (!r.ok) throw new Error(r.message)
      return r.version
    }
    await edit('inventory.activation', { enabled: true })
    const version = await edit('inventory.ingredient', {
      id: newId(),
      name: 'Harina',
      unit: 'g',
      purchase_unit: 'Kilo',
      purchase_factor: 1_000_000,
      minimum_stock: 0,
      active: true,
    })
    a.applied.length = 0
    await a.sync.sync()
    expect([a.failures, a.applied]).toEqual([[], []])
    expect([a.sync.cursor(), a.sync.inStep()]).toEqual([version, true])
    await edit('catalog.changes', {
      changes: [{ entity: 'products', id: productId(a.db, 'Pizza'), data: { price: 33000 } }],
    })
    await a.sync.sync()
    expect(priceOf(a.db, 'Pizza')).toBe(33000)
  })

  it('if a cloud ever sent them, this PC ignores what it does not know', async () => {
    const w = await cloudWorld()
    const a = await oldHub(w)
    await a.sync.sync()
    const record = { id: newId(), version: 9000, location_id: null, content: { name: 'Harina' } }
    const r = applyCloudRecords(
      a.db,
      a.restaurantId,
      [
        { ...record, entity: 'ingredients' },
        { ...record, id: newId(), entity: 'from_the_future' as never },
      ],
      { cursor: 9000 },
    )
    expect(r).toMatchObject({ changed: 0, deferred: 0 })
    expect(a.sync.cursor()).toBe(9000)
  })

  it('a register that does not know a permission saves the role without taking it away', async () => {
    const w = await cloudWorld()
    const a = await oldHub(w)
    await a.sync.sync()
    const role = a.db.prepare("SELECT id, name FROM roles WHERE system_key = 'admin'").get()
    const op = STAFF_OPERATIONS['staff.role']
    if (!op) throw new Error('no operation')
    const save = (known?: string[]) =>
      editRecords(
        { db: a.db, restaurantId: a.restaurantId, secrets: NO_SECRETS, cloud: a.sync },
        'staff.role',
        op,
        {
          id: String(role?.id),
          name: String(role?.name),
          permissions: ['manage_users', 'manage_devices'],
          ...(known ? { known } : {}),
        },
        { userId: adminOf(a.db), deviceId: null },
      )
    await save()
    expect(permissionsOfAdmin(a.db).sort()).toEqual([
      'manage_devices',
      'manage_inventory',
      'manage_users',
    ])
    await save(['manage_inventory'])
    expect(permissionsOfAdmin(a.db)).not.toContain('manage_inventory')
  })
})
