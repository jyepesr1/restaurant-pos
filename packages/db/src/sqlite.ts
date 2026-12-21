/** Values SQLite accepts as a parameter. */
export type SqlValue = string | number | bigint | null | Uint8Array

export type Row = Record<string, SqlValue>

export interface Statement {
  run(...params: SqlValue[]): { changes: number | bigint }
  get(...params: SqlValue[]): Row | undefined
  all(...params: SqlValue[]): Row[]
}

/**
 * The minimum the system needs from a SQLite database. Both `node:sqlite` (hub) and
 * `better-sqlite3` satisfy it, so the engine can be swapped without touching migrations or
 * queries.
 */
export interface SqliteDatabase {
  exec(sql: string): void
  prepare(sql: string): Statement
  close(): void
}

/**
 * Runs `job` inside a transaction: everything is saved or nothing is. `job` must be
 * synchronous: with an async function the COMMIT would happen before it finishes.
 *
 * Inside another transaction the job runs in a SAVEPOINT: if it fails, only what it wrote is
 * undone and the error goes on to the caller, who may catch it and continue with the rest of the
 * outer transaction (before, without a savepoint, the failed level's half work stayed).
 */
export function inTransaction<T>(db: SqliteDatabase, job: () => T): T {
  const depth = levels.get(db) ?? 0
  const savepoint = `faro_level_${depth}`
  db.exec(depth === 0 ? 'BEGIN IMMEDIATE' : `SAVEPOINT ${savepoint}`)
  levels.set(db, depth + 1)
  try {
    const result = job()
    if (typeof (result as { then?: unknown } | undefined)?.then === 'function') {
      throw new Error('inTransaction does not accept async functions')
    }
    db.exec(depth === 0 ? 'COMMIT' : `RELEASE ${savepoint}`)
    return result
  } catch (error) {
    try {
      db.exec(depth === 0 ? 'ROLLBACK' : `ROLLBACK TO ${savepoint}; RELEASE ${savepoint}`)
    } catch {
      // SQLite already rolled back the transaction on its own (disk full, I/O, a trigger with
      // RAISE(ROLLBACK)): what matters is the original error.
    }
    throw error
  } finally {
    if (depth === 0) levels.delete(db)
    else levels.set(db, depth)
  }
}

/** How many transaction levels each database has open right now (0: none). */
const levels = new WeakMap<SqliteDatabase, number>()
