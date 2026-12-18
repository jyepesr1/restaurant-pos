import { PGlite, type Transaction } from '@electric-sql/pglite'
import { migrate } from '../migrations'
import type { Row, Sql } from '../sql'

// Embedded Postgres (PGlite) for the tests: the same SQL that will run on Neon, with no network or
// accounts.

type Connection = PGlite | Transaction

export function wrap(db: Connection): Sql {
  return {
    async query<T extends Row = Row>(text: string, params: readonly unknown[] = []) {
      const r = await db.query<T>(text, [...params])
      return r.rows
    },
    async execute(script: string) {
      await db.exec(script)
    },
    async transaction<T>(job: (sql: Sql) => Promise<T>) {
      // Inside a transaction no new one is opened: it continues in the same one.
      if (!('transaction' in db)) return job(wrap(db))
      return db.transaction((tx) => job(wrap(tx)))
    },
  }
}

/**
 * The database as the API sees it in production: its login role (faro_api) only has faro_data,
 * which never bypasses row-level security. Every query and transaction runs as faro_data, so a
 * query on a restaurant's rows outside `inRestaurant()` sees nothing, as in Neon. The migrations
 * (`execute`) still run as the owner.
 */
export function apiSql(db: PGlite): Sql {
  const asApi = (tx: Transaction): Sql => ({
    ...wrap(tx),
    transaction: (job) => job(asApi(tx)),
  })
  const inApiRole = <T>(job: (sql: Sql) => Promise<T>) =>
    db.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE faro_data')
      return job(asApi(tx))
    })
  return {
    query: (text, params = []) => inApiRole((tx) => tx.query(text, params)),
    execute: (script) => db.exec(script).then(() => undefined),
    transaction: inApiRole,
  }
}

/** A new in-memory database, with the migrations applied. */
export async function testDatabase(): Promise<{ sql: Sql; db: PGlite }> {
  const db = new PGlite()
  const sql = wrap(db)
  await migrate(sql)
  return { sql, db }
}

/** A new in-memory database, WITHOUT migrations (to test the migrations themselves). */
export function emptyDatabase(): { sql: Sql; db: PGlite } {
  const db = new PGlite()
  return { sql: wrap(db), db }
}
