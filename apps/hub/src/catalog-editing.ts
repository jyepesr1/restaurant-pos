import {
  CATALOG_OPERATIONS,
  type CatalogChange,
  type EditableEntity,
  EditConflict,
  EditError,
  EditRequest,
  pricesOnly as onlyPrices,
} from '@pos/core'
import type { SqliteDatabase } from '@pos/db'
import type { Author } from './access/records'
import { runLocally } from './records/local'

// Editing the catalog and the dining room floor plan from the register (tasks 1.1, 1.2 and 1.11b).
// The rules are `@pos/core`'s (`records/catalog.ts`), the same the cloud runs; here they run on
// this hub's records, all or nothing, each touched record with its version and its history.

export { type CatalogChange, type EditableEntity, EditConflict, EditError, EditRequest }

/** Whether all changes are only price changes to records that already exist in this hub. */
export function pricesOnly(db: SqliteDatabase, restaurantId: string, changes: CatalogChange[]) {
  return onlyPrices(
    changes,
    (entity, id) =>
      db
        .prepare(`SELECT 1 FROM ${entity} WHERE restaurant_id = ? AND id = ?`)
        .get(restaurantId, id) !== undefined,
  )
}

/** Catalog edits create no credentials: whoever asks for one is not a catalog edit. */
const NO_SECRETS = {
  newPin: () => {
    throw new Error('Catalog edits do not create PINs')
  },
  pinVerifier: () => {
    throw new Error('Catalog edits do not create PINs')
  },
  passwordHash: () => {
    throw new Error('Catalog edits do not create passwords')
  },
}

/**
 * Applies the changes in a transaction. Returns the resulting catalog version and how many
 * records actually changed (a field equal to the saved one does not count: retrying the same
 * request does not bump the version or notify devices). Throws `EditError` with a message for the
 * person if something is invalid, and `EditConflict` if a record changed after `baseVersion` (the
 * version the editor loaded); then nothing is applied.
 */
export function applyChanges(
  db: SqliteDatabase,
  restaurantId: string,
  changes: CatalogChange[],
  author: Author,
  now: string,
  /** Whether the table has an open order: then it is not archived (the order would lose it). */
  occupiedTable: (tableId: string) => boolean = () => false,
  baseVersion?: number,
): { version: number; changedCount: number } {
  const { result, version } = runLocally<{ changedCount: number }>(
    { db, restaurantId, secrets: NO_SECRETS, clock: () => now, occupiedTable },
    CATALOG_OPERATIONS['catalog.changes'],
    { changes },
    author,
    baseVersion === undefined ? {} : { baseVersion },
  )
  return { version, changedCount: result.changedCount }
}

/** The whole catalog, archived records included, for the editor. */
export function catalogForEditing(db: SqliteDatabase, restaurantId: string) {
  const allRows = (tableName: string, position: string) =>
    db
      .prepare(`SELECT * FROM ${tableName} WHERE restaurant_id = ? ORDER BY ${position}`)
      .all(restaurantId)
      .map(({ restaurant_id: _r, created_at: _c, user_id: _u, device_id: _d, ...f }) => ({
        ...f,
        active: f.active === 1,
        ...('favorite' in f ? { favorite: f.favorite === 1 } : {}),
      }))
  const version = db
    .prepare("SELECT value FROM counters WHERE restaurant_id = ? AND name = 'catalog'")
    .get(restaurantId)
  return {
    version: Number(version?.value ?? 0),
    zones: allRows('zones', 'level, position, name').map((z) => {
      const { location_id: _s, ...rest } = z as Record<string, unknown>
      return rest
    }),
    tables: allRows('dining_tables', 'zone_id, name'),
    elements: allRows('floor_plan_elements', 'zone_id, version'),
    taxes: allRows('taxes', 'name'),
    stations: allRows('stations', 'position, name'),
    categories: allRows('categories', 'position, name'),
    products: allRows('products', 'name'),
    variants: allRows('variants', 'position, name'),
    groups: allRows('modifier_groups', 'name'),
    links: allRows('product_modifier_groups', 'position'),
    modifiers: allRows('modifiers', 'position, name'),
  }
}
