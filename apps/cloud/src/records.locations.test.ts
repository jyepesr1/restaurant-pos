import { newId } from '@pos/core'
import { describe, expect, it } from 'vitest'
import { inRestaurant } from './cloud'
import { CloudRecords, lockCounter, saveRecords } from './records'
import { copyIds, copyOf, putCopy } from './testing/records'
import { createWorld, type World } from './testing/world'

// What belongs to a location is only edited from it. An edit loads the records of its own location,
// so another one's id looks new: it must be refused, never written over the other's record.

/** Two locations of a restaurant, each one with its floor plan, a printer and a card terminal. */
async function twoLocations(m: World) {
  const north = await m.newHub()
  const south = await m.newHub(north.restaurantId)
  const cloud = new CloudRecords(m.sql, () => m.clock.now, { pinCost: 4, passwordCost: 4 })
  const place = async (hub: typeof north) => {
    const ids = copyIds(hub.restaurantId, hub.hub.locationId)
    await putCopy(m, hub, copyOf(ids))
    return ids
  }
  const ids = { north: await place(north), south: await place(south) }
  const edit = (
    from: 'north' | 'south',
    origin: 'panel' | 'hub',
    operation: string,
    data: unknown,
  ) => {
    const hub = from === 'north' ? north : south
    return cloud.edit({
      restaurantId: hub.restaurantId,
      locationId: hub.hub.locationId,
      operation,
      data,
      userId: ids[from].admin,
      origin,
      hubId: origin === 'hub' ? hub.hub.id : null,
    })
  }
  const stored = async (id: string) =>
    (await m.db.query('SELECT * FROM records WHERE id = $1 ORDER BY entity', [id])).rows
  const history = async () =>
    (await m.db.query<{ n: number }>('SELECT count(*)::int AS n FROM record_changes')).rows[0]?.n
  return { north, south, ids, edit, stored, history }
}

const change = (entity: string, id: string, data: object) => ({
  operation: 'catalog.changes',
  data: { changes: [{ entity, id, data }] },
})
const table = (zone: string) => ({
  zone_id: zone,
  name: 'Robada',
  x: 0,
  y: 0,
  width: 80,
  height: 80,
  rotation: 0,
  shape: 'square',
  capacity: 2,
  active: true,
})
const wall = (zone: string, x = 0) => ({
  zone_id: zone,
  type: 'wall',
  text: null,
  x,
  y: 0,
  width: 80,
  height: 80,
  rotation: 0,
  active: true,
})
const printer = (id: string) => ({
  operation: 'settings.printer',
  data: {
    id,
    name: 'Robada',
    connection: 'network',
    address: '192.168.1.77',
    port: 9100,
    width: 80,
    code_page: 'pc850',
    fallback_id: null,
    station_ids: [],
    active: true,
  },
})
const terminal = (name: string, id?: string) => ({
  operation: 'settings.card_terminal',
  data: { ...(id ? { id } : {}), name, provider: 'bold', active: true },
})

type Ids = { zone: string; table: string; printer: string; terminal: string; element: string }

const ELSEWHERE = 'Eso es de otra sede: cierra y vuelve a abrir esta pantalla'

/** An edit made from the south with the id of something of the north, and why it is refused. */
const EDITS: [
  string,
  keyof Ids,
  (id: string, own: Ids) => { operation: string; data: unknown },
  string,
][] = [
  [
    'zones',
    'zone',
    (id) => change('zones', id, { name: 'Robada', level: 1, position: 1, active: true }),
    ELSEWHERE,
  ],
  ['dining_tables', 'table', (id, own) => change('dining_tables', id, table(own.zone)), ELSEWHERE],
  [
    'floor_plan_elements',
    'element',
    (id, own) => change('floor_plan_elements', id, wall(own.zone)),
    ELSEWHERE,
  ],
  // The store makes their ids: one it does not know is refused by the rules themselves.
  ['printers', 'printer', printer, 'Esa impresora no existe'],
  ['card_terminals', 'terminal', (id) => terminal('Robado', id), 'Ese datáfono no existe'],
]

describe.each(['panel', 'hub'] as const)('an edit from the %s', (origin) => {
  it.each(EDITS)('never writes over another location’s %s', async (_, what, edit, message) => {
    const m = await createWorld()
    const w = await twoLocations(m)
    // The copies bring no card terminals nor walls: each location creates its own.
    const extras = async (from: 'north' | 'south') => {
      const t = terminal(`Datáfono ${from}`)
      const made = await w.edit(from, 'panel', t.operation, t.data)
      const element = newId()
      const e = change('floor_plan_elements', element, wall(w.ids[from].zone, 200))
      expect(await w.edit(from, 'panel', e.operation, e.data)).toMatchObject({ ok: true })
      return {
        ...w.ids[from],
        element,
        terminal: ((made as { result: { id: string } }).result ?? { id: '' }).id,
      }
    }
    const theirs = await extras('north')
    const own = await extras('south')
    const id = theirs[what]
    const before = { row: await w.stored(id), changes: await w.history() }
    expect(before.row).toHaveLength(1)
    const attempt = edit(id, own)
    expect(await w.edit('south', origin, attempt.operation, attempt.data)).toEqual({
      ok: false,
      status: 400,
      code: 'invalid_data',
      message,
    })
    expect({ row: await w.stored(id), changes: await w.history() }).toEqual(before)
    // The same edit over its own record goes through.
    const mine = edit(own[what], own)
    expect(await w.edit('south', origin, mine.operation, mine.data)).toMatchObject({ ok: true })
  })
})

describe('the other ways in', () => {
  it('an id of another location is not reused for something of another kind', async () => {
    const m = await createWorld()
    const w = await twoLocations(m)
    const e = change('floor_plan_elements', w.ids.north.table, wall(w.ids.south.zone))
    expect(await w.edit('south', 'panel', e.operation, e.data)).toMatchObject({ status: 400 })
    expect(await w.stored(w.ids.north.table)).toHaveLength(1)
  })

  it('a location’s copy leaves out what is another one’s', async () => {
    const m = await createWorld()
    const w = await twoLocations(m)
    const before = await w.stored(w.ids.north.table)
    const copy = copyOf({ ...w.ids.south, table: w.ids.north.table, zone: w.ids.north.zone })
    for (const t of ['zones', 'dining_tables'] as const)
      for (const r of copy.tables[t] ?? []) r.name = 'Robada'
    await putCopy(m, w.south, copy)
    expect(await w.stored(w.ids.north.table)).toEqual(before)
    expect(await w.stored(w.ids.north.zone)).toMatchObject([
      { location_id: w.north.hub.locationId, content: { name: 'Salón' } },
    ])
  })

  it('a location’s copy cannot say it is another one: its records stay out, known or new', async () => {
    const m = await createWorld()
    const w = await twoLocations(m)
    const north = w.north.hub.locationId
    const before = {
      zone: await w.stored(w.ids.north.zone),
      table: await w.stored(w.ids.north.table),
      location: await w.stored(north),
    }
    const on = await w.edit('north', 'panel', 'inventory.activation', { enabled: true })
    expect(on).toMatchObject({ ok: true })
    const [zone, table, location, own] = [newId(), newId(), newId(), newId()]
    const copy = copyOf(w.ids.south)
    const { zones = [], dining_tables = [], locations = [] } = copy.tables
    const [z, t, l] = [zones[0], dining_tables[0], locations[0]]
    if (!z || !t || !l) throw new Error('the copy has a zone, a table and a location')
    zones.push(
      // Another location's, with its own location: the same as in the cloud, and one nobody knows.
      { ...z, id: w.ids.north.zone, location_id: north, name: 'Robada' },
      { ...z, id: zone, location_id: location, name: 'Inventada' },
    )
    dining_tables.push(
      { ...t, id: w.ids.north.table, zone_id: w.ids.north.zone, name: 'Robada' },
      { ...t, id: table, zone_id: zone, name: 'Inventada' },
      { ...t, id: own, name: 'Mesa 2' },
    )
    locations.push({ ...l, id: north, name: 'Robada' }, { ...l, id: location, name: 'Inventada' })
    await putCopy(m, w.south, copy)
    expect({
      zone: await w.stored(w.ids.north.zone),
      table: await w.stored(w.ids.north.table),
      location: await w.stored(north),
    }).toEqual(before)
    for (const id of [zone, table, location]) expect(await w.stored(id)).toEqual([])
    // What is its own does come in, and each real location has one warehouse: the made-up one, none.
    expect(await w.stored(own)).toMatchObject([{ location_id: w.south.hub.locationId }])
    const warehouses = await m.db.query<{ location_id: string }>(
      `SELECT location_id FROM records WHERE entity = 'warehouses' ORDER BY location_id`,
    )
    expect(warehouses.rows.map((r) => r.location_id)).toEqual(
      [north, w.south.hub.locationId].sort(),
    )
  })

  it('the database itself refuses to move a record to another location, and saves none of them', async () => {
    const m = await createWorld()
    const w = await twoLocations(m)
    const before = { row: await w.stored(w.ids.north.table), changes: await w.history() }
    const row = (id: string) => ({
      entity: 'dining_tables' as const,
      id,
      locationId: w.south.hub.locationId,
      content: { name: 'Robada', active: 1 },
      before: null,
      userId: null,
      origin: 'system' as const,
      hubId: null,
      now: m.clock.now.toISOString(),
    })
    const fresh = newId()
    await expect(
      inRestaurant(m.sql, w.south.restaurantId, async (tx) => {
        await lockCounter(tx, w.south.restaurantId)
        await saveRecords(tx, w.south.restaurantId, [row(fresh), row(w.ids.north.table)])
      }),
    ).rejects.toThrow('Eso es de otra sede')
    expect({ row: await w.stored(w.ids.north.table), changes: await w.history() }).toEqual(before)
    expect(await w.stored(fresh)).toEqual([])
  })
})
