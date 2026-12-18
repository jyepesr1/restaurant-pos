import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { handle } from '@pos/cloud/api'
import { ADMIN, createWorld, type World } from '@pos/cloud/testing'
import { applyMigrations, type SqliteDatabase } from '@pos/db'
import { openDatabase } from '@pos/db/node'
import type { Connection } from '@pos/sync'
import { SqliteStore } from '@pos/sync/sqlite'
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import { Attempts } from '../access/attempts'
import { passwordMatches } from '../access/secrets'
import { AccessService } from '../access/service'
import { setupAccess } from '../access/setup'
import { CloudConnection } from '../cloud/connection'
import { historyFrom } from '../cloud/copy'
import { readLink } from '../cloud/link'
import { readSnapshots } from '../cloud/snapshots'
import { prepareSync } from '../startup'
import { PENDING_FILE, SetupCloud } from './install'
import { createSetupServer } from './server'

// Installing a register PC from the cloud (task 1.12, ADR-018), end to end: a hub with its
// restaurant uploads its events and its location's copy to the real cloud API (on embedded
// Postgres); an empty hub signs in with the owner's account, replaces it and operates the same.

let cloud: World
beforeAll(async () => {
  cloud = await createWorld()
})

const folders: string[] = []
afterEach(() => {
  for (const f of folders.splice(0)) rmSync(f, { recursive: true, force: true })
})
const folder = () => {
  const dir = mkdtempSync(join(tmpdir(), 'hub-setup-'))
  folders.push(dir)
  return dir
}

const URL_CLOUD = 'https://cloud.faro.test'
const state = { up: true }
const fetchCloud: typeof fetch = async (input, init) => {
  if (!state.up) throw new TypeError('fetch failed')
  return handle(new Request(String(input), init), {
    sql: cloud.sql,
    adminToken: ADMIN,
    clock: () => cloud.clock.now,
  })
}

async function admin(route: string, body: unknown) {
  const r = await fetchCloud(`${URL_CLOUD}${route}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${ADMIN}`, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  return (await r.json()) as Record<string, unknown>
}

/** The restaurant's current register PC, connected to the cloud, with two open orders. */
async function oldPc() {
  const m = setupAccess()
  const dir = folder()
  const floor = prepareSync(m.db, dir, m.restaurantId, m.access)
  const register = m.pair('register')
  const session = m.signIn(register.connection, 'cashier')
  const link = floor.connect(() => {})
  link.receive({
    type: 'hello',
    token: register.token,
    hub_instance: null,
    until: 0,
    version_app: 'test',
  })
  let batch = 0
  const openOrder = () => {
    batch += 1
    link.receive({
      type: 'push',
      batch_id: `batch-${batch}`,
      events: [
        m.event(register.connection, session, 'OrderOpened', {
          channel: 'takeout',
          table_id: null,
          guests: 0,
        }),
      ],
    })
  }
  openOrder()
  openOrder()
  const connection = new CloudConnection({
    db: m.db,
    restaurantId: m.restaurantId,
    dataDir: dir,
    instance: 'old-pc',
    url: URL_CLOUD,
    fetch: fetchCloud,
    clock: () => cloud.clock.now,
    snapshots: () => readSnapshots(m.db, m.restaurantId),
    // Since 1.11b the location's data reaches the cloud this way (the copy merges into records).
    records: {},
  })
  await cloud.cloud.createRestaurant({ id: m.restaurantId, name: 'La Spritzzería' })
  const code = await cloud.cloud.createCode(m.restaurantId)
  if (!code) throw new Error('no code')
  expect(await connection.register(code.code)).toEqual({ ok: true })
  const settle = async () => {
    connection.uploader.wake()
    connection.checkSnapshots()
    await new Promise((r) => setTimeout(r, 0))
    await connection.idle()
  }
  await settle()
  return { m, dir, connection, settle, openOrder }
}

/** An empty hub serving the installation screen, as the Windows service starts it. */
function newPc() {
  const db = openDatabase(':memory:')
  applyMigrations(db)
  const dir = folder()
  let installed = 0
  const app = createSetupServer({
    db,
    dataDir: dir,
    cloud: new SetupCloud({ url: URL_CLOUD, fetch: fetchCloud }),
    instance: 'new-pc',
    clock: () => cloud.clock.now,
    probe: async () => false,
    onInstalled: () => {
      installed += 1
    },
  })
  const post = async (route: string, body: unknown = {}, ip = '127.0.0.1') => {
    const r = await app.inject({
      method: 'POST',
      url: `/api/setup/${route}`,
      payload: body as object,
      remoteAddress: ip,
    })
    return { status: r.statusCode, body: r.json() as Record<string, unknown> }
  }
  return { db, dir, app, post, installed: () => installed }
}

/** The new hub's access, as `prepareAccess` opens it after the installation. */
function accessOf(db: SqliteDatabase, restaurantId: string) {
  return new AccessService({
    db,
    restaurantId,
    key: Buffer.alloc(32, 9),
    attempts: new Attempts(Date.now, () => {}),
    passwordCost: 1,
  })
}

describe('installing a register PC with the Faro account', () => {
  it('replaces the location PC: the same menu, staff, PINs and open orders; the old one is revoked', async () => {
    const old = await oldPc()
    const account = await admin('/v1/admin/accounts', {
      email: 'dueno@laspritzzeria.co',
      name: 'Dueño',
      restaurant_id: old.m.restaurantId,
    })
    const temporary = String(account.temporary_password)
    const pc = newPc()

    // Before installing, only the setup answers; and only from this same PC.
    const other = await pc.app.inject({ method: 'GET', url: '/api/catalog' })
    expect(other.statusCode).toBe(503)
    expect((await pc.post('sign-in', { email: 'x@y.co', password: 'z' }, '10.0.0.5')).status).toBe(
      403,
    )

    expect(
      (await pc.post('sign-in', { email: 'dueno@laspritzzeria.co', password: 'mala-clave' }))
        .status,
    ).toBe(401)
    const first = await pc.post('sign-in', {
      email: 'Dueno@LaSpritzzeria.co ',
      password: temporary,
    })
    expect(first.status).toBe(200)
    expect(first.body).toMatchObject({ must_change_password: true, restaurants: [] })
    // Nothing is installed until the password is changed.
    const blocked = await pc.post('install', {
      restaurant_id: old.m.restaurantId,
      location_id: old.m.restaurantId,
      replace: true,
    })
    expect(blocked.status).toBe(409)
    const changed = await pc.post('password', { password: 'clave-del-dueno' })
    expect(changed.status).toBe(200)
    const places = changed.body.restaurants as {
      id: string
      locations: { id: string; ready: boolean; hub: { name: string } | null }[]
    }[]
    expect(places).toHaveLength(1)
    const location = places[0]?.locations[0]
    expect(location).toMatchObject({ ready: true })
    expect(location?.hub).not.toBeNull()
    // The browser never gets the cloud's ticket.
    expect(JSON.stringify(changed.body)).not.toMatch(/ticket/)

    const choice = { restaurant_id: old.m.restaurantId, location_id: location?.id }
    const asked = await pc.post('install', { ...choice, replace: false })
    expect(asked.status).toBe(409)
    expect(asked.body).toMatchObject({
      error: 'location_has_hub',
      hub: { name: expect.any(String) },
    })
    expect(pc.installed()).toBe(0)

    const done = await pc.post('install', { ...choice, replace: true })
    expect(done.status).toBe(200)
    expect(done.body).toMatchObject({
      restaurant: 'La Spritzzería',
      newRestaurant: false,
      admin: null,
      printersDown: [],
    })
    await new Promise((r) => setImmediate(r))
    expect(pc.installed()).toBe(1)

    // The same rows as the old PC, devices aside. Since 1.11b the copy is built from the cloud's
    // records: the versions are the cloud's (the new PC goes on from its counter).
    const rows = (db: SqliteDatabase, sql: string) =>
      db
        .prepare(sql)
        .all()
        .map(({ version: _v, ...row }) => row)
    for (const table of ['products', 'users', 'roles', 'role_permissions', 'dining_tables']) {
      const sql = `SELECT * FROM ${table} ORDER BY id`
      expect(rows(pc.db, sql)).toEqual(rows(old.m.db, sql))
    }
    const credentials = 'SELECT * FROM user_credentials ORDER BY user_id, pin_generated_at'
    expect(rows(pc.db, credentials)).toEqual(rows(old.m.db, credentials))
    expect(rows(pc.db, 'SELECT * FROM devices')).toEqual([])
    expect(historyFrom(pc.db, old.m.restaurantId)).not.toBeNull()
    expect(readLink(pc.dir)?.credential).toBeTruthy()

    // The same PINs and passwords work on the new PC (they are verifiers, not this PC's key).
    const access = accessOf(pc.db, old.m.restaurantId)
    // The admin signs in with their email from the new PC's browser: the hub registers it.
    const paired = access.signIn(
      {
        email: old.m.people.admin.email as string,
        password: old.m.people.admin.password as string,
      },
      null,
      '10.0.0.9',
    )
    if (!paired.ok || !paired.device) throw new Error(paired.ok ? 'no device' : paired.message)
    const connection = access.authenticate(paired.device.token) as Connection
    expect(access.startSession(connection, old.m.people.waiter.pin).ok).toBe(true)
    expect(
      access.signIn(
        { email: 'carlos@spritz.test', password: 'clave-de-carlos' },
        connection,
        '10.0.0.9',
      ).ok,
    ).toBe(true)

    // The open orders were rebuilt from the cloud's events.
    const store = new SqliteStore(pc.db, old.m.restaurantId)
    expect(store.maxSequence()).toBe(new SqliteStore(old.m.db, old.m.restaurantId).maxSequence())
    expect(store.eventsSince(0, 100).map((e) => e.id)).toEqual(
      new SqliteStore(old.m.db, old.m.restaurantId).eventsSince(0, 100).map((e) => e.id),
    )

    // The old PC is revoked (it learns it on its next upload, which the cloud refuses); the new one
    // uploads right after where it left off.
    old.openOrder()
    await old.settle()
    expect(old.connection.status().state).toBe('revoked')
    const floor = prepareSync(pc.db, pc.dir, old.m.restaurantId, access)
    const session = access.signIn(
      { email: 'carlos@spritz.test', password: 'clave-de-carlos' },
      connection,
      '10.0.0.9',
    )
    if (!session.ok) throw new Error(session.message)
    const device = floor.connect(() => {})
    device.receive({
      type: 'hello',
      token: paired.device.token,
      hub_instance: null,
      until: 0,
      version_app: 'test',
    })
    device.receive({
      type: 'push',
      batch_id: 'new-1',
      events: [
        old.m.event(
          connection,
          session,
          'OrderOpened',
          { channel: 'takeout', table_id: null, guests: 0 },
          {
            base_sequence: store.maxSequence(),
          },
        ),
      ],
    })
    const upload = new CloudConnection({
      db: pc.db,
      restaurantId: old.m.restaurantId,
      dataDir: pc.dir,
      instance: 'new-pc',
      url: URL_CLOUD,
      fetch: fetchCloud,
      clock: () => cloud.clock.now,
    })
    upload.uploader.wake()
    await new Promise((r) => setTimeout(r, 0))
    await upload.uploader.idle()
    expect(upload.status()).toMatchObject({ state: 'up_to_date', pending: 0 })
    const [hubRow] = (
      await cloud.db.query<{ contiguous_sequence: string }>(
        'SELECT contiguous_sequence::text FROM hubs WHERE id = $1',
        [readLink(pc.dir)?.hubId],
      )
    ).rows
    expect(Number(hubRow?.contiguous_sequence)).toBe(store.maxSequence())
  })

  it('a restaurant without data starts empty, with the account holder as admin', async () => {
    const created = await admin('/v1/admin/restaurants', { name: 'Café Nuevo' })
    const restaurantId = String(created.id)
    const account = await admin('/v1/admin/accounts', {
      email: 'ana.gomez@cafe.co',
      name: 'Ana Gómez',
      restaurant_id: restaurantId,
    })
    const pc = newPc()
    await pc.post('sign-in', { email: 'ana.gomez@cafe.co', password: account.temporary_password })
    const changed = await pc.post('password', { password: 'clave-de-ana-1' })
    expect(changed.body.restaurants).toEqual([
      { id: restaurantId, name: 'Café Nuevo', slug: 'cafe-nuevo', locations: [] },
    ])
    const done = await pc.post('install', {
      restaurant_id: restaurantId,
      location_id: null,
      location_name: 'Laureles',
    })
    expect(done.status).toBe(200)
    expect(done.body).toMatchObject({
      restaurant: 'Café Nuevo',
      location: 'Laureles',
      newRestaurant: true,
      // ADR-019: her Faro account's email, no username nor PIN.
      admin: { name: 'Ana Gómez', email: 'ana.gomez@cafe.co' },
    })
    // At the register she signs in with her account's password; the hub only has its verifier.
    const row = pc.db
      .prepare(
        `SELECT username, email, pin_hash, account_link, must_change_password, password_hash
         FROM user_credentials WHERE current = 1`,
      )
      .get()
    expect(row).toMatchObject({
      username: null,
      email: 'ana.gomez@cafe.co',
      pin_hash: null,
      account_link: 'linked',
      must_change_password: 0,
    })
    expect(passwordMatches('clave-de-ana-1', String(row?.password_hash))).toBe(true)
    // The cloud linked the account to that same person in the new restaurant.
    const [link] = await cloud.sql.query<{ user_id: string; confirmed: boolean }>(
      `SELECT ar.user_id, ar.confirmed_at IS NOT NULL AS confirmed FROM account_restaurants ar
       JOIN accounts a ON a.id = ar.account_id WHERE a.email = $1`,
      ['ana.gomez@cafe.co'],
    )
    expect(link).toEqual({
      user_id: String(pc.db.prepare('SELECT user_id FROM user_credentials').get()?.user_id),
      confirmed: true,
    })
    expect(pc.db.prepare('SELECT name FROM locations').all()).toEqual([{ name: 'Laureles' }])
  })

  it('a restart right after the cloud registered it: signing in again repeats the registration', async () => {
    const created = await admin('/v1/admin/restaurants', { name: 'Café Corte' })
    const restaurantId = String(created.id)
    const account = await admin('/v1/admin/accounts', {
      email: 'luis@cafecorte.co',
      name: 'Luis',
      restaurant_id: restaurantId,
    })
    const db = openDatabase(':memory:')
    applyMigrations(db)
    const dir = folder()
    // The cloud registers the PC, but its answer never arrives (the PC lost power).
    const lost: typeof fetch = async (input, init) => {
      const r = await fetchCloud(input, init)
      if (String(input).endsWith('/v1/hubs/claim')) throw new TypeError('fetch failed')
      return r
    }
    const server = (f: typeof fetch) =>
      createSetupServer({
        db,
        dataDir: dir,
        cloud: new SetupCloud({ url: URL_CLOUD, fetch: f }),
        instance: 'pc',
        clock: () => cloud.clock.now,
        probe: async () => true,
        onInstalled: () => {},
      })
    const call = async (app: ReturnType<typeof server>, route: string, body: object = {}) => {
      const r = await app.inject({
        method: 'POST',
        url: `/api/setup/${route}`,
        payload: body,
        remoteAddress: '127.0.0.1',
      })
      return { status: r.statusCode, body: r.json() as Record<string, unknown> }
    }
    const first = server(lost)
    await call(first, 'sign-in', {
      email: 'luis@cafecorte.co',
      password: account.temporary_password,
    })
    await call(first, 'password', { password: 'clave-de-luis' })
    const cut = await call(first, 'install', {
      restaurant_id: restaurantId,
      location_id: null,
      location_name: 'Centro',
    })
    expect(cut.status).toBe(503)
    expect(db.prepare('SELECT count(*) AS n FROM restaurants').get()?.n).toBe(0)

    // After the restart the ticket is gone: the screen asks to sign in, then it goes on.
    const again = server(fetchCloud)
    const setup = await again.inject({
      method: 'GET',
      url: '/api/setup',
      remoteAddress: '127.0.0.1',
    })
    expect(setup.json()).toMatchObject({
      pending: { restaurant: 'Café Corte', sign_in: true },
      session: null,
    })
    expect((await call(again, 'resume')).body.error).toBe('invalid_ticket')
    await call(again, 'sign-in', { email: 'luis@cafecorte.co', password: 'clave-de-luis' })
    const done = await call(again, 'resume')
    expect(done.status).toBe(200)
    expect(done.body).toMatchObject({
      restaurant: 'Café Corte',
      location: 'Centro',
      newRestaurant: true,
      admin: { email: 'luis@cafecorte.co' },
    })
    // The same PC and location as the first registration: the cloud has one hub for it.
    const [hubs] = await cloud.sql.query<{ n: number }>(
      'SELECT count(*)::int AS n FROM hubs WHERE restaurant_id = $1',
      [restaurantId],
    )
    expect(hubs?.n).toBe(1)
    expect(db.prepare('SELECT count(*) AS n FROM locations').get()?.n).toBe(1)
    expect(readLink(dir)?.credential).toBeTruthy()
  })

  it('a page that reaches this PC under another name (DNS rebinding) cannot install it', async () => {
    const pc = newPc()
    const r = await pc.app.inject({
      method: 'POST',
      url: '/api/setup/sign-in',
      payload: { email: 'x@y.co', password: '12345678' },
      remoteAddress: '127.0.0.1',
      headers: { host: 'evil.example:4000' },
    })
    expect(r.statusCode).toBe(403)
    expect(r.json().error).toBe('only_here')
  })

  it('a cut while downloading leaves nothing half done, and it goes on without signing in again', async () => {
    const old = await oldPc()
    const account = await admin('/v1/admin/accounts', {
      email: 'corte@laspritzzeria.co',
      name: 'Dueño',
      restaurant_id: old.m.restaurantId,
    })
    const pc = newPc()
    await pc.post('sign-in', {
      email: 'corte@laspritzzeria.co',
      password: account.temporary_password,
    })
    const changed = await pc.post('password', { password: 'clave-del-dueno' })
    const place = (changed.body.restaurants as { locations: { id: string }[] }[])[0]
    // The internet drops right after the cloud registers this PC.
    let calls = 0
    const realFetch = fetchCloud
    const cutting: typeof fetch = async (input, init) => {
      calls += 1
      const r = await realFetch(input, init)
      if (String(input).endsWith('/v1/hubs/claim')) state.up = false
      return r
    }
    const cutPc = createSetupServer({
      db: pc.db,
      dataDir: pc.dir,
      cloud: new SetupCloud({ url: URL_CLOUD, fetch: cutting }),
      instance: 'new-pc',
      clock: () => cloud.clock.now,
      probe: async () => true,
      onInstalled: () => {},
    })
    // The session lives in the server: sign in on this one too.
    state.up = true
    await cutPc.inject({
      method: 'POST',
      url: '/api/setup/sign-in',
      payload: { email: 'corte@laspritzzeria.co', password: 'clave-del-dueno' },
      remoteAddress: '127.0.0.1',
    })
    const r = await cutPc.inject({
      method: 'POST',
      url: '/api/setup/install',
      payload: {
        restaurant_id: old.m.restaurantId,
        location_id: place?.locations[0]?.id,
        replace: true,
      },
      remoteAddress: '127.0.0.1',
    })
    expect(r.statusCode).toBe(503)
    expect(calls).toBeGreaterThan(0)
    expect(pc.db.prepare('SELECT count(*) AS n FROM restaurants').get()?.n).toBe(0)
    const setup = await cutPc.inject({
      method: 'GET',
      url: '/api/setup',
      remoteAddress: '127.0.0.1',
    })
    expect(setup.json()).toMatchObject({
      state: 'setup',
      pending: { restaurant: 'La Spritzzería' },
    })

    state.up = true
    const resumed = await pc.post('resume')
    expect(resumed.status).toBe(200)
    expect(resumed.body).toMatchObject({ restaurant: 'La Spritzzería' })
    expect(pc.db.prepare('SELECT count(*) AS n FROM products').get()?.n).toBe(
      old.m.db.prepare('SELECT count(*) AS n FROM products').get()?.n,
    )
    expect(readLink(pc.dir)?.credential).toBeTruthy()
    expect(() => rmSync(join(pc.dir, PENDING_FILE))).toThrow()
  })
})
