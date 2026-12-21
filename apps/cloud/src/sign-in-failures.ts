import type { SignInFailure } from '@pos/core'
import { type AuthenticatedHub, inRestaurant } from './cloud'
import type { Sql } from './sql'

// The failed sign-ins of each register PC (task «Caja y dinero», cierre de pendientes): the hub
// uploads them (`POST /v1/hubs/sign-in-failures`, migration 10) and the panel shows a business
// day's to whoever closes the register or reads the reports (`GET /v1/panel/sign-in-failures`).

/** Who sees them in the panel: the same rule as the register's warning on the hub. */
export const SIGN_IN_FAILURE_PERMISSIONS = ['close_register_shift', 'view_reports'] as const

/** At most this many of a day, newest first (as the register's warning). */
export const SIGN_IN_FAILURES_LIMIT = 50

/** A failure as the panel reads it. */
export interface PanelSignInFailure {
  at: string
  kind: 'pin' | 'password'
  label: string
  user_id: string | null
  device_name: string | null
  locked: boolean
}

/**
 * Keeps what the hub sends for its location; the same id again is the same row (the hub resends
 * what it did not hear confirmed). Returns how many were new.
 */
export async function saveSignInFailures(
  sql: Sql,
  hub: AuthenticatedHub,
  failures: readonly SignInFailure[],
  now: Date,
): Promise<number> {
  if (failures.length === 0) return 0
  return inRestaurant(sql, hub.restaurantId, async (tx) => {
    let added = 0
    for (const f of failures) {
      const rows = await tx.query(
        `INSERT INTO sign_in_failures
           (restaurant_id, id, location_id, hub_id, at, business_day, kind, user_id, label,
            device_id, device_name, locked, received_at)
         VALUES ($1, $2, $3, $4, $5, $6::date, $7, $8, $9, $10, $11, $12, $13)
         ON CONFLICT (restaurant_id, id) DO NOTHING
         RETURNING id`,
        [
          hub.restaurantId,
          f.id,
          hub.locationId,
          hub.id,
          f.at,
          f.business_day,
          f.kind,
          f.user_id,
          f.label,
          f.device_id,
          f.device_name,
          f.locked,
          now.toISOString(),
        ],
      )
      added += rows.length
    }
    return added
  })
}

/** A business day's failures of the location, newest first. */
export async function daySignInFailures(
  tx: Sql,
  restaurantId: string,
  locationId: string,
  day: string,
): Promise<PanelSignInFailure[]> {
  const rows = await tx.query<{
    at: unknown
    kind: string
    label: string
    user_id: string | null
    device_name: string | null
    locked: boolean
  }>(
    `SELECT at, kind, label, user_id, device_name, locked FROM sign_in_failures
     WHERE restaurant_id = $1 AND location_id = $2 AND business_day = $3::date
     ORDER BY at DESC, id DESC LIMIT ${SIGN_IN_FAILURES_LIMIT}`,
    [restaurantId, locationId, day],
  )
  return rows.map((r) => ({
    at: r.at instanceof Date ? r.at.toISOString() : new Date(String(r.at)).toISOString(),
    kind: r.kind === 'pin' ? 'pin' : 'password',
    label: r.label,
    user_id: r.user_id,
    device_name: r.device_name,
    locked: r.locked === true,
  }))
}
