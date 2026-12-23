import { newId } from '@pos/core'
import { describe, expect, it } from 'vitest'
import { inRestaurant } from './cloud'
import { HISTORY_PAGE, saveMovements } from './inventory'
import { lockCounter } from './records'
import {
  adjustment,
  ingredientData,
  initial,
  inventoryWorld,
  KG,
  panelOf,
  recipeData,
} from './testing/inventory'
import { panelRequest, remoteUser } from './testing/panel'
import { apiSql } from './testing/pglite'
import { counted } from './testing/queries'
import { PASSWORD, publish, signInAs } from './testing/session'
import { count, createWorld, secondActiveHub, type World } from './testing/world'

// The inventory in the cloud (tasks 2.1 and 2.2, ADR-022): its records are edited like the menu's,
// its stock comes from an append-only ledger, and nobody but its restaurant sees any of it.

async function stocked(m: World) {
  const w = await inventoryWorld(m)
  const flour = ingredientData('Harina')
  await w.edit('inventory.ingredient', flour)
  const warehouse = (await w.read()).records.find((r) => r.entity === 'warehouses')?.id as string
  return { ...w, flour: flour.id, flourData: flour, warehouse }
}

describe('turning the inventory on', () => {
  it('is off until someone turns it on; then the location has a warehouse', async () => {
    const m = await createWorld()
    const w = await inventoryWorld(m, { on: false })
    const off = await w.read()
    expect(off.enabled).toBe(false)
    expect(off.records.some((r) => r.entity === 'products')).toBe(true)
    expect(off.records.some((r) => r.entity === 'users' || r.entity === 'restaurants')).toBe(false)
    const refused = await w.tryEdit('inventory.ingredient', ingredientData('Harina'))
    expect(refused).toMatchObject({ status: 400, body: { error: 'invalid_data' } })
    expect(refused.body.message).toContain('está apagado')
    const early = await w.tryMove(initial(newId(), newId(), 5, 1))
    expect(early.body.message).toContain('está apagado')

    await w.edit('inventory.activation', { enabled: true })
    const on = await w.read()
    expect(on.enabled).toBe(true)
    expect(on.records.filter((r) => r.entity === 'warehouses')).toMatchObject([
      { location_id: w.hub.hub.locationId, content: { name: 'Bodega principal', active: 1 } },
    ])
    expect(on.records.find((r) => r.entity === 'inventory_settings')).toMatchObject({
      location_id: null,
      content: { enabled: 1, enabled_at: m.clock.now.toISOString(), user_id: w.ids.admin },
    })
  })
})

describe('who manages it', () => {
  it('the system administrator, even if their register PC does not know the permission', async () => {
    const m = await createWorld()
    const w = await inventoryWorld(m)
    const me = await (await w.send('GET', '/v1/panel/me')).json()
    expect(me.user.permissions).toEqual([
      'remote_access',
      'manage_users',
      'edit_catalog',
      'manage_inventory',
    ])
  })

  it('nobody else: what the hub reports is not enough, and taking it away closes it at once', async () => {
    const m = await createWorld()
    const w = await stocked(m)
    // Someone the hub says can manage it, but whose records do not (no such person in the cloud).
    const eva = remoteUser('eva', PASSWORD, ['remote_access', 'manage_inventory'])
    await publish(m, w.hub, [w.ana, eva])
    const other = panelOf(m, await signInAs(m, w.hub, eva))
    const me = await (await other.send('GET', '/v1/panel/me')).json()
    expect(me.user.permissions).toEqual(['remote_access'])
    const refusals = async (p: typeof other) => [
      (await p.send('GET', '/v1/panel/inventory')).status,
      (await p.send('GET', `/v1/panel/inventory/movements?ingredient=${w.flour}`)).status,
      (await p.tryMove(initial(w.warehouse, w.flour, KG, 4000))).status,
      (await p.tryEdit('inventory.ingredient', ingredientData('Sal'))).status,
    ]
    expect(await refusals(other)).toEqual([403, 403, 403, 403])

    // The administrator takes it from their own role, on a screen that shows it.
    await w.edit('staff.role', {
      id: w.ids.adminRole,
      name: 'Administrador del sistema',
      permissions: ['manage_users', 'edit_catalog', 'remote_access'],
      known: ['manage_users', 'edit_catalog', 'remote_access', 'manage_inventory'],
    })
    expect(await refusals(w)).toEqual([403, 403, 403, 403])
    expect(await count(m.db, 'stock_movements')).toBe(0)
  })

  it('needs a session, and the panel’s own page to change anything', async () => {
    const m = await createWorld()
    const w = await stocked(m)
    expect((await panelRequest(m, 'GET', '/v1/panel/inventory')).status).toBe(401)
    const foreign = await panelRequest(m, 'POST', '/v1/panel/inventory/movements', {
      cookie: w.cookie,
      origin: 'https://otro.test',
      body: { movement: initial(w.warehouse, w.flour, KG, 4000), after: null },
    })
    expect(foreign.status).toBe(403)
  })

  it('a register PC does not forward inventory edits', async () => {
    const m = await createWorld()
    const w = await stocked(m)
    const r = await m.request(
      'POST',
      '/v1/hubs/edits',
      { operation: 'inventory.ingredient', data: ingredientData('Sal'), user_id: w.ids.admin },
      w.hub.credential,
    )
    expect(r.status).toBe(404)
  })
})

describe('editing at the same time', () => {
  it('two screens with the same ingredient: the second one is told, with how it is now', async () => {
    const m = await createWorld()
    const w = await stocked(m)
    const { version } = await w.read()
    await w.edit('inventory.ingredient', { ...w.flourData, minimum_stock: 5 * KG }, version)
    const second = await w.tryEdit(
      'inventory.ingredient',
      { ...w.flourData, name: 'Trigo' },
      version,
    )
    expect(second).toMatchObject({
      status: 409,
      body: {
        error: 'conflict',
        message: 'Otra persona guardó antes. Revisa lo que cambió y toca Guardar de nuevo.',
        records: [{ id: w.flour, content: { name: 'Harina', minimum_stock: 5 * KG } }],
      },
    })
    // Another ingredient, meanwhile, is nobody's conflict.
    await w.edit('inventory.ingredient', ingredientData('Sal'), version)
  })

  it('two recipes made at once for the same dish: only one stays', async () => {
    const m = await createWorld()
    const w = await stocked(m)
    const { version } = await w.read()
    const answers = await Promise.all(
      [1, 2].map(() =>
        w.tryEdit('inventory.recipe', recipeData(w.ids.product, [w.flour]), version),
      ),
    )
    expect(answers.map((a) => a.status).sort()).toEqual([200, 409])
    expect((await w.read()).records.filter((r) => r.entity === 'recipes')).toHaveLength(1)
  })

  it('two sub-recipes that would end up inside each other: the second is refused', async () => {
    const m = await createWorld()
    const w = await stocked(m)
    const sub = (name: string) => ({
      ...recipeData(w.ids.product, [w.flour]),
      target: 'sub_recipe',
      target_id: null,
      name,
      unit: 'g',
    })
    const [a, b] = [sub('Masa'), sub('Base')]
    for (const r of [a, b]) await w.edit('inventory.recipe', r)
    const { version } = await w.read()
    const inside = (id: string) => [{ type: 'sub_recipe', id, unit: 'g', quantity: 1000, waste: 0 }]
    const answers = await Promise.all([
      w.tryEdit('inventory.recipe', { ...a, items: inside(b.id) }, version),
      w.tryEdit('inventory.recipe', { ...b, items: inside(a.id) }, version),
    ])
    expect(answers.map((r) => r.status).sort()).toEqual([200, 400])
    expect(answers.find((r) => r.status === 400)?.body.message).toContain('contenerse a sí misma')
  })
})

describe('stock movements', () => {
  it('an initial stock, an adjustment and a cost correction, each with how it left the stock', async () => {
    const m = await createWorld()
    const w = await stocked(m)
    const first = await w.move(initial(w.warehouse, w.flour, 5 * KG, 4000))
    expect(first).toMatchObject({
      repeated: false,
      balance: { quantity: 5 * KG, value: 2_000_000, average: { n: '2', d: '5' } },
    })
    const less = await w.move(adjustment(w.warehouse, w.flour, -5_250_000), first.balance.sequence)
    expect(less.balance).toMatchObject({ quantity: -250_000, value: -100_000 })
    const fixed = await w.move(
      {
        type: 'cost_adjustment',
        id: newId(),
        warehouse_id: w.warehouse,
        ingredient_id: w.flour,
        unit: 'g',
        cost: { pesos: 4400, factor: KG },
        reason: 'Precio mal digitado',
      },
      less.balance.sequence,
    )
    expect(fixed.balance).toMatchObject({ quantity: -250_000, value: -110_000 })
    expect((await w.read()).balances).toEqual([
      { ...fixed.balance, by_hand: fixed.balance.sequence },
    ])

    const { movements, more } = await w.history(w.flour)
    expect(more).toBe(false)
    expect(movements.map((x) => [x.type, x.quantity, x.value, x.quantity_after, x.reason])).toEqual(
      [
        ['cost_adjustment', 0, -10_000, -250_000, 'Precio mal digitado'],
        ['adjustment', -5_250_000, -2_100_000, -250_000, 'Conteo de prueba'],
        ['initial', 5 * KG, 2_000_000, 5 * KG, null],
      ],
    )
    expect(movements[0]).toMatchObject({ user: 'Ana Admin', at: m.clock.now.toISOString() })
  })

  it('sent twice counts once; the same id with something else is a conflict', async () => {
    const m = await createWorld()
    const w = await stocked(m)
    const start = initial(w.warehouse, w.flour, KG, 4000)
    const [a, b] = await Promise.all([w.tryMove(start), w.tryMove(start)])
    expect([a.status, b.status]).toEqual([200, 200])
    // By its id, a screen whose answer was lost knows that it was saved.
    expect((await w.history(w.flour)).movements.map((x) => x.id)).toEqual([start.id])
    expect([a.body.repeated, b.body.repeated].sort()).toEqual([false, true])
    expect(a.body.balance).toEqual(b.body.balance)
    for (const other of [
      { quantity: 2 * KG },
      { cost: { pesos: 4001, factor: KG } },
      { cost: null },
    ])
      expect((await w.tryMove({ ...start, ...other })).status).toBe(409)
    const more = adjustment(w.warehouse, w.flour, 1000)
    await w.move(more, a.body.balance.sequence)
    // Resent after its answer was lost, although the stock moved since.
    expect((await w.move(more, a.body.balance.sequence)).repeated).toBe(true)
    expect(await count(m.db, 'stock_movements')).toBe(2)
  })

  it('two people adjusting the same stock: the second reviews it first', async () => {
    const m = await createWorld()
    const w = await stocked(m)
    // Both say what there is: only one initial stock.
    const starts = await Promise.all(
      [KG, 2 * KG].map((q) => w.tryMove(initial(w.warehouse, w.flour, q, 4000))),
    )
    expect(starts.map((r) => r.status).sort()).toEqual([200, 409])
    const seen = (await w.read()).balances[0]?.sequence as number
    const answers = await Promise.all(
      [-1000, -1000].map((q) => w.tryMove(adjustment(w.warehouse, w.flour, q), seen)),
    )
    expect(answers.map((r) => r.status).sort()).toEqual([200, 409])
    expect(answers.find((r) => r.status === 409)?.body.message).toBe(
      'Otra persona guardó antes. Revisa lo que cambió y toca Guardar de nuevo.',
    )
    // What was not done by hand (a sale, task 2.3) does not stop an adjustment.
    const last = (await w.read()).balances[0]?.sequence as number
    await consume(m, w, 500)
    expect((await w.tryMove(adjustment(w.warehouse, w.flour, -1), last)).status).toBe(200)
  })

  it('an initial stock is only the first movement', async () => {
    const m = await createWorld()
    const w = await stocked(m)
    await consume(m, w, 500)
    const late = await w.tryMove(initial(w.warehouse, w.flour, KG, 4000), 1)
    expect(late.status).toBe(409)
  })

  it('refuses what does not exist, what does not fit and what is badly formed', async () => {
    const m = await createWorld()
    const w = await stocked(m)
    const old = ingredientData('Vieja')
    await w.edit('inventory.ingredient', old)
    await w.edit('inventory.ingredient', { ...old, active: false })
    const message = async (movement: object) => {
      const r = await w.tryMove(movement)
      expect(r.status).toBe(400)
      return r.body.message
    }
    expect(await message(initial(w.warehouse, newId(), 1, 1))).toContain('insumo')
    expect(await message(initial(w.warehouse, old.id, 1, 1))).toContain('archivado')
    expect(await message(initial(newId(), w.flour, 1, 1))).toContain('bodega')
    expect(
      await message({
        ...initial(w.warehouse, w.flour, 1_000_000_000_000, 1),
        cost: { pesos: 100_000_000, factor: 1 },
      }),
    ).toContain('demasiado grande')
    for (const bad of [
      { ...initial(w.warehouse, w.flour, -1, 1) },
      { ...initial(w.warehouse, w.flour, 1.5, 1) },
      { ...adjustment(w.warehouse, w.flour, 0) },
      { ...adjustment(w.warehouse, w.flour, 5), reason: ' ' },
      { ...adjustment(w.warehouse, w.flour, 5), type: 'purchase' },
      { ...adjustment(w.warehouse, w.flour, 5), reason: 'a\u0000bc' },
    ])
      expect(await message(bad)).toContain('formato inesperado')
    expect((await w.send('GET', '/v1/panel/inventory/movements?ingredient=x')).status).toBe(400)
    expect((await w.send('GET', '/v1/panel/inventory/movements')).status).toBe(400)
    expect(await count(m.db, 'stock_movements')).toBe(0)
  })

  it('an ingredient with stock is not archived, nor its unit changed; at zero it is archived', async () => {
    const m = await createWorld()
    const w = await stocked(m)
    const { balance } = await w.move(initial(w.warehouse, w.flour, KG, 4000))
    const gone = { ...w.flourData, active: false }
    expect((await w.tryEdit('inventory.ingredient', gone)).body.message).toContain('existencias')
    expect(
      (await w.tryEdit('inventory.ingredient', { ...w.flourData, unit: 'ml' })).body.message,
    ).toContain('unidad')
    await w.move(adjustment(w.warehouse, w.flour, -KG), balance.sequence)
    await w.edit('inventory.ingredient', gone)
  })

  it('movements are never changed or deleted, not even by the owner of the database', async () => {
    const m = await createWorld()
    const w = await stocked(m)
    await w.move(initial(w.warehouse, w.flour, KG, 4000))
    await expect(m.db.query('UPDATE stock_movements SET quantity = 1')).rejects.toThrow()
    await expect(m.db.query('DELETE FROM stock_movements')).rejects.toThrow()
    await expect(
      inRestaurant(m.sql, w.hub.restaurantId, (tx) => tx.query('DELETE FROM stock_balances')),
    ).rejects.toThrow(/permission denied/)
  })

  it('the history goes page by page', async () => {
    const m = await createWorld()
    const w = await stocked(m)
    await consume(m, w, ...Array.from({ length: HISTORY_PAGE + 5 }, (_, i) => i + 1))
    const first = await w.history(w.flour)
    expect([first.movements.length, first.more]).toEqual([HISTORY_PAGE, true])
    const rest = await w.history(w.flour, first.movements.at(-1)?.sequence)
    expect([rest.movements.length, rest.more]).toEqual([5, false])
    const all = [...first.movements, ...rest.movements]
    expect(all.map((x) => -x.quantity)).toEqual(
      Array.from({ length: HISTORY_PAGE + 5 }, (_, i) => HISTORY_PAGE + 5 - i),
    )
    expect(all[0]?.user).toBeNull()
  })

  it('a movement of the panel is found by its id, however many came after', async () => {
    const m = await createWorld()
    const w = await stocked(m)
    const start = initial(w.warehouse, w.flour, KG, 4000)
    await w.move(start)
    await consume(m, w, ...Array.from({ length: HISTORY_PAGE + 5 }, (_, i) => i + 1))
    expect((await w.history(w.flour)).movements.some((x) => x.id === start.id)).toBe(false)
    const byId = (id: string) => w.history(w.flour, undefined, id)
    expect(await byId(start.id)).toMatchObject({ movements: [{ id: start.id }], more: false })
    expect(await byId(newId())).toEqual({ movements: [], more: false })
    const wrong = await w.send('GET', `/v1/panel/inventory/movements?ingredient=${w.flour}&id=x`)
    expect(wrong.status).toBe(400)
  })
})

/** Exits as the automatic consumption will write them (task 2.3): one event, many lines. */
async function consume(
  m: World,
  w: {
    hub: { restaurantId: string; hub: { locationId: string } }
    flour: string
    warehouse: string
  },
  ...quantities: number[]
) {
  const { moveStock } = await import('@pos/core')
  const now = m.clock.now.toISOString()
  await inRestaurant(m.sql, w.hub.restaurantId, async (tx) => {
    await lockCounter(tx, w.hub.restaurantId)
    await saveMovements(
      tx,
      { restaurantId: w.hub.restaurantId, locationId: w.hub.hub.locationId, userId: null },
      quantities.map((q) => ({
        type: 'adjustment' as const,
        warehouseId: w.warehouse,
        ingredientId: w.flour,
        source: 'event',
        sourceId: newId(),
        reason: 'Venta de prueba',
        cost: null,
        at: now,
        change: (before) => moveStock(before, -q),
      })),
      now,
    )
  })
}

describe('restaurants and locations apart', () => {
  it('nothing of another restaurant is seen or moved', async () => {
    const m = await createWorld()
    const a = await stocked(m)
    const b = await stocked(m)
    await a.move(initial(a.warehouse, a.flour, KG, 4000))
    expect((await b.read()).balances).toEqual([])
    expect((await b.read()).records.some((r) => r.id === a.flour)).toBe(false)
    expect((await b.history(a.flour)).movements).toEqual([])
    expect((await b.tryMove(initial(a.warehouse, b.flour, KG, 1))).status).toBe(400)
    expect((await b.tryMove(initial(b.warehouse, a.flour, KG, 1))).status).toBe(400)
    const theirs = await b.tryEdit('inventory.recipe', recipeData(b.ids.product, [a.flour]))
    expect(theirs.status).toBe(400)
    // Not even with a query that forgets the filter: row-level security.
    const seen = await inRestaurant(m.sql, b.hub.restaurantId, async (tx) => [
      (await tx.query('SELECT 1 FROM stock_movements')).length,
      (await tx.query('SELECT 1 FROM stock_balances')).length,
    ])
    expect(seen).toEqual([0, 0])
    await expect(
      inRestaurant(m.sql, b.hub.restaurantId, (tx) =>
        tx.query(
          `INSERT INTO stock_balances (restaurant_id, warehouse_id, ingredient_id, location_id,
             quantity, value, sequence, updated_at) VALUES ($1, $2, $3, $4, 1, 1, 1, now())`,
          [a.hub.restaurantId, newId(), a.flour, a.hub.hub.locationId],
        ),
      ),
    ).rejects.toThrow(/row-level security/)
  })

  it('each location has its warehouses and its stock; the ingredients are the restaurant’s', async () => {
    const m = await createWorld()
    const north = await stocked(m)
    // The panel opens the location that was last heard from.
    m.clock.now = new Date(m.clock.now.getTime() + 60_000)
    const south = await inventoryWorld(m, { hub: await m.newHub(north.hub.restaurantId) })
    await north.move(initial(north.warehouse, north.flour, KG, 4000))
    const view = await south.read()
    expect(view.records.some((r) => r.id === north.flour)).toBe(true)
    expect(view.balances).toEqual([])
    const theirs = view.records.filter((r) => r.entity === 'warehouses')
    expect(theirs.map((w) => w.location_id)).toEqual([south.hub.hub.locationId])
    expect((await south.tryMove(initial(north.warehouse, north.flour, KG, 1))).status).toBe(400)
    // What the other location has left keeps the ingredient from being archived.
    const gone = await south.tryEdit('inventory.ingredient', { ...north.flourData, active: false })
    expect(gone.body.message).toContain('existencias')
  })
})

describe('what a register PC downloads', () => {
  /** What the hubs know: the entities of version 0.15, written here so that a change shows. */
  const HUB_ENTITIES = [
    'restaurants locations zones dining_tables floor_plan_elements roles role_permissions users',
    'user_credentials taxes stations categories products variants modifier_groups',
    'product_modifier_groups modifiers product_stations printers card_terminals',
  ].flatMap((s) => s.split(' '))

  const pull = async (m: World, credential: string, after: number, limit = 500) =>
    (await (
      await m.request(
        'GET',
        `/v1/hubs/records?after=${after}&limit=${limit}`,
        undefined,
        credential,
      )
    ).json()) as {
      records: { entity: string; id: string; version: number }[]
      next: number
      more: boolean
    }

  it('nothing of the inventory, and its cursor goes past it', async () => {
    const m = await createWorld()
    const w = await stocked(m)
    const start = await pull(m, w.hub.credential, 0)
    expect(start.records.every((r) => HUB_ENTITIES.includes(r.entity))).toBe(true)
    const { version } = await w.edit('inventory.recipe', recipeData(w.ids.product, [w.flour]))
    const next = await pull(m, w.hub.credential, start.next)
    expect(next).toEqual({ records: [], next: version, more: false })
    // What comes after it arrives, one record per page.
    await w.edit('catalog.changes', {
      changes: [
        { entity: 'products', id: w.ids.product, data: { price: 31_000 } },
        { entity: 'categories', id: w.ids.category, data: { name: 'Pizzas' } },
      ],
    })
    await w.edit('inventory.ingredient', ingredientData('Sal'))
    const seen: string[] = []
    let cursor = next.next
    for (let more = true; more; ) {
      const page = await pull(m, w.hub.credential, cursor, 1)
      expect(page.next).toBeGreaterThan(cursor)
      seen.push(...page.records.map((r) => r.id))
      cursor = page.next
      more = page.more
    }
    expect(seen).toEqual([w.ids.product, w.ids.category])
    expect(cursor).toBe((await w.read()).version)
  })

  it('nor the copy a new PC starts from', async () => {
    const m = await createWorld()
    const w = await stocked(m)
    await w.edit('inventory.recipe', recipeData(w.ids.product, [w.flour]))
    const r = await m.request('GET', '/v1/hubs/copy', undefined, w.hub.credential)
    expect(r.status).toBe(200)
    const text = await r.text()
    const { content } = JSON.parse(text) as { content: { tables: Record<string, unknown[]> } }
    const full = Object.entries(content.tables).filter(([, rows]) => rows.length > 0)
    for (const [table] of full) expect([...HUB_ENTITIES, 'catalog_changes']).toContain(table)
    for (const hidden of [w.flour, w.warehouse, 'Harina', 'Bodega principal'])
      expect(text).not.toContain(hidden)
  })

  it('what the panel’s menu editor loads does not have it either', async () => {
    const m = await createWorld()
    const w = await stocked(m)
    const { records } = await (await w.send('GET', '/v1/panel/records')).json()
    expect(records.some((r: { id: string }) => r.id === w.flour)).toBe(false)
  })

  it('an inventory edit does not wake the register PCs; a menu edit does', async () => {
    const m = await createWorld()
    const sent: string[] = []
    const channels = {
      send: async (_: unknown, command: { kind: string }) => {
        sent.push(command.kind)
        return { delivered: true }
      },
    }
    const w = await inventoryWorld(m, { environment: { channels: channels as never } })
    await w.edit('inventory.ingredient', ingredientData('Harina'))
    expect(sent).toEqual([])
    await w.edit('catalog.changes', {
      changes: [{ entity: 'products', id: w.ids.product, data: { price: 31_000 } }],
    })
    expect(sent).toEqual(['records_changed'])
  })

  it('an old hub that uploads its copy keeps the permission the administrator has', async () => {
    const m = await createWorld()
    const w = await stocked(m)
    const { copyOf, putCopy } = await import('./testing/records')
    await putCopy(m, w.hub, copyOf(w.ids))
    expect((await w.read()).enabled).toBe(true)
    // Taken away by hand, it does not come back with the next copy.
    await w.edit('staff.role', {
      id: w.ids.adminRole,
      name: 'Administrador del sistema',
      permissions: [
        'manage_users',
        'edit_catalog',
        'edit_prices',
        'manage_devices',
        'remote_access',
      ],
      known: ['manage_inventory'],
    })
    await putCopy(m, w.hub, copyOf(w.ids))
    expect((await w.send('GET', '/v1/panel/inventory')).status).toBe(403)
  })
})

describe('trips to the database', () => {
  it('reading, editing and moving take the same queries with one ingredient or with hundreds', async () => {
    const measure = async (ingredients: number) => {
      const m = await createWorld()
      const w = await stocked(m)
      const many = Array.from({ length: ingredients }, (_, i) => ingredientData(`Insumo ${i}`))
      // Straight into the tables: what is measured is what comes after.
      await m.owner.query(
        `INSERT INTO records (restaurant_id, entity, id, version, content, updated_at)
         SELECT $1, 'ingredients', x->>'id', 1000 + n, x || '{"active":1}', now()
         FROM jsonb_array_elements($2::jsonb) WITH ORDINALITY AS t (x, n)`,
        [w.hub.restaurantId, JSON.stringify(many)],
      )
      await m.owner.query('UPDATE record_counters SET version = 5000')
      const c = counted(apiSql(m.db))
      const panel = panelOf(m, w.cookie, { sql: c.sql })
      const cost = async (job: () => Promise<unknown>) => {
        const before = c.queries()
        await job()
        return c.queries() - before
      }
      const lines = many.slice(0, 100).map((i) => i.id)
      const now = m.clock.now.toISOString()
      return {
        read: await cost(() => panel.read()),
        recipe: await cost(() => panel.edit('inventory.recipe', recipeData(w.ids.product, lines))),
        move: await cost(() => panel.move(initial(w.warehouse, w.flour, KG, 4000))),
        history: await cost(() => panel.history(w.flour)),
        // What one sale of a big menu would write (task 2.3).
        batch: await cost(() =>
          inRestaurant(c.sql, w.hub.restaurantId, (tx) =>
            saveMovements(
              tx,
              { restaurantId: w.hub.restaurantId, locationId: w.hub.hub.locationId, userId: null },
              many.map((i) => ({
                type: 'adjustment' as const,
                warehouseId: w.warehouse,
                ingredientId: i.id,
                source: 'event',
                sourceId: w.flour,
                reason: 'Prueba',
                cost: null,
                at: now,
                change: () => ({
                  after: { quantity: 1, value: 0, average: null },
                  quantity: 1,
                  value: 0,
                }),
              })),
              now,
            ),
          ),
        ),
      }
    }
    const few = await measure(1)
    expect(await measure(300)).toEqual(few)
    expect(few.batch).toBeLessThanOrEqual(5)
    expect(few.read).toBeLessThanOrEqual(15)
    expect(few.move).toBeLessThanOrEqual(18)
  })
})

describe('two active register PCs in one location', () => {
  it('both download the same, without the inventory', async () => {
    const m = await createWorld()
    const w = await stocked(m)
    const second = await secondActiveHub(m, w.hub)
    const get = async (credential: string) =>
      (await m.request('GET', '/v1/hubs/records?after=0', undefined, credential)).text()
    const text = await get(second.credential)
    expect(text).toBe(await get(w.hub.credential))
    expect(text).not.toContain('Harina')
  })
})
