import {
  type AnyOperation,
  CREDENTIAL_FIELDS,
  EditConflict,
  type EditContext,
  type EditEffects,
  LOCATION_CONFIG_KEYS,
  RECORD_ENTITIES,
  type RecordEntity,
  type RecordRow,
  RecordSet,
  type RecordWrite,
  type Secrets,
} from '@pos/core'
import { inTransaction, type SqliteDatabase, type SqlValue } from '@pos/db'
import { type Author, insertVersioned, updateVersioned } from '../access/records'
import { closeSessionsOf } from '../access/staff'

// The restaurant's records in this hub's SQLite, for the shared editing rules (task 1.11b,
// ADR-021). A hub that is not connected to the cloud edits here, with its own versions; one that
// is connected forwards each edit to the cloud and applies what comes back (`cloud/records.ts`).
// The hub has a single location: the location keys of the configuration (`LOCATION_CONFIG_KEYS`)
// live in `restaurants.config` here, and in the location's record in the set (as in the cloud).

const NO_COLUMNS = new Set([
  'restaurant_id',
  'created_at',
  'updated_at',
  'version',
  'user_id',
  'device_id',
])

const splitConfig = (text: unknown) => {
  const all = JSON.parse(String(text ?? '{}')) as Record<string, unknown>
  const restaurant: Record<string, unknown> = {}
  const location: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(all)) {
    if ((LOCATION_CONFIG_KEYS as readonly string[]).includes(key)) location[key] = value
    else restaurant[key] = value
  }
  return { restaurant, location }
}

/** The hub's location (the oldest active one: there is only one). */
export function hubLocation(db: SqliteDatabase, restaurantId: string): string | null {
  const row = db
    .prepare(
      'SELECT id FROM locations WHERE restaurant_id = ? ORDER BY active DESC, created_at, id LIMIT 1',
    )
    .get(restaurantId)
  return row ? String(row.id) : null
}

/** Every record of the restaurant in this hub, as the editing rules see them. */
export function loadRecords(
  db: SqliteDatabase,
  restaurantId: string,
  entities: readonly RecordEntity[] = RECORD_ENTITIES,
): RecordSet {
  const set = new RecordSet()
  for (const entity of entities) {
    if (entity === 'user_credentials') {
      for (const row of db
        .prepare('SELECT * FROM user_credentials WHERE restaurant_id = ?')
        .all(restaurantId))
        set.load(entity, { ...(row as RecordRow), id: String(row.user_id) })
      continue
    }
    for (const row of db
      .prepare(`SELECT * FROM ${entity} WHERE restaurant_id = ? ORDER BY created_at, id`)
      .all(restaurantId) as RecordRow[]) {
      if (entity === 'restaurants')
        set.load(entity, { ...row, config: JSON.stringify(splitConfig(row.config).restaurant) })
      else if (entity === 'locations') {
        const restaurant = db
          .prepare('SELECT config FROM restaurants WHERE id = ?')
          .get(restaurantId)
        set.load(entity, {
          ...row,
          config: JSON.stringify(splitConfig(restaurant?.config).location),
        })
      } else set.load(entity, row)
    }
  }
  return set
}

const strip = (fields: RecordRow): Record<string, SqlValue> =>
  Object.fromEntries(
    Object.entries(fields).filter(([k]) => k !== 'id' && !NO_COLUMNS.has(k)),
  ) as Record<string, SqlValue>

/** Merges configuration keys into `restaurants.config` (one versioned change). */
function mergeConfig(
  db: SqliteDatabase,
  restaurantId: string,
  keys: Record<string, unknown>,
  author: Author,
  now: string,
  extra: Record<string, SqlValue> = {},
) {
  const row = db.prepare('SELECT config FROM restaurants WHERE id = ?').get(restaurantId)
  const current = JSON.parse(String(row?.config ?? '{}')) as Record<string, unknown>
  updateVersioned(
    db,
    'restaurants',
    restaurantId,
    restaurantId,
    { ...extra, config: JSON.stringify({ ...current, ...keys }) },
    author,
    now,
  )
}

function clearAccountState(db: SqliteDatabase, restaurantId: string, userId: string, when = '') {
  db.prepare(
    `UPDATE user_credentials SET must_change_password = 0, local_override = NULL,
       local_override_kind = NULL, cloud_password_at = NULL
     WHERE restaurant_id = ? AND user_id = ? ${when}`,
  ).run(restaurantId, userId)
}

/**
 * Saves what the rules changed, inside the caller's transaction: each record takes the next
 * version of the hub's catalog counter (and its history, if it is the menu's).
 */
export function writeRecords(
  db: SqliteDatabase,
  restaurantId: string,
  writes: readonly RecordWrite[],
  author: Author,
  now: string,
) {
  for (const w of writes) {
    const fields = strip(w.fields)
    if (w.entity === 'user_credentials') {
      const own = Object.fromEntries(
        Object.entries(fields).filter(([k]) =>
          (CREDENTIAL_FIELDS as readonly string[]).includes(k),
        ),
      )
      // The cloud's temporary password says it must be changed (an account still to change it).
      if (typeof fields.must_change_password === 'number')
        own.must_change_password = fields.must_change_password
      if (w.created) {
        const row = { user_id: w.id, restaurant_id: restaurantId, ...own }
        const columns = Object.keys(row)
        db.prepare(
          `INSERT INTO user_credentials (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`,
        ).run(...(Object.values(row) as SqlValue[]))
      } else if (Object.keys(own).length > 0) {
        // Whoever stops signing in with an email or a username, or changes it for another, has no
        // account state on this PC (its temporary password, «must change»): cleared first, so the
        // email can go and the old one's password is not valid for the new one.
        const before = db
          .prepare('SELECT email FROM user_credentials WHERE restaurant_id = ? AND user_id = ?')
          .get(restaurantId, w.id)
        if (own.email === null || (own.email !== undefined && before?.email !== own.email))
          clearAccountState(db, restaurantId, w.id)
        db.prepare(
          `UPDATE user_credentials SET ${Object.keys(own)
            .map((c) => `${c} = ?`)
            .join(', ')} WHERE restaurant_id = ? AND user_id = ?`,
        ).run(...(Object.values(own) as SqlValue[]), restaurantId, w.id)
        clearAccountState(db, restaurantId, w.id, 'AND email IS NULL AND username IS NULL')
        // The credentials have no version of their own: the person's record takes one, so a screen
        // that loaded them before sees the change as a conflict.
        updateVersioned(db, 'users', restaurantId, w.id, {}, author, now)
      }
      continue
    }
    if (w.entity === 'restaurants') {
      const { config, ...rest } = fields
      if (config !== undefined) {
        mergeConfig(db, restaurantId, JSON.parse(String(config)), author, now, rest)
        continue
      }
      updateVersioned(db, 'restaurants', restaurantId, w.id, rest, author, now)
      continue
    }
    if (w.entity === 'locations') {
      const { config, ...rest } = fields
      if (config !== undefined)
        mergeConfig(db, restaurantId, JSON.parse(String(config)), author, now)
      if (Object.keys(rest).length === 0) continue
      if (w.created) insertVersioned(db, 'locations', restaurantId, rest, author, now, w.id)
      else updateVersioned(db, 'locations', restaurantId, w.id, rest, author, now)
      continue
    }
    if (w.created) insertVersioned(db, w.entity, restaurantId, fields, author, now, w.id)
    else updateVersioned(db, w.entity, restaurantId, w.id, fields, author, now)
  }
}

/** The records an edit changed that were already stored and are newer than what the screen saw. */
export function staleWrites(set: RecordSet, writes: readonly RecordWrite[], baseVersion: number) {
  return writes.filter((w) => {
    if (w.created) return false
    // A person's credentials are checked by the person's version (it changes with them).
    const entity = w.entity === 'user_credentials' ? 'users' : w.entity
    const version = Number(set.get(entity, w.id)?.version ?? 0)
    return version > baseVersion
  })
}

export interface LocalEditOptions {
  db: SqliteDatabase
  restaurantId: string
  secrets: Secrets
  clock?: () => string
  occupiedTable?: (tableId: string) => boolean
  /** Accepts printers on this same machine (`TEST_PRINTER=1`). */
  allowLocalPrinters?: boolean
}

/** The hub's catalog counter: the version the devices and the editors see. */
export const catalogVersion = (db: SqliteDatabase, restaurantId: string) =>
  Number(
    db
      .prepare("SELECT value FROM counters WHERE restaurant_id = ? AND name = 'catalog'")
      .get(restaurantId)?.value ?? 0,
  )

/**
 * Runs an operation on this hub's records and saves it, all or nothing: what a hub without the
 * cloud does. With `baseVersion` (the catalog version the screen loaded), a record changed after
 * it gives `EditConflict`. Closes the sessions the operation says, and stores a new email's
 * temporary password for the members sync to upload (`pending`, ADR-019).
 */
export function runLocally<R>(
  o: LocalEditOptions,
  op: AnyOperation,
  data: unknown,
  author: Author,
  options: { baseVersion?: number } = {},
): { result: R; effects: EditEffects; version: number; sessionIds: string[] } {
  const now = o.clock?.() ?? new Date().toISOString()
  const parsed = op.schema.parse(data)
  return inTransaction(o.db, () => {
    const set = loadRecords(o.db, o.restaurantId)
    const ctx: EditContext = {
      restaurantId: o.restaurantId,
      locationId: hubLocation(o.db, o.restaurantId) ?? o.restaurantId,
      now,
      userId: author.userId,
      secrets: o.secrets,
      ...(o.occupiedTable ? { occupiedTable: o.occupiedTable } : {}),
      ...(o.allowLocalPrinters ? { allowLocalPrinters: true } : {}),
    }
    const outcome = op.apply(set, parsed, ctx)
    const writes = set.writes()
    if (
      options.baseVersion !== undefined &&
      staleWrites(set, writes, options.baseVersion).length > 0
    )
      throw new EditConflict()
    // A new email's temporary password goes in the same write as the email (they go together).
    const verifiers = new Map((outcome.effects.accounts ?? []).map((a) => [a.userId, a.verifier]))
    const withPasswords = writes.map((w) =>
      w.entity === 'user_credentials' && verifiers.has(w.id)
        ? {
            ...w,
            fields: {
              ...w.fields,
              password_hash: verifiers.get(w.id) ?? null,
              password_changed_at: now,
            },
          }
        : w,
    )
    writeRecords(o.db, o.restaurantId, withPasswords, author, now)
    for (const account of outcome.effects.accounts ?? [])
      o.db
        .prepare(
          `UPDATE user_credentials SET account_link = 'pending', password_hash = ?,
             password_changed_at = ?, must_change_password = 1, local_override = NULL,
             local_override_kind = NULL, cloud_password_at = NULL
           WHERE restaurant_id = ? AND user_id = ?`,
        )
        .run(account.verifier, now, o.restaurantId, account.userId)
    const sessionIds = [...new Set(outcome.effects.closeSessions ?? [])].flatMap((userId) =>
      closeSessionsOf(o.db, o.restaurantId, userId, now),
    )
    return {
      result: outcome.result as R,
      effects: outcome.effects,
      version: catalogVersion(o.db, o.restaurantId),
      sessionIds,
    }
  })
}
