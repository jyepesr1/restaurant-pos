import { describe, expect, it } from 'vitest'
import { newId } from '../id'
import { applyCatalogChanges, CATALOG_OPERATIONS, type CatalogChange, pricesOnly } from './catalog'
import type { RecordRow } from './entities'
import type { EditContext } from './operation'
import { EditConflict, EditError, RecordSet } from './record-set'

// The menu and floor plan rules on records in memory (task 1.11b): the same the cloud and a hub
// without the cloud run. The hub's API tests cover them through HTTP as well.

const LOCATION = newId()

// The same ids in every world: each test can start again from a fresh one.
const IDS = {
  location: LOCATION,
  zone: newId(),
  table: newId(),
  table2: newId(),
  tax: newId(),
  station: newId(),
  category: newId(),
  product: newId(),
  variant: newId(),
  group: newId(),
  link: newId(),
  modifier: newId(),
}

function world() {
  const ids = IDS
  const row = (id: string, fields: RecordRow): RecordRow => ({
    id,
    active: 1,
    version: 1,
    ...fields,
  })
  const set = new RecordSet([
    { entity: 'locations', row: row(ids.location, { name: 'Envigado' }) },
    {
      entity: 'zones',
      row: row(ids.zone, { name: 'Salón', position: 0, level: 1, location_id: LOCATION }),
    },
    {
      entity: 'dining_tables',
      row: row(ids.table, {
        zone_id: ids.zone,
        name: '12',
        shape: 'round',
        x: 0,
        y: 0,
        width: 80,
        height: 80,
        rotation: 0,
        capacity: 4,
      }),
    },
    {
      entity: 'dining_tables',
      row: row(ids.table2, {
        zone_id: ids.zone,
        name: '13',
        shape: 'round',
        x: 100,
        y: 0,
        width: 80,
        height: 80,
        rotation: 0,
        capacity: 4,
      }),
    },
    { entity: 'taxes', row: row(ids.tax, { name: 'INC', type: 'inc', rate: 800 }) },
    { entity: 'stations', row: row(ids.station, { name: 'Bar', position: 0 }) },
    {
      entity: 'categories',
      row: row(ids.category, { name: 'Spritz', position: 0, station_id: ids.station }),
    },
    {
      entity: 'products',
      row: row(ids.product, {
        category_id: ids.category,
        name: 'Aperol Spritz',
        description: null,
        price: 30_000,
        tax_id: ids.tax,
        favorite: 0,
        photo: null,
      }),
    },
    {
      entity: 'variants',
      row: row(ids.variant, { product_id: ids.product, name: 'Jarra', price: 90_000, position: 0 }),
    },
    { entity: 'modifier_groups', row: row(ids.group, { name: 'Hielo', minimum: 0, maximum: 1 }) },
    {
      entity: 'product_modifier_groups',
      row: row(ids.link, { product_id: ids.product, group_id: ids.group, position: 0 }),
    },
    {
      entity: 'modifiers',
      row: row(ids.modifier, {
        group_id: ids.group,
        name: 'Sin hielo',
        extra_price: 0,
        position: 0,
      }),
    },
    { entity: 'users', row: row(newId(), { name: 'Ana', role_id: newId(), screen: 0 }) },
  ])
  return { set, ids }
}

const apply = (
  set: RecordSet,
  changes: CatalogChange[],
  ctx: { locationId?: string; occupiedTable?: (id: string) => boolean } = {},
) => applyCatalogChanges(set, changes, { locationId: LOCATION, ...ctx })

// A refused edit leaves the set half changed: the store saves nothing (the hub rolls back its
// transaction, the cloud never saves), so each case asks once.
const refused = (set: RecordSet, changes: CatalogChange[], message: RegExp | string, ctx = {}) => {
  let error: unknown
  try {
    apply(set, changes, ctx)
  } catch (e) {
    error = e
  }
  expect(error).toBeInstanceOf(EditError)
  expect((error as Error).message).toMatch(message)
}

const newProduct = (ids: ReturnType<typeof world>['ids'], fields = {}) => ({
  category_id: ids.category,
  name: 'Hugo Spritz',
  description: null,
  price: 28_000,
  tax_id: ids.tax,
  favorite: true,
  active: true,
  ...fields,
})

describe('creating and updating', () => {
  it('creates a record with all its fields, as 0/1 for booleans', () => {
    const { set, ids } = world()
    const id = newId()
    expect(apply(set, [{ entity: 'products', id, data: newProduct(ids) }])).toEqual({
      changedCount: 1,
    })
    expect(set.get('products', id)).toMatchObject({ favorite: 1, active: 1, price: 28_000 })
    expect(set.writes()).toEqual([
      expect.objectContaining({ entity: 'products', id, created: true }),
    ])
  })

  it('a new zone gets the location of the edit', () => {
    const { set } = world()
    const id = newId()
    apply(set, [
      { entity: 'zones', id, data: { name: 'Terraza', position: 1, level: 1, active: true } },
    ])
    expect(set.get('zones', id)?.location_id).toBe(LOCATION)
  })

  it('without an active location no zone is created', () => {
    const { set } = world()
    const zone = { name: 'Terraza', position: 1, level: 1, active: true }
    refused(set, [{ entity: 'zones', id: newId(), data: zone }], 'El restaurante no tiene sede', {
      locationId: newId(),
    })
  })

  it('updates only what changes; the same value again is no change', () => {
    const { set, ids } = world()
    expect(
      apply(set, [
        { entity: 'products', id: ids.product, data: { price: 30_000, name: 'Aperol Spritz' } },
      ]),
    ).toEqual({ changedCount: 0 })
    expect(set.writes()).toEqual([])
    apply(set, [{ entity: 'products', id: ids.product, data: { price: 32_000, favorite: false } }])
    expect(set.writes()).toEqual([
      { entity: 'products', id: ids.product, created: false, fields: { price: 32_000 } },
    ])
  })

  it('a record that appears twice counts once, and archived then reactivated is no change', () => {
    const { set, ids } = world()
    expect(
      apply(set, [
        { entity: 'products', id: ids.product, data: { active: false } },
        { entity: 'products', id: ids.product, data: { active: true } },
      ]),
    ).toEqual({ changedCount: 0 })
    expect(set.writes()).toEqual([])
    const { set: other, ids: o } = world()
    expect(
      apply(other, [
        { entity: 'products', id: o.product, data: { price: 1 } },
        { entity: 'products', id: o.product, data: { price: 2 } },
      ]),
    ).toEqual({ changedCount: 1 })
  })
})

describe('what is refused', () => {
  it('a change without data', () => {
    const { set, ids } = world()
    refused(
      set,
      [{ entity: 'products', id: ids.product, data: {} }],
      'Cambio 1 (producto): no cambia nada',
    )
  })

  it('an id of another record type (any of the restaurant, not only the menu)', () => {
    const { set, ids } = world()
    const table = { ...newProduct(ids) }
    refused(
      set,
      [{ entity: 'products', id: ids.table, data: table }],
      'ese id ya es de otro tipo de registro',
    )
  })

  it('invalid fields, named in Spanish', () => {
    const { set, ids } = world()
    refused(
      set,
      [{ entity: 'products', id: ids.product, data: { price: -1 } }],
      /Cambio 1 \(producto\): precio:/,
    )
    refused(
      set,
      [{ entity: 'products', id: newId(), data: { price: 1 } }],
      /producto\): categoria_id:/,
    )
    refused(set, [{ entity: 'taxes', id: ids.tax, data: { color: 'rojo' } }], /impuesto\): datos:/)
    refused(
      set,
      [{ entity: 'stations', id: ids.station, data: { sabor: 1 } }],
      /estacion\): datos:/,
    )
  })

  it('a reference that does not exist', () => {
    const { set, ids } = world()
    refused(
      set,
      [{ entity: 'products', id: ids.product, data: { tax_id: newId() } }],
      'impuesto_id no existe',
    )
  })

  it('moving a variant, an option or a link to another parent', () => {
    const { set, ids } = world()
    const other = newId()
    apply(set, [{ entity: 'products', id: other, data: newProduct(ids) }])
    refused(
      set,
      [{ entity: 'variants', id: ids.variant, data: { product_id: other } }],
      'no se puede pasar a otro producto',
    )
    // The same parent is fine.
    expect(
      apply(set, [{ entity: 'variants', id: ids.variant, data: { product_id: ids.product } }]),
    ).toEqual({
      changedCount: 0,
    })
  })

  it('an exempt tax with a rate, and a group whose maximum is below its minimum', () => {
    const { set, ids } = world()
    refused(
      set,
      [{ entity: 'taxes', id: ids.tax, data: { type: 'exempt' } }],
      'Un impuesto exento no lleva tarifa',
    )
    expect(
      apply(set, [{ entity: 'taxes', id: ids.tax, data: { type: 'exempt', rate: 0 } }]),
    ).toEqual({
      changedCount: 1,
    })
    refused(
      set,
      [{ entity: 'modifier_groups', id: ids.group, data: { minimum: 3 } }],
      'El máximo debe ser al menos 1 y no menor que el mínimo',
    )
  })

  it('the same group twice in a product, even through an archived link', () => {
    const { set, ids } = world()
    const link = { product_id: ids.product, group_id: ids.group, position: 1, active: true }
    refused(
      set,
      [{ entity: 'product_modifier_groups', id: newId(), data: link }],
      'Ese producto ya tiene ese grupo de opciones',
    )
    apply(set, [{ entity: 'product_modifier_groups', id: ids.link, data: { active: false } }])
    refused(
      set,
      [{ entity: 'product_modifier_groups', id: newId(), data: link }],
      'Ese producto ya tiene ese grupo de opciones',
    )
  })

  it('an active record pointing to an archived one', () => {
    const { set, ids } = world()
    const old = newId()
    set.load('taxes', {
      id: old,
      active: 0,
      version: 1,
      name: 'IVA viejo',
      type: 'iva',
      rate: 1600,
    })
    refused(
      set,
      [
        { entity: 'categories', id: ids.category, data: { name: 'Spritz y más' } },
        { entity: 'products', id: ids.product, data: { tax_id: old } },
      ],
      'Cambio 2 (producto): impuesto está archivado',
    )
  })

  it('archiving what something active uses; archiving both together is fine', () => {
    const { set, ids } = world()
    refused(
      set,
      [{ entity: 'categories', id: ids.category, data: { active: false } }],
      'lo usan 1 productos; cámbialos primero',
    )
    refused(
      world().set,
      [{ entity: 'zones', id: ids.zone, data: { active: false } }],
      'lo usan 2 mesas',
    )
    expect(
      apply(world().set, [
        { entity: 'products', id: ids.product, data: { active: false } },
        { entity: 'categories', id: ids.category, data: { active: false } },
      ]),
    ).toEqual({ changedCount: 2 })
  })

  it('archiving a table with an open order', () => {
    const { set, ids } = world()
    const archive: CatalogChange[] = [
      { entity: 'dining_tables', id: ids.table, data: { active: false } },
    ]
    refused(set, archive, 'la mesa 12 tiene un pedido abierto', {
      occupiedTable: (id: string) => id === ids.table,
    })
    expect(apply(world().set, archive)).toEqual({ changedCount: 1 })
  })

  it('two active tables with the same name, ignoring case and accents form', () => {
    const { set, ids } = world()
    refused(
      set,
      [{ entity: 'dining_tables', id: ids.table2, data: { name: ' 12 ' } }],
      'Hay dos mesas que se llaman «12»',
    )
    const { set: other, ids: o } = world()
    apply(other, [{ entity: 'dining_tables', id: o.table, data: { name: 'Ñandú' } }])
    refused(
      other,
      [{ entity: 'dining_tables', id: o.table2, data: { name: 'n\u0303andú' } }],
      /Hay dos mesas/,
    )
    // An archived one does not count.
    const { set: third, ids: t } = world()
    expect(
      apply(third, [
        { entity: 'dining_tables', id: t.table, data: { active: false } },
        { entity: 'dining_tables', id: t.table2, data: { name: '12' } },
      ]),
    ).toEqual({ changedCount: 2 })
  })
})

describe('archiving a group', () => {
  it('removes it from the products that used it', () => {
    const { set, ids } = world()
    apply(set, [{ entity: 'modifier_groups', id: ids.group, data: { active: false } }])
    expect(set.get('product_modifier_groups', ids.link)?.active).toBe(0)
    expect(set.writes().map((w) => w.entity)).toEqual([
      'modifier_groups',
      'product_modifier_groups',
    ])
  })
})

describe('the operation', () => {
  const op = CATALOG_OPERATIONS['catalog.changes']

  it('needs edit_prices for price changes only, edit_catalog for the rest', () => {
    const { ids } = world()
    expect(
      op.permission({ changes: [{ entity: 'products', id: ids.product, data: { price: 1 } }] }),
    ).toBe('edit_prices')
    expect(
      op.permission({
        changes: [{ entity: 'modifiers', id: ids.modifier, data: { extra_price: 1 } }],
      }),
    ).toBe('edit_prices')
    expect(
      op.permission({ changes: [{ entity: 'products', id: ids.product, data: { name: 'X' } }] }),
    ).toBe('edit_catalog')
    expect(
      op.permission({ changes: [{ entity: 'zones', id: ids.zone, data: { name: 'X' } }] }),
    ).toBe('edit_catalog')
  })

  it('pricesOnly can also require that the records exist', () => {
    const { ids } = world()
    const changes: CatalogChange[] = [{ entity: 'variants', id: ids.variant, data: { price: 1 } }]
    expect(pricesOnly(changes)).toBe(true)
    expect(pricesOnly(changes, () => false)).toBe(false)
  })

  it('validates the request and applies it to the set', () => {
    const { set, ids } = world()
    expect(op.schema.safeParse({ changes: [] }).success).toBe(false)
    expect(
      op.schema.safeParse({ changes: [{ entity: 'users', id: ids.product, data: {} }] }).success,
    ).toBe(false)
    const data = op.schema.parse({
      changes: [{ entity: 'products', id: ids.product, data: { price: 31_000 } }],
    })
    const ctx = { locationId: LOCATION } as EditContext
    expect(op.apply(set, data, ctx)).toEqual({ result: { changedCount: 1 }, effects: {} })
  })
})

describe('RecordSet', () => {
  it('knows each id, its entity and the active ones', () => {
    const { set, ids } = world()
    expect(set.kindOf(ids.product)).toBe('products')
    expect(set.kindOf(newId())).toBeUndefined()
    expect(set.all('printers')).toEqual([])
    expect(set.all('dining_tables')).toHaveLength(2)
    set.update('dining_tables', ids.table, { active: 0 })
    expect(set.active('dining_tables').map((t) => t.id)).toEqual([ids.table2])
  })

  it('refuses an id that exists and a record that does not', () => {
    const { set, ids } = world()
    expect(() => set.insert('products', ids.table, {})).toThrow(/already exists/)
    expect(() => set.update('products', newId(), { price: 1 })).toThrow(/does not exist/)
  })

  it('a field that ends as it was is no write; a created record writes all its fields', () => {
    const { set, ids } = world()
    expect(set.update('products', ids.product, { price: 30_000 })).toBe(false)
    expect(set.update('products', ids.product, { price: 1, name: 'B' })).toBe(true)
    expect(set.touched('products', ids.product)).toBe(true)
    set.update('products', ids.product, { price: 30_000 })
    expect(set.writes()).toEqual([
      { entity: 'products', id: ids.product, created: false, fields: { name: 'B' } },
    ])
    set.update('products', ids.product, { name: 'Aperol Spritz' })
    expect(set.touched('products', ids.product)).toBe(false)
    expect(set.touched('taxes', ids.tax)).toBe(false)
    expect(set.writes()).toEqual([])

    const id = newId()
    set.insert('stations', id, { name: 'Cocina', position: 1 })
    set.update('stations', id, { position: 2 })
    expect(set.touched('stations', id)).toBe(true)
    expect(set.writes()).toEqual([
      {
        entity: 'stations',
        id,
        created: true,
        fields: { id, active: 1, name: 'Cocina', position: 2 },
      },
    ])
  })

  it('a conflict says what the person sees', () => {
    expect(new EditConflict().message).toBe(
      'Otra persona guardó antes. Revisa lo que cambió y toca Guardar de nuevo.',
    )
    expect(new EditConflict('Otra cosa').message).toBe('Otra cosa')
  })
})

describe('a product photo (catalog.photo)', () => {
  const op = CATALOG_OPERATIONS['catalog.photo']
  const ctx = { locationId: LOCATION } as EditContext
  const name = `${'a'.repeat(24)}.webp`

  it('sets the photo by its name, takes it away, and refuses a product that does not exist', () => {
    const { set, ids } = world()
    expect(op.permission({ product_id: ids.product, photo: name })).toBe('edit_catalog')
    expect(op.apply(set, { product_id: ids.product, photo: name }, ctx).result).toEqual({
      changed: true,
    })
    expect(set.get('products', ids.product)?.photo).toBe(name)
    expect(op.apply(set, { product_id: ids.product, photo: name }, ctx).result).toEqual({
      changed: false,
    })
    op.apply(set, { product_id: ids.product, photo: null }, ctx)
    expect(set.get('products', ids.product)?.photo).toBeNull()
    expect(() => op.apply(set, { product_id: newId(), photo: null }, ctx)).toThrow(EditError)
  })

  it('accepts only a name the store could have given', () => {
    const { ids } = world()
    expect(op.schema.safeParse({ product_id: ids.product, photo: '../x.webp' }).success).toBe(false)
    expect(op.schema.safeParse({ product_id: ids.product, photo: name }).success).toBe(true)
  })
})
