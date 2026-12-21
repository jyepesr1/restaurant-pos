import { newId } from '@pos/core'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { CopyContent } from './copies'
import { CLOUD_MIGRATIONS, migrate } from './migrations'
import { readRecords } from './records'
import { emptyDatabase } from './testing/pglite'
import { type CopyIds, copyIds, copyOf, putCopy, T0 } from './testing/records'
import { ADMIN, createWorld, type TestHub, type World } from './testing/world'

// The 1.11b review's pending items: a copy that did not come through the editor (an old hub's, two
// locations merged into one menu) goes through the same menu rules. What has one right answer is
// fixed; the rest stays out (an old hub's invalid record) or is reported.

type Row = Record<string, string | number | null>

const common = (restaurantId: string, at = T0): Row => ({
  restaurant_id: restaurantId,
  created_at: at,
  updated_at: at,
  version: 1,
  user_id: null,
  device_id: null,
  active: 1,
})

/** The copy with more rows in some tables (variants, taxes, products). */
function withRows(copy: CopyContent, extra: Record<string, Row[]>): CopyContent {
  const tables = { ...copy.tables } as Record<string, Row[]>
  for (const [table, rows] of Object.entries(extra))
    tables[table] = [...(tables[table] ?? []), ...rows]
  return { ...copy, tables } as CopyContent
}

/** The copy with some rows changed (by id). */
function changed(copy: CopyContent, table: string, id: string, fields: Row): CopyContent {
  const tables = { ...copy.tables } as Record<string, Row[]>
  tables[table] = (tables[table] ?? []).map((r) => (r.id === id ? { ...r, ...fields } : r))
  return { ...copy, tables } as CopyContent
}

const variantRow = (ids: CopyIds, id: string, price: number, at = T0): Row => ({
  ...common(ids.restaurantId, at),
  id,
  product_id: ids.product,
  name: `De ${price}`,
  price,
  position: 0,
})

const pull = async (m: World, hub: TestHub) => {
  const r = await m.request('GET', '/v1/hubs/records?after=0', undefined, hub.credential)
  expect(r.status).toBe(200)
  return ((await r.json()) as { records: { entity: string; id: string; content: Row }[] }).records
}

afterEach(() => vi.restoreAllMocks())

describe('a copy from an old hub goes through the menu rules', () => {
  it('a record the editor would refuse stays out, with what points to it; the rest comes in', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const m = await createWorld()
    const hub = await m.newHub()
    const ids = copyIds(hub.restaurantId, hub.hub.locationId)
    const badTax = newId()
    const onBadTax = newId()
    const good = newId()
    const copy = withRows(copyOf(ids), {
      // An exempt tax with a rate: the editor refuses it.
      taxes: [
        { ...common(ids.restaurantId), id: badTax, name: 'Exento', type: 'exempt', rate: 800 },
      ],
      products: [
        {
          ...common(ids.restaurantId),
          id: onBadTax,
          category_id: ids.category,
          name: 'Con el impuesto malo',
          description: null,
          price: 1000,
          tax_id: badTax,
          favorite: 0,
          photo: null,
        },
        {
          ...common(ids.restaurantId),
          id: good,
          category_id: ids.category,
          name: 'Arepa',
          description: null,
          price: 8000,
          tax_id: ids.tax,
          favorite: 0,
          photo: null,
        },
      ],
    })
    await putCopy(m, hub, copy)
    const records = await pull(m, hub)
    const keys = new Set(records.map((r) => r.id))
    expect(keys.has(badTax)).toBe(false)
    expect(keys.has(onBadTax)).toBe(false)
    expect(keys.has(good)).toBe(true)
    expect(keys.has(ids.product)).toBe(true)
    expect(JSON.stringify(warn.mock.calls)).toContain(badTax)
  })

  it('what points to a refused new product stays out too, archived or not (its foreign key would fail)', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const m = await createWorld()
    const hub = await m.newHub()
    const ids = copyIds(hub.restaurantId, hub.hub.locationId)
    const product = newId()
    const archivedVariant = newId()
    const copy = withRows(copyOf(ids), {
      products: [
        {
          ...common(ids.restaurantId),
          id: product,
          category_id: ids.category,
          // Longer than the editor takes.
          name: 'P'.repeat(81),
          description: null,
          price: 1000,
          tax_id: ids.tax,
          favorite: 0,
          photo: null,
        },
      ],
      variants: [
        {
          ...common(ids.restaurantId),
          id: archivedVariant,
          product_id: product,
          name: 'Vieja',
          price: 1000,
          position: 0,
          active: 0,
        },
      ],
    })
    await putCopy(m, hub, copy)
    const keys = new Set((await pull(m, hub)).map((r) => r.id))
    expect(keys.has(product)).toBe(false)
    expect(keys.has(archivedVariant)).toBe(false)
    expect(keys.has(ids.product)).toBe(true)
  })

  it('an invalid change to a record the cloud has: the cloud keeps its own, and never a 500', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const m = await createWorld()
    const hub = await m.newHub()
    const ids = copyIds(hub.restaurantId, hub.hub.locationId)
    await putCopy(m, hub, copyOf(ids))
    m.clock.now = new Date(m.clock.now.getTime() + 3_600_000)
    const later = new Date(m.clock.now.getTime() - 60_000).toISOString()
    // A name longer than the editor takes, changed later at the old hub.
    await putCopy(
      m,
      hub,
      copyOf(ids, { productName: 'P'.repeat(81), productAt: later, price: 40000 }),
    )
    const product = (await pull(m, hub)).find((r) => r.id === ids.product)
    expect(product?.content).toMatchObject({ name: 'Pizza', price: 30000 })
  })

  it('an archived record passes even if it would not as an active one (archiving never breaks the menu)', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const m = await createWorld()
    const hub = await m.newHub()
    const ids = copyIds(hub.restaurantId, hub.hub.locationId)
    const old = newId()
    await putCopy(
      m,
      hub,
      withRows(copyOf(ids), {
        taxes: [
          {
            ...common(ids.restaurantId),
            id: old,
            name: 'Viejo',
            type: 'exempt',
            rate: 800,
            active: 0,
          },
        ],
      }),
    )
    expect((await pull(m, hub)).some((r) => r.id === old)).toBe(true)
  })
})

describe('two locations merged into one menu', () => {
  async function twoLocations() {
    const m = await createWorld()
    const north = await m.newHub()
    const south = await m.newHub(north.restaurantId)
    const ids = copyIds(north.restaurantId, north.hub.locationId)
    const southIds = {
      ...ids,
      locationId: south.hub.locationId,
      zone: newId(),
      table: newId(),
      printer: newId(),
    }
    return { m, north, south, ids, southIds }
  }

  it('the product with the variants of both takes the cheapest one’s price, and the hubs get it', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { m, north, south, ids, southIds } = await twoLocations()
    const glass = newId()
    const bottle = newId()
    // North sells the wine by the glass, south by the bottle: each with its product price.
    await putCopy(
      m,
      north,
      withRows(copyOf(ids, { price: 30900 }), { variants: [variantRow(ids, glass, 30900)] }),
    )
    await putCopy(
      m,
      south,
      withRows(copyOf(southIds, { price: 129900, productAt: '2026-11-01T12:00:00.000Z' }), {
        variants: [variantRow(ids, bottle, 129900)],
      }),
    )
    for (const hub of [north, south]) {
      const records = await pull(m, hub)
      expect(records.find((r) => r.id === ids.product)?.content.price).toBe(30900)
      expect(
        records
          .filter((r) => r.entity === 'variants')
          .map((r) => r.id)
          .sort(),
      ).toEqual([glass, bottle].sort())
    }
  })

  it('the same group linked twice: the new PC’s copy keeps one link per pair (its database takes one)', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { m, north, south, ids, southIds } = await twoLocations()
    const group = newId()
    const groups = [
      { ...common(ids.restaurantId), id: group, name: 'Salsas', minimum: 0, maximum: 2 },
    ]
    const link = (id: string) => ({
      ...common(ids.restaurantId),
      id,
      product_id: ids.product,
      group_id: group,
      position: 0,
    })
    const [first, second] = [newId(), newId()].sort() as [string, string]
    await putCopy(
      m,
      north,
      withRows(copyOf(ids), { modifier_groups: groups, product_modifier_groups: [link(second)] }),
    )
    await putCopy(
      m,
      south,
      withRows(copyOf(southIds), {
        modifier_groups: groups,
        product_modifier_groups: [link(first)],
      }),
    )
    // The review reports it and archives neither: each location's hub keeps the link it has
    // (its table takes one per pair, archived or not); both stay in the cloud's records.
    const links = (await pull(m, north)).filter((r) => r.entity === 'product_modifier_groups')
    expect(links.map((r) => [r.id, r.content.active]).sort()).toEqual(
      [
        [first, 1],
        [second, 1],
      ].sort(),
    )
    const r = await m.request('GET', '/v1/hubs/copy', undefined, north.credential)
    const copy = (await r.json()) as { content: { tables: Record<string, Row[]> } }
    expect(copy.content.tables.product_modifier_groups?.map((l) => l.id)).toEqual([first])
  })

  it('a tax with another rate in the other location: the latest stays and the difference is reported', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { m, north, south, ids, southIds } = await twoLocations()
    await putCopy(m, north, copyOf(ids))
    m.clock.now = new Date(m.clock.now.getTime() + 3_600_000)
    const later = new Date(m.clock.now.getTime() - 60_000).toISOString()
    await putCopy(
      m,
      south,
      changed(copyOf(southIds), 'taxes', ids.tax, { rate: 1900, type: 'iva', updated_at: later }),
    )
    const tax = (await pull(m, north)).find((r) => r.id === ids.tax)
    expect(tax?.content).toMatchObject({ rate: 1900, type: 'iva' })
    const logged = JSON.stringify(warn.mock.calls)
    expect(logged).toContain('collisions')
    expect(logged).toContain(`taxes ${ids.tax}`)
    expect(logged).toContain(
      "rate 800 (another register PC's copy) and 1900 (this copy); kept 1900",
    )
  })
})

describe('migration 8 with two locations', () => {
  it('brings both copies whole, then fixes the merged product’s price', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { sql, db } = emptyDatabase()
    await migrate(
      sql,
      CLOUD_MIGRATIONS.filter((x) => x.version <= 5),
    )
    const restaurantId = newId()
    const north = { location: newId(), hub: newId() }
    const south = { location: newId(), hub: newId() }
    await db.query(
      "INSERT INTO restaurants (id, name, slug) VALUES ($1, 'La Prueba', 'la-prueba')",
      [restaurantId],
    )
    for (const l of [north, south])
      await db.query(
        `INSERT INTO hubs (id, restaurant_id, location_id, name, credential_hash, instance)
         VALUES ($1, $2, $3, 'Caja', $4, 'i')`,
        [l.hub, restaurantId, l.location, `hash-${l.hub}`],
      )
    const ids = copyIds(restaurantId, north.location)
    const glass = newId()
    const bottle = newId()
    const copies = [
      {
        l: north,
        at: T0,
        copy: withRows(copyOf(ids, { price: 50000 }), {
          variants: [variantRow(ids, glass, 30900)],
        }),
      },
      {
        l: south,
        at: '2026-10-02T12:00:00.000Z',
        copy: withRows(
          copyOf({
            ...ids,
            locationId: south.location,
            zone: newId(),
            table: newId(),
            printer: newId(),
          }),
          { variants: [variantRow(ids, bottle, 129900)] },
        ),
      },
    ]
    for (const c of copies)
      await db.query(
        `INSERT INTO location_copies (restaurant_id, location_id, fingerprint, content, hub_id, uploaded_at)
         VALUES ($1, $2, 'f', $3, $4, $5)`,
        [restaurantId, c.l.location, c.copy, c.l.hub, c.at],
      )
    await migrate(sql)
    const records = await readRecords(sql, restaurantId, null)
    expect(records.find((r) => r.id === ids.product)?.content.price).toBe(30900)
    expect(records.filter((r) => r.entity === 'variants')).toHaveLength(2)
    expect(JSON.stringify(warn.mock.calls)).toContain('Migration 8')
  })
})

describe('admin review-menu', () => {
  it('fixes what has one answer and lists the rest; another token is refused', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const m = await createWorld()
    const hub = await m.newHub()
    const ids = copyIds(hub.restaurantId, hub.hub.locationId)
    await putCopy(m, hub, copyOf(ids))
    const body = { restaurant_id: hub.restaurantId }
    expect((await m.request('POST', '/v1/admin/menu/review', body, 'otro')).status).toBe(401)
    const r = await m.request('POST', '/v1/admin/menu/review', body, ADMIN)
    expect(r.status).toBe(200)
    expect(await r.json()).toEqual({ fixed: 0, problems: [] })
  })

  it('lists an active product on an archived category (only a person decides what to do)', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const m = await createWorld()
    const hub = await m.newHub()
    const ids = copyIds(hub.restaurantId, hub.hub.locationId)
    await putCopy(m, hub, changed(copyOf(ids), 'categories', ids.category, { active: 0 }))
    const r = await m.request(
      'POST',
      '/v1/admin/menu/review',
      { restaurant_id: hub.restaurantId },
      ADMIN,
    )
    const answer = (await r.json()) as {
      fixed: number
      problems: { id: string; problem: string }[]
    }
    expect(answer.fixed).toBe(0)
    expect(answer.problems).toEqual([
      expect.objectContaining({ id: ids.product, problem: 'categoria no existe o está archivado' }),
    ])
    // The product stays on the menu as it was.
    expect((await pull(m, hub)).find((x) => x.id === ids.product)?.content.active).toBe(1)
  })
})
