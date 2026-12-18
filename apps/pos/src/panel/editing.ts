import { ApiError } from '../floor/api'
import type { EditingSource } from '../floor/editing'
import type { CatalogChange, EditableCatalog } from '../floor/engine'
import { type PanelApi, PanelError, type PanelRecord } from './api'

// The panel edits the restaurant's data in the cloud (task 1.11b, ADR-021) with the register's own
// editors: this is their source. What the cloud keeps are the same rows the register PC has, so the
// editing catalog is built here as the hub builds it (`catalogForEditing` in the hub).

const NOT_SHOWN = new Set(['restaurant_id', 'created_at', 'user_id', 'device_id', 'location_id'])

type Row = Record<string, unknown> & { id: string; version: number; active: boolean }

function rowOf(r: PanelRecord): Row {
  const row: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(r.content)) if (!NOT_SHOWN.has(k)) row[k] = v
  return {
    ...row,
    id: r.id,
    version: r.version,
    active: r.content.active === 1 || r.content.active === true,
    ...('favorite' in r.content
      ? { favorite: r.content.favorite === 1 || r.content.favorite === true }
      : {}),
  }
}

const compare = (a: unknown, b: unknown) =>
  typeof a === 'number' && typeof b === 'number'
    ? a - b
    : String(a ?? '').localeCompare(String(b ?? ''), 'es')

/** The rows of an entity, in the order the hub gives them. */
function rows(records: readonly PanelRecord[], entity: string, order: string[]): Row[] {
  return records
    .filter((r) => r.entity === entity)
    .map(rowOf)
    .sort((a, b) => {
      for (const k of order) {
        const d = compare(a[k], b[k])
        if (d !== 0) return d
      }
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
    })
}

/** The editing catalog of the panel's location: the menu of the restaurant and its floor plan. */
export function editableCatalogOf(version: number, records: readonly PanelRecord[]) {
  return {
    version,
    zones: rows(records, 'zones', ['level', 'position', 'name']),
    tables: rows(records, 'dining_tables', ['zone_id', 'name']),
    elements: rows(records, 'floor_plan_elements', ['zone_id', 'version']),
    taxes: rows(records, 'taxes', ['name']),
    stations: rows(records, 'stations', ['position', 'name']),
    categories: rows(records, 'categories', ['position', 'name']),
    products: rows(records, 'products', ['name']),
    variants: rows(records, 'variants', ['position', 'name']),
    groups: rows(records, 'modifier_groups', ['name']),
    links: rows(records, 'product_modifier_groups', ['position']),
    modifiers: rows(records, 'modifiers', ['position', 'name']),
  } as unknown as EditableCatalog
}

/** The restaurant's settings as stored (`restaurants.config`), or empty. */
export function configOf(records: readonly PanelRecord[]): Record<string, unknown> {
  const raw = records.find((r) => r.entity === 'restaurants')?.content.config
  if (typeof raw !== 'string') return {}
  try {
    const parsed: unknown = JSON.parse(raw)
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

/** The cloud's refusals in the words of the register's editors (they look for `conflict`). */
function asEditorError(e: unknown): unknown {
  if (e instanceof PanelError && e.kind === 'conflict') return new ApiError('conflict', e.message)
  return e
}

type Api = Pick<PanelApi, 'records' | 'edit' | 'uploadPhoto'>

/**
 * The editors' source in the panel. Like on the register, a screen's next save carries the version
 * it loaded, once (a save without a fresh load is not checked: it never conflicts with itself).
 */
export function panelSource(
  api: Api,
  { restaurantId, onBrand }: { restaurantId: string; onBrand?: (brand: string) => void },
): EditingSource {
  let base: number | null = null
  const take = () => {
    const b = base
    base = null
    return b ?? undefined
  }
  const edit = async (operation: string, data: object, after?: number) => {
    try {
      return await (after === undefined
        ? api.edit(operation, data)
        : api.edit(operation, data, after))
    } catch (e) {
      throw asEditorError(e)
    }
  }
  return {
    async catalogForEditing() {
      const r = await api.records()
      base = r.version
      return editableCatalogOf(r.version, r.records)
    },
    async editCatalog(changes: CatalogChange[]) {
      const after = take()
      try {
        return (await edit('catalog.changes', { changes }, after)).version
      } catch (e) {
        // A save that failed keeps the version it loaded: the next attempt is still checked.
        if (base === null && after !== undefined) base = after
        throw e
      }
    },
    async uploadPhoto(productId, image) {
      const photo = image === null ? null : (await api.uploadPhoto(image)).photo
      await edit('catalog.photo', { product_id: productId, photo })
      return photo === null ? null : photoPath(restaurantId, photo)
    },
    photoSrc: (name) => photoPath(restaurantId, name),
    async changeBrand(brand) {
      await edit('settings.brand', { brand })
      onBrand?.(brand)
    },
  }
}

/** Where the panel shows a product's photo: the cloud serves it to the restaurant's sessions. */
export const photoPath = (restaurantId: string, name: string) =>
  `/v1/photos/${encodeURIComponent(restaurantId)}/${encodeURIComponent(name)}`
