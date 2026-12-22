import { LOCATION_CONFIG_KEYS, lenientConfig, type RestaurantConfig } from '@pos/core'
import { ApiError } from '../floor/api'
import type { EditingSource, SettingsSource } from '../floor/editing'
import type {
  AccountLink,
  CardTerminalProvider,
  CatalogChange,
  EditableCatalog,
  KitchenConfig,
  KitchenPrinter,
  RegisterConfig,
  Staff,
} from '../floor/engine'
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

const isLocationKey = (key: string) => (LOCATION_CONFIG_KEYS as readonly string[]).includes(key)

const parsed = (raw: unknown): Record<string, unknown> => {
  if (typeof raw !== 'string') return {}
  try {
    const value: unknown = JSON.parse(raw)
    return value && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {}
  } catch {
    return {}
  }
}

/**
 * The whole configuration of the panel's location, as the register PC has it: the restaurant's
 * keys and the location's (its printers' choices), with the register's defaults. A key this
 * version does not know, or a value no longer valid, takes its default (`lenientConfig`).
 */
export function locationConfigOf(
  records: readonly PanelRecord[],
  locationId: string,
): RestaurantConfig {
  const restaurant = parsed(records.find((r) => r.entity === 'restaurants')?.content.config)
  const location = parsed(
    records.find((r) => r.entity === 'locations' && r.id === locationId)?.content.config,
  )
  const merged: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(restaurant)) if (!isLocationKey(k)) merged[k] = v
  for (const [k, v] of Object.entries(location)) if (isLocationKey(k)) merged[k] = v
  return lenientConfig(merged).config
}

const on = (value: unknown) => value === 1 || value === true
const text = (value: unknown) => (value === null || value === undefined ? '' : String(value))
const listOf = (value: unknown): string[] => {
  if (Array.isArray(value)) return value.map(String)
  if (typeof value !== 'string') return []
  try {
    const list: unknown = JSON.parse(value)
    return Array.isArray(list) ? list.map(String) : []
  } catch {
    return []
  }
}
/** A TCP port, or null for anything else (empty, text, out of range). */
const portOf = (value: unknown): number | null => {
  if (value === null || value === undefined || value === '') return null
  const n = Number(value)
  return Number.isInteger(n) && n > 0 && n <= 65_535 ? n : null
}
const byActiveThenName = (a: { active: boolean; name: string; id: string }, b: typeof a) =>
  Number(b.active) - Number(a.active) ||
  a.name.localeCompare(b.name, 'es') ||
  (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
const entityOf = (records: readonly PanelRecord[], entity: string) =>
  records.filter((r) => r.entity === entity)

/**
 * «Cocina e impresoras» from the cloud's records, with the hub's shape (`POST /api/kitchen/config`).
 * What only the register PC knows is empty: the printers' states and the kitchen screens.
 */
export function kitchenConfigOf(
  records: readonly PanelRecord[],
  locationId: string,
): KitchenConfig {
  const config = locationConfigOf(records, locationId)
  const stations = entityOf(records, 'stations')
    .filter((r) => on(r.content.active))
    .sort(
      (a, b) =>
        Number(a.content.position ?? 0) - Number(b.content.position ?? 0) ||
        text(a.content.name).localeCompare(text(b.content.name), 'es'),
    )
    .map((r) => ({ id: r.id, name: text(r.content.name) }))
  const printers = entityOf(records, 'printers')
    .map((r): KitchenPrinter & { id: string } => ({
      id: r.id,
      name: text(r.content.name),
      connection: r.content.connection === 'usb' ? 'usb' : 'network',
      address: text(r.content.address),
      port: portOf(r.content.port),
      width: Number(r.content.width) === 58 ? 58 : 80,
      code_page:
        r.content.code_page === 'wpc1252' || r.content.code_page === 'no_accents'
          ? r.content.code_page
          : 'pc850',
      fallback_id: r.content.fallback_id ? String(r.content.fallback_id) : null,
      station_ids: listOf(r.content.station_ids),
      active: on(r.content.active),
    }))
    .sort(byActiveThenName)
  return {
    stations,
    printers,
    statuses: [],
    screens: [],
    timers: { yellow: config.kitchen_yellow_min, red: config.kitchen_red_min },
    courses_enabled: config.courses_enabled,
    quick_notes: config.quick_notes,
    table_lock_by_waiter: config.table_lock_by_waiter,
    printer_beep_ids: config.printer_beep_ids,
    pre_bill_printer_id: config.pre_bill_printer_id,
    pre_bill_header: config.pre_bill_header,
    print_logo: config.print_logo,
    cash_drawer_printer_id: config.cash_drawer_printer_id,
  }
}

const PROVIDERS: readonly CardTerminalProvider[] = ['bold', 'redeban', 'credibanco', 'other']

/** The location's card terminals, archived ones last (as the hub lists them). */
export function cardTerminalsOf(records: readonly PanelRecord[]): RegisterConfig['cardTerminals'] {
  return entityOf(records, 'card_terminals')
    .map((r) => ({
      id: r.id,
      name: text(r.content.name),
      provider: PROVIDERS.find((p) => p === r.content.provider) ?? 'other',
      active: on(r.content.active),
    }))
    .sort(byActiveThenName)
}

/** «Caja y pagos» from the cloud's records (`POST /api/register/config`). */
export function registerConfigOf(
  records: readonly PanelRecord[],
  locationId: string,
): RegisterConfig {
  const config = locationConfigOf(records, locationId)
  return {
    payment_methods: config.payment_methods,
    custom_methods: config.custom_methods,
    suggested_tip: config.suggested_tip,
    register_variance_threshold: config.register_variance_threshold,
    checkout_order: config.checkout_order,
    cardTerminals: cardTerminalsOf(records),
  }
}

const ACCOUNT_LINKS: readonly AccountLink[] = ['local', 'pending', 'linked', 'needs_confirmation']

/**
 * «Personal y roles» from the cloud's records (`POST /api/staff/read`): the roles that are not
 * hidden and the people who are not a kitchen screen's technical user. Without devices (they are
 * the register PC's) and without blocks (each register PC blocks, ADR-020); the panel never sees
 * a PIN or a password verifier.
 */
export function staffOf(records: readonly PanelRecord[]): Staff {
  // A hidden role is the kitchen screens' technical one: its people are not staff either.
  const hidden = new Set(
    entityOf(records, 'roles')
      .filter((r) => on(r.content.hidden))
      .map((r) => r.id),
  )
  const users = entityOf(records, 'users').filter(
    (r) => !on(r.content.screen) && !hidden.has(text(r.content.role_id)),
  )
  const credentials = new Map(entityOf(records, 'user_credentials').map((r) => [r.id, r.content]))
  const grants = entityOf(records, 'role_permissions').filter((r) => on(r.content.active))
  const roles = entityOf(records, 'roles')
    .filter((r) => !on(r.content.hidden))
    .sort(
      (a, b) =>
        Number(on(b.content.system)) - Number(on(a.content.system)) ||
        text(a.content.created_at).localeCompare(text(b.content.created_at)) ||
        (a.id < b.id ? -1 : 1),
    )
    .map((r) => ({
      id: r.id,
      name: text(r.content.name),
      system: on(r.content.system),
      active: on(r.content.active),
      permissions: grants
        .filter((g) => g.content.role_id === r.id)
        .map((g) => text(g.content.permission))
        .sort(),
      people: users.filter((u) => u.content.role_id === r.id && on(u.content.active)).length,
    }))
  const people = users
    .map((u) => {
      const c = credentials.get(u.id) ?? {}
      const email = c.email ? String(c.email) : null
      const link = ACCOUNT_LINKS.find((l) => l === c.account_link)
      return {
        id: u.id,
        name: text(u.content.name),
        roleId: text(u.content.role_id),
        active: on(u.content.active),
        user: c.username ? String(c.username) : null,
        email,
        account: link ?? (email ? 'linked' : 'local'),
        mustChangePassword: false,
        onlyThisPc: false,
        blocked: null,
      }
    })
    .sort(byActiveThenName)
  return { roles, people, devices: [] }
}

/** The cloud's refusals in the words of the register's editors (they look for `conflict`). */
function asEditorError(e: unknown): unknown {
  if (e instanceof PanelError && e.kind === 'conflict') return new ApiError('conflict', e.message)
  return e
}

type Api = Pick<PanelApi, 'records' | 'edit' | 'uploadPhoto'>

/**
 * The editors' sources in the panel: the menu's and the settings'. Each save carries the version
 * the screen is at: the one it loaded, and after each save the one that save gave (so a second
 * save without reloading is checked too, and never conflicts with the screen's own save). A save
 * that fails keeps it for the next attempt. Reads at the same time (a screen that asks for two
 * configurations) share one: both come from the same version.
 */
export function panelSources(
  api: Api,
  { restaurantId, onBrand }: { restaurantId: string; onBrand?: (brand: string) => void },
): { source: EditingSource; settings: SettingsSource } {
  let base: number | null = null
  const conflictListeners = new Set<() => void>()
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
  /** Tells the screens to read again; one that fails does not stop the others nor the error. */
  const conflicted = () => {
    for (const listener of conflictListeners)
      try {
        listener()
      } catch {
        // The editor still gets its «Otra persona guardó antes…».
      }
  }
  /**
   * A save of an editor: with the version it is at, given back if it fails. Saves go one after
   * the other: a second one started before the first answered takes the version the first gave,
   * instead of going without any.
   */
  let saving: Promise<unknown> = Promise.resolve()
  const checked = (operation: string, data: object) => {
    const run = saving.then(() => checkedNow(operation, data))
    saving = run.catch(() => undefined)
    return run
  }
  const checkedNow = async (operation: string, data: object) => {
    const after = take()
    try {
      const saved = await edit(operation, data, after)
      // Only a checked save: without a loaded version there is nothing the screen is known to be at.
      if (after !== undefined && base === null && Number.isSafeInteger(saved.version))
        base = saved.version
      return saved
    } catch (e) {
      if (base === null && after !== undefined) base = after
      if (e instanceof ApiError && e.code === 'conflict') conflicted()
      throw e
    }
  }
  /** A read that arms the version for the screen's next save; reads at the same time share it. */
  let reading: ReturnType<Api['records']> | null = null
  const load = () => {
    reading ??= api
      .records()
      .then((r) => {
        base = r.version
        return r
      })
      .finally(() => {
        reading = null
      })
    return reading
  }
  const source: EditingSource = {
    async catalogForEditing() {
      const r = await load()
      return editableCatalogOf(r.version, r.records)
    },
    async editCatalog(changes: CatalogChange[]) {
      return (await checked('catalog.changes', { changes })).version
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
  const save = async (operation: string, data: object) => {
    await checked(operation, data)
  }
  /** What a save returned, when the screen shows it without reading again. */
  const resultOf = async (operation: string, data: object) =>
    ((await checked(operation, data)).result ?? {}) as Record<string, unknown>
  const settings: SettingsSource = {
    local: false,
    async kitchenConfig() {
      const r = await load()
      return kitchenConfigOf(r.records, r.location_id)
    },
    async registerConfig() {
      const r = await load()
      return registerConfigOf(r.records, r.location_id)
    },
    async savePrinter(printer) {
      return String((await resultOf('settings.printer', printer)).id ?? '')
    },
    printerBeep: (printerId, enabled) =>
      save('settings.printer_beep', { printer_id: printerId, enabled }),
    quickNotes: (notes) => save('settings.quick_notes', { notes }),
    tableLock: (enabled) => save('settings.table_lock', { enabled }),
    coursesEnabled: (enabled) => save('settings.courses', { enabled }),
    kitchenTimers: (yellow, red) => save('settings.timers', { yellow, red }),
    savePaymentMethods: (methods) => save('settings.payment_methods', { methods }),
    saveCheckoutOrder: (order) => save('settings.checkout_order', { order }),
    async saveCardTerminal(cardTerminal) {
      const saved = await checked('settings.card_terminal', cardTerminal)
      // The list as the save left it (the cloud answers with the records it changed and the
      // rest stays): the version stays the save's, since the screen did not read everything again.
      const r = await api.records()
      if (r.version !== saved.version) conflicted()
      return cardTerminalsOf(r.records)
    },
    async saveCustomMethod(method) {
      const r = await resultOf('settings.custom_method', method)
      return Array.isArray(r.custom_methods)
        ? (r.custom_methods as RegisterConfig['custom_methods'])
        : []
    },
    varianceThreshold: (pesos) => save('settings.threshold', { pesos }),
    suggestedTip: (points) => save('settings.tip', { points }),
    preBillPrinter: (printerId) => save('settings.pre_bill_printer', { printer_id: printerId }),
    preBillHeader: (header, logo) => save('settings.pre_bill_header', { header, logo }),
    cashDrawerPrinter: (printerId) =>
      save('settings.cash_drawer_printer', { printer_id: printerId }),
    async staff() {
      return staffOf((await load()).records)
    },
    async saveRole(role) {
      return String((await resultOf('staff.role', role)).id ?? '')
    },
    async saveStaffMember(person) {
      const r = await resultOf('staff.person', person)
      return {
        id: String(r.userId ?? ''),
        pin: typeof r.pin === 'string' ? r.pin : null,
        ...(r.repeated === true ? { repeated: true } : {}),
      }
    },
    onConflict(listener) {
      conflictListeners.add(listener)
      return () => conflictListeners.delete(listener)
    },
  }
  return { source, settings }
}

/** The menu's source alone (see `panelSources`). */
export const panelSource = (
  api: Api,
  options: { restaurantId: string; onBrand?: (brand: string) => void },
): EditingSource => panelSources(api, options).source

/** Where the panel shows a product's photo: the cloud serves it to the restaurant's sessions. */
export const photoPath = (restaurantId: string, name: string) =>
  `/v1/photos/${encodeURIComponent(restaurantId)}/${encodeURIComponent(name)}`
