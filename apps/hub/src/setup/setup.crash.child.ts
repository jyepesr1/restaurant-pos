import type { SqliteDatabase } from '@pos/db'
import { hubInstance, openData } from '../startup'
import { install, SetupCloud } from './install'

// A hub process that installs from the cloud and dies (SIGKILL, as a power cut would) when it
// saves the nth row of a table, in the middle of the import. Used only by `setup.process.test.ts`.
//
// Arguments: dataDir cloudUrl ticket restaurantId locationId table nth

const [dataDir, url, ticket, restaurantId, locationId, table, nth] = process.argv.slice(2) as [
  string,
  string,
  string,
  string,
  string,
  string,
  string,
]
const { db } = openData(dataDir)
let seen = 0
const killing: SqliteDatabase = {
  exec: (sql) => db.exec(sql),
  close: () => db.close(),
  prepare: (sql) => {
    const statement = db.prepare(sql)
    if (!new RegExp(`^\\s*INSERT INTO ${table}\\b`, 'i').test(sql)) return statement
    return {
      run: (...args: never[]) => {
        seen += 1
        if (seen === Number(nth)) process.kill(process.pid, 'SIGKILL')
        return statement.run(...args)
      },
      get: (...args: never[]) => statement.get(...args),
      all: (...args: never[]) => statement.all(...args),
    } as unknown as ReturnType<SqliteDatabase['prepare']>
  },
}

await install(
  {
    db: killing,
    dataDir,
    cloud: new SetupCloud({ url }),
    instance: hubInstance(dataDir),
    probe: async () => false,
  },
  ticket,
  { restaurantId, restaurantName: 'La Spritzzería', locationId, replace: true },
)
console.log('NOT KILLED: the import finished')
process.exit(3)
