// Category of each table (docs/MODELO_DATOS.md#categorías). The tests require every table of
// the database to be in exactly one list, so a new table cannot go unclassified.

/** Catalog and configuration: they carry the common columns and are archived, not deleted. */
export const VERSIONED_TABLES = [
  'restaurants',
  'locations',
  'zones',
  'dining_tables',
  'floor_plan_elements',
  'devices',
  'roles',
  'role_permissions',
  'users',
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

/** Rows are only appended: the database rejects UPDATE and DELETE. */
export const IMMUTABLE_TABLES = [
  'events',
  'event_aggregates',
  'rejected_events',
  'catalog_changes',
  // Failed sign-ins on this PC (task «Caja y dinero»): local, never synced.
  'sign_in_failures',
] as const

/** State computed from the events; it can be deleted and rebuilt. */
export const PROJECTION_TABLES = [
  'orders',
  'order_items',
  'order_item_modifiers',
  'conflicts',
] as const

/** The hub's own data, never synced. */
export const LOCAL_TABLES = [
  'device_credentials',
  'user_credentials',
  'sessions',
  'authorizations',
  'counters',
  'quarantined_events',
  'migrations',
  'print_jobs',
  'hub_settings',
  // The panel's actions as they reached this PC (task 1.11d): the cloud keeps its own record.
  'remote_commands',
  'remote_authorizations',
  // The cloud's version of each record this PC downloaded (task 1.11b, ADR-021).
  'cloud_records',
  // What each earlier day had pending in the tip pool when this PC was installed from the cloud.
  'tip_pool_carried',
] as const

export const COMMON_COLUMNS = [
  'id',
  'restaurant_id',
  'created_at',
  'updated_at',
  'version',
  'user_id',
  'device_id',
  'active',
] as const
