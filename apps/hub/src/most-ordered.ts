import { businessDay, fullConfig } from '@pos/core'
import type { SqliteDatabase } from '@pos/db'
import { ITEM_COUNT_TYPES, mostOrdered } from '@pos/sync'
import { timeZoneOf } from './startup'

// «Lo más pedido» of the whole location (pending from task 1.3: each device counted only what it
// had seen, so a phone that joined today showed a different list). The hub has every event: it
// counts the last `MOST_ORDERED_DAYS` business days with the devices' own fold and sends the list
// with the menu (`Catalog.mostOrdered`).

/** How many business days count, today included. */
export const MOST_ORDERED_DAYS = 14
/** How long a computed list is reused: it changes slowly, and the menu is asked on every connect. */
export const MOST_ORDERED_TTL_MS = 10 * 60_000

/** The business day `n` days before `day` (`YYYY-MM-DD`). */
export function daysBefore(day: string, n: number): string {
  const d = new Date(`${day}T12:00:00.000Z`)
  d.setUTCDate(d.getUTCDate() - n)
  return d.toISOString().slice(0, 10)
}

/** The location's list now, from the events of the last days (no cache). */
export function locationMostOrdered(
  db: SqliteDatabase,
  restaurantId: string,
  now: string,
  howMany = 12,
): string[] {
  const config = fullConfig(
    JSON.parse(
      String(
        db.prepare('SELECT config FROM restaurants WHERE id = ?').get(restaurantId)?.config ?? '{}',
      ),
    ),
  )
  const today = businessDay(now, timeZoneOf(db, restaurantId), config.business_day_start)
  const types = ITEM_COUNT_TYPES as readonly string[]
  const rows = db
    .prepare(
      `SELECT type, data, unapplied FROM events
       WHERE restaurant_id = ? AND type IN (${types.map(() => '?').join(', ')})
         AND business_day >= ?
       ORDER BY sequence`,
    )
    .all(restaurantId, ...types, daysBefore(today, MOST_ORDERED_DAYS - 1))
  return mostOrdered(
    rows.map((r) => ({
      type: String(r.type),
      data: JSON.parse(String(r.data)),
      unapplied: r.unapplied === 1,
    })),
    howMany,
  )
}

/** `locationMostOrdered` reused for `MOST_ORDERED_TTL_MS`: the menu is asked on every connect. */
export function cachedMostOrdered(
  db: SqliteDatabase,
  restaurantId: string,
  clock: () => string,
): () => string[] {
  let cached: { at: number; list: string[] } | null = null
  return () => {
    const now = clock()
    const at = Date.parse(now)
    if (!cached || at - cached.at >= MOST_ORDERED_TTL_MS || at < cached.at)
      cached = { at, list: locationMostOrdered(db, restaurantId, now) }
    return cached.list
  }
}
