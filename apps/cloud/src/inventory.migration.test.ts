import { newId } from '@pos/core'
import { describe, expect, it } from 'vitest'
import { CLOUD_MIGRATIONS, migrate } from './migrations'
import { emptyDatabase } from './testing/pglite'
import { T0 } from './testing/records'

// Migration 13 (tasks 2.1 and 2.2, ADR-022) on a cloud with restaurants: the administrators get
// their new permission once, nothing else changes, and what the Worker from before writes still fits.

const before = CLOUD_MIGRATIONS.filter((m) => m.version < 13)
const until13 = CLOUD_MIGRATIONS.filter((m) => m.version <= 13)

async function oldCloud() {
  const { sql, db } = emptyDatabase()
  await migrate(sql, before)
  const restaurant = async (permissions: { permission: string; active: number }[]) => {
    const id = newId()
    const role = newId()
    await db.query('INSERT INTO restaurants (id, name, slug) VALUES ($1, $1, $2)', [
      id,
      id.toLowerCase(),
    ])
    const rows = [
      { entity: 'roles', id: role, content: { system_key: 'admin', active: 1 } },
      { entity: 'roles', id: newId(), content: { system_key: 'cashier', active: 1 } },
      { entity: 'roles', id: newId(), content: { system_key: null, active: 1 } },
      ...permissions.map((p) => ({
        entity: 'role_permissions',
        id: newId(),
        content: { role_id: role, ...p },
      })),
    ]
    await db.query('INSERT INTO record_counters (restaurant_id, version) VALUES ($1, $2)', [
      id,
      rows.length,
    ])
    for (const [i, r] of rows.entries())
      await db.query(
        `INSERT INTO records (restaurant_id, entity, id, version, content, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [id, r.entity, r.id, i + 1, r.content, T0],
      )
    return { id, role, count: rows.length }
  }
  const given = async (id: string) =>
    (
      await db.query<{ role: string; active: number; version: number }>(
        `SELECT content->>'role_id' AS role, (content->>'active')::int AS active,
                version::int AS version FROM records
         WHERE restaurant_id = $1 AND content->>'permission' = 'manage_inventory'`,
        [id],
      )
    ).rows
  return { sql, db, restaurant, given }
}

describe('migration 13', () => {
  it('gives «Administrar inventario» to each system administrator, as a change the hubs download', async () => {
    const c = await oldCloud()
    const a = await c.restaurant([{ permission: 'manage_users', active: 1 }])
    const b = await c.restaurant([])
    // One that was taken away by hand (a cloud migrated by a test, going back and forth).
    const removed = await c.restaurant([{ permission: 'manage_inventory', active: 0 }])
    expect(await migrate(c.sql, until13)).toEqual([13])
    for (const r of [a, b])
      expect(await c.given(r.id)).toEqual([{ role: r.role, active: 1, version: r.count + 1 }])
    expect(await c.given(removed.id)).toEqual([
      { role: removed.role, active: 0, version: removed.count },
    ])
    const { rows } = await c.db.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM record_changes WHERE origin = 'system' AND entity = 'role_permissions'",
    )
    expect(rows).toEqual([{ n: 2 }])
    expect(await migrate(c.sql, until13)).toEqual([])
  })

  it('leaves the inventory off and empty, and every earlier entity still goes in', async () => {
    const c = await oldCloud()
    const { id } = await c.restaurant([])
    await migrate(c.sql)
    for (const table of ['stock_movements', 'stock_balances'])
      expect((await c.db.query(`SELECT 1 FROM ${table}`)).rows).toEqual([])
    const put = (entity: string) =>
      c.db.query(
        `INSERT INTO records (restaurant_id, entity, id, version, content, updated_at)
         VALUES ($1, $2, $3, 99, '{}', now())`,
        [id, entity, newId()],
      )
    for (const entity of ['products', 'card_terminals', 'ingredients', 'recipes', 'warehouses'])
      await put(entity)
    await expect(put('anything')).rejects.toThrow(/records_entity_check/)
  })
})

describe('migration 14', () => {
  it('keeps the movements there were, and an event moves a stock once per line', async () => {
    const c = await oldCloud()
    const { id } = await c.restaurant([])
    await migrate(c.sql, until13)
    const ids = { warehouse: newId(), ingredient: newId(), event: newId(), order: newId() }
    let sequence = 0
    const move = (source: string, sourceId: string, extra: Record<string, unknown> = {}) => {
      const row = {
        restaurant_id: id,
        sequence: ++sequence,
        location_id: newId(),
        warehouse_id: ids.warehouse,
        ingredient_id: ids.ingredient,
        type: 'consumption',
        quantity: -1,
        value: 0,
        quantity_after: -1,
        value_after: 0,
        source,
        source_id: sourceId,
        at: T0,
        saved_at: T0,
        ...extra,
      }
      const columns = Object.keys(row)
      return c.db.query(
        `INSERT INTO stock_movements (${columns.join(', ')})
         VALUES (${columns.map((_, i) => `$${i + 1}`).join(', ')})`,
        Object.values(row),
      )
    }
    const byHand = newId()
    await move('panel', byHand)
    expect(await migrate(c.sql)).toEqual([14])
    const { rows } = await c.db.query('SELECT part, order_id, dish FROM stock_movements')
    expect(rows).toEqual([{ part: 0, order_id: null, dish: null }])
    await expect(move('panel', byHand)).rejects.toThrow(/stock_movements_once/)
    const line = { order_id: ids.order, item_id: newId() }
    await move('order', ids.event, line)
    await move('order', ids.event, { ...line, item_id: newId() })
    await move('order', ids.event, { ...line, part: 1 })
    await expect(move('order', ids.event, line)).rejects.toThrow(/stock_movements_once/)
    // Of which line it is, always.
    await expect(move('order', newId())).rejects.toThrow(/stock_movements_of_line/)
    await expect(c.db.query("UPDATE stock_movements SET dish = 'x'")).rejects.toThrow()
  })
})
