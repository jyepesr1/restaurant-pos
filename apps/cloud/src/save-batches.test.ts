import { newId, type RecordRow } from '@pos/core'
import { describe, expect, it } from 'vitest'
import { inRestaurant } from './cloud'
import { importHubCopy } from './copy-import'
import { CLOUD_MIGRATIONS, migrate } from './migrations'
import { lockCounter, type RecordChange, readRecords, SAVE_BATCH, saveRecords } from './records'
import type { Sql } from './sql'
import { apiSql, emptyDatabase, testDatabase } from './testing/pglite'
import { copyIds, copyOf, putCopy, T0 } from './testing/records'
import { count, createWorld, type TestHub, type World } from './testing/world'

// The pilot's first copy (22-dic-2026): with one trip to the database per record, a normal menu
// took longer than the 15 s the register PC waits, the request was cut off and nothing was saved.

/** Counts the queries that reach the database, inside transactions too. */
function counted(sql: Sql): { sql: Sql; queries: () => number } {
  let n = 0
  const wrap = (s: Sql): Sql => ({
    query: (text, params) => {
      n++
      return s.query(text, params)
    },
    execute: (script) => s.execute(script),
    transaction: (job) => s.transaction((tx) => job(wrap(tx))),
  })
  return { sql: wrap(sql), queries: () => n }
}

const change = (id: string, name: string, extra: Partial<RecordChange> = {}): RecordChange => ({
  entity: 'categories',
  id,
  locationId: null,
  content: { name, active: 1 },
  before: null,
  userId: null,
  origin: 'copy',
  hubId: null,
  now: T0,
  ...extra,
})

async function restaurant() {
  const { sql, db } = await testDatabase()
  const id = newId()
  await db.query("INSERT INTO restaurants (id, name, slug) VALUES ($1, 'P', 'p')", [id])
  return { sql, id }
}

describe('records are saved in batches', () => {
  it('a copy with a whole menu takes the same few queries as a small one', async () => {
    const queriesFor = async (products: number) => {
      const m = await createWorld()
      const h = await m.newHub()
      const ids = copyIds(h.restaurantId, h.hub.locationId)
      const copy = copyOf(ids)
      const [model] = copy.tables.products ?? []
      if (!model) throw new Error('the copy has no product')
      copy.tables.products = [
        model,
        ...Array.from({ length: products }, (_, i) => ({ ...model, id: newId(), name: `P ${i}` })),
      ]
      const c = counted(apiSql(m.db))
      const hub = { ...h.hub, id: h.hub.id, restaurantId: h.restaurantId }
      const r = await importHubCopy(c.sql, hub, { content: copy }, new Date(T0))
      expect(r.changed).toBeGreaterThan(products)
      expect(r.version).toBe(r.changed)
      return c.queries()
    }
    const small = await queriesFor(1)
    expect(await queriesFor(300)).toBe(small)
    expect(small).toBeLessThan(20)
  })

  it('versions stay consecutive and in order across batches, each with its history', async () => {
    const { sql, id } = await restaurant()
    const ids = Array.from({ length: SAVE_BATCH + 3 }, () => newId())
    await sql.transaction(async (tx) => {
      await lockCounter(tx, id)
      expect(await saveRecords(tx, id, [change(newId(), 'first')])).toBe(1)
      expect(
        await saveRecords(
          tx,
          id,
          ids.map((x, i) => change(x, `C ${i}`)),
        ),
      ).toBe(ids.length + 1)
    })
    const saved = (await readRecords(sql, id, null)).slice(1)
    expect(saved.map((r) => r.id)).toEqual(ids)
    expect(saved.map((r) => r.version)).toEqual(ids.map((_, i) => i + 2))
    const history = await sql.query<{ version: string; id: string; no_before: boolean }>(
      `SELECT version::text, id, before IS NULL AS no_before FROM record_changes
       WHERE restaurant_id = $1 AND version > 1 ORDER BY record_changes.version`,
      [id],
    )
    expect(history.map((h) => h.id)).toEqual(ids)
    expect(history.every((h) => h.no_before)).toBe(true)
  })

  it('a record repeated in one batch keeps the last content and both changes', async () => {
    const { sql, id } = await restaurant()
    const record = newId()
    await sql.transaction(async (tx) => {
      await lockCounter(tx, id)
      await saveRecords(tx, id, [
        change(record, 'Vinos'),
        change(record, 'Vinos «de la casa» ñ \\ "x"', { before: { name: 'Vinos', active: 1 } }),
      ])
    })
    expect(await readRecords(sql, id, null)).toEqual([
      expect.objectContaining({
        version: 2,
        content: { name: 'Vinos «de la casa» ñ \\ "x"', active: 1 },
      }),
    ])
    const history = await sql.query(
      'SELECT before, after FROM record_changes WHERE restaurant_id = $1 ORDER BY version',
      [id],
    )
    expect(history).toEqual([
      { before: null, after: { name: 'Vinos', active: 1 } },
      {
        before: { name: 'Vinos', active: 1 },
        after: { name: 'Vinos «de la casa» ñ \\ "x"', active: 1 },
      },
    ])
  })

  it('nothing to save leaves the counter as it was', async () => {
    const { sql, id } = await restaurant()
    await sql.transaction(async (tx) => {
      await lockCounter(tx, id)
      await saveRecords(tx, id, [change(newId(), 'A')])
      expect(await saveRecords(tx, id, [])).toBe(1)
    })
  })
})

/** A copy of over two batches, its products with the given names. */
function bigCopy(h: TestHub, names: string[] = Array.from({ length: 1100 }, (_, i) => `P ${i}`)) {
  const ids = copyIds(h.restaurantId, h.hub.locationId)
  const extraProducts = names.map((name) => ({ id: newId(), name }))
  return { ids, extraProducts, copy: copyOf(ids, { extraProducts }) }
}

async function downloadAll(m: World, h: TestHub) {
  const records: { entity: string; id: string; version: number; content: { name?: string } }[] = []
  let after = 0
  let pages = 0
  for (let more = true; more; pages++) {
    const r = await m.request('GET', `/v1/hubs/records?after=${after}`, undefined, h.credential)
    expect(r.status).toBe(200)
    const page = (await r.json()) as { records: typeof records; next: number; more: boolean }
    records.push(...page.records)
    after = page.next
    more = page.more
  }
  return { records, after, pages }
}

const counterAndRows = async (m: World, restaurantId: string) => ({
  counter: await m.owner.query(
    'SELECT version::text FROM record_counters WHERE restaurant_id = $1',
    [restaurantId],
  ),
  records: await count(m.db, 'records', restaurantId),
  changes: await count(m.db, 'record_changes', restaurantId),
})

describe('a large copy through the API', () => {
  it('another location downloads every product in pages, and sending it again adds nothing', async () => {
    const m = await createWorld()
    const north = await m.newHub()
    const names = Array.from({ length: 1100 }, (_, i) => `P ${i}`)
    names[0] = 'Ñoqui «de la casa» 🍝 \\ "doble" \n {"a":null}'
    const { copy, extraProducts } = bigCopy(north, names)
    await putCopy(m, north, copy, 'big')
    const saved = await counterAndRows(m, north.restaurantId)
    expect(saved.records).toBeGreaterThan(2 * SAVE_BATCH)
    expect(saved.changes).toBe(saved.records)

    const south = await m.newHub(north.restaurantId)
    const down = await downloadAll(m, south)
    expect(down.pages).toBeGreaterThan(2)
    expect(new Set(down.records.map((r) => `${r.entity}:${r.id}`)).size).toBe(down.records.length)
    const versions = down.records.map((r) => r.version)
    expect(versions).toEqual([...versions].sort((a, b) => a - b))
    expect(down.after).toBe(saved.records)
    const products = new Map(
      down.records.filter((r) => r.entity === 'products').map((r) => [r.id, r.content.name]),
    )
    for (const p of extraProducts) expect(products.get(p.id)).toBe(p.name)

    // The same copy, with its fingerprint or another one: not a version nor a history row more.
    await putCopy(m, north, copy, 'big')
    await putCopy(m, north, copy, 'other')
    expect(await counterAndRows(m, north.restaurantId)).toEqual(saved)
  })

  it('a failure in a later batch undoes everything, and the retry of the same copy brings it', async () => {
    const m = await createWorld()
    const h = await m.newHub()
    const { copy, ids } = bigCopy(h)
    await putCopy(m, h, copyOf(ids))
    const before = await counterAndRows(m, h.restaurantId)
    await m.owner.execute(`
      CREATE FUNCTION test_fail() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.version = ${before.records + SAVE_BATCH + 7} THEN RAISE EXCEPTION 'cut'; END IF;
        RETURN NEW;
      END $$;
      CREATE TRIGGER test_fail BEFORE INSERT ON record_changes
      FOR EACH ROW EXECUTE FUNCTION test_fail();`)
    const send = () =>
      m.request('PUT', '/v1/snapshots/copy', { fingerprint: 'big', content: copy }, h.credential)
    const failed = await send().then(
      (r) => r.status,
      () => 500,
    )
    expect(failed).toBeGreaterThanOrEqual(500)
    expect(await counterAndRows(m, h.restaurantId)).toEqual(before)

    // The copy itself was already stored: its fingerprint must not stop the records from coming.
    await m.owner.execute('DROP TRIGGER test_fail ON record_changes')
    expect((await send()).status).toBe(204)
    const after = await counterAndRows(m, h.restaurantId)
    expect(after.records).toBe(before.records + 1100)
    expect(after.changes).toBe(after.records)
    expect(after.counter).toEqual([{ version: String(after.records) }])
  })

  it('the copies of two locations sent at once leave contiguous versions and both floor plans', async () => {
    const m = await createWorld()
    const north = await m.newHub()
    const south = await m.newHub(north.restaurantId)
    const a = bigCopy(north)
    const b = bigCopy(south)
    await Promise.all([putCopy(m, north, a.copy), putCopy(m, south, b.copy)])
    const { counter, records } = await counterAndRows(m, north.restaurantId)
    const history = await m.owner.query<{ first: number; last: number; n: number }>(
      `SELECT min(version)::int AS first, max(version)::int AS last,
              count(DISTINCT version)::int AS n
       FROM record_changes WHERE restaurant_id = $1`,
      [north.restaurantId],
    )
    const [h] = history
    expect(h?.first).toBe(1)
    expect(h?.n).toBe(h?.last)
    expect(counter).toEqual([{ version: String(h?.last) }])
    expect(records).toBeGreaterThan(2200)
    const all = await readRecords(m.owner, north.restaurantId, null)
    for (const id of [a.ids.table, b.ids.table]) expect(all.map((r) => r.id)).toContain(id)
  })
})

describe('what a batch writes', () => {
  it('keeps the content and every column of the history as they were given', async () => {
    const { sql, id } = await restaurant()
    const record = newId()
    const location = newId()
    const hub = newId()
    const user = newId()
    await sql.query(
      `INSERT INTO hubs (id, restaurant_id, location_id, name, credential_hash, instance)
       VALUES ($1, $2, $3, 'Caja', 'x', 'i')`,
      [hub, id, location],
    )
    const odd = {
      name: "a\tb\r\n\u0001 \u2028 👨‍🍳 \\u0000 $1 '; DROP",
      big: Number.MAX_SAFE_INTEGER,
      negative: -5,
      decimal: 0.1,
      empty: '',
      text: 'null',
      nothing: null,
      nested: { list: [1, null, { deep: [] }], object: {} },
    }
    const later = '2026-10-02T12:00:00.000Z'
    await sql.transaction(async (tx) => {
      await lockCounter(tx, id)
      await saveRecords(tx, id, [
        change(record, 'x', { content: odd as unknown as RecordRow, locationId: location }),
      ])
      // An update never moves the record to another location; its history says what was sent.
      await saveRecords(tx, id, [
        change(record, 'y', {
          before: odd as unknown as RecordRow,
          userId: user,
          origin: 'hub',
          hubId: hub,
          now: later,
        }),
      ])
    })
    expect(await readRecords(sql, id, null)).toEqual([
      {
        entity: 'categories',
        id: record,
        location_id: location,
        version: 2,
        content: { name: 'y', active: 1 },
      },
    ])
    const history = await sql.query<{ done_at: Date } & Record<string, unknown>>(
      `SELECT location_id, before, after, user_id, origin, hub_id, done_at
       FROM record_changes WHERE restaurant_id = $1 ORDER BY version`,
      [id],
    )
    expect(history.map((h) => ({ ...h, done_at: h.done_at.toISOString() }))).toEqual([
      {
        location_id: location,
        before: null,
        after: odd,
        user_id: null,
        origin: 'copy',
        hub_id: null,
        done_at: T0,
      },
      {
        location_id: null,
        before: odd,
        after: { name: 'y', active: 1 },
        user_id: user,
        origin: 'hub',
        hub_id: hub,
        done_at: later,
      },
    ])
    const [updated] = await sql.query<{ updated_at: Date }>(
      'SELECT updated_at FROM records WHERE restaurant_id = $1',
      [id],
    )
    expect(updated?.updated_at.toISOString()).toBe(later)
  })

  it('a record repeated in two different batches ends with the last one', async () => {
    const { sql, id } = await restaurant()
    const record = newId()
    const changes = [
      change(record, 'first'),
      ...Array.from({ length: SAVE_BATCH }, () => change(newId(), 'other')),
      change(record, 'last'),
    ]
    await sql.transaction(async (tx) => {
      await lockCounter(tx, id)
      await saveRecords(tx, id, changes)
    })
    const saved = await readRecords(sql, id, null)
    expect(saved).toHaveLength(SAVE_BATCH + 1)
    expect(saved.at(-1)).toMatchObject({ id: record, version: SAVE_BATCH + 2 })
    expect(saved.at(-1)?.content.name).toBe('last')
  })

  it('another restaurant’s context cannot save a batch nor move its counter', async () => {
    const m = await createWorld()
    const mine = await m.newHub()
    const theirs = await m.newHub()
    await putCopy(m, theirs, copyOf(copyIds(theirs.restaurantId, theirs.hub.locationId)))
    const before = await counterAndRows(m, theirs.restaurantId)
    await expect(
      inRestaurant(m.sql, mine.restaurantId, (tx) =>
        saveRecords(tx, theirs.restaurantId, [change(newId(), 'intruder')]),
      ),
    ).rejects.toThrow()
    expect(await counterAndRows(m, theirs.restaurantId)).toEqual(before)
  })
})

describe('migration 8 with a large copy', () => {
  it('turns more than two batches into records, each version once', async () => {
    const { sql, db } = emptyDatabase()
    await migrate(
      sql,
      CLOUD_MIGRATIONS.filter((x) => x.version <= 5),
    )
    const restaurantId = newId()
    const h = { restaurantId, hub: { id: newId(), locationId: newId() } } as TestHub
    await db.query("INSERT INTO restaurants (id, name, slug) VALUES ($1, 'P', 'p')", [restaurantId])
    await db.query(
      `INSERT INTO hubs (id, restaurant_id, location_id, name, credential_hash, instance)
       VALUES ($1, $2, $3, 'Caja', 'x', 'i')`,
      [h.hub.id, restaurantId, h.hub.locationId],
    )
    const { copy, extraProducts } = bigCopy(h)
    await db.query(
      `INSERT INTO location_copies (restaurant_id, location_id, fingerprint, content, hub_id, uploaded_at)
       VALUES ($1, $2, 'f', $3, $4, $5)`,
      [restaurantId, h.hub.locationId, copy, h.hub.id, T0],
    )
    await migrate(sql)
    const records = await readRecords(sql, restaurantId, null)
    expect(records.map((r) => r.version)).toEqual(records.map((_, i) => i + 1))
    const ids = new Set(records.map((r) => r.id))
    expect(extraProducts.every((p) => ids.has(p.id))).toBe(true)
    expect(await count(db, 'record_changes', restaurantId)).toBe(records.length)
  })
})
