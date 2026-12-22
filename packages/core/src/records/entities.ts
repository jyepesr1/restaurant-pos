// The restaurant's data the cloud owns (task 1.11b, ADR-021): the menu, the floor plan, the
// configuration, the stations, the printers, the card terminals, the staff and the roles. Each
// record is a row of the hub's table of the same name, with the hub's values (SQLite: 0/1 for
// booleans, JSON as text), so the cloud stores what the hub has and the hub applies what the
// cloud gives without translating.

/**
 * Every entity the hubs hold too, each one after those it references (the order a hub inserts
 * them). What only the cloud has goes in `INVENTORY_ENTITIES`, never here: this list is what the
 * hubs download, and what a hub reads from its own tables.
 */
export const RECORD_ENTITIES = [
  'restaurants',
  'locations',
  'zones',
  'dining_tables',
  'floor_plan_elements',
  'roles',
  'role_permissions',
  'users',
  'user_credentials',
  'taxes',
  'stations',
  'categories',
  'products',
  'variants',
  'modifier_groups',
  'product_modifier_groups',
  'modifiers',
  'product_stations',
  'printers',
  'card_terminals',
] as const
export type HubRecordEntity = (typeof RECORD_ENTITIES)[number]

export const isRecordEntity = (value: unknown): value is HubRecordEntity =>
  typeof value === 'string' && (RECORD_ENTITIES as readonly string[]).includes(value)

/**
 * The inventory's records (tasks 2.1 and 2.2, ADR-022): only the cloud has them. No hub downloads
 * them or knows they exist, and selling does not need them.
 */
export const INVENTORY_ENTITIES = [
  'inventory_settings',
  'ingredients',
  'warehouses',
  'station_warehouses',
  'recipes',
] as const
export type InventoryEntity = (typeof INVENTORY_ENTITIES)[number]

export const isInventoryEntity = (value: unknown): value is InventoryEntity =>
  typeof value === 'string' && (INVENTORY_ENTITIES as readonly string[]).includes(value)

export type RecordEntity = HubRecordEntity | InventoryEntity

/**
 * What belongs to each location (owner's decision of 18-dic-2026: «el plano, las impresoras y los
 * datáfonos son de cada sede»). Everything else is the restaurant's, the same in all its locations:
 * one menu per restaurant, and each location marks its own sold out (an event, not an edit).
 */
export const LOCATION_ENTITIES: ReadonlySet<RecordEntity> = new Set<RecordEntity>([
  'locations',
  'zones',
  'dining_tables',
  'floor_plan_elements',
  'printers',
  'card_terminals',
  // The ingredients and the recipes are the restaurant's; where they are kept, each location's.
  'warehouses',
  'station_warehouses',
])

/**
 * The menu: each change to these goes into the history (`catalog_changes` in the hub,
 * `record_changes` in the cloud), which the review of the copied price reads (docs/DINERO.md).
 */
export const CATALOG_ENTITIES: ReadonlySet<RecordEntity> = new Set<RecordEntity>([
  'taxes',
  'stations',
  'categories',
  'products',
  'variants',
  'modifier_groups',
  'product_modifier_groups',
  'modifiers',
  'product_stations',
])

/** The columns every record has, which the store (hub or cloud) fills, not the editing rules. */
export const COMMON_FIELDS = [
  'id',
  'restaurant_id',
  'created_at',
  'updated_at',
  'version',
  'user_id',
  'device_id',
] as const

/**
 * Fields of a hub row that are the hub's alone and never come from the cloud: blocking someone is
 * done by the register PC of the location (task 1.11d, ADR-020).
 */
export const LOCAL_FIELDS: Partial<Record<RecordEntity, readonly string[]>> = {
  users: ['blocked_at', 'blocked_by', 'blocked_reason'],
  // `current` follows `users.active` (a trigger); the rest is how this PC stands with the person's
  // Faro account (ADR-019): the cloud's accounts own an email person's password, not this record.
  user_credentials: [
    'current',
    'must_change_password',
    'local_override',
    'local_override_kind',
    'cloud_password_at',
  ],
}

/**
 * The credentials record (`user_credentials`) has no common columns: its id is the person's
 * (`user_id`), and the store keeps its version. Its fields: `pin_hash`, `pin_generated_at`,
 * `username`, `password_hash`, `password_changed_at` (only of whoever has no email), `email` and
 * `account_link` (`local` without email; in the cloud, `linked` or `needs_confirmation`).
 */
export const CREDENTIAL_FIELDS = [
  'pin_hash',
  'pin_generated_at',
  'username',
  'password_hash',
  'password_changed_at',
  'email',
  'account_link',
] as const

/** Fields of a record the panel never sees (verifiers and the PIN salt). */
export const SECRET_FIELDS: Partial<Record<RecordEntity, readonly string[]>> = {
  restaurants: ['pin_salt'],
  user_credentials: ['pin_hash', 'password_hash'],
}

/**
 * The configuration keys that are each location's (they name one of its printers); the rest of
 * `restaurants.config` is the restaurant's. In the cloud they live in the location's record
 * (`config`); in the hub, whose database has a single location, both are in `restaurants.config`.
 */
export const LOCATION_CONFIG_KEYS = [
  'pre_bill_printer_id',
  'cash_drawer_printer_id',
  'printer_beep_ids',
] as const

/** A value as a hub's STRICT table holds it. */
export type FieldValue = string | number | null
/** A record: the row's fields, by column name. */
export type RecordRow = Record<string, FieldValue>

/** A record as it travels between the cloud and the hub. */
export interface CloudRecord {
  entity: RecordEntity
  id: string
  /** The cloud's version of the record: the restaurant's counter when it last changed. */
  version: number
  /** The location it belongs to, or null if it is the restaurant's. */
  location_id: string | null
  /** The row without its common columns (`COMMON_FIELDS`), but with `created_at` and `user_id`. */
  content: RecordRow
}
