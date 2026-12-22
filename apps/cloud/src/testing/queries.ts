import type { Sql } from '../sql'

/** Counts the queries that reach the database, inside transactions too. */
export function counted(sql: Sql): { sql: Sql; queries: () => number } {
  let n = 0
  const wrap = (s: Sql): Sql => ({
    query: (text, params) => {
      n++
      return s.query(text, params)
    },
    execute: (script) => s.execute(script),
    transaction: (job) => s.transaction((tx) => job(wrap(tx))),
  })
  return { sql: wrap(sql), queries: () => n }
}
