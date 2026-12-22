import { describe, expect, it } from 'vitest'
import { CLOUD_MIGRATIONS, type CloudMigration, migrate, sqlFingerprint } from './migrations'
import { emptyDatabase, testDatabase } from './testing/pglite'

// The cloud migrations (ADR-016): applied once, in order; repeating does nothing; one already
// applied is not edited; the numbering is 1, 2, 3…

const m1 = CLOUD_MIGRATIONS[0] as CloudMigration
const panel = CLOUD_MIGRATIONS[1] as CloudMigration
const m2: CloudMigration = {
  version: 2,
  name: 'things',
  sql: 'CREATE TABLE thing (id integer PRIMARY KEY, v text); INSERT INTO thing VALUES (1, $$one$$);',
}
const m3: CloudMigration = {
  version: 3,
  name: 'more_stuff',
  // Fails if 2 was not applied first: the `thing` table would not exist.
  sql: 'ALTER TABLE thing ADD COLUMN extra text; UPDATE thing SET extra = $$two$$ WHERE id = 1;',
}

const sqlTables = async (db: ReturnType<typeof emptyDatabase>['db']) =>
  (
    await db.query<{ t: string }>(
      "SELECT tablename AS t FROM pg_tables WHERE schemaname = 'public' ORDER BY 1",
    )
  ).rows.map((r) => r.t)

describe('apply', () => {
  it('on an empty database applies them all and leaves the registry with their fingerprints', async () => {
    const { sql, db } = emptyDatabase()
    expect(await migrate(sql)).toEqual(CLOUD_MIGRATIONS.map((m) => m.version))
    const rows = (
      await db.query<{ version: number; name: string; fingerprint: string }>(
        'SELECT version, name, fingerprint FROM migrations',
      )
    ).rows
    expect(rows).toEqual([
      { version: 1, name: 'initial', fingerprint: sqlFingerprint(m1.sql) },
      { version: 2, name: 'panel', fingerprint: sqlFingerprint(panel.sql) },
      { version: 3, name: 'accounts', fingerprint: sqlFingerprint(CLOUD_MIGRATIONS[2]?.sql ?? '') },
      { version: 4, name: 'members', fingerprint: sqlFingerprint(CLOUD_MIGRATIONS[3]?.sql ?? '') },
      {
        version: 5,
        name: 'remote_actions',
        fingerprint: sqlFingerprint(CLOUD_MIGRATIONS[4]?.sql ?? ''),
      },
      ...CLOUD_MIGRATIONS.slice(5).map((m) => ({
        version: m.version,
        name: m.name,
        fingerprint: sqlFingerprint(m.sql),
      })),
    ])
    expect(await sqlTables(db)).toEqual(
      expect.arrayContaining([
        'restaurants',
        'registration_codes',
        'hubs',
        'events',
        'divergent_events',
        'event_aggregates',
        'snapshots',
        'remote_users',
        'panel_sessions',
        'panel_attempts',
        'restaurant_members',
        'remote_commands',
        'authorization_requests',
        'report_days',
        'sign_in_failures',
        'stock_movements',
        'stock_balances',
      ]),
    )
  })

  it('repeating does nothing, neither the 2nd nor the 10th time', async () => {
    const { sql, db } = emptyDatabase()
    await migrate(sql)
    const before = (await db.query('SELECT * FROM migrations')).rows
    for (let i = 0; i < 10; i++) expect(await migrate(sql)).toEqual([])
    expect((await db.query('SELECT * FROM migrations')).rows).toEqual(before)
  })

  it('several migrations are applied in order, and only the missing ones', async () => {
    const { sql, db } = emptyDatabase()
    expect(await migrate(sql, [m1])).toEqual([1])
    expect(await migrate(sql, [m1, m2, m3])).toEqual([2, 3])
    expect(await migrate(sql, [m1, m2, m3])).toEqual([])
    // 3 depended on 2: if the order had failed, there would be no row with extra.
    expect((await db.query('SELECT id, v, extra FROM thing')).rows).toEqual([
      { id: 1, v: 'one', extra: 'two' },
    ])
    const versions = (
      await db.query<{ version: number }>(
        'SELECT version FROM migrations ORDER BY applied_at, version',
      )
    ).rows.map((r) => r.version)
    expect(versions).toEqual([1, 2, 3])
  })

  it('all at once from scratch apply in order', async () => {
    const { sql } = emptyDatabase()
    expect(await migrate(sql, [m1, m2, m3])).toEqual([1, 2, 3])
  })

  it('two processes migrating at once apply each migration only once', async () => {
    const { sql, db } = emptyDatabase()
    const results = await Promise.all([
      migrate(sql, [m1, m2]),
      migrate(sql, [m1, m2]),
      migrate(sql, [m1, m2]),
    ])
    expect(results.flat().sort()).toEqual([1, 2])
    expect((await db.query('SELECT version FROM migrations')).rows).toHaveLength(2)
    expect((await db.query('SELECT * FROM thing')).rows).toHaveLength(1)
  })

  it('if the faro_data role already exists on the server (another database), the migration neither fails nor duplicates it', async () => {
    const { sql, db } = emptyDatabase()
    await db.exec('CREATE ROLE faro_data NOLOGIN NOBYPASSRLS')
    await expect(migrate(sql)).resolves.toEqual(CLOUD_MIGRATIONS.map((m) => m.version))
    expect(
      (await db.query("SELECT count(*)::int AS n FROM pg_roles WHERE rolname = 'faro_data'")).rows,
    ).toEqual([{ n: 1 }])
  })

  it('a gap in the numbers is allowed, and a missing migration that arrives after a later one is applied once (tasks 1.11b and 1.11c-3)', async () => {
    const { sql, db } = emptyDatabase()
    const m9: CloudMigration = { version: 9, name: 'nine', sql: 'CREATE TABLE nine (x integer);' }
    expect(await migrate(sql, [m1, m2, m9])).toEqual([1, 2, 9])
    expect(await migrate(sql, [m1, m2, m9])).toEqual([])
    // A 3 that arrives after the 9 was applied (another branch's number) goes in by its number.
    expect(await migrate(sql, [m1, m2, m3, m9])).toEqual([3])
    expect(await migrate(sql, [m1, m2, m3, m9])).toEqual([])
    expect((await db.query('SELECT version FROM migrations ORDER BY 1')).rows).toEqual([
      { version: 1 },
      { version: 2 },
      { version: 3 },
      { version: 9 },
    ])
    // Repeated or going down: refused before touching anything.
    await expect(migrate(sql, [m1, m2, m2])).rejects.toThrow(/out of order/)
    await expect(migrate(sql, [m2, m1])).rejects.toThrow(/out of order/)
  })

  it('a database newer than the code (an applied version this code does not know) neither fails nor changes anything', async () => {
    const { sql, db } = emptyDatabase()
    await migrate(sql, [m1, m2])
    expect(await migrate(sql, [m1])).toEqual([])
    expect((await db.query('SELECT version FROM migrations')).rows).toHaveLength(2)
  })

  it('the migrations leave row-level security on and the role without extra privileges', async () => {
    const { db } = await testDatabase()
    const withRls = [
      'authorization_requests',
      'divergent_events',
      'event_aggregates',
      'events',
      'panel_attempts',
      'panel_sessions',
      'photos',
      'record_changes',
      'record_counters',
      'records',
      'remote_commands',
      'remote_users',
      'report_days',
      'restaurant_members',
      'snapshots',
    ]
    const rls = (
      await db.query<{ relname: string; relrowsecurity: boolean }>(
        'SELECT relname, relrowsecurity FROM pg_class WHERE relname = ANY($1) ORDER BY 1',
        [withRls],
      )
    ).rows
    expect(rls).toEqual(withRls.map((relname) => ({ relname, relrowsecurity: true })))
    const permissions = (
      await db.query<{ t: string; p: string }>(
        `SELECT table_name AS t, privilege_type AS p FROM information_schema.role_table_grants
         WHERE grantee = 'faro_data' AND table_schema = 'public' ORDER BY 1, 2`,
      )
    ).rows
    const src = (tableName: string) => permissions.filter((x) => x.t === tableName).map((x) => x.p)
    expect(src('events')).toEqual(['INSERT', 'SELECT'])
    expect(src('divergent_events')).toEqual(['INSERT', 'SELECT'])
    expect(src('restaurants')).toEqual(['INSERT', 'SELECT'])
    expect(src('event_aggregates')).toEqual(['INSERT', 'SELECT'])
    // Who can sign in to the panel is replaced whole with each snapshot, and old sign-in attempts
    // are cleared: the only DELETEs.
    expect(src('remote_users')).toEqual(['DELETE', 'INSERT', 'SELECT'])
    expect(src('restaurant_members')).toEqual(['DELETE', 'INSERT', 'SELECT'])
    expect(src('panel_attempts')).toEqual(['DELETE', 'INSERT', 'SELECT'])
    expect(src('account_attempts')).toEqual(['DELETE', 'INSERT', 'SELECT'])
    expect(src('accounts')).toEqual(['INSERT', 'SELECT'])
    expect(src('account_restaurants')).toEqual(['INSERT', 'SELECT'])
    expect(src('account_tickets')).toEqual(['INSERT', 'SELECT'])
    expect(src('location_copies')).toEqual(['INSERT', 'SELECT'])
    // The panel's actions (task 1.11d): never deleted.
    expect(src('remote_commands')).toEqual(['INSERT', 'SELECT'])
    expect(src('authorization_requests')).toEqual(['INSERT', 'SELECT'])
    // The restaurant's data (task 1.11b): records change in place, their history is only added.
    expect(src('records')).toEqual(['INSERT', 'SELECT'])
    expect(src('record_changes')).toEqual(['INSERT', 'SELECT'])
    expect(src('record_counters')).toEqual(['INSERT', 'SELECT'])
    expect(src('photos')).toEqual(['INSERT', 'SELECT'])
    // The business days' report summaries (task 1.11c-3): recomputed, never deleted.
    expect(src('report_days')).toEqual(['INSERT', 'SELECT'])
    // The orders still to be taken from the stock (task 2.3): a note, deleted once it is done.
    expect(src('stock_queue')).toEqual(['DELETE', 'INSERT', 'SELECT'])
    // Faro's own settings (the support number): changed in place, never deleted.
    expect(src('faro_settings')).toEqual(['INSERT', 'SELECT'])
    // The hubs are read by column: never the credential fingerprint.
    expect(src('hubs')).toEqual(['INSERT'])
    expect(src('migrations')).toEqual([])
    for (const t of permissions.filter(
      (x) =>
        ![
          'remote_users',
          'restaurant_members',
          'panel_attempts',
          'account_attempts',
          'stock_queue',
        ].includes(x.t),
    ))
      expect(['DELETE', 'TRUNCATE']).not.toContain(t.p)
    // UPDATE only on the columns the API changes.
    const columns = (
      await db.query<{ t: string; c: string }>(
        `SELECT table_name AS t, column_name AS c FROM information_schema.column_privileges
         WHERE grantee = 'faro_data' AND privilege_type = 'UPDATE' ORDER BY 1, 2`,
      )
    ).rows.map((r) => `${r.t}.${r.c}`)
    expect(columns).toEqual([
      'account_attempts.blocked_until',
      'account_attempts.failures',
      'account_attempts.last_failure_at',
      'account_restaurants.confirmed_at',
      'account_restaurants.revoked_at',
      'account_restaurants.source',
      'account_restaurants.user_id',
      'account_tickets.hub_id',
      'account_tickets.used_at',
      'accounts.must_change_password',
      'accounts.name',
      'accounts.password_changed_at',
      'accounts.password_hash',
      'authorization_requests.decided_at',
      'authorization_requests.decided_by',
      'authorization_requests.decided_by_name',
      'authorization_requests.reason',
      'authorization_requests.status',
      'authorization_requests.updated_at',
      'faro_settings.updated_at',
      'faro_settings.value',
      'hubs.contiguous_sequence',
      'hubs.credential_hash',
      'hubs.hub_max_sequence',
      'hubs.last_seen_at',
      'hubs.revoked_at',
      'hubs.stock_missed_from',
      'location_copies.content',
      'location_copies.fingerprint',
      'location_copies.hub_id',
      'location_copies.uploaded_at',
      'panel_attempts.blocked_until',
      'panel_attempts.failures',
      'panel_attempts.last_failure_at',
      'panel_sessions.last_used_at',
      'panel_sessions.revoked_at',
      'record_counters.version',
      'records.content',
      'records.location_id',
      'records.updated_at',
      'records.version',
      'registration_codes.hub_id',
      'registration_codes.used_at',
      'remote_commands.finished_at',
      'remote_commands.hub_id',
      'remote_commands.message',
      'remote_commands.reason',
      'remote_commands.status',
      'report_days.computed_at',
      'report_days.computed_version',
      'report_days.summary',
      'report_days.summary_format',
      'report_days.version',
      'snapshots.content',
      'snapshots.fingerprint',
      'snapshots.hub_id',
      'snapshots.uploaded_at',
      'stock_balances.average_d',
      'stock_balances.average_n',
      'stock_balances.cost_sequence',
      'stock_balances.quantity',
      'stock_balances.sequence',
      'stock_balances.updated_at',
      'stock_balances.value',
      'stock_queue.attempts',
      'stock_queue.error',
      'stock_queue.retry_at',
    ])
  })
})

describe('an applied migration is not edited', () => {
  it('changing the SQL of 1 fails with a message that explains it', async () => {
    const { sql } = emptyDatabase()
    await migrate(sql)
    await expect(migrate(sql, [{ ...m1, sql: `${m1.sql}\n-- change` }])).rejects.toThrow(
      /Migration 1 .* changed after it was applied/,
    )
  })

  it('even an extra space counts as a change', async () => {
    const { sql } = emptyDatabase()
    await migrate(sql)
    await expect(migrate(sql, [{ ...m1, sql: `${m1.sql} ` }])).rejects.toThrow(
      /changed after it was applied/,
    )
  })

  it('on detecting the edit it applies none of the new migrations that come with it', async () => {
    const { sql, db } = emptyDatabase()
    await migrate(sql, [m1])
    await expect(migrate(sql, [{ ...m1, sql: `${m1.sql}\n-- change` }, m2])).rejects.toThrow(
      /changed after it was applied/,
    )
    expect(await sqlTables(db)).not.toContain('thing')
    expect((await db.query('SELECT version FROM migrations')).rows).toHaveLength(1)
  })

  it('editing an applied one in the middle also fails', async () => {
    const { sql } = emptyDatabase()
    await migrate(sql, [m1, m2, m3])
    await expect(migrate(sql, [m1, { ...m2, sql: `${m2.sql} -- x` }, m3])).rejects.toThrow(
      /Migration 2 .* changed/,
    )
  })

  it('changing only the name is not an edit of the SQL', async () => {
    const { sql } = emptyDatabase()
    await migrate(sql)
    await expect(migrate(sql, [{ ...m1, name: 'other_name' }])).resolves.toEqual([])
  })

  it('the fingerprint changes with any character, accents included', () => {
    expect(sqlFingerprint('a')).not.toBe(sqlFingerprint('b'))
    expect(sqlFingerprint('é')).not.toBe(sqlFingerprint('e'))
    expect(sqlFingerprint('a b')).not.toBe(sqlFingerprint('a  b'))
    expect(sqlFingerprint('x')).toBe(sqlFingerprint('x'))
    expect(sqlFingerprint('')).toMatch(/^[0-9a-f]{16}$/)
  })
})

describe('numbering', () => {
  const untouched = async (list: CloudMigration[]) => {
    const { sql, db } = emptyDatabase()
    await expect(migrate(sql, list)).rejects.toThrow(/numbered 1, 2, 3/)
    // It failed before touching the database: not even the migrations registry exists.
    expect(await sqlTables(db)).toEqual([])
  }

  // A gap is allowed: branches developed at the same time take their own numbers (task 1.11b).
  it('a gap (1 and 3) applies both, and the missing one is applied when it arrives', async () => {
    const { sql, db } = emptyDatabase()
    const later: CloudMigration = {
      version: 3,
      name: 'later',
      sql: 'CREATE TABLE later (x integer);',
    }
    expect(await migrate(sql, [m1, later])).toEqual([1, 3])
    expect(await migrate(sql, [m1, m2, later])).toEqual([2])
    expect(await sqlTables(db)).toEqual(expect.arrayContaining(['later', 'thing']))
    expect(await migrate(sql, [m1, m2, later])).toEqual([])
  })
  it('starting at 2 fails', () => untouched([{ ...m2, version: 2 }]))
  it('repeating a version (1 and 1) fails', () => untouched([m1, { ...m2, version: 1 }]))
  it('a swapped order (2 and 1) fails', () => untouched([{ ...m2 }, m1]))
  it('starting at 0 fails', () => untouched([{ ...m1, version: 0 }]))
  it('a negative or decimal version fails', async () => {
    await untouched([{ ...m1, version: -1 }])
    await untouched([{ ...m1, version: 1.5 }])
  })

  it('an empty list does nothing and does not fail', async () => {
    const { sql } = emptyDatabase()
    await expect(migrate(sql, [])).resolves.toEqual([])
  })
})

describe('a failing migration', () => {
  it('is rolled back entirely: neither its tables nor its registry row', async () => {
    const { sql, db } = emptyDatabase()
    await migrate(sql, [m1])
    const broken: CloudMigration = {
      version: 2,
      name: 'broken',
      sql: 'CREATE TABLE a (x integer); CREATE TABLE b (x integer); SELECT esto_no_existe();',
    }
    await expect(migrate(sql, [m1, broken])).rejects.toThrow()
    expect(await sqlTables(db)).not.toContain('a')
    expect(await sqlTables(db)).not.toContain('b')
    expect((await db.query('SELECT version FROM migrations')).rows).toHaveLength(1)
    // Once fixed, the same version applies without trouble.
    expect(await migrate(sql, [m1, m2])).toEqual([2])
  })

  it('the ones before the failing one stay applied', async () => {
    const { sql, db } = emptyDatabase()
    const broken: CloudMigration = { version: 3, name: 'broken', sql: 'SELECT esto_no_existe();' }
    await expect(migrate(sql, [m1, m2, broken])).rejects.toThrow()
    expect((await db.query('SELECT version FROM migrations ORDER BY 1')).rows).toEqual([
      { version: 1 },
      { version: 2 },
    ])
  })
})
