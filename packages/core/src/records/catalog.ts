import { z } from 'zod'
import { BasisPoints, Price } from '../events/common'
import { isValidId } from '../id'
import type { RecordEntity, RecordRow } from './entities'
import { operation } from './operation'
import { EditError, type RecordSet } from './record-set'

// Editing the catalog and the dining room floor plan (tasks 1.1, 1.2 and 1.11b). An edit request
// brings a list of changes that are applied all together or not at all: that way, creating a
// product with its variants never leaves a half-made product. Each touched record bumps its
// version and goes into the history, which the copied-price check comes from (the store does it).
//
// A record that does not exist is created (the device generates the id, ADR-006) and requires all
// its fields; one that exists is updated with the fields it brings. Nothing is deleted: it is
// archived with `active: false`.

const Id = z.string().refine(isValidId, 'Debe ser un ULID')
const Name = z.string().trim().min(1).max(80)
const Position = z.int().min(0).max(10_000)
const Active = z.boolean()

/** The name a photo is saved with: the first 24 hex digits of its SHA-256 and its type. */
export const PHOTO_NAME = /^[a-f0-9]{24}\.(webp|jpg|png)$/

export const PhotoChange = z.strictObject({
  product_id: z.string().refine(isValidId, 'Debe ser un ULID'),
  photo: z.string().regex(PHOTO_NAME).nullable(),
})
/** Position on the floor plan, in centimeters (a dining room up to 100 m). */
const Coordinate = z.int().min(-10_000).max(10_000)
const Size = z.int().min(5).max(10_000)
const Rotation = z.int().min(0).max(359)

export const CATALOG_SCHEMAS = {
  // The store sets the location when creating the zone: the one the edit is for.
  zones: z.strictObject({
    name: Name,
    position: Position,
    level: z.int().min(-5).max(100),
    active: Active,
  }),
  dining_tables: z.strictObject({
    zone_id: Id,
    name: z.string().trim().min(1).max(20),
    shape: z.enum(['round', 'square', 'rectangular', 'bar']),
    x: Coordinate,
    y: Coordinate,
    width: Size,
    height: Size,
    rotation: Rotation,
    capacity: z.int().min(1).max(100),
    active: Active,
  }),
  floor_plan_elements: z.strictObject({
    zone_id: Id,
    type: z.enum(['wall', 'door', 'plant', 'bar', 'text']),
    text: z.string().trim().max(60).nullable(),
    x: Coordinate,
    y: Coordinate,
    width: Size,
    height: Size,
    rotation: Rotation,
    active: Active,
  }),
  taxes: z.strictObject({
    name: Name,
    type: z.enum(['inc', 'iva', 'exempt']),
    rate: BasisPoints,
    active: Active,
  }),
  stations: z.strictObject({ name: Name, position: Position, active: Active }),
  categories: z.strictObject({
    name: Name,
    position: Position,
    station_id: Id.nullable(),
    active: Active,
  }),
  products: z.strictObject({
    category_id: Id,
    name: Name,
    description: z.string().trim().max(300).nullable(),
    price: Price,
    tax_id: Id,
    favorite: z.boolean(),
    active: Active,
  }),
  variants: z.strictObject({
    product_id: Id,
    name: Name,
    price: Price,
    position: Position,
    active: Active,
  }),
  modifier_groups: z.strictObject({
    name: Name,
    minimum: z.int().min(0).max(20),
    maximum: z.int().min(1).max(20),
    active: Active,
  }),
  product_modifier_groups: z.strictObject({
    product_id: Id,
    group_id: Id,
    position: Position,
    active: Active,
  }),
  modifiers: z.strictObject({
    group_id: Id,
    name: Name,
    extra_price: Price,
    position: Position,
    active: Active,
  }),
} as const

export type EditableEntity = keyof typeof CATALOG_SCHEMAS
const NAMES = Object.keys(CATALOG_SCHEMAS) as [EditableEntity, ...EditableEntity[]]

/** How each field is named in the editor's error messages, which stay in Spanish. */
const FIELD_NAMES: Record<string, string> = {
  active: 'activo',
  capacity: 'capacidad',
  category_id: 'categoria_id',
  description: 'descripcion',
  extra_price: 'precio_extra',
  favorite: 'favorito',
  group_id: 'grupo_id',
  height: 'alto',
  level: 'piso',
  maximum: 'maximo',
  minimum: 'minimo',
  name: 'nombre',
  position: 'orden',
  price: 'precio',
  product_id: 'producto_id',
  rate: 'tarifa',
  rotation: 'rotacion',
  shape: 'forma',
  station_id: 'estacion_id',
  tax_id: 'impuesto_id',
  text: 'texto',
  type: 'tipo',
  width: 'ancho',
  zone_id: 'zona_id',
  photo: 'foto',
}
const fieldName = (f: string) => FIELD_NAMES[f] ?? f

/** How each entity is named in those messages. */
const ENTITY_NAMES: Record<EditableEntity, string> = {
  zones: 'zona',
  dining_tables: 'mesa',
  floor_plan_elements: 'elemento_plano',
  taxes: 'impuesto',
  stations: 'estacion',
  categories: 'categoria',
  products: 'producto',
  variants: 'variante',
  modifier_groups: 'grupo_modificador',
  product_modifier_groups: 'producto_grupo_modificador',
  modifiers: 'modificador',
}

/** Which table each reference field points to. */
const REFERENCES: Record<string, RecordEntity> = {
  zone_id: 'zones',
  station_id: 'stations',
  category_id: 'categories',
  tax_id: 'taxes',
  product_id: 'products',
  group_id: 'modifier_groups',
}

/** Only these fields change with the `edit_prices` permission; the rest needs `edit_catalog`. */
const PRICE_FIELDS: Partial<Record<EditableEntity, readonly string[]>> = {
  products: ['price'],
  variants: ['price'],
  modifiers: ['extra_price'],
}

/** The parent record does not change: a variant does not move to another product, nor an option to
 * another group. */
const PARENTS: Partial<Record<EditableEntity, readonly string[]>> = {
  variants: ['product_id'],
  modifiers: ['group_id'],
  product_modifier_groups: ['product_id', 'group_id'],
}

/** What cannot be archived while something active uses it. */
const DEPENDENTS: Partial<
  Record<EditableEntity, { entity: RecordEntity; field: string; what: string }>
> = {
  zones: { entity: 'dining_tables', field: 'zone_id', what: 'mesas' },
  taxes: { entity: 'products', field: 'tax_id', what: 'productos' },
  categories: { entity: 'products', field: 'category_id', what: 'productos' },
  stations: { entity: 'categories', field: 'station_id', what: 'categorías' },
}

export const EditRequest = z.strictObject({
  changes: z
    .array(
      z.strictObject({
        entity: z.enum(NAMES),
        id: Id,
        // Validated against the entity's schema when applying (complete when creating, partial
        // when updating).
        data: z.record(z.string(), z.unknown()),
      }),
    )
    .min(1)
    .max(200),
})
export type EditRequest = z.infer<typeof EditRequest>
export type CatalogChange = EditRequest['changes'][number]

/**
 * Whether all changes are only price changes (to records that already exist, if `exists` says
 * so). A price-only change to a record that does not exist cannot create it anyway: creating one
 * needs all its fields.
 */
export function pricesOnly(
  changes: readonly CatalogChange[],
  exists: (entity: EditableEntity, id: string) => boolean = () => true,
): boolean {
  return changes.every((c) => {
    const fields = PRICE_FIELDS[c.entity]
    return (
      fields !== undefined &&
      exists(c.entity, c.id) &&
      Object.keys(c.data).every((k) => fields.includes(k))
    )
  })
}

const toRow = (data: Record<string, unknown>): RecordRow =>
  Object.fromEntries(
    Object.entries(data).map(([k, v]) => [
      k,
      typeof v === 'boolean' ? (v ? 1 : 0) : (v as RecordRow[string]),
    ]),
  )

/**
 * The rules the database also keeps (CHECK and UNIQUE), worded for the person: the cloud's store
 * does not have the hub's columns, so they are checked here for both.
 */
function brokenRule(
  set: RecordSet,
  entity: EditableEntity,
  id: string,
  row: RecordRow,
): string | null {
  if (entity === 'taxes' && row.type === 'exempt' && row.rate !== 0)
    return 'Un impuesto exento no lleva tarifa'
  if (
    entity === 'modifier_groups' &&
    (Number(row.maximum) < 1 || Number(row.maximum) < Number(row.minimum))
  )
    return 'El máximo debe ser al menos 1 y no menor que el mínimo'
  if (
    entity === 'product_modifier_groups' &&
    set
      .all('product_modifier_groups')
      .some((l) => l.id !== id && l.product_id === row.product_id && l.group_id === row.group_id)
  )
    return 'Ese producto ya tiene ese grupo de opciones'
  return null
}

/**
 * Applies the changes to the set. Returns how many records actually changed (a field equal to the
 * saved one does not count: retrying the same request changes nothing, and a record that appears
 * twice counts once). Throws `EditError` with a
 * message for the person if something is invalid; then nothing is saved.
 */
export function applyCatalogChanges(
  set: RecordSet,
  changes: readonly CatalogChange[],
  ctx: { locationId: string; occupiedTable?: (tableId: string) => boolean },
): { changedCount: number } {
  const occupiedTable = ctx.occupiedTable ?? (() => false)
  const touched: { entity: EditableEntity; id: string; where: string }[] = []
  for (const [i, c] of changes.entries()) {
    const where = `Cambio ${i + 1} (${ENTITY_NAMES[c.entity]})`
    if (Object.keys(c.data).length === 0) throw new EditError(`${where}: no cambia nada`)
    // An id belongs to a single record type: the history must not mix them up.
    const kind = set.kindOf(c.id)
    if (kind !== undefined && kind !== c.entity)
      throw new EditError(`${where}: ese id ya es de otro tipo de registro`)

    const current = set.get(c.entity, c.id)
    const schema = CATALOG_SCHEMAS[c.entity]
    const parsed = (current ? schema.partial() : schema).safeParse(c.data)
    if (!parsed.success) {
      const issue = parsed.error.issues[0]
      throw new EditError(
        `${where}: ${issue?.path.map((p) => fieldName(String(p))).join('.') || 'datos'}: ${issue?.message}`,
      )
    }
    let data = toRow(parsed.data as Record<string, unknown>)
    for (const [field, entity] of Object.entries(REFERENCES)) {
      const value = data[field]
      if (typeof value === 'string' && !set.get(entity, value))
        throw new EditError(`${where}: ${fieldName(field)} no existe`)
    }
    if (current) {
      for (const field of PARENTS[c.entity] ?? [])
        if (field in data && data[field] !== current[field])
          throw new EditError(
            `${where}: no se puede pasar a otro ${fieldName(field).replace('_id', '')}`,
          )
      data = Object.fromEntries(Object.entries(data).filter(([k, v]) => current[k] !== v))
      if (Object.keys(data).length === 0) continue
    }
    if (!current && c.entity === 'zones') {
      if (set.get('locations', ctx.locationId)?.active !== 1)
        throw new EditError('El restaurante no tiene sede')
      data.location_id = ctx.locationId
    }
    const broken = brokenRule(set, c.entity, c.id, { ...(current ?? {}), ...data })
    if (broken) throw new EditError(`${where}: ${broken}`)
    if (current) set.update(c.entity, c.id, data)
    else set.insert(c.entity, c.id, data)
    touched.push({ entity: c.entity, id: c.id, where })
  }

  // With everything applied (a single request can archive products and then their category):
  for (const t of touched) {
    const row = set.get(t.entity, t.id) as RecordRow
    if (row.active === 1) {
      // Active records do not point to archived ones: they would vanish from the menu silently.
      for (const [field, entity] of Object.entries(REFERENCES)) {
        const ref = row[field]
        if (typeof ref === 'string' && set.get(entity, ref)?.active !== 1)
          throw new EditError(`${t.where}: ${fieldName(field).replace('_id', '')} está archivado`)
      }
      continue
    }
    if (t.entity === 'dining_tables' && occupiedTable(t.id))
      throw new EditError(`${t.where}: la mesa ${row.name} tiene un pedido abierto`)
    const dep = DEPENDENTS[t.entity]
    if (dep) {
      const n = set.active(dep.entity).filter((r) => r[dep.field] === t.id).length
      if (n > 0) throw new EditError(`${t.where}: lo usan ${n} ${dep.what}; cámbialos primero`)
    }
    if (t.entity === 'modifier_groups') {
      // Archiving a group removes it from the products that used it.
      for (const link of set.active('product_modifier_groups'))
        if (link.group_id === t.id)
          set.update('product_modifier_groups', String(link.id), { active: 0 })
    }
  }
  // The waiter says "la 12": no two active tables share a name, even in different zones. Compared
  // with the Spanish locale, which knows accents and ñ ("Ñandú" = "ñandú").
  if (touched.some((t) => t.entity === 'dining_tables')) {
    const seen = new Set<string>()
    for (const table of set.active('dining_tables')) {
      const name = String(table.name)
      const key = name.trim().normalize('NFC').toLocaleLowerCase('es')
      if (seen.has(key)) throw new EditError(`Hay dos mesas que se llaman «${name}»`)
      seen.add(key)
    }
  }
  // A record changed and changed back in the same request (archived and reactivated) is no change.
  return {
    changedCount: new Set(touched.filter((t) => set.touched(t.entity, t.id)).map((t) => t.id)).size,
  }
}

export const CATALOG_OPERATIONS = {
  /** Menu and floor plan changes, all or nothing (`POST /api/catalog/changes`). */
  'catalog.changes': operation({
    schema: EditRequest,
    permission: (data) => (pricesOnly(data.changes) ? 'edit_prices' : 'edit_catalog'),
    apply: (set, data, ctx) => ({
      result: applyCatalogChanges(set, data.changes, ctx),
      effects: {},
    }),
  }),
  /**
   * A product's photo (task 1.3c): the name of one already saved (the hub's folder, or R2 in the
   * cloud: the content's fingerprint), or `null` to take it away.
   */
  'catalog.photo': operation({
    schema: PhotoChange,
    permission: () => 'edit_catalog',
    apply: (set, data) => {
      if (!set.get('products', data.product_id)) throw new EditError('Ese producto no existe')
      return {
        result: { changed: set.update('products', data.product_id, { photo: data.photo }) },
        effects: {},
      }
    },
  }),
}
