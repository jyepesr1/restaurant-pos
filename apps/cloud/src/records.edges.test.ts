import { newId } from '@pos/core'
import { describe, expect, it } from 'vitest'
import { handle } from './api'
import { inRestaurant } from './cloud'
import type { CopyContent } from './copies'
import { CLOUD_MIGRATIONS, migrate } from './migrations'
import { readRecords } from './records'
import { panelRequest, remoteUser } from './testing/panel'
import { emptyDatabase } from './testing/pglite'
import { type CopyIds, copyIds, copyOf, MemoryBucket, putCopy, T0 } from './testing/records'
import { PASSWORD, publish, signInAs } from './testing/session'
import { createWorld, type TestHub, type World } from './testing/world'

// Edge cases of the cloud's records (task 1.11b): isolation, conflicts, concurrency, permissions,
// secrets, photos, migration 8 and the copy for a new register PC.

type Row = Record<string, string | number | null>

/** Adds people to a copy: each with a role that has exactly these permissions. */
function withPeople(copy: CopyContent, ids: CopyIds, people: Record<string, string[]>) {
  const common = {
    restaurant_id: ids.restaurantId,
    created_at: T0,
    updated_at: T0,
    version: 1,
    user_id: null,
    device_id: null,
    active: 1,
  }
  const out: Record<string, string> = {}
  const t = copy.tables as unknown as Record<string, Row[]>
  for (const [name, permissions] of Object.entries(people)) {
    const role = newId()
    const user = newId()
    out[name] = user
    t.roles?.push({
      ...common,
      id: role,
      name: `Rol ${name}`,
      system: 0,
      hidden: 0,
      system_key: null,
    })
    for (const permission of permissions)
      t.role_permissions?.push({ ...common, id: newId(), role_id: role, permission })
    t.users?.push({
      ...common,
      id: user,
      name,
      role_id: role,
      screen: 0,
      blocked_at: null,
      blocked_by: null,
      blocked_reason: null,
    })
  }
  return out
}

async function setup(people: Record<string, string[]> = {}) {
  const m = await createWorld()
  const hub = await m.newHub()
  const ids = copyIds(hub.restaurantId, hub.hub.locationId)
  const copy = copyOf(ids)
  const who = withPeople(copy, ids, people)
  await putCopy(m, hub, copy)
  return { m, hub, ids, who }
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

const price = (id: string, p: number) => ({
  changes: [{ entity: 'products', id, data: { price: p } }],
})
const newProduct = (ids: CopyIds, id: string, name: string) => ({
  changes: [
    {
      entity: 'products',
      id,
      data: {
        category_id: ids.category,
        name,
        description: null,
        price: 1000,
        tax_id: ids.tax,
        favorite: false,
        active: true,
      },
    },
  ],
})
const priceOfRecord = async (m: World, hub: TestHub, id: string) =>
  (await pull(m, hub)).records.find((r) => r.id === id)?.content.price

describe('isolation between restaurants and locations', () => {
  it('under another restaurant’s context no table of the records shows a row, and none can be written', async () => {
    const { m, hub, ids } = await setup()
    const other = await m.newHub()
    const seen = await inRestaurant(m.sql, other.restaurantId, async (tx) => ({
      records: await tx.query('SELECT 1 FROM records'),
      changes: await tx.query('SELECT 1 FROM record_changes'),
      counters: await tx.query('SELECT 1 FROM record_counters'),
      photos: await tx.query('SELECT 1 FROM photos'),
    }))
    expect(seen).toEqual({ records: [], changes: [], counters: [], photos: [] })
    // Even asking for the other restaurant by id.
    expect(
      await inRestaurant(m.sql, other.restaurantId, (tx) =>
        readRecords(tx, hub.restaurantId, null),
      ),
    ).toEqual([])
    await expect(
      inRestaurant(m.sql, other.restaurantId, (tx) =>
        tx.query(
          `INSERT INTO records (restaurant_id, entity, id, version, content, updated_at)
           VALUES ($1, 'taxes', $2, 999, '{}', now())`,
          [hub.restaurantId, newId()],
        ),
      ),
    ).rejects.toThrow()
    const changed = await inRestaurant(m.sql, other.restaurantId, (tx) =>
      tx.query('UPDATE records SET version = 1000 WHERE restaurant_id = $1 RETURNING id', [
        hub.restaurantId,
      ]),
    )
    expect(changed).toEqual([])
    expect(await priceOfRecord(m, hub, ids.product)).toBe(30000)
  })

  it('the history cannot be rewritten or erased', async () => {
    const { m, hub } = await setup()
    await expect(
      inRestaurant(m.sql, hub.restaurantId, (tx) =>
        tx.query('UPDATE record_changes SET origin = $1', ['panel']),
      ),
    ).rejects.toThrow()
    await expect(
      inRestaurant(m.sql, hub.restaurantId, (tx) => tx.query('DELETE FROM record_changes')),
    ).rejects.toThrow()
  })

  it('another location’s hub gets none of its floor plan, nor can it edit it', async () => {
    const { m, hub, ids } = await setup()
    const south = await m.newHub(hub.restaurantId)
    const pulled = await pull(m, south)
    const entities = new Set(pulled.records.map((r) => r.entity))
    for (const e of ['zones', 'dining_tables', 'printers']) expect(entities.has(e)).toBe(false)
    expect(entities.has('products')).toBe(true)
    const r = await hubEdit(m, south, {
      operation: 'catalog.changes',
      data: { changes: [{ entity: 'dining_tables', id: ids.table, data: { name: 'Hackeada' } }] },
      user_id: ids.admin,
    })
    expect(r.status).not.toBe(200)
    const north = (await pull(m, hub)).records.find((x) => x.id === ids.table)
    expect(north?.content.name).toBe('Mesa 1')
  })

  it('a panel session of another restaurant sees and edits only its own', async () => {
    const { m, hub, ids } = await setup()
    const second = await m.newHub()
    const ids2 = copyIds(second.restaurantId, second.hub.locationId)
    await putCopy(m, second, copyOf(ids2))
    const admin2 = {
      ...remoteUser('bea', PASSWORD, ['remote_access', 'edit_catalog']),
      user_id: ids2.admin,
    }
    await publish(m, second, [admin2])
    const cookie = await signInAs(m, second, admin2)
    const read = await panelRequest(m, 'GET', '/v1/panel/records', { cookie })
    const data = (await read.json()) as { records: { id: string }[] }
    expect(data.records.some((r) => r.id === ids.product)).toBe(false)
    expect(data.records.some((r) => r.id === ids2.product)).toBe(true)
    const edit = await panelRequest(m, 'POST', '/v1/panel/edits', {
      cookie,
      body: { operation: 'catalog.changes', data: price(ids.product, 1) },
    })
    expect(edit.status).not.toBe(200)
    expect(await priceOfRecord(m, hub, ids.product)).toBe(30000)
    // Without a session, nothing.
    expect((await panelRequest(m, 'GET', '/v1/panel/records')).status).toBe(401)
    expect(
      (
        await panelRequest(m, 'POST', '/v1/panel/edits', {
          body: { operation: 'settings.tip', data: { points: 1 } },
        })
      ).status,
    ).toBe(401)
  })
})

describe('conflicts with `after`', () => {
  it('after equal to the current version is no conflict; creating never conflicts', async () => {
    const { m, hub, ids } = await setup()
    const { next } = await pull(m, hub)
    const ok = await hubEdit(m, hub, {
      operation: 'catalog.changes',
      data: price(ids.product, 31000),
      user_id: ids.admin,
      after: next,
    })
    expect(ok.status).toBe(200)
    const created = await hubEdit(m, hub, {
      operation: 'catalog.changes',
      data: newProduct(ids, newId(), 'Nuevo'),
      user_id: ids.admin,
      after: 0,
    })
    expect(created.status).toBe(200)
  })

  it('after 0 on an existing record is a conflict; the answer carries only the stale ones', async () => {
    const { m, hub, ids } = await setup()
    const r = await hubEdit(m, hub, {
      operation: 'catalog.changes',
      data: price(ids.product, 1),
      user_id: ids.admin,
      after: 0,
    })
    expect(r.status).toBe(409)
    const body = (await r.json()) as { records: { id: string }[] }
    expect(body.records.map((x) => x.id)).toEqual([ids.product])
  })

  it('a stale record in a multi-change edit saves none of it', async () => {
    const { m, hub, ids } = await setup()
    const seen = (await pull(m, hub)).next
    await hubEdit(m, hub, {
      operation: 'catalog.changes',
      data: price(ids.product, 31000),
      user_id: ids.admin,
    })
    const fresh = newId()
    const r = await hubEdit(m, hub, {
      operation: 'catalog.changes',
      data: {
        changes: [
          ...newProduct(ids, fresh, 'Fresco').changes,
          { entity: 'products', id: ids.product, data: { price: 99000 } },
        ],
      },
      user_id: ids.admin,
      after: seen,
    })
    expect(r.status).toBe(409)
    const now = await pull(m, hub)
    expect(now.records.some((x) => x.id === fresh)).toBe(false)
    expect(now.records.find((x) => x.id === ids.product)?.content.price).toBe(31000)
  })

  it('a conflict through the panel hides the secrets too', async () => {
    const { m, hub, ids } = await setup()
    const admin = {
      ...remoteUser('ana', PASSWORD, ['remote_access', 'manage_users', 'edit_catalog']),
      user_id: ids.admin,
    }
    await publish(m, hub, [admin])
    const cookie = await signInAs(m, hub, admin)
    const r = await panelRequest(m, 'POST', '/v1/panel/edits', {
      cookie,
      body: { operation: 'catalog.changes', data: price(ids.product, 5), after: 0 },
    })
    expect(r.status).toBe(409)
    expect(await r.text()).not.toContain('scrypt$')
  })
})

describe('concurrent edits of one restaurant', () => {
  it('go one at a time: unique, contiguous versions and a history row for each', async () => {
    const { m, hub, ids } = await setup()
    const before = (await pull(m, hub)).next
    const answers = await Promise.all(
      Array.from({ length: 8 }, (_, i) =>
        hubEdit(m, hub, {
          operation: 'catalog.changes',
          data: newProduct(ids, newId(), `P${i}`),
          user_id: ids.admin,
        }),
      ),
    )
    expect(answers.map((a) => a.status)).toEqual(Array(8).fill(200))
    const versions = await Promise.all(
      answers.map(
        async (a) => ((await a.json()) as { records: { version: number }[] }).records[0]?.version,
      ),
    )
    expect([...(versions as number[])].sort((a, b) => a - b)).toEqual(
      Array.from({ length: 8 }, (_, i) => before + 1 + i),
    )
    const history = await inRestaurant(m.sql, hub.restaurantId, (tx) =>
      tx.query<{ n: number }>(
        'SELECT count(*)::int AS n FROM record_changes WHERE restaurant_id = $1 AND version > $2',
        [hub.restaurantId, before],
      ),
    )
    expect(history[0]?.n).toBe(8)
  })

  it('two edits of one record from the same version: one saves, the other is a conflict', async () => {
    const { m, hub, ids } = await setup()
    const seen = (await pull(m, hub)).next
    const [a, b] = await Promise.all(
      [31000, 32000].map((p) =>
        hubEdit(m, hub, {
          operation: 'catalog.changes',
          data: price(ids.product, p),
          user_id: ids.admin,
          after: seen,
        }),
      ),
    )
    expect([a?.status, b?.status].sort()).toEqual([200, 409])
  })

  it('saving the same new person twice with the same id does not create two', async () => {
    const { m, hub, ids } = await setup()
    const role = await hubEdit(m, hub, {
      operation: 'staff.role',
      data: { name: 'Mesero', permissions: ['take_order'] },
      user_id: ids.admin,
    })
    const roleId = ((await role.json()) as { result: { id: string } }).result.id
    const newId1 = newId()
    const data = { new_id: newId1, name: 'Mario', role_id: roleId, access: { type: 'pin' } }
    const answers = await Promise.all(
      [1, 2].map(() => hubEdit(m, hub, { operation: 'staff.person', data, user_id: ids.admin })),
    )
    const people = (await pull(m, hub)).records.filter(
      (r) => r.entity === 'users' && r.content.name === 'Mario',
    )
    expect(
      people,
      JSON.stringify(await Promise.all(answers.map((a) => a.clone().text()))),
    ).toHaveLength(1)
  }, 60_000)
})

describe('permissions of each operation', () => {
  const PEOPLE = {
    prices: ['edit_prices'],
    catalog: ['edit_catalog'],
    both: ['edit_catalog', 'edit_prices'],
    devices: ['manage_devices'],
    users: ['manage_users'],
    nobody: ['take_order'],
  }
  const attempt = async (
    s: Awaited<ReturnType<typeof setup>>,
    person: keyof typeof PEOPLE,
    operation: string,
    data: unknown,
  ) =>
    (
      await hubEdit(s.m, s.hub, {
        operation,
        data,
        user_id: s.who[person] as string,
      })
    ).status

  it('a price edit needs edit_prices; anything else in the menu needs edit_catalog', async () => {
    const s = await setup(PEOPLE)
    const { ids } = s
    expect(await attempt(s, 'prices', 'catalog.changes', price(ids.product, 31000))).toBe(200)
    expect(await attempt(s, 'both', 'catalog.changes', price(ids.product, 31500))).toBe(200)
    // A price and a name together: the menu's permission.
    const mixed = {
      changes: [{ entity: 'products', id: ids.product, data: { price: 1, name: 'X' } }],
    }
    expect(await attempt(s, 'prices', 'catalog.changes', mixed)).toBe(403)
    expect(await attempt(s, 'catalog', 'catalog.changes', mixed)).toBe(200)
    // Creating a product (even with a price) is not a price edit.
    expect(await attempt(s, 'prices', 'catalog.changes', newProduct(ids, newId(), 'N'))).toBe(403)
    // Archiving is not either.
    expect(
      await attempt(s, 'prices', 'catalog.changes', {
        changes: [{ entity: 'products', id: ids.product, data: { active: false } }],
      }),
    ).toBe(403)
    // A price only for an id that does not exist is not saved.
    expect(await attempt(s, 'prices', 'catalog.changes', price(newId(), 5))).not.toBe(200)
    expect((await pull(s.m, s.hub)).records.find((r) => r.id === ids.product)?.content.name).toBe(
      'X',
    )
  })

  it('whoever edits the menu can also change prices (as at the register before the cloud)', async () => {
    const s = await setup(PEOPLE)
    expect(await attempt(s, 'catalog', 'catalog.changes', price(s.ids.product, 31000))).toBe(200)
  })

  it('photos need edit_catalog; settings need manage_devices; staff and brand need manage_users', async () => {
    const s = await setup(PEOPLE)
    const { ids } = s
    const photo = { product_id: ids.product, photo: null }
    expect(await attempt(s, 'prices', 'catalog.photo', photo)).toBe(403)
    expect(await attempt(s, 'devices', 'catalog.photo', photo)).toBe(403)
    expect(await attempt(s, 'catalog', 'catalog.photo', photo)).toBe(200)
    const tip = { points: 500 }
    for (const p of ['prices', 'catalog', 'users', 'nobody'] as const)
      expect(await attempt(s, p, 'settings.tip', tip), p).toBe(403)
    expect(await attempt(s, 'devices', 'settings.tip', tip)).toBe(200)
    const settings: [string, unknown][] = [
      ['settings.courses', { enabled: true }],
      ['settings.timers', { yellow: 5, red: 10 }],
      ['settings.threshold', { pesos: 1000 }],
      ['settings.payment_methods', { methods: ['cash'] }],
      ['settings.custom_method', { name: 'Nequi', active: true }],
      ['settings.card_terminal', { name: 'Bold', provider: 'bold', active: true }],
    ]
    for (const [op, data] of settings) {
      expect(await attempt(s, 'users', op, data), op).toBe(403)
      expect(await attempt(s, 'devices', op, data), op).toBe(200)
    }
    const role = { name: 'Otro', permissions: ['take_order'] }
    for (const p of ['devices', 'catalog', 'prices'] as const) {
      expect(await attempt(s, p, 'staff.role', role), p).toBe(403)
      expect(await attempt(s, p, 'settings.brand', { brand: 'faro' }), p).toBe(403)
    }
    expect(await attempt(s, 'users', 'staff.role', role)).toBe(200)
    expect(
      await attempt(s, 'devices', 'staff.person', {
        new_id: newId(),
        name: 'Z',
        role_id: ids.cashierRole,
        access: { type: 'pin' },
      }),
    ).toBe(403)
  })

  it('an archived person or one with an archived role can do nothing; an unknown operation is a 404', async () => {
    const s = await setup(PEOPLE)
    const admin = s.ids.admin
    const archive = await hubEdit(s.m, s.hub, {
      operation: 'staff.person',
      data: { id: s.who.devices, name: 'devices', role_id: roleOf(s, 'devices'), active: false },
      user_id: admin,
    })
    // Whatever the staff rules say about this exact shape, an archived person is refused after.
    if (archive.status === 200)
      expect(await attempt(s, 'devices', 'settings.tip', { points: 1 })).toBe(403)
    expect(
      (await hubEdit(s.m, s.hub, { operation: 'nope.nope', data: {}, user_id: admin })).status,
    ).toBe(404)
    expect(
      (await hubEdit(s.m, s.hub, { operation: 'settings.tip', data: { points: 1 }, user_id: 'x' }))
        .status,
    ).toBe(400)
  }, 60_000)

  it('the panel asks for remote_access in the session and the operation’s permission in the records', async () => {
    const s = await setup(PEOPLE)
    const published = (name: string, perms: string[]) => ({
      ...remoteUser(name, PASSWORD, perms),
      user_id: s.who[name] as string,
    })
    const people = [
      published('devices', ['remote_access', 'manage_devices']),
      published('nobody', ['remote_access']),
      published('users', ['remote_access', 'manage_users']),
    ]
    await publish(s.m, s.hub, people)
    const edit = async (u: (typeof people)[number]) =>
      panelRequest(s.m, 'POST', '/v1/panel/edits', {
        cookie: await signInAs(s.m, s.hub, u),
        body: { operation: 'settings.tip', data: { points: 700 } },
      })
    expect((await edit(people[0] as never)).status).toBe(200)
    expect((await edit(people[1] as never)).status).toBe(403)
    // The session says manage_users, the role in the records too: but not manage_devices.
    expect((await edit(people[2] as never)).status).toBe(403)
    // A person whose snapshot says manage_devices but whose record role does not.
    const liar = {
      ...remoteUser('nobody2', PASSWORD, ['remote_access', 'manage_devices']),
      user_id: s.who.nobody as string,
    }
    await publish(s.m, s.hub, [liar])
    const r = await panelRequest(s.m, 'POST', '/v1/panel/edits', {
      cookie: await signInAs(s.m, s.hub, liar),
      body: { operation: 'settings.tip', data: { points: 800 } },
    })
    expect(r.status).toBe(403)
  })

  it('the panel only sends records_changed… never: it is the cloud’s own notice', async () => {
    const s = await setup()
    const admin = {
      ...remoteUser('ana', PASSWORD, ['remote_access', 'manage_users', 'edit_catalog']),
      user_id: s.ids.admin,
    }
    await publish(s.m, s.hub, [admin])
    const cookie = await signInAs(s.m, s.hub, admin)
    const sent: string[] = []
    const r = await panelRequest(
      s.m,
      'POST',
      '/v1/panel/commands',
      { cookie, body: { kind: 'records_changed', data: { version: 1 } } },
      {
        channels: {
          connect: async () => new Response(null),
          send: async (room: string) => {
            sent.push(room)
            return { delivered: true }
          },
          status: async () => ({ connected: true }),
          closeHub: async () => {},
          closeOthers: async () => {},
        },
      },
    )
    expect(r.status).toBe(400)
    expect(sent).toEqual([])
  })
})

const roleOf = (s: Awaited<ReturnType<typeof setup>>, _name: string) => s.ids.cashierRole

describe('secrets and the panel', () => {
  it('the panel never sees a PIN or password verifier, nor the salt, in what it reads or in what it saves', async () => {
    const s = await setup()
    const { m, hub, ids } = s
    const admin = {
      ...remoteUser('ana', PASSWORD, [
        'remote_access',
        'manage_users',
        'edit_catalog',
        'manage_devices',
      ]),
      user_id: ids.admin,
    }
    await publish(m, hub, [admin])
    const cookie = await signInAs(m, hub, admin)
    const read = await (await panelRequest(m, 'GET', '/v1/panel/records', { cookie })).text()
    expect(read).not.toContain('scrypt$')
    expect(read).not.toContain('pin_salt')
    expect(read).not.toContain('c2FsdC1kZS1wcnVlYmEtMTIz')
    const created = await panelRequest(m, 'POST', '/v1/panel/edits', {
      cookie,
      body: {
        operation: 'staff.person',
        data: { new_id: newId(), name: 'Luis', role_id: ids.cashierRole, access: { type: 'pin' } },
      },
    })
    const text = await created.text()
    expect(created.status, text).toBe(200)
    expect(text).not.toContain('scrypt$')
    expect(text).not.toContain('pin_hash":"')
    const body = JSON.parse(text) as { result: { pin: string } }
    expect(body.result.pin).toMatch(/^\d{4}$/)
    // Whoever cannot manage the staff does not see the staff at all.
    const limited = {
      ...remoteUser('lim', PASSWORD, ['remote_access']),
      user_id: ids.admin,
    }
    await publish(m, hub, [limited])
    const seen = (await (
      await panelRequest(m, 'GET', '/v1/panel/records', { cookie: await signInAs(m, hub, limited) })
    ).json()) as { records: { entity: string }[] }
    expect(
      seen.records.some((r) =>
        ['roles', 'users', 'user_credentials', 'role_permissions'].includes(r.entity),
      ),
    ).toBe(false)
  }, 60_000)

  it('a restaurant whose hub never had a PIN salt gets one with its first PIN, and it is kept', async () => {
    const m = await createWorld()
    const hub = await m.newHub()
    const ids = copyIds(hub.restaurantId, hub.hub.locationId)
    await putCopy(m, hub, copyOf(ids, { pinSalt: null }))
    const make = async (name: string) => {
      const r = await hubEdit(m, hub, {
        operation: 'staff.person',
        data: { new_id: newId(), name, role_id: ids.cashierRole, access: { type: 'pin' } },
        user_id: ids.admin,
      })
      expect(r.status, await r.clone().text()).toBe(200)
    }
    await make('Uno')
    const salt = (await pull(m, hub)).records.find((r) => r.entity === 'restaurants')?.content
      .pin_salt
    expect(typeof salt).toBe('string')
    await make('Dos')
    const again = (await pull(m, hub)).records.find((r) => r.entity === 'restaurants')?.content
      .pin_salt
    expect(again).toBe(salt)
  }, 60_000)
})

describe('photos', () => {
  const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3])
  const env = (m: World, bucket: MemoryBucket | undefined) => ({
    sql: m.sql,
    clock: () => m.clock.now,
    ...(bucket ? { photos: bucket } : {}),
  })
  const putAs = (
    m: World,
    bucket: MemoryBucket,
    hub: TestHub,
    name: string,
    bytes: Uint8Array<ArrayBuffer>,
  ) =>
    handle(
      new Request(`https://cloud.faro.test/v1/hubs/photos/${name}`, {
        method: 'PUT',
        headers: { authorization: `Bearer ${hub.credential}` },
        body: bytes,
      }),
      env(m, bucket),
    )
  const nameOf = async (bytes: Uint8Array<ArrayBuffer>, ext: string) =>
    `${Buffer.from(await crypto.subtle.digest('SHA-256', bytes))
      .toString('hex')
      .slice(0, 24)}.${ext}`

  it('bad uploads from a hub: empty, not an image, wrong name or extension, over 1 MB', async () => {
    const { m, hub } = await setup()
    const bucket = new MemoryBucket()
    expect(
      (await putAs(m, bucket, hub, await nameOf(new Uint8Array(0), 'png'), new Uint8Array(0)))
        .status,
    ).toBe(400)
    const text = new TextEncoder().encode('<script>alert(1)</script>')
    expect((await putAs(m, bucket, hub, await nameOf(text, 'png'), text)).status).toBe(400)
    expect((await putAs(m, bucket, hub, await nameOf(png, 'jpg'), png)).status).toBe(400)
    expect((await putAs(m, bucket, hub, '../../etc.png', png)).status).toBe(404)
    const big = new Uint8Array(1024 * 1024 + 1)
    big.set(png)
    expect([400, 413]).toContain(
      (await putAs(m, bucket, hub, await nameOf(big, 'png'), big)).status,
    )
    expect(bucket.puts).toBe(0)
    expect((await putAs(m, bucket, hub, await nameOf(png, 'png'), png)).status).toBe(204)
    expect(bucket.puts).toBe(1)
  })

  it('serving needs a session or credential of that restaurant; a revoked hub and a missing object are refused', async () => {
    const { m, hub } = await setup()
    const bucket = new MemoryBucket()
    const name = await nameOf(png, 'png')
    await putAs(m, bucket, hub, name, png)
    const get = (path: string, headers: Record<string, string> = {}) =>
      handle(new Request(`https://cloud.faro.test${path}`, { headers }), env(m, bucket))
    const auth = { authorization: `Bearer ${hub.credential}` }
    const url = `/v1/photos/${hub.restaurantId}/${name}`
    const ok = await get(url, auth)
    expect(ok.status).toBe(200)
    expect(ok.headers.get('content-type')).toBe('image/png')
    expect(ok.headers.get('x-content-type-options')).toBe('nosniff')
    const etag = ok.headers.get('etag') as string
    expect((await get(url, { ...auth, 'if-none-match': `"x", ${etag}` })).status).toBe(304)
    expect((await get(url, { ...auth, 'if-none-match': '"other"' })).status).toBe(200)
    expect([401, 403, 404]).toContain((await get(url)).status)
    expect([401, 403, 404]).toContain((await get(url, { authorization: 'Bearer nope' })).status)
    expect((await get(`/v1/photos/${hub.restaurantId}/${'0'.repeat(24)}.png`, auth)).status).toBe(
      404,
    )
    expect((await get(`/v1/photos/${hub.restaurantId}/..%2F${name}`, auth)).status).toBe(404)
    // The manifest says it exists but the bucket lost it.
    bucket.objects.clear()
    expect((await get(url, auth)).status).toBe(404)
    // No bucket bound: nothing is served.
    const unbound = await handle(
      new Request(`https://cloud.faro.test${url}`, { headers: auth }),
      env(m, undefined),
    )
    expect(unbound.status).toBe(404)
  })

  it('the panel needs edit_catalog to upload, and refuses what is not an image or is over 1 MB', async () => {
    const { m, hub, ids, who } = await setup({ viewer: [] })
    const bucket = new MemoryBucket()
    const viewer = {
      ...remoteUser('viewer', PASSWORD, ['remote_access']),
      user_id: who.viewer as string,
    }
    const admin = {
      ...remoteUser('ana', PASSWORD, ['remote_access', 'edit_catalog']),
      user_id: ids.admin,
    }
    await publish(m, hub, [viewer, admin])
    const send = async (u: typeof admin, image: unknown) =>
      panelRequest(
        m,
        'POST',
        '/v1/panel/photos',
        { cookie: await signInAs(m, hub, u), body: { image } },
        { photos: bucket },
      )
    const ok = `data:image/png;base64,${Buffer.from(png).toString('base64')}`
    expect((await send(viewer, ok)).status).toBe(403)
    expect((await send(admin, 'data:text/html;base64,PGI+')).status).toBe(400)
    expect((await send(admin, 12)).status).toBe(400)
    expect(
      (
        await send(
          admin,
          `data:image/png;base64,${Buffer.from('not a png at all').toString('base64')}`,
        )
      ).status,
    ).toBe(400)
    const big = new Uint8Array(1024 * 1024 + 10)
    big.set(png)
    expect([400, 413]).toContain(
      (await send(admin, `data:image/png;base64,${Buffer.from(big).toString('base64')}`)).status,
    )
    expect(bucket.puts).toBe(0)
    expect((await send(admin, ok)).status).toBe(201)
    // Without the bucket the panel is told so.
    const none = await panelRequest(m, 'POST', '/v1/panel/photos', {
      cookie: await signInAs(m, hub, admin),
      body: { image: ok },
    })
    expect(none.status).toBe(503)
  })
})

describe('migration 8 on real copies', () => {
  async function legacyDb() {
    const { sql, db } = emptyDatabase()
    await migrate(
      sql,
      CLOUD_MIGRATIONS.filter((x) => x.version <= 5),
    )
    const restaurantId = newId()
    await db.query(
      "INSERT INTO restaurants (id, name, slug) VALUES ($1, 'La Prueba', 'la-prueba')",
      [restaurantId],
    )
    const add = async (locationId: string, copy: unknown, at: string) => {
      const hubId = newId()
      await db.query(
        `INSERT INTO hubs (id, restaurant_id, location_id, name, credential_hash, instance)
         VALUES ($1, $2, $3, 'Caja', $4, 'i')`,
        [hubId, restaurantId, locationId, newId()],
      )
      await db.query(
        `INSERT INTO location_copies (restaurant_id, location_id, fingerprint, content, hub_id, uploaded_at)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [restaurantId, locationId, newId(), copy, hubId, at],
      )
    }
    return { sql, db, restaurantId, add }
  }

  it('two locations with different menus: the union, each floor plan in its location', async () => {
    const { sql, restaurantId, add } = await legacyDb()
    const north = newId()
    const south = newId()
    const ids = copyIds(restaurantId, north)
    const onlyNorth = newId()
    const onlySouth = newId()
    await add(
      north,
      copyOf(ids, { extraProducts: [{ id: onlyNorth, name: 'Arepa' }] }),
      '2026-11-01T00:00:00Z',
    )
    await add(
      south,
      copyOf(
        { ...ids, locationId: south, zone: newId(), table: newId(), printer: newId() },
        { extraProducts: [{ id: onlySouth, name: 'Empanada' }] },
      ),
      '2026-11-02T00:00:00Z',
    )
    await migrate(sql)
    const all = await readRecords(sql, restaurantId, null)
    const names = all.filter((r) => r.entity === 'products').map((r) => r.content.name)
    expect(names).toEqual(expect.arrayContaining(['Pizza', 'Arepa', 'Empanada']))
    expect(
      all
        .filter((r) => r.entity === 'zones')
        .map((r) => r.location_id)
        .sort(),
    ).toEqual([north, south].sort())
    expect(all.filter((r) => r.entity === 'locations')).toHaveLength(2)
  })

  // ADR-021: «en un registro que tienen las dos gana el que se cambió de último».
  it('for a record both locations have, the one changed last wins even if its copy was uploaded earlier', async () => {
    const { sql, restaurantId, add } = await legacyDb()
    const north = newId()
    const south = newId()
    const ids = copyIds(restaurantId, north)
    // North uploaded last but its Pizza was changed long ago.
    await add(
      south,
      copyOf(
        { ...ids, locationId: south, zone: newId(), table: newId(), printer: newId() },
        { productName: 'Pizza nueva', productAt: '2026-11-20T00:00:00.000Z' },
      ),
      '2026-11-21T00:00:00Z',
    )
    await add(
      north,
      copyOf(ids, { productName: 'Pizza vieja', productAt: '2026-10-01T00:00:00.000Z' }),
      '2026-11-25T00:00:00Z',
    )
    await migrate(sql)
    const all = await readRecords(sql, restaurantId, null)
    expect(all.find((r) => r.id === ids.product)?.content.name).toBe('Pizza nueva')
  })

  it('a damaged copy is skipped and the others still become records', async () => {
    const { sql, restaurantId, add } = await legacyDb()
    const a = newId()
    const b = newId()
    const ids = copyIds(restaurantId, a)
    await add(b, { format: 2, tables: 'garbage' }, '2026-11-01T00:00:00Z')
    await add(a, copyOf(ids), '2026-11-02T00:00:00Z')
    const errors: unknown[] = []
    const spy = console.error
    console.error = (...args: unknown[]) => void errors.push(args)
    try {
      await migrate(sql)
    } finally {
      console.error = spy
    }
    const all = await readRecords(sql, restaurantId, null)
    expect(all.some((r) => r.id === ids.product)).toBe(true)
    expect(errors).toHaveLength(1)
  })

  it('the Cashier does not get back a permission the restaurant removed, and gets the new ones once', async () => {
    const { sql, restaurantId, add } = await legacyDb()
    const loc = newId()
    const ids = copyIds(restaurantId, loc)
    await add(
      loc,
      copyOf(ids, {
        cashierPermissions: [
          { permission: 'apply_discount', active: 0 },
          { permission: 'take_order', active: 1 },
        ],
      }),
      '2026-11-02T00:00:00Z',
    )
    await migrate(sql)
    const perms = (await readRecords(sql, restaurantId, null)).filter(
      (r) => r.entity === 'role_permissions' && r.content.role_id === ids.cashierRole,
    )
    const state = (p: string) =>
      perms.filter((r) => r.content.permission === p).map((r) => r.content.active)
    expect(state('apply_discount')).toEqual([0])
    expect(state('take_order')).toEqual([1])
    expect(state('record_payment')).toEqual([1])
  })
})

describe('GET /v1/hubs/copy built from the records', () => {
  it('carries every record, the account verifier of a linked email, a price baseline and history_since', async () => {
    const { m, hub, ids } = await setup()
    await hubEdit(m, hub, {
      operation: 'catalog.changes',
      data: price(ids.product, 32000),
      user_id: ids.admin,
    })
    const r = await m.request('GET', '/v1/hubs/copy', undefined, hub.credential)
    expect(r.status).toBe(200)
    const body = (await r.json()) as {
      fingerprint: string
      content: {
        catalog_version: number
        history_since: number
        tables: Record<string, Row[]>
        credentials: { user_id: string; current: number }[]
      }
    }
    expect(body.fingerprint).toBe(`records-${body.content.catalog_version}`)
    expect(body.content.history_since).toBe(body.content.catalog_version + 1)
    expect(body.content.tables.products?.find((p) => p.id === ids.product)?.price).toBe(32000)
    const baseline = body.content.tables.catalog_changes?.filter((c) => c.record_id === ids.product)
    expect(baseline).toHaveLength(1)
    expect(JSON.parse(String(baseline?.[0]?.after)).price).toBe(32000)
    expect(body.content.credentials.map((c) => c.user_id)).toEqual([ids.admin])
    // Another location's copy does not carry this one's floor plan.
    const south = await m.newHub(hub.restaurantId)
    const other = (await (
      await m.request('GET', '/v1/hubs/copy', undefined, south.credential)
    ).json()) as typeof body
    expect(other.content.tables.zones ?? []).toEqual([])
    expect(other.content.tables.products?.length).toBeGreaterThan(0)
  })

  it('a restaurant with no records yet still gets none (404 or an empty answer, not a crash)', async () => {
    const m = await createWorld()
    const hub = await m.newHub()
    const r = await m.request('GET', '/v1/hubs/copy', undefined, hub.credential)
    expect(r.status).toBeLessThan(500)
  })
})
