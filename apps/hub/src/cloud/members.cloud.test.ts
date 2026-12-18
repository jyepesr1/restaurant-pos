import { handle } from '@pos/cloud/api'
import { ADMIN, createWorld, type World } from '@pos/cloud/testing'
import { newId } from '@pos/core'
import { fingerprint } from '@pos/sync'
import { beforeAll, describe, expect, it } from 'vitest'
import { setupAccess } from '../access/setup'
import { createAppServer } from '../server'
import { type MembersCloud, MembersSync } from './members'
import { readSnapshots } from './snapshots'

// The people's Faro accounts between the register PC and the real cloud API on embedded Postgres
// (task 1.15, ADR-019): what goes up, the confirmation with the Faro password through the hub's
// sign-in, a password changed in the panel coming down, and temporary passwords with and without
// internet. `members.test.ts` covers the same against a pretend cloud, with its cuts.

let cloud: World
beforeAll(async () => {
  cloud = await createWorld()
})

/** The setup's hub registered in the cloud, with its members sync, its server and internet. */
async function connected() {
  const m = setupAccess()
  // One cloud for the whole file: each hub's people get emails of their own.
  const tag = newId().slice(-8).toLowerCase()
  const carlos = `carlos.${tag}@spritz.test`
  m.access.setEmail(m.people.cashier.userId, carlos, 'clave-de-carlos')
  m.access.setEmail(m.people.manager.userId, `gloria.${tag}@spritz.test`, 'clave-de-gloria')
  m.access.setEmail(m.people.admin.userId, `admin.${tag}@spritz.test`, 'clave-del-admin')
  const net = { up: true }
  const fetchCloud: typeof fetch = async (input, init) => {
    if (!net.up) throw new TypeError('fetch failed')
    cloud.clock.now = new Date(Date.parse(m.clock()))
    return handle(new Request(String(input), init), {
      sql: cloud.sql,
      adminToken: ADMIN,
      clock: () => cloud.clock.now,
    })
  }
  await cloud.cloud.createRestaurant({ id: m.restaurantId, name: 'La Spritzzería' })
  const code = await cloud.cloud.createCode(m.restaurantId)
  if (!code) throw new Error('no code')
  const registered = await cloud.cloud.registerHub({
    code: code.code,
    restaurant_id: m.restaurantId,
    hub_id: newId(),
    location_id: String(m.db.prepare('SELECT id FROM locations').get()?.id),
    name: 'Caja',
    instance: 'i',
  })
  if (!registered.ok) throw new Error(registered.reason)
  const credential = registered.credential
  const members = new MembersSync({
    url: 'https://cloud.faro.test',
    db: m.db,
    restaurantId: m.restaurantId,
    access: m.access,
    credential: () => credential,
    fetch: fetchCloud,
    passwordCost: 4,
  })
  // The hub's server with the members sync, as main.ts wires it.
  const app = createAppServer({
    access: m.access,
    catalog: { db: m.db, restaurantId: m.restaurantId, access: m.access, members },
  })
  const post = (url: string, body: object, ip = '10.0.0.20') =>
    app.inject({ method: 'POST', url, payload: body, remoteAddress: ip })
  /** The `members` snapshot, as the hub uploads it (the panel reads the permissions there). */
  const publish = async () => {
    const content = readSnapshots(m.db, m.restaurantId).members
    const r = await fetchCloud('https://cloud.faro.test/v1/snapshots/members', {
      method: 'PUT',
      headers: { authorization: `Bearer ${credential}`, 'content-type': 'application/json' },
      body: JSON.stringify({ fingerprint: fingerprint(content), content }),
    })
    expect(r.status).toBe(204)
  }
  const link = (userId: string) =>
    m.db
      .prepare(
        'SELECT account_link, must_change_password, local_override FROM user_credentials WHERE user_id = ?',
      )
      .get(userId)
  const panel = (route: string, body: object, cookie?: string) =>
    handle(
      new Request(`https://cloud.faro.test${route}`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: 'https://cloud.faro.test',
          ...(cookie ? { cookie: `__Host-faro_panel=${cookie}` } : {}),
        },
        body: JSON.stringify(body),
      }),
      { sql: cloud.sql, clock: () => cloud.clock.now },
    )
  return { m, net, members, credential, publish, link, panel, fetchCloud, post, carlos }
}

const signInLocally = (c: Awaited<ReturnType<typeof connected>>, password: string, ip: string) =>
  c.m.access.signIn({ email: c.carlos, password }, null, ip)

describe('the people created at the register go up to Faro', () => {
  it('a new email becomes an account with the temporary password, linked here', async () => {
    const c = await connected()
    expect(c.link(c.m.people.cashier.userId)).toMatchObject({ account_link: 'pending' })
    await c.members.sync()
    expect(c.link(c.m.people.cashier.userId)).toMatchObject({
      account_link: 'linked',
      must_change_password: 1,
    })
    expect(signInLocally(c, 'clave-de-carlos', '10.0.0.1')).toMatchObject({
      ok: true,
      mustChangePassword: true,
    })
  })

  it('without internet they wait and sign in here meanwhile; when it comes back they go up', async () => {
    const c = await connected()
    c.net.up = false
    await c.members.sync()
    expect(c.link(c.m.people.cashier.userId)).toMatchObject({ account_link: 'pending' })
    expect(signInLocally(c, 'clave-de-carlos', '10.0.0.1')).toMatchObject({ ok: true })
    c.net.up = true
    await c.members.sync()
    expect(c.link(c.m.people.cashier.userId)).toMatchObject({ account_link: 'linked' })
  })

  it('an email that already had an account: only the person, with their Faro password, links it here', async () => {
    const c = await connected()
    await c.members.sync()
    const other = await connected()
    const ana = `ana.${newId().slice(-8).toLowerCase()}@spritz.test`
    other.m.access.createUser({
      name: 'Ana',
      roleId: other.m.roles.cashier,
      email: ana,
      password: 'temporal-de-ana',
    })
    await other.members.sync()
    const here = c.m.access.createUser({
      name: 'Ana',
      roleId: c.m.roles.cashier,
      email: ana,
      password: 'otra-temporal-1',
    })
    await c.members.sync()
    expect(c.link(here.userId)).toMatchObject({ account_link: 'needs_confirmation' })
    // With the temporary password of this PC she enters here (only here).
    expect(
      (await c.post('/api/sign-in', { email: ana, password: 'otra-temporal-1' })).statusCode,
    ).toBe(201)
    // With her Faro password the first try fails at once; the cloud confirms in the background…
    const first = await c.post(
      '/api/sign-in',
      { email: ana, password: 'temporal-de-ana' },
      '10.0.0.31',
    )
    expect(first.statusCode).toBe(401)
    for (let i = 0; i < 40; i++) {
      if ((c.link(here.userId) as { account_link?: string }).account_link === 'linked') break
      await new Promise((r) => setTimeout(r, 25))
    }
    expect(c.link(here.userId)).toMatchObject({ account_link: 'linked' })
    // …and from then on her Faro password works here, and the temporary one of this PC does not.
    expect(
      (await c.post('/api/sign-in', { email: ana, password: 'temporal-de-ana' }, '10.0.0.32'))
        .statusCode,
    ).toBe(201)
    expect(
      (await c.post('/api/sign-in', { email: ana, password: 'otra-temporal-1' }, '10.0.0.33'))
        .statusCode,
    ).toBe(401)
  })
})

describe('passwords that change', () => {
  it('changed in the panel: the register downloads it (x-faro-members) and closes her sessions', async () => {
    const c = await connected()
    await c.members.sync()
    // Her own password first (it was temporary), from the register, which keeps that session.
    const signedIn = signInLocally(c, 'clave-de-carlos', '10.0.0.1')
    if (!signedIn.ok || !signedIn.device) throw new Error('no sign-in')
    const connection = c.m.access.authenticate(signedIn.device.token)
    if (!connection) throw new Error('no device')
    const changed = await c.members.changePassword({
      userId: c.m.people.cashier.userId,
      current: 'clave-de-carlos',
      password: 'propia-de-carlos',
      sessionId: signedIn.sessionId,
    })
    expect(changed).toEqual({ ok: true })
    expect(c.link(c.m.people.cashier.userId)).toMatchObject({ must_change_password: 0 })
    expect(c.m.access.sessionUser(connection, signedIn)).toMatchObject({ ok: true })

    // Her role enters the panel (for this test), and the hub publishes who has an account.
    c.m.db
      .prepare(
        "INSERT INTO role_permissions (id, restaurant_id, created_at, updated_at, version, role_id, permission) VALUES (?, ?, ?, ?, 998, ?, 'remote_access')",
      )
      .run(newId(), c.m.restaurantId, c.m.clock(), c.m.clock(), c.m.roles.cashier)
    await c.publish()
    const entered = await c.panel('/v1/panel/sign-in', {
      email: c.carlos,
      password: 'propia-de-carlos',
    })
    expect(entered.status).toBe(200)
    const cookie = /__Host-faro_panel=([^;]+)/.exec(entered.headers.get('set-cookie') ?? '')?.[1]
    c.m.advance(60_000)
    cloud.clock.now = new Date(Date.parse(c.m.clock()))
    expect(
      (
        await c.panel(
          '/v1/panel/password',
          { current: 'propia-de-carlos', password: 'desde-el-panel-1' },
          cookie,
        )
      ).status,
    ).toBe(200)
    // The hub hears the new stamp in an answer of the cloud and downloads the list.
    const last = await c.fetchCloud('https://cloud.faro.test/v1/events/last', {
      headers: { authorization: `Bearer ${c.credential}` },
    })
    c.members.notice(last.headers)
    await c.members.idle()
    expect(c.m.access.sessionUser(connection, signedIn)).toMatchObject({
      code: 'invalid_session',
    })
    expect(signInLocally(c, 'propia-de-carlos', '10.0.0.2')).toMatchObject({ ok: false })
    expect(signInLocally(c, 'desde-el-panel-1', '10.0.0.3')).toMatchObject({ ok: true })
  })

  it('a temporary password from the admin: without internet only this PC; when it comes back, the Faro one', async () => {
    const c = await connected()
    await c.members.sync()
    const id = c.m.people.cashier.userId
    c.net.up = false
    expect(await c.members.resetPassword(id, 'temporal-sin-red')).toEqual({
      ok: true,
      scope: 'this_pc',
    })
    expect(c.link(id)).toMatchObject({ local_override: expect.stringMatching(/^scrypt\$/) })
    expect(signInLocally(c, 'temporal-sin-red', '10.0.0.1')).toMatchObject({
      ok: true,
      mustChangePassword: true,
    })
    // Internet comes back: the account is only here, so it becomes the Faro password.
    c.net.up = true
    await c.members.sync()
    expect(c.link(id)).toMatchObject({ local_override: null, must_change_password: 1 })
    expect(signInLocally(c, 'temporal-sin-red', '10.0.0.2')).toMatchObject({ ok: true })
    // With internet, straight to Faro.
    expect(await c.members.resetPassword(id, 'temporal-con-red')).toEqual({
      ok: true,
      scope: 'faro',
    })
    expect(signInLocally(c, 'temporal-con-red', '10.0.0.3')).toMatchObject({ ok: true })
  })
})

describe('review of 1.15 (Codex): a failed sign-in never waits for the cloud', () => {
  it('a linked account and an unknown email fail the same and at once, even if the cloud hangs', async () => {
    const m = setupAccess()
    const asked: string[] = []
    const hanging: MembersCloud = {
      refresh: (e) => {
        asked.push(e)
        return new Promise(() => {})
      },
      changePassword: async () => ({ ok: true }),
      resetPassword: async () => ({ ok: true, scope: 'faro' }),
      confirmAccount: async () => ({ ok: true, mustChange: false }),
      check: () => {},
    }
    const app = createAppServer({
      access: m.access,
      catalog: { db: m.db, restaurantId: m.restaurantId, access: m.access, members: hanging },
    })
    // Carlos's account is linked (as after the first upload).
    m.access.applyCloudPassword(m.people.cashier.userId, {
      verifier: String(
        m.db
          .prepare('SELECT password_hash FROM user_credentials WHERE user_id = ?')
          .get(m.people.cashier.userId)?.password_hash,
      ),
      changedAt: m.clock(),
      mustChange: false,
    })
    const post = (body: object, ip: string) =>
      app.inject({ method: 'POST', url: '/api/sign-in', payload: body, remoteAddress: ip })
    const linked = await post({ email: 'carlos@spritz.test', password: 'mala-clave-1' }, '10.1.0.1')
    const unknown = await post({ email: 'nadie@spritz.test', password: 'mala-clave-1' }, '10.1.0.2')
    expect(linked.statusCode).toBe(401)
    expect(linked.json()).toEqual(unknown.json())
    // The cloud is asked in the background for both: the hub does not tell them apart either.
    expect(asked.sort()).toEqual(['carlos@spritz.test', 'nadie@spritz.test'])
  })
})

describe('a captive portal (a 200 that is not JSON)', () => {
  it('is no answer: neither the upload nor the list breaks the sync, and the people stay pending', async () => {
    const m = setupAccess()
    const failures: unknown[] = []
    const portal = new MembersSync({
      url: 'https://cloud.faro.test',
      db: m.db,
      restaurantId: m.restaurantId,
      access: m.access,
      credential: () => 'credencial',
      fetch: async () => new Response('<html>Inicia sesión en el Wi-Fi</html>', { status: 200 }),
      onFailure: (e) => failures.push(e),
      passwordCost: 4,
    })
    await expect(portal.sync()).resolves.toBeUndefined()
    portal.check()
    await portal.idle()
    expect(failures).toEqual([])
    expect(
      m.db
        .prepare('SELECT account_link FROM user_credentials WHERE user_id = ?')
        .get(m.people.cashier.userId),
    ).toEqual({ account_link: 'pending' })
    // The list was not read: the next chance reads it again.
    expect(await portal.refresh('carlos@spritz.test', 'x')).toBe(false)
  })
})
