import { newId } from '@pos/core'
import { describe, expect, it } from 'vitest'
import { handle } from './api'
import { inRestaurant } from './cloud'
import { CLOUD_MIGRATIONS, migrate } from './migrations'
import { DECOY_VERIFIER } from './password'
import { cloudSecrets, readRecords } from './records'
import { panelRequest, remoteUser } from './testing/panel'
import { emptyDatabase } from './testing/pglite'
import { copyIds, copyOf, MemoryBucket, putCopy, T0 } from './testing/records'
import { PASSWORD, publish, signInAs } from './testing/session'
import { createWorld, type TestHub, type World } from './testing/world'

// The cloud owns the restaurant's data (task 1.11b, ADR-021): the copies become records, the
// edits run the shared rules as faro_data under row-level security, with optimistic concurrency,
// and each hub downloads only its location's records and the restaurant's.

const COST = 4

async function seeded(m: World, h?: TestHub) {
  const hub = h ?? (await m.newHub())
  const ids = copyIds(hub.restaurantId, hub.hub.locationId)
  await putCopy(m, hub, copyOf(ids))
  return { hub, ids }
}

const hubEdit = (
  m: World,
  hub: TestHub,
  body: { operation: string; data: unknown; user_id: string; after?: number },
) => m.request('POST', '/v1/hubs/edits', body, hub.credential)

const pull = async (m: World, hub: TestHub, after = 0) => {
  const r = await m.request('GET', `/v1/hubs/records?after=${after}`, undefined, hub.credential)
  expect(r.status).toBe(200)
  return (await r.json()) as {
    records: { entity: string; id: string; version: number; content: Record<string, unknown> }[]
    next: number
    more: boolean
  }
}

describe('a copy becomes records', () => {
  it('every row of the copy is a record, the config split between the restaurant and the location', async () => {
    const m = await createWorld()
    const { hub, ids } = await seeded(m)
    const { records } = await pull(m, hub)
    const restaurant = records.find((r) => r.entity === 'restaurants')
    expect(JSON.parse(String(restaurant?.content.config))).toEqual({ suggested_tip: 1000 })
    const location = records.find((r) => r.entity === 'locations')
    expect(JSON.parse(String(location?.content.config))).toEqual({
      pre_bill_printer_id: ids.printer,
    })
    expect(records.find((r) => r.id === ids.product)?.content.price).toBe(30000)
    // An email person's password is their account's, not the record's: without an account of the
    // restaurant (none here), the PC gets a verifier that matches no password.
    const credential = records.find((r) => r.entity === 'user_credentials')
    expect(credential?.content).toMatchObject({
      email: 'ana@prueba.co',
      password_hash: DECOY_VERIFIER,
    })
    // Versions are the restaurant's counter, in order, with no repetition.
    const versions = records.map((r) => r.version)
    expect(new Set(versions).size).toBe(versions.length)
    expect(
      [...versions].sort((a, b) => a - b),
      JSON.stringify(versions),
    ).toEqual(versions)
  })

  it('the same copy again changes nothing; an older copy never undoes an edit of the cloud', async () => {
    const m = await createWorld()
    const { hub, ids } = await seeded(m)
    const before = await pull(m, hub)
    await putCopy(m, hub, copyOf(ids))
    expect((await pull(m, hub)).next).toBe(before.next)
    // The panel (or the register through the cloud) changes the price…
    const edit = await hubEdit(m, hub, {
      operation: 'catalog.changes',
      data: { changes: [{ entity: 'products', id: ids.product, data: { price: 32000 } }] },
      user_id: ids.admin,
    })
    expect(edit.status).toBe(200)
    // …and an old hub uploads its copy, where the product did not change since T0.
    await putCopy(m, hub, copyOf(ids, { price: 30000 }))
    const after = await pull(m, hub)
    expect(after.records.find((r) => r.id === ids.product)?.content.price).toBe(32000)
    // But a change made afterwards at the old hub does arrive (the newest wins).
    m.clock.now = new Date(m.clock.now.getTime() + 3_600_000)
    await putCopy(
      m,
      hub,
      copyOf(ids, {
        price: 35000,
        productAt: new Date(m.clock.now.getTime() - 60_000).toISOString(),
      }),
    )
    expect((await pull(m, hub)).records.find((r) => r.id === ids.product)?.content.price).toBe(
      35000,
    )
  })

  it('two locations with different menus: the union, and for the same product the latest change', async () => {
    const m = await createWorld()
    const north = await m.newHub()
    const south = await m.newHub(north.restaurantId)
    const ids = copyIds(north.restaurantId, north.hub.locationId)
    const onlyNorth = newId()
    const onlySouth = newId()
    await putCopy(m, north, copyOf(ids, { extraProducts: [{ id: onlyNorth, name: 'Arepa' }] }))
    await putCopy(
      m,
      south,
      copyOf(
        {
          ...ids,
          locationId: south.hub.locationId,
          zone: newId(),
          table: newId(),
          printer: newId(),
        },
        {
          productName: 'Pizza grande',
          productAt: '2026-11-01T12:00:00.000Z',
          extraProducts: [{ id: onlySouth, name: 'Empanada' }],
        },
      ),
    )
    const records = (await pull(m, north)).records
    const names = records.filter((r) => r.entity === 'products').map((r) => r.content.name)
    expect(names).toEqual(expect.arrayContaining(['Pizza grande', 'Arepa', 'Empanada']))
    // Each location sees its own floor plan and printers, not the other's.
    expect(records.filter((r) => r.entity === 'printers')).toHaveLength(1)
    expect((await pull(m, south)).records.filter((r) => r.entity === 'zones')).toHaveLength(1)
  })
})

describe('migration 8', () => {
  it('turns every copy into records and gives the factory Cashier what a new installation brings, except what was removed by hand', async () => {
    const { sql, db } = emptyDatabase()
    await migrate(
      sql,
      CLOUD_MIGRATIONS.filter((x) => x.version <= 5),
    )
    const restaurantId = newId()
    const locationId = newId()
    const hubId = newId()
    await db.query(
      "INSERT INTO restaurants (id, name, slug) VALUES ($1, 'La Prueba', 'la-prueba')",
      [restaurantId],
    )
    await db.query(
      `INSERT INTO hubs (id, restaurant_id, location_id, name, credential_hash, instance)
       VALUES ($1, $2, $3, 'Caja', 'x', 'i')`,
      [hubId, restaurantId, locationId],
    )
    const ids = copyIds(restaurantId, locationId)
    const copy = copyOf(ids, {
      cashierPermissions: [
        { permission: 'take_order', active: 1 },
        // The restaurant took «anular» away from its cashier: it stays away.
        { permission: 'void_sent_item', active: 0 },
      ],
    })
    await db.query(
      `INSERT INTO location_copies (restaurant_id, location_id, fingerprint, content, hub_id, uploaded_at)
       VALUES ($1, $2, 'f', $3, $4, $5)`,
      [restaurantId, locationId, copy, hubId, T0],
    )
    expect(await migrate(sql)).toEqual(
      CLOUD_MIGRATIONS.filter((x) => x.version > 5).map((x) => x.version),
    )
    const records = await readRecords(sql, restaurantId, null)
    // Nothing of the copy is lost: every row and every credential is a record.
    const rows = Object.entries(copy.tables).flatMap(([t, list]) =>
      t === 'catalog_changes' ? [] : (list ?? []).map((r) => `${t}:${r.id}`),
    )
    const keys = new Set(records.map((r) => `${r.entity}:${r.id}`))
    for (const k of rows) expect(keys).toContain(k)
    expect(keys).toContain(`user_credentials:${ids.admin}`)
    const cashier = records
      .filter((r) => r.entity === 'role_permissions' && r.content.role_id === ids.cashierRole)
      .map((r) => `${r.content.permission}:${r.content.active}`)
    expect(cashier).toContain('void_sent_item:0')
    expect(cashier).toContain('record_payment:1')
    expect(cashier).toContain('apply_discount:1')
    expect(cashier.filter((p) => p.startsWith('take_order'))).toEqual(['take_order:1'])
  })
})

describe('edits', () => {
  it('a hub forwards an edit: saved with its version and history, and downloaded by the other location', async () => {
    const m = await createWorld()
    const { hub, ids } = await seeded(m)
    const other = await m.newHub(hub.restaurantId)
    const before = (await pull(m, other)).next
    const id = newId()
    const r = await hubEdit(m, hub, {
      operation: 'catalog.changes',
      data: {
        changes: [
          {
            entity: 'products',
            id,
            data: {
              category_id: ids.category,
              name: 'Lasaña',
              description: null,
              price: 28000,
              tax_id: ids.tax,
              favorite: false,
              active: true,
            },
          },
        ],
      },
      user_id: ids.admin,
    })
    const body = (await r.json()) as { version: number; records: { id: string }[] }
    expect(r.status, JSON.stringify(body)).toBe(200)
    expect(body.records.map((x) => x.id)).toEqual([id])
    // One menu per restaurant: the other location gets it too.
    const later = await pull(m, other, before)
    expect(later.records.map((x) => x.id)).toEqual([id])
    expect(later.next).toBe(body.version)
    const history = await inRestaurant(m.sql, hub.restaurantId, (tx) =>
      tx.query<{ origin: string; hub_id: string; user_id: string }>(
        'SELECT origin, hub_id, user_id FROM record_changes WHERE restaurant_id = $1 AND id = $2',
        [hub.restaurantId, id],
      ),
    )
    expect(history).toEqual([{ origin: 'hub', hub_id: hub.hub.id, user_id: ids.admin }])
  })

  it('a record changed after what the editor had: 409 with how it is now, and nothing saved', async () => {
    const m = await createWorld()
    const { hub, ids } = await seeded(m)
    const seen = (await pull(m, hub)).next
    const first = await hubEdit(m, hub, {
      operation: 'catalog.changes',
      data: { changes: [{ entity: 'products', id: ids.product, data: { price: 31000 } }] },
      user_id: ids.admin,
      after: seen,
    })
    expect(first.status).toBe(200)
    const second = await hubEdit(m, hub, {
      operation: 'catalog.changes',
      data: { changes: [{ entity: 'products', id: ids.product, data: { price: 33000 } }] },
      user_id: ids.admin,
      after: seen,
    })
    expect(second.status).toBe(409)
    const body = (await second.json()) as {
      message: string
      records: { id: string; content: { price: number } }[]
    }
    expect(body.message).toBe(
      'Otra persona guardó antes. Revisa lo que cambió y toca Guardar de nuevo.',
    )
    expect(body.records).toMatchObject([{ id: ids.product, content: { price: 31000 } }])
    const now = (await pull(m, hub)).records.find((r) => r.id === ids.product)
    expect(now?.content.price).toBe(31000)
  })

  it('the rules are the same as at the register: a refusal is a 400 with its message', async () => {
    const m = await createWorld()
    const { hub, ids } = await seeded(m)
    const r = await hubEdit(m, hub, {
      operation: 'settings.timers',
      data: { yellow: 20, red: 10 },
      user_id: ids.admin,
    })
    expect(r.status).toBe(400)
    expect(((await r.json()) as { message: string }).message).toBe(
      '«Muy demorada» debe llegar después de «demorada»',
    )
  })

  it('the permission is the person role’s in the records: without it, 403', async () => {
    const m = await createWorld()
    const hub = await m.newHub()
    const ids = copyIds(hub.restaurantId, hub.hub.locationId)
    await putCopy(m, hub, copyOf(ids, { adminPermissions: ['manage_users'] }))
    const r = await hubEdit(m, hub, {
      operation: 'catalog.changes',
      data: { changes: [{ entity: 'products', id: ids.product, data: { price: 1 } }] },
      user_id: ids.admin,
    })
    expect(r.status).toBe(403)
    // Someone who is not of the restaurant cannot either.
    const stranger = await hubEdit(m, hub, {
      operation: 'settings.tip',
      data: { points: 500 },
      user_id: newId(),
    })
    expect(stranger.status).toBe(403)
  })

  it('a new waiter gets a PIN whose verifier is the hub’s; a new email gets its Faro account', async () => {
    const m = await createWorld()
    const { hub, ids } = await seeded(m)
    const waiterRole = newId()
    const role = await hubEdit(m, hub, {
      operation: 'staff.role',
      data: { name: 'Mesero', permissions: ['take_order'] },
      user_id: ids.admin,
    })
    expect(role.status).toBe(200)
    const roleId = ((await role.json()) as { result: { id: string } }).result.id
    expect(roleId).not.toBe(waiterRole)
    const created = await hubEdit(m, hub, {
      operation: 'staff.person',
      data: { new_id: newId(), name: 'Mario', role_id: roleId, access: { type: 'pin' } },
      user_id: ids.admin,
    })
    expect(created.status).toBe(200)
    const { result } = (await created.json()) as { result: { userId: string; pin: string } }
    expect(result.pin).toMatch(/^\d{4}$/)
    const credential = (await pull(m, hub)).records.find(
      (r) => r.entity === 'user_credentials' && r.id === result.userId,
    )
    const expected = cloudSecrets(hub.restaurantId, 'c2FsdC1kZS1wcnVlYmEtMTIz').pinVerifier(
      result.pin,
    )
    expect(credential?.content.pin_hash).toBe(expected)

    const cashier = await hubEdit(m, hub, {
      operation: 'staff.person',
      data: {
        new_id: newId(),
        name: 'Carla',
        role_id: ids.cashierRole,
        access: { type: 'email', email: 'carla@prueba.co', password: 'temporal-12345' },
      },
      user_id: ids.admin,
    })
    expect(cashier.status).toBe(200)
    const carla = ((await cashier.json()) as { result: { userId: string } }).result.userId
    const account = await m.db.query<{ must_change_password: boolean; password_hash: string }>(
      "SELECT must_change_password, password_hash FROM accounts WHERE email = 'carla@prueba.co'",
    )
    expect(account.rows).toMatchObject([{ must_change_password: true }])
    // The record keeps no password: it is the account's…
    const stored = (
      await inRestaurant(m.sql, hub.restaurantId, (tx) => readRecords(tx, hub.restaurantId, null))
    ).find((r) => r.entity === 'user_credentials' && r.id === carla)
    expect(stored?.content).toMatchObject({ email: 'carla@prueba.co', password_hash: null })
    // …and the register PC downloads it with the account's verifier (its database needs one).
    const record = (await pull(m, hub)).records.find(
      (r) => r.entity === 'user_credentials' && r.id === carla,
    )
    expect(record?.content).toMatchObject({
      email: 'carla@prueba.co',
      account_link: 'linked',
      password_hash: account.rows[0]?.password_hash,
    })
  }, 60_000)
})

describe('row-level security', () => {
  it('a hub never downloads nor edits another restaurant’s records', async () => {
    const m = await createWorld()
    const { hub, ids } = await seeded(m)
    const stranger = await m.newHub()
    expect((await pull(m, stranger)).records).toEqual([])
    const r = await hubEdit(m, stranger, {
      operation: 'catalog.changes',
      data: { changes: [{ entity: 'products', id: ids.product, data: { price: 1 } }] },
      user_id: ids.admin,
    })
    expect(r.status).toBe(403)
    expect((await pull(m, hub)).records.find((x) => x.id === ids.product)?.content.price).toBe(
      30000,
    )
  })
})

describe('a new register PC', () => {
  it('gets its location’s copy built from the records', async () => {
    const m = await createWorld()
    const { hub, ids } = await seeded(m)
    const r = await m.request('GET', '/v1/hubs/copy', undefined, hub.credential)
    expect(r.status).toBe(200)
    const { content } = (await r.json()) as {
      content: {
        format: number
        tables: Record<string, Record<string, unknown>[]>
        credentials: unknown[]
      }
    }
    expect(content.format).toBe(2)
    const restaurant = content.tables.restaurants?.[0]
    expect(JSON.parse(String(restaurant?.config))).toEqual({
      suggested_tip: 1000,
      pre_bill_printer_id: ids.printer,
    })
    expect(content.tables.locations?.[0]).not.toHaveProperty('config')
    expect(content.credentials).toHaveLength(1)
  })
})

describe('the panel', () => {
  it('reads the records without secrets and edits them; another restaurant’s photo is not found', async () => {
    const m = await createWorld()
    const { hub, ids } = await seeded(m)
    const admin = {
      ...remoteUser('ana', PASSWORD, ['remote_access', 'manage_users', 'edit_catalog']),
      user_id: ids.admin,
    }
    await publish(m, hub, [admin])
    const cookie = await signInAs(m, hub, admin)
    const read = await panelRequest(m, 'GET', '/v1/panel/records', { cookie })
    expect(read.status).toBe(200)
    const data = (await read.json()) as {
      version: number
      records: { entity: string; content: Record<string, unknown> }[]
    }
    const restaurant = data.records.find((r) => r.entity === 'restaurants')
    expect(restaurant?.content).not.toHaveProperty('pin_salt')
    const bucket = new MemoryBucket()
    const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3])
    const image = `data:image/png;base64,${Buffer.from(png).toString('base64')}`
    const upload = await panelRequest(
      m,
      'POST',
      '/v1/panel/photos',
      { cookie, body: { image } },
      { photos: bucket },
    )
    expect(upload.status).toBe(201)
    const { photo } = (await upload.json()) as { photo: string }
    const edit = await panelRequest(m, 'POST', '/v1/panel/edits', {
      cookie,
      body: {
        operation: 'catalog.photo',
        data: { product_id: ids.product, photo },
        after: data.version,
      },
    })
    expect(edit.status, await edit.clone().text()).toBe(200)
    // The hub downloads the photo with its credential; the panel with its session.
    const env = { sql: m.sql, clock: () => m.clock.now, photos: bucket }
    const get = (headers: Record<string, string>) =>
      handle(
        new Request(`https://cloud.faro.test/v1/photos/${hub.restaurantId}/${photo}`, { headers }),
        env,
      )
    const byHub = await get({ authorization: `Bearer ${hub.credential}` })
    expect(byHub.status).toBe(200)
    expect(byHub.headers.get('cache-control')).toBe('private, max-age=31536000, immutable')
    const etag = byHub.headers.get('etag') as string
    expect(
      (await get({ authorization: `Bearer ${hub.credential}`, 'if-none-match': etag })).status,
    ).toBe(304)
    expect((await get({ cookie: `__Host-faro_panel=${cookie}` })).status).toBe(200)
    expect((await get({})).status).toBe(404)
    const stranger = await m.newHub()
    expect((await get({ authorization: `Bearer ${stranger.credential}` })).status).toBe(404)
    // Uploading the same photo again does not write the bucket again.
    await panelRequest(
      m,
      'POST',
      '/v1/panel/photos',
      { cookie, body: { image } },
      { photos: bucket },
    )
    expect(bucket.puts).toBe(1)
  })
})

describe('photos from a hub', () => {
  it('a hub uploads its photos once; the name must be the content’s', async () => {
    const m = await createWorld()
    const { hub } = await seeded(m)
    const bucket = new MemoryBucket()
    const jpg = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 5, 6, 7])
    const env = { sql: m.sql, clock: () => m.clock.now, photos: bucket }
    const put = (name: string) =>
      handle(
        new Request(`https://cloud.faro.test/v1/hubs/photos/${name}`, {
          method: 'PUT',
          headers: { authorization: `Bearer ${hub.credential}` },
          body: jpg,
        }),
        env,
      )
    expect((await put('000000000000000000000000.jpg')).status).toBe(400)
    const digest = Buffer.from(await crypto.subtle.digest('SHA-256', jpg)).toString('hex')
    const name = `${digest.slice(0, 24)}.jpg`
    expect((await put(name)).status).toBe(204)
    const list = await handle(
      new Request('https://cloud.faro.test/v1/hubs/photos', {
        headers: { authorization: `Bearer ${hub.credential}` },
      }),
      env,
    )
    expect(await list.json()).toEqual({ photos: [name] })
    // Without the bucket bound, the cloud says so.
    const without = await handle(
      new Request(`https://cloud.faro.test/v1/hubs/photos/${name}`, {
        method: 'PUT',
        headers: { authorization: `Bearer ${hub.credential}` },
        body: jpg,
      }),
      { sql: m.sql, clock: () => m.clock.now },
    )
    expect(without.status).toBe(503)
  })
})

describe('the hubs are told', () => {
  it('each location’s hub gets a records_changed command after an edit', async () => {
    const m = await createWorld()
    const { hub, ids } = await seeded(m)
    const sent: { room: string; kind: string; data: unknown }[] = []
    const pending: Promise<unknown>[] = []
    const r = await handle(
      new Request('https://cloud.faro.test/v1/hubs/edits', {
        method: 'POST',
        headers: { authorization: `Bearer ${hub.credential}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          operation: 'settings.tip',
          data: { points: 500 },
          user_id: ids.admin,
        }),
      }),
      {
        sql: m.sql,
        clock: () => m.clock.now,
        waitUntil: (p) => void pending.push(p),
        channels: {
          connect: async () => new Response(null),
          send: async (room, command) => {
            sent.push({ room, kind: command.kind, data: command.data })
            return { delivered: true }
          },
          status: async () => ({ connected: true }),
          closeHub: async () => {},
          closeOthers: async () => {},
        },
      },
    )
    expect(r.status).toBe(200)
    await Promise.all(pending)
    const { version } = (await r.json()) as { version: number }
    expect(sent).toEqual([
      {
        room: `${hub.restaurantId}:${hub.hub.locationId}`,
        kind: 'records_changed',
        data: { version },
      },
    ])
  })
})

void COST
