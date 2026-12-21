import type { SignInFailure } from '@pos/core'
import type { SqliteDatabase } from '@pos/db'

// The failed sign-ins of this PC go up to the cloud for the owner's panel (task «Caja y dinero»,
// cierre de pendientes). The table only takes appends (migration 0008), so what went up is kept
// as a cursor on its rowid in `counters`, not as a column of each row.

/** The `counters` row with the last rowid of `sign_in_failures` the cloud took. */
export const SIGN_IN_FAILURES_REPORTED = 'sign_in_failures_reported'

/** One row to upload, with the rowid that the cursor moves to once the cloud takes it. */
export interface PendingSignInFailure {
  rowid: number
  failure: SignInFailure
}

/** Where the reporter reads the failures still to go up and marks the ones the cloud took. */
export interface SignInFailureSource {
  unreportedSignInFailures(limit: number): PendingSignInFailure[]
  /** The cloud took (or refused for good) every row up to this rowid. */
  markSignInFailuresReported(rowid: number): void
}

const ULID = /^[0-9A-HJKMNP-TV-Z]{26}$/
const ulidOrNull = (v: unknown) => (typeof v === 'string' && ULID.test(v) ? v : null)

export class SqliteSignInFailures implements SignInFailureSource {
  private readonly db: SqliteDatabase
  private readonly restaurantId: string

  constructor(db: SqliteDatabase, restaurantId: string) {
    this.db = db
    this.restaurantId = restaurantId
  }

  private cursor(): number {
    return Number(
      this.db
        .prepare('SELECT value FROM counters WHERE restaurant_id = ? AND name = ?')
        .get(this.restaurantId, SIGN_IN_FAILURES_REPORTED)?.value ?? 0,
    )
  }

  unreportedSignInFailures(limit: number): PendingSignInFailure[] {
    return this.db
      .prepare(
        `SELECT f.rowid AS rowid, f.id, f.at, f.business_day, f.kind, f.user_id, f.label,
                f.device_id, f.locked, d.name AS device_name
         FROM sign_in_failures f
         LEFT JOIN devices d ON d.restaurant_id = f.restaurant_id AND d.id = f.device_id
         WHERE f.restaurant_id = ? AND f.rowid > ?
         ORDER BY f.rowid LIMIT ?`,
      )
      .all(this.restaurantId, this.cursor(), Math.max(1, Math.trunc(limit)))
      .map((r) => ({
        rowid: Number(r.rowid),
        failure: {
          id: String(r.id),
          // As the hub's clock writes it; the schema checks it before it goes.
          at: String(r.at),
          business_day: String(r.business_day),
          kind: r.kind === 'pin' ? 'pin' : 'password',
          // An id that is not a ULID (an odd device header) goes without it, not without the row.
          user_id: ulidOrNull(r.user_id),
          label: String(r.label),
          device_id: ulidOrNull(r.device_id),
          device_name: r.device_name === null ? null : String(r.device_name).slice(0, 80),
          locked: r.locked === 1,
        },
      }))
  }

  markSignInFailuresReported(rowid: number) {
    // Only forward: two uploads that end out of order never send a row twice nor skip one.
    this.db
      .prepare(
        `INSERT INTO counters (restaurant_id, name, value) VALUES (?, ?, ?)
         ON CONFLICT (restaurant_id, name) DO UPDATE SET value = max(value, excluded.value)`,
      )
      .run(this.restaurantId, SIGN_IN_FAILURES_REPORTED, Math.max(0, Math.trunc(rowid)))
  }
}
