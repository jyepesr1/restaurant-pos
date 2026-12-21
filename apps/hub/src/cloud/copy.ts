import type { OrderEvent } from '@pos/core'
import { inTransaction, type SqliteDatabase } from '@pos/db'
import { ordersOf } from '@pos/sync'
import { IMPORTED_FINGERPRINT, SEQUENCE_START, SqliteStore } from '@pos/sync/sqlite'
import { isPinVerifier } from '../access/secrets'

// The full copy of this location (task 1.12, ADR-018): every row of the catalog and configuration
// tables, the staff and roles, and the PINs and passwords only as scrypt verifiers. The hub uploads
// it to the cloud when it changes (snapshot `copy`); a new register PC of the location downloads it
// and starts from it, with the events it needs to operate (open orders, open shift, today).

/**
 * The tables that travel, each one after those it references. The same list as the cloud's
 * (`apps/cloud/src/copies.ts`). The devices do not travel: each one signs in again on the new PC.
 */
export const COPY_TABLES = [
  'restaurants',
  'locations',
  'zones',
  'dining_tables',
  'floor_plan_elements',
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
  'catalog_changes',
] as const
export type CopyTable = (typeof COPY_TABLES)[number]

type Row = Record<string, string | number | null>

/**
 * A person's credential as it travels (format 2, ADR-019): the email of their Faro account and how
 * it stands with the cloud, and a PIN only for whoever signs in with one. A temporary password set
 * only for this PC (`local_override`) never travels. A copy of format 1 (from before) has no email
 * and always a PIN.
 */
export interface CopyCredential {
  user_id: string
  pin_hash: string | null
  pin_generated_at: string | null
  current: 0 | 1
  username: string | null
  password_hash: string | null
  password_changed_at: string | null
  email?: string | null
  account_link?: 'local' | 'pending' | 'linked' | 'needs_confirmation'
  must_change_password?: 0 | 1
  cloud_password_at?: string | null
}

export interface LocationCopy {
  /** 2 since ADR-019 (emails); a new PC still takes 1. */
  format: 1 | 2
  catalog_version: number
  /**
   * A copy the cloud builds from its records (task 1.11b): its price history starts with how each
   * menu record is now, and before this version the price check takes that oldest state.
   */
  history_since?: number
  tables: Partial<Record<CopyTable, Row[]>>
  credentials: CopyCredential[]
}

/** Local counter of the catalog's version (the devices compare it to fetch the menu again). */
const CATALOG = 'catalog'
/** Local counter: the one-time grant of «Entrar desde fuera del local» already happened. */
const REMOTE_ACCESS_GRANTED = 'remote_access_granted'
/** Local counter with the last sequence the cloud confirmed (`connection.ts`). */
const CLOUD_CONFIRMED = 'cloud_confirmed'

const counter = (db: SqliteDatabase, restaurantId: string, name: string) =>
  Number(
    db
      .prepare('SELECT value FROM counters WHERE restaurant_id = ? AND name = ?')
      .get(restaurantId, name)?.value ?? 0,
  )

function setCounter(db: SqliteDatabase, restaurantId: string, name: string, value: number) {
  db.prepare(
    `INSERT INTO counters (restaurant_id, name, value) VALUES (?, ?, ?)
     ON CONFLICT (restaurant_id, name) DO UPDATE SET value = excluded.value`,
  ).run(restaurantId, name, value)
}

const plain = (row: Record<string, unknown>): Row =>
  Object.fromEntries(
    Object.entries(row).map(([k, v]) => [
      k,
      typeof v === 'bigint' ? Number(v) : (v as string | number | null),
    ]),
  )

/** This location's copy as it is now. */
export function buildCopy(db: SqliteDatabase, restaurantId: string): LocationCopy {
  const tables: Partial<Record<CopyTable, Row[]>> = {}
  for (const table of COPY_TABLES) {
    const order = table === 'catalog_changes' ? 'version, entity, record_id' : 'id'
    tables[table] = db
      .prepare(`SELECT * FROM ${table} WHERE restaurant_id = ? ORDER BY ${order}`)
      .all(restaurantId)
      .map(plain)
  }
  // Only verifiers travel: a PIN still stored the old way (it needs this PC's key) stays behind, and
  // a temporary password of this PC alone (`local_override`) does not go.
  const text = (v: unknown) => (v === null ? null : String(v))
  const credentials = db
    .prepare(
      `SELECT user_id, pin_hash, pin_generated_at, current, username, password_hash,
              password_changed_at, email, account_link, must_change_password, cloud_password_at
       FROM user_credentials WHERE restaurant_id = ? ORDER BY user_id`,
    )
    .all(restaurantId)
    .map(plain)
    .filter(
      (c) =>
        (c.pin_hash === null || isPinVerifier(String(c.pin_hash))) &&
        (c.password_hash === null || isPinVerifier(String(c.password_hash))),
    )
    .map(
      (c): CopyCredential => ({
        user_id: String(c.user_id),
        pin_hash: text(c.pin_hash),
        pin_generated_at: text(c.pin_generated_at),
        current: c.current === 1 ? 1 : 0,
        username: text(c.username),
        password_hash: text(c.password_hash),
        password_changed_at: text(c.password_changed_at),
        email: text(c.email),
        account_link: String(c.account_link) as CopyCredential['account_link'],
        must_change_password: c.must_change_password === 1 ? 1 : 0,
        cloud_password_at: text(c.cloud_password_at),
      }),
    )
  return { format: 2, catalog_version: counter(db, restaurantId, CATALOG), tables, credentials }
}

/** What a new hub starts from: the copy, the events and where it goes on in the cloud. */
export interface ImportData {
  restaurantId: string
  copy: LocationCopy
  events: readonly OrderEvent[]
  /** The cloud takes this hub's events right after this sequence. */
  startSequence: number
  /** From this business day on the hub has every event (its reports are whole from it). */
  historyFrom: string
  /**
   * What each business day before `historyFrom` had pending in the tip pool, from the cloud
   * (DINERO.md#fondo-de-propinas). Absent: nothing (an empty pool).
   */
  tipPoolDays?: Readonly<Record<string, number>>
}

/** Local setting (`hub_settings`): the first business day this hub has every event of. */
export const HISTORY_FROM = 'history_from'
/** `hub_settings` name: the day from which the tip pool's carry came from the cloud (task 1.12). */
export const TIP_POOL_CARRIED = 'tip_pool_carried'

export interface ImportSummary {
  products: number
  tables: number
  people: number
  printers: number
  events: number
}

/**
 * Writes the copy and the events into an empty hub database, all or nothing. A column this version
 * does not know (a newer hub uploaded the copy) is left out; one it has and the copy lacks takes
 * its default.
 */
export function importCopy(db: SqliteDatabase, data: ImportData): ImportSummary {
  const { restaurantId, copy } = data
  const exists = db.prepare('SELECT 1 FROM restaurants LIMIT 1').get()
  if (exists) throw new Error('This hub already has a restaurant: nothing is imported')
  const restaurant = copy.tables.restaurants?.find((r) => r.id === restaurantId)
  if (!restaurant) throw new Error('The copy does not have the restaurant')
  const events = inTransaction(db, () => {
    // A printer's fallback may be a later row: the references are checked at the end.
    db.exec('PRAGMA defer_foreign_keys = ON')
    for (const table of COPY_TABLES) {
      const rows = copy.tables[table] ?? []
      if (rows.length === 0) continue
      const known = new Set(
        db
          .prepare(`PRAGMA table_info(${table})`)
          .all()
          .map((c) => String(c.name)),
      )
      for (const row of rows) {
        if (row.restaurant_id !== restaurantId)
          throw new Error(`A row of ${table} is from another restaurant`)
        const columns = Object.keys(row).filter((c) => known.has(c))
        db.prepare(
          `INSERT INTO ${table} (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`,
        ).run(...columns.map((c) => row[c] ?? null))
      }
    }
    const credential = db.prepare(
      `INSERT INTO user_credentials (user_id, restaurant_id, pin_hash, pin_generated_at, current,
         username, password_hash, password_changed_at, email, account_link, must_change_password,
         cloud_password_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    for (const c of copy.credentials) {
      if (c.pin_hash !== null && !isPinVerifier(c.pin_hash))
        throw new Error('A PIN of the copy is not a verifier')
      const email = c.email ?? null
      // A copy from before ADR-019: whoever signs in with a password has no PIN (as migration 0004).
      const withPin = c.pin_hash !== null && email === null && c.username === null
      credential.run(
        c.user_id,
        restaurantId,
        withPin ? c.pin_hash : null,
        withPin ? c.pin_generated_at : null,
        c.current,
        email === null ? c.username : null,
        c.password_hash,
        c.password_changed_at,
        email,
        email === null ? 'local' : (c.account_link ?? 'pending'),
        c.must_change_password ?? 0,
        c.cloud_password_at ?? null,
      )
    }
    setCounter(db, restaurantId, CATALOG, copy.catalog_version)
    if (typeof copy.history_since === 'number') {
      setCounter(db, restaurantId, 'history_since', copy.history_since)
      // Built from the cloud's records at that version (task 1.11b): this PC has them all and has
      // written nothing of its own, so it downloads from there and does not send a copy back. The
      // names are those of `cloud/records.ts` (`RECORDS_CURSOR`, `RECORDS_IN_STEP`).
      setCounter(db, restaurantId, 'cloud_records', copy.catalog_version)
      setCounter(db, restaurantId, 'cloud_records_in_step', copy.catalog_version)
    }
    setCounter(db, restaurantId, REMOTE_ACCESS_GRANTED, 1)
    const imported = importEvents(db, restaurantId, data.events)
    setCounter(db, restaurantId, SEQUENCE_START, data.startSequence)
    setCounter(db, restaurantId, CLOUD_CONFIRMED, data.startSequence)
    setHistoryFrom(db, restaurantId, data.historyFrom)
    const carried = db.prepare(
      'INSERT INTO tip_pool_carried (restaurant_id, business_day, pending) VALUES (?, ?, ?)',
    )
    if (data.tipPoolDays) {
      for (const [day, pending] of Object.entries(data.tipPoolDays))
        if (pending !== 0) carried.run(restaurantId, day, pending)
      // Marks that the cloud's carry was downloaded, even when it was empty: a hub installed
      // before migration 0010 has `history_from` but never got one, and keeps counting every
      // event it has (`tipPoolCarried` returns null for it).
      db.prepare(
        `INSERT INTO hub_settings (restaurant_id, name, value) VALUES (?, ?, ?)
         ON CONFLICT (restaurant_id, name) DO UPDATE SET value = excluded.value`,
      ).run(restaurantId, TIP_POOL_CARRIED, data.historyFrom)
    }
    return imported
  })
  const count = (table: string) =>
    Number(
      db
        .prepare(`SELECT count(*) AS n FROM ${table} WHERE restaurant_id = ? AND active = 1`)
        .get(restaurantId)?.n ?? 0,
    )
  return {
    products: count('products'),
    tables: count('dining_tables'),
    people: Number(
      db
        .prepare(
          `SELECT count(*) AS n FROM users WHERE restaurant_id = ? AND active = 1
           AND id IN (SELECT user_id FROM user_credentials WHERE current = 1)`,
        )
        .get(restaurantId)?.n ?? 0,
    ),
    printers: count('printers'),
    events,
  }
}

/** The cloud's events, with their sequence, as if this hub had accepted them. */
function importEvents(db: SqliteDatabase, restaurantId: string, events: readonly OrderEvent[]) {
  const store = new SqliteStore(db, restaurantId)
  const sorted = [...events].sort((a, b) => a.sequence - b.sequence)
  for (const event of sorted) store.saveEvent(event, IMPORTED_FINGERPRINT, ordersOf(event))
  return sorted.length
}

export function setHistoryFrom(db: SqliteDatabase, restaurantId: string, day: string) {
  db.prepare(
    `INSERT INTO hub_settings (restaurant_id, name, value) VALUES (?, ?, ?)
     ON CONFLICT (restaurant_id, name) DO UPDATE SET value = excluded.value`,
  ).run(restaurantId, HISTORY_FROM, day)
}

/** The first business day whose events this hub has all of; null if it has always had them. */
export function historyFrom(db: SqliteDatabase, restaurantId: string): string | null {
  const row = db
    .prepare('SELECT value FROM hub_settings WHERE restaurant_id = ? AND name = ?')
    .get(restaurantId, HISTORY_FROM)
  return row ? String(row.value) : null
}

/**
 * The username at the register of a new restaurant's first admin, from their email: the part
 * before the @ with only the characters a username takes («ana.gomez@x.co» → «ana.gomez»).
 */
export function usernameFromEmail(email: string): string {
  const base = (email.split('@')[0] ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9._-]/g, '')
    .slice(0, 40)
  return base.length >= 3 ? base : 'admin'
}
