import { newId } from '@pos/core'
import type { LocalEvent } from '@pos/sync'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { movedFrom } from './order'
import { openOrders, tableMarks } from './projection'
import { describeTable, tableSummaries } from './TablesView'
import { inOrder, itemData, local, opening, TIME, testCatalog } from './testing'
import { kitchenTickets, timersOf } from './tickets'

// The dining room of the closing of phase 1, rendered on the server: dirty and reserved tables,
// the delay ring with its text, diners, «Listos para llevar» and a zone with no tables.

const MINUTE = 60_000
const status: {
  catalog: ReturnType<typeof testCatalog>
  locals: LocalEvent[]
  now: number
  device: { type: string } | null
  userId: string | null
} = { catalog: testCatalog(), locals: [], now: Date.parse(TIME), device: null, userId: null }

const view = () => {
  const orders = openOrders(status.locals)
  return {
    orders,
    tickets: kitchenTickets(status.locals, orders),
    tableMarks: tableMarks(status.locals),
  }
}

vi.mock('./context', () => ({
  floor: { hubNow: (now: number) => now },
  useFloor: () => ({
    catalog: status.catalog,
    device: status.device,
    session: status.userId ? { user: { id: status.userId } } : null,
  }),
  useOrders: () => view().orders,
  useLocalView: () => view(),
}))
vi.mock('./FloorFrame', () => ({ FloorFrame: ({ children }: { children: unknown }) => children }))
vi.mock('../ui/now', () => ({ useNow: () => status.now }))

const { Tables } = await import('./Tables')

const STATION = newId()
const table = (name: string, zoneId: string, x = 0) => ({
  id: newId(),
  zoneId,
  name,
  x,
  y: 0,
  width: 80,
  height: 80,
  rotation: 0,
  shape: 'square' as const,
  capacity: 4,
})

function room(zones = 1) {
  const ids = Array.from({ length: zones }, () => newId())
  const t = {
    '1': table('1', ids[0] as string, 0),
    '2': table('2', ids[0] as string, 100),
    '3': table('3', ids[0] as string, 200),
  }
  status.catalog = testCatalog({
    zones: ids.map((id, i) => ({ id, name: i === 0 ? 'Salón' : `Terraza ${i}`, level: 1 })),
    tables: Object.values(t),
    stations: [{ id: STATION, name: 'Cocina' }],
    staff: [],
  })
  status.locals = []
  status.device = null
  status.userId = null
  status.now = Date.parse(TIME)
  return { ids, t }
}

const mark = (
  type: 'TableMarkedDirty' | 'TableCleaned' | 'TableReserved' | 'TableReservationCanceled',
  tableId: string,
  note: string | null = null,
) =>
  local(
    type as never,
    tableId,
    (type === 'TableReserved' ? { table_id: tableId, note } : { table_id: tableId }) as never,
    'confirmed',
    { aggregate_type: 'table' } as never,
  )

/** An order on a table with a dish sent to the kitchen at `TIME`. */
function sentOrder(tableId: string, guests = 2, waiter = newId()) {
  const p = newId()
  const add = local('ItemAdded', p, itemData({ name: 'Tagliata' }))
  const id = (add.event.data as { item_id: string }).item_id
  return {
    order: p,
    item: id,
    events: [
      local('OrderOpened', p, { ...opening, table_id: tableId, guests }, 'confirmed', {
        user_id: waiter,
      }),
      add,
      local('ItemsSent', p, {
        tickets: [{ ticket_id: newId(), station_id: STATION, item_ids: [id] }],
      }),
    ],
  }
}

const html = (kind: 'floorPlan' | 'list') => {
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => (k === 'pos-tables-view' ? kind : null),
    setItem: () => {},
  })
  return renderToStaticMarkup(<Tables />)
}

beforeEach(() => {
  vi.unstubAllGlobals()
})

describe('dirty and reserved tables', () => {
  it('a dirty table says «Sucia», a reserved one «Reservada» with its note, and the legend counts them', () => {
    const { t } = room()
    status.locals = inOrder([
      mark('TableMarkedDirty', t['1'].id),
      mark('TableReserved', t['2'].id, 'Ana, 8 p. m.'),
    ])
    const h = html('list')
    expect(h).toContain('aria-label="Mesa 1, Sucia"')
    expect(h).toContain('aria-label="Mesa 2, Reservada, Ana, 8 p. m."')
    expect(h).toContain('aria-label="Mesa 3, Libre"')
    // Free, dirty and reserved are all «not taken»: no time or total is announced.
    expect(h).not.toMatch(/aria-label="Mesa [12][^"]*\$/)
    expect(h).toMatch(/Sucia<\/span><span class="figures text-muted">1</)
    expect(h).toMatch(/Reservada<\/span><span class="figures text-muted">1</)
  })

  it('without dirty or reserved tables the legend does not list them', () => {
    room()
    const h = html('list')
    expect(h).not.toContain('Sucia')
    expect(h).not.toContain('Reservada')
  })

  it('an order opened on the dirty table takes the mark off: it shows as taken', () => {
    const { t } = room()
    const o = sentOrder(t['1'].id)
    status.locals = inOrder([mark('TableMarkedDirty', t['1'].id), ...o.events])
    expect(html('list')).not.toContain('Mesa 1, Sucia')
    expect(html('list')).toContain('Mesa 1,')
  })

  it('a reserved table with no note says just «Reservada»', () => {
    const { t } = room()
    status.locals = inOrder([mark('TableReserved', t['3'].id, null)])
    expect(html('list')).toContain('aria-label="Mesa 3, Reservada"')
  })

  it('a note with quotes or tags is shown as text, not as markup', () => {
    const { t } = room()
    status.locals = inOrder([mark('TableReserved', t['3'].id, '<b onclick="x">"Ana" & Luis</b>')])
    const h = html('list')
    expect(h).not.toContain('<b onclick')
    expect(h).toContain('&lt;b onclick=')
  })

  it('the floor plan draws them too, without failing', () => {
    const { t } = room()
    status.locals = inOrder([
      mark('TableMarkedDirty', t['1'].id),
      mark('TableReserved', t['2'].id, 'Ana'),
    ])
    expect(() => html('floorPlan')).not.toThrow()
  })
})

describe('a table opened without products', () => {
  it('says so instead of «Libre», with who has it and no total, and the legend counts it', () => {
    const { t } = room()
    const waiter = newId()
    status.catalog = { ...status.catalog, staff: [{ id: waiter, name: 'Ana' }] as never }
    expect(html('list')).not.toContain('Sin productos')
    status.locals = inOrder([
      local('OrderOpened', newId(), { ...opening, table_id: t['1'].id, guests: 0 }, 'confirmed', {
        user_id: waiter,
      }),
    ])
    const list = html('list')
    expect(list).toMatch(/aria-label="Mesa 1, Sin productos, [^"$]*Ana"/)
    expect(list).toContain('aria-label="Mesa 2, Libre"')
    expect(list).toMatch(/Sin productos<\/span><span class="figures text-muted">1</)
  })

  it('opened by someone else after its products moved away, it says who has it now', () => {
    const { t } = room()
    const [ana, luis] = [newId(), newId()]
    status.catalog = {
      ...status.catalog,
      staff: [
        { id: ana, name: 'Ana' },
        { id: luis, name: 'Luis' },
      ] as never,
    }
    const o = sentOrder(t['1'].id, 4, ana)
    const target = newId()
    const moved = [
      ...o.events,
      local('OrderOpened', target, { ...opening, table_id: t['2'].id, guests: 0 }, 'confirmed', {
        user_id: ana,
      }),
      local('ItemsMoved', o.order, {
        target_order_id: target,
        items: Object.values(openOrders(inOrder(o.events))[0]?.status.items ?? {}).map(movedFrom),
      }),
    ]
    status.locals = inOrder(moved)
    expect(html('list')).toContain('aria-label="Mesa 1, Libre"')
    status.locals = inOrder([
      ...moved,
      local('OrderOpened', newId(), { ...opening, table_id: t['1'].id, guests: 2 }, 'confirmed', {
        user_id: luis,
      }),
    ])
    expect(html('list')).toMatch(/aria-label="Mesa 1, Sin productos, 2 personas, [^"]*, Luis"/)
  })
})

describe('tables taken without products, merged or shared', () => {
  const summaries = () =>
    tableSummaries(status.catalog, openOrders(status.locals), status.now, {
      marks: tableMarks(status.locals),
    })

  it('both merged tables are open, and a mark set on a taken table does not show', () => {
    const { t } = room()
    const order = newId()
    status.locals = inOrder([
      local('OrderOpened', order, { ...opening, table_id: t['1'].id, guests: 0 }),
      local('TablesMerged', order, { table_ids: [t['2'].id] }),
      // Another device had not heard of the order yet.
      mark('TableReserved', t['1'].id, 'Familia Ruiz'),
      mark('TableMarkedDirty', t['2'].id),
    ])
    const s = summaries()
    expect(describeTable(t['1'], s.get(t['1'].id) as never)).toBe(
      'Mesa 1, Sin productos, 0 min, unida con 2',
    )
    expect(describeTable(t['2'], s.get(t['2'].id) as never)).toBe(
      'Mesa 2, Sin productos, unida a la mesa 1',
    )
    expect(s.get(t['3'].id)?.status).toBe('free')
  })

  it('with a second order that has products, the table shows that one and its total', () => {
    const { t } = room()
    const second = newId()
    status.locals = inOrder([
      local('OrderOpened', newId(), { ...opening, table_id: t['1'].id }),
      local('OrderOpened', second, { ...opening, table_id: t['1'].id }),
      local('ItemAdded', second, itemData({ unit_price: 12_000 })),
    ])
    const r = summaries().get(t['1'].id)
    expect(r).toMatchObject({ status: 'taking', total: 12_000 })
    expect(describeTable(t['1'], r as never)).toContain('2 pedidos')
  })

  it('one left with everything voided lends neither its waiter nor its count to the next', () => {
    const { t } = room()
    const [ana, beto, voided] = [newId(), newId(), newId()]
    status.catalog = {
      ...status.catalog,
      staff: [
        { id: ana, name: 'Ana' },
        { id: beto, name: 'Beto' },
      ] as never,
    }
    const at = { ...opening, table_id: t['1'].id, guests: 0 }
    const item = itemData()
    status.locals = inOrder([
      local('OrderOpened', voided, at, 'confirmed', { user_id: ana }),
      local('ItemAdded', voided, item),
      local('ItemsSent', voided, {
        tickets: [{ ticket_id: newId(), station_id: STATION, item_ids: [item.item_id] }],
      }),
      local('ItemVoided', voided, {
        item_id: item.item_id,
        quantity: item.quantity,
        already_prepared: false,
        ticket_id: newId(),
      }),
      local('OrderOpened', newId(), at, 'confirmed', { user_id: beto }),
    ])
    const r = summaries().get(t['1'].id)
    expect(r).toMatchObject({ status: 'open', waiter: 'Beto' })
    expect(r?.orders).toHaveLength(1)
  })

  it('an order without a table takes none', () => {
    room()
    status.locals = inOrder([local('OrderOpened', newId(), { ...opening, table_id: null })])
    expect([...summaries().values()].map((r) => r.status)).toEqual(['free', 'free', 'free'])
  })
})

describe('the delay ring', () => {
  it('on time: no ring, no text; late from the yellow timer; very late from the red one', () => {
    const { t } = room()
    const o = sentOrder(t['1'].id)
    status.locals = inOrder(o.events)
    const { yellow, red } = timersOf(status.catalog.restaurant)
    status.now = Date.parse(TIME) + (yellow - 1) * MINUTE
    let h = html('list')
    expect(h).not.toContain('Demorada')
    expect(h).not.toContain('ring-4')
    status.now = Date.parse(TIME) + yellow * MINUTE
    h = html('list')
    expect(h).toContain('Demorada · ')
    expect(h).toContain('ring-progress-strong')
    expect(h).toContain('aria-label="Mesa 1, En preparación, Demorada')
    status.now = Date.parse(TIME) + red * MINUTE
    h = html('list')
    expect(h).toContain('Muy demorada · ')
    expect(h).toContain('ring-alert-strong')
    expect(h).not.toContain('ring-progress-strong')
  })

  it('the text is there even if the ring were not seen (color is never the only signal)', () => {
    const { t } = room()
    status.locals = inOrder(sentOrder(t['1'].id).events)
    status.now = Date.parse(TIME) + 25 * MINUTE
    const h = html('list')
    expect(h).toContain('Muy demorada')
    expect(h).toContain('25 min')
  })

  it('uses the restaurant timers, not fixed ones', () => {
    const { t } = room()
    status.catalog = {
      ...status.catalog,
      restaurant: { ...status.catalog.restaurant, kitchenYellowMin: 3, kitchenRedMin: 6 },
    }
    status.locals = inOrder(sentOrder(t['2'].id).events)
    status.now = Date.parse(TIME) + 4 * MINUTE
    expect(html('list')).toContain('Demorada')
    expect(html('list')).not.toContain('Muy demorada')
    status.now = Date.parse(TIME) + 7 * MINUTE
    expect(html('list')).toContain('Muy demorada')
  })

  it('a table whose dishes were all delivered is no longer late', () => {
    const { t } = room()
    const o = sentOrder(t['1'].id)
    status.locals = inOrder([
      ...o.events,
      local('ItemReady', o.order, { item_ids: [o.item] }),
      local('ItemServed', o.order, { item_ids: [o.item] }),
    ])
    status.now = Date.parse(TIME) + 40 * MINUTE
    expect(html('list')).not.toContain('Demorada')
  })

  it('the free table next to a late one has no ring', () => {
    const { t } = room()
    status.locals = inOrder(sentOrder(t['1'].id).events)
    status.now = Date.parse(TIME) + 30 * MINUTE
    const sums = tableSummaries(status.catalog, openOrders(status.locals), status.now, {
      tickets: kitchenTickets(status.locals, openOrders(status.locals)),
      timers: timersOf(status.catalog.restaurant),
    })
    expect(sums.get(t['1'].id)?.delay).toBe('very_late')
    expect(sums.get(t['2'].id)?.delay).toBe('on_time')
    expect(sums.get(t['2'].id)?.kitchenMinutes).toBeNull()
  })
})

describe('diners', () => {
  it('«1 persona», «4 personas», and the sum of two orders on the same table', () => {
    const { t } = room()
    status.locals = inOrder([
      ...sentOrder(t['1'].id, 1).events,
      ...sentOrder(t['2'].id, 4).events,
      ...sentOrder(t['3'].id, 2).events,
      ...sentOrder(t['3'].id, 3).events,
    ])
    const h = html('list')
    expect(h).toMatch(/aria-label="Mesa 1[^"]*, 1 persona,/)
    expect(h).toMatch(/aria-label="Mesa 2[^"]*, 4 personas,/)
    expect(h).toMatch(/aria-label="Mesa 3[^"]*, 5 personas,/)
  })

  it('a free table says nothing about diners', () => {
    room()
    expect(html('list')).not.toContain('persona')
  })

  it('an order with 0 diners (opened by rescue) does not announce «0 personas»', () => {
    const { t } = room()
    status.locals = inOrder(sentOrder(t['1'].id, 0).events)
    expect(html('list')).not.toContain('0 personas')
  })
})

describe('«Listos para llevar»', () => {
  const ready = (o: ReturnType<typeof sentOrder>) => [
    ...o.events,
    local('ItemReady', o.order, { item_ids: [o.item] }),
  ]

  it('a waiter sees only the tickets of their own tables, and tapping opens the first one', () => {
    const { t } = room()
    const ana = newId()
    const luis = newId()
    status.device = { type: 'waiter' }
    status.userId = ana
    const mine = sentOrder(t['1'].id, 2, ana)
    const other = sentOrder(t['2'].id, 2, luis)
    status.locals = inOrder([...ready(mine), ...ready(other)])
    const h = html('list')
    expect(h).toContain('1 listo para llevar: Mesa 1')
    expect(h).not.toContain('listos para llevar ·')
  })

  it('at the register every ready ticket counts, and the oldest is named', () => {
    const { t } = room()
    status.device = { type: 'register' }
    status.userId = newId()
    const first = sentOrder(t['2'].id, 2, newId())
    const second = sentOrder(t['1'].id, 2, newId())
    status.locals = inOrder([...ready(first), ...ready(second)])
    expect(html('list')).toContain('2 listos para llevar · el primero: Mesa 2')
  })

  it('nothing ready, nothing shown; a dish still cooking is not ready', () => {
    const { t } = room()
    status.device = { type: 'register' }
    status.locals = inOrder(sentOrder(t['1'].id).events)
    expect(html('list')).not.toMatch(/listos? para llevar:/)
  })

  it('a ready dish that was delivered leaves the counter', () => {
    const { t } = room()
    status.device = { type: 'register' }
    const o = sentOrder(t['1'].id)
    status.locals = inOrder([...ready(o), local('ItemServed', o.order, { item_ids: [o.item] })])
    expect(html('list')).not.toMatch(/listos? para llevar:/)
  })

  it('takeout with no table: names the order by its number', () => {
    room()
    status.device = { type: 'register' }
    const p = newId()
    const add = local('ItemAdded', p, itemData())
    const id = (add.event.data as { item_id: string }).item_id
    status.locals = inOrder([
      local('OrderOpened', p, { ...opening, channel: 'takeout', table_id: null }),
      add,
      local('ItemsSent', p, {
        tickets: [{ ticket_id: newId(), station_id: STATION, item_ids: [id] }],
      }),
      local('ItemReady', p, { item_ids: [id] }),
    ])
    expect(html('list')).toMatch(/1 listo para llevar: Para llevar #1/)
  })
})

describe('a zone with no tables', () => {
  it('says so and where to draw them, instead of an empty white canvas', () => {
    const { ids } = room(2)
    status.catalog = {
      ...status.catalog,
      tables: status.catalog.tables.filter((m) => m.zoneId === ids[0]),
    }
    // Remember the empty zone as the selected one.
    vi.stubGlobal('localStorage', {
      getItem: (k: string) =>
        k === 'pos-tables-view' ? 'floorPlan' : k === 'pos-tables-zone' ? (ids[1] as string) : null,
      setItem: () => {},
    })
    const h = renderToStaticMarkup(<Tables />)
    expect(h).toContain('Terraza 1 no tiene mesas')
    expect(h).toContain('Plano del salón')
  })

  it('while the device reads its events, a skeleton, not tables that look free', async () => {
    room()
    vi.resetModules()
    vi.doMock('./context', () => ({
      floor: { hubNow: (now: number) => now },
      useFloor: () => ({ catalog: status.catalog, device: null, session: null }),
      useOrders: () => [],
      useLocalView: () => null,
    }))
    const { Tables: Waiting } = await import('./Tables')
    const h = renderToStaticMarkup(<Waiting />)
    expect(h).toContain('aria-busy="true"')
    expect(h).toContain('Cargando el salón')
    expect(h).not.toContain('Libre')
    vi.doUnmock('./context')
  })
})

describe('summaries of a zone-crossing merge', () => {
  it('says which zones the merged tables are in, in the aria text', () => {
    const { ids, t } = room(2)
    const far = { ...table('9', ids[1] as string), id: newId() }
    status.catalog = { ...status.catalog, tables: [...status.catalog.tables, far] }
    const p = newId()
    status.locals = inOrder([
      local('OrderOpened', p, { ...opening, table_id: t['1'].id }),
      local('TablesMerged', p, { table_ids: [far.id] }),
      local('ItemAdded', p, itemData()),
    ])
    const sums = tableSummaries(status.catalog, openOrders(status.locals), status.now)
    expect(sums.get(t['1'].id)?.otherZones).toEqual(['Terraza 1'])
    expect(sums.get(far.id)?.otherZones).toEqual(['Salón'])
    const text = describeTable(
      status.catalog.tables.find((m) => m.id === t['1'].id) as never,
      sums.get(t['1'].id) as never,
    )
    expect(text).toContain('unida con mesas de Terraza 1')
  })
})
