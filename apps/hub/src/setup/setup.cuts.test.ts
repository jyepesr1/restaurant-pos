import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { createWorld, type World } from '@pos/cloud/testing'
import { applyMigrations } from '@pos/db'
import { openDatabase } from '@pos/db/node'
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { readLink } from '../cloud/link'
import { PENDING_FILE, SetupCloud } from './install'
import { createSetupServer } from './server'
import {
  admin,
  type Call,
  cleanFolders,
  count,
  eventIds,
  type Fault,
  folder,
  Net,
  type NewPc,
  newPc,
  nothingInstalled,
  ownerOf,
  richOldPc,
  ticketOf,
  URL_CLOUD,
} from './testing'

// Cutting the internet at each step of installing a register PC from the cloud (task 1.12): signing
// in, changing the password, registering, downloading the copy and downloading the events by pages
// (more than 1000 events: two pages). After every cut nothing is half done, and going on ends with
// the same PC as an uninterrupted installation, without duplicated events.

let world: World
const NOW = new Date('2026-10-26T15:00:00.000Z')
beforeAll(async () => {
  world = await createWorld()
})
beforeEach(() => {
  world.clock.now = NOW
})
afterEach(cleanFolders)

const isClaim = (c: Call) => c.route === '/v1/hubs/claim'
const isCopy = (c: Call) => c.route === '/v1/hubs/copy'
const isEvents = (c: Call) => c.route.startsWith('/v1/hubs/events')

async function setUp(extraItems = 0) {
  const net = new Net(world)
  const old = await richOldPc(world, net, { extraItems })
  const owner = await ownerOf(world, old.m.restaurantId, `d-${old.m.restaurantId}@r.co`)
  net.reset()
  return { net, old, owner, restaurantId: old.m.restaurantId }
}

/** What the person does on the screen until the PC is installed, as long as something fails. */
async function untilInstalled(
  pc: NewPc,
  owner: { email: string; password: string },
  restaurantId: string,
  locationId: string,
  rounds = 8,
) {
  const outcomes: number[] = []
  for (let round = 0; round < rounds && pc.installed() === 0; round++) {
    const state = await pc.state()
    const pending = state.body.pending as { sign_in: boolean } | null
    // Cut while registering: it asks to sign in again (the session may be gone). Otherwise, no.
    if (state.body.session === null && (!pending || pending.sign_in)) {
      const signed = await pc.post('sign-in', owner)
      if (signed.status !== 200) {
        outcomes.push(signed.status)
        continue
      }
    }
    const r = pending
      ? await pc.post('resume')
      : await pc.post('install', {
          restaurant_id: restaurantId,
          location_id: locationId,
          replace: true,
        })
    outcomes.push(r.status)
    if (r.status === 200) await new Promise((x) => setImmediate(x))
  }
  return outcomes
}

const locationOf = async (owner: { email: string }, restaurantId: string) => {
  const me = await ticketOf(world, owner.email)
  return me.restaurants.find((r) => r.id === restaurantId)?.locations[0]?.id as string
}

describe('a cut at every request of the installation', () => {
  it('whichever request is cut, going on ends with the same PC, without duplicates', async () => {
    const { net, owner, restaurantId } = await setUp(1150)
    const locationId = await locationOf(owner, restaurantId)

    // The uninterrupted installation is the reference.
    const clean = newPc(net)
    expect(await untilInstalled(clean, owner, restaurantId, locationId)).toEqual([200])
    const requests = net.calls.map((c) => c.route.split('?')[0])
    // sign-in, claim, copy and at least two pages of events.
    expect(requests.slice(0, 3)).toEqual([
      '/v1/accounts/sign-in',
      '/v1/hubs/claim',
      '/v1/hubs/copy',
    ])
    expect(net.calls.filter(isEvents).length).toBeGreaterThanOrEqual(2)
    const total = net.calls.length
    const expected = eventIds(clean.db, restaurantId)
    expect(expected.length).toBeGreaterThan(1150)
    const userRows = clean.db.prepare('SELECT * FROM users ORDER BY id').all()
    expect(userRows.length).toBeGreaterThan(3)

    for (const fault of ['cut', 'lost_answer'] as Fault[]) {
      for (let k = 1; k <= total; k++) {
        net.reset()
        const pc = newPc(net)
        net.failNth(k, fault)
        const label = `request ${k} of ${total}, ${fault}`
        const outcomes = await untilInstalled(pc, owner, restaurantId, locationId)
        const failed = outcomes[0]
        expect(failed, `${label}: the first attempt fails and the PC goes on`).toBeDefined()
        expect(outcomes.at(-1), `${label}: it ends installed (${outcomes})`).toBe(200)
        expect(pc.installed(), label).toBe(1)
        expect(eventIds(pc.db, restaurantId), `${label}: the same events`).toEqual(expected)
        expect(pc.db.prepare('SELECT * FROM users ORDER BY id').all(), label).toEqual(userRows)
        expect(existsSync(join(pc.dir, PENDING_FILE)), `${label}: nothing pending`).toBe(false)
        expect(readLink(pc.dir)?.credential, label).toBeTruthy()
      }
    }
  }, 240_000)

  it('after a cut nothing is half installed, and it says what is pending', async () => {
    const { net, owner, restaurantId } = await setUp(1150)
    const locationId = await locationOf(owner, restaurantId)
    const pages = (c: Call) => isEvents(c) && c.route.includes('after=0')
    const cases: { name: string; when: (c: Call) => boolean; registered: boolean }[] = [
      { name: 'registering', when: isClaim, registered: false },
      { name: 'the copy', when: isCopy, registered: true },
      { name: 'the first page of events', when: pages, registered: true },
      {
        name: 'the second page of events',
        when: (c) => isEvents(c) && !pages(c),
        registered: true,
      },
    ]
    for (const c of cases) {
      net.reset()
      const pc = newPc(net)
      expect((await pc.post('sign-in', owner)).status).toBe(200)
      net.failWhen(c.when)
      const r = await pc.post('install', {
        restaurant_id: restaurantId,
        location_id: locationId,
        replace: true,
      })
      expect(r.status, c.name).toBe(503)
      expect(r.body.error, c.name).toBe('offline')
      expect(String(r.body.message), c.name).toMatch(/internet/)
      expect(nothingInstalled(pc.db), `${c.name}: nothing installed`).toEqual(
        Object.fromEntries(Object.keys(nothingInstalled(pc.db)).map((t) => [t, 0])),
      )
      // Always pending: before registering it asks to sign in again, after it goes on by itself.
      expect(existsSync(join(pc.dir, PENDING_FILE)), `${c.name}: pending`).toBe(true)
      const state = await pc.state()
      expect(state.body.pending, c.name).toMatchObject({ sign_in: !c.registered })
      expect(pc.installed(), c.name).toBe(0)
    }
  }, 120_000)

  it('the setup server restarts between the cut and going on: pending comes back, no sign-in needed', async () => {
    const { net, owner, restaurantId } = await setUp()
    const locationId = await locationOf(owner, restaurantId)
    const dir = folder()
    const dbFile = join(dir, 'pos.sqlite')
    const first = newPc(net, { dir, dbFile })
    await first.post('sign-in', owner)
    net.failWhen(isEvents)
    const r = await first.post('install', {
      restaurant_id: restaurantId,
      location_id: locationId,
      replace: true,
    })
    expect(r.status).toBe(503)
    await first.app.close()
    ;(first.db as unknown as { close(): void }).close()

    // The service starts again on the same folder.
    const second = newPc(net, { dir, dbFile })
    const state = await second.state()
    expect(state.body).toMatchObject({ state: 'setup', session: null })
    expect(state.body.pending).toMatchObject({ sign_in: false })
    const resumed = await second.post('resume')
    expect(resumed.status).toBe(200)
    expect(count(second.db, 'users')).toBeGreaterThan(0)
    expect(existsSync(join(dir, PENDING_FILE))).toBe(false)
    // It is a single registration of this PC in the cloud.
    const hubs = await world.db.query<{ n: number }>(
      'SELECT count(*)::int AS n FROM hubs WHERE restaurant_id = $1 AND revoked_at IS NULL',
      [restaurantId],
    )
    expect(hubs.rows[0]?.n).toBe(1)
  })

  it('the answer of the registration is lost and the PC restarts: signing in again repeats the same registration', async () => {
    const { net, owner, restaurantId } = await setUp()
    const locationId = await locationOf(owner, restaurantId)
    const dir = folder()
    const dbFile = join(dir, 'pos.sqlite')
    const first = newPc(net, { dir, dbFile })
    await first.post('sign-in', owner)
    net.failWhen(isClaim, 'lost_answer')
    const r = await first.post('install', {
      restaurant_id: restaurantId,
      location_id: locationId,
      replace: true,
    })
    expect(r.status).toBe(503)
    await first.app.close()
    ;(first.db as unknown as { close(): void }).close()

    const second = newPc(net, { dir, dbFile })
    expect((await second.state()).body.pending).toMatchObject({ sign_in: true })
    expect((await second.post('sign-in', owner)).status).toBe(200)
    const resumed = await second.post('resume')
    expect(resumed.status, JSON.stringify(resumed.body)).toBe(200)
    expect(count(second.db, 'users')).toBeGreaterThan(0)
    const hubs = await world.db.query<{ n: number }>(
      'SELECT count(*)::int AS n FROM hubs WHERE restaurant_id = $1 AND revoked_at IS NULL',
      [restaurantId],
    )
    expect(hubs.rows[0]?.n).toBe(1)
  })

  it('an internet that comes and goes: every other request fails and it still ends installed', async () => {
    const { net, owner, restaurantId } = await setUp(1150)
    const locationId = await locationOf(owner, restaurantId)
    const pc = newPc(net)
    // The first eight requests: the odd ones are cut.
    net.failWhen((c) => c.n <= 8 && c.n % 2 === 1, 'cut', 4)
    const outcomes = await untilInstalled(pc, owner, restaurantId, locationId, 12)
    expect(outcomes.at(-1)).toBe(200)
    expect(pc.installed()).toBe(1)
    expect(count(pc.db, 'events')).toBeGreaterThan(1150)
  }, 120_000)

  it('the whole cloud being down: every route says there is no connection and the PC stays empty', async () => {
    const { net, owner, restaurantId } = await setUp()
    const locationId = await locationOf(owner, restaurantId)
    const pc = newPc(net)
    net.up = false
    for (const [route, body] of [
      ['sign-in', owner],
      ['password', { password: 'otra-clave-123' }],
      ['install', { restaurant_id: restaurantId, location_id: locationId, replace: true }],
      ['resume', {}],
    ] as const) {
      const r = await pc.post(route, body)
      // Without a session, password and install ask to sign in; with no pending, resume has nothing.
      expect([401, 409, 503], route).toContain(r.status)
    }
    const signed = await pc.post('sign-in', owner)
    expect(signed.status).toBe(503)
    expect(signed.body.error).toBe('offline')
    expect(nothingInstalled(pc.db).restaurants).toBe(0)
    expect(await pc.state()).toMatchObject({
      body: { state: 'setup', pending: null, session: null },
    })
    // When it comes back, signing in works with no leftovers.
    net.up = true
    expect((await pc.post('sign-in', owner)).status).toBe(200)
  })
})

describe('cuts while changing the password', () => {
  it('the answer of the new password is lost: the cloud has it, and signing in again works with it', async () => {
    const created = await admin(world, '/v1/admin/restaurants', { name: 'Café Corte' })
    const restaurantId = String(created.body.id)
    const account = await admin(world, '/v1/admin/accounts', {
      email: 'corte@cafe.co',
      name: 'Ana',
      restaurant_id: restaurantId,
    })
    const net = new Net(world)
    const pc = newPc(net)
    const temporary = String(account.body.temporary_password)
    expect((await pc.post('sign-in', { email: 'corte@cafe.co', password: temporary })).status).toBe(
      200,
    )
    net.failWhen((c) => c.route === '/v1/accounts/password', 'lost_answer')
    const lost = await pc.post('password', { password: 'clave-nueva-123' })
    expect(lost.status).toBe(503)
    // The ticket was used up by the cloud: trying again with it does not work, it asks to sign in.
    const again = await pc.post('password', { password: 'clave-nueva-123' })
    expect(again.status).toBe(401)
    expect(again.body.error).toBe('invalid_ticket')
    // The temporary password no longer works, the new one does and no more changes are asked.
    expect((await pc.post('sign-in', { email: 'corte@cafe.co', password: temporary })).status).toBe(
      401,
    )
    const ok = await pc.post('sign-in', { email: 'corte@cafe.co', password: 'clave-nueva-123' })
    expect(ok.status).toBe(200)
    expect(ok.body.must_change_password).toBe(false)
  })

  it('the request is cut before reaching the cloud: the same ticket still serves to try again', async () => {
    const created = await admin(world, '/v1/admin/restaurants', { name: 'Café Corte 2' })
    const account = await admin(world, '/v1/admin/accounts', {
      email: 'corte2@cafe.co',
      name: 'Ana',
      restaurant_id: String(created.body.id),
    })
    const net = new Net(world)
    const pc = newPc(net)
    await pc.post('sign-in', { email: 'corte2@cafe.co', password: account.body.temporary_password })
    net.failWhen((c) => c.route === '/v1/accounts/password', 'cut')
    expect((await pc.post('password', { password: 'clave-nueva-123' })).status).toBe(503)
    const retry = await pc.post('password', { password: 'clave-nueva-123' })
    expect(retry.status).toBe(200)
    expect(retry.body.must_change_password).toBe(false)
  })
})

describe('answers that arrive wrong or late', () => {
  it('a request that never answers fails by timeout as no connection', async () => {
    const hanging: typeof fetch = (_input, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () =>
          reject(new DOMException('timeout', 'TimeoutError')),
        )
      })
    const cloud = new SetupCloud({ url: URL_CLOUD, fetch: hanging, timeoutMs: 1 })
    await expect(cloud.signIn('a@b.co', 'x')).rejects.toMatchObject({
      status: 503,
      code: 'offline',
    })
  })

  it('an answer that is not JSON (a proxy page) is a cloud error, not a crash', async () => {
    const html: typeof fetch = async () => new Response('<html>Bad gateway</html>', { status: 502 })
    const cloud = new SetupCloud({ url: URL_CLOUD, fetch: html })
    await expect(cloud.signIn('a@b.co', 'x')).rejects.toMatchObject({
      status: 502,
      code: 'cloud_error',
    })
    const notFound: typeof fetch = async () => new Response('', { status: 404 })
    await expect(
      new SetupCloud({ url: URL_CLOUD, fetch: notFound }).signIn('a@b.co', 'x'),
    ).rejects.toMatchObject({
      status: 404,
      message: expect.stringMatching(/todavía no tiene esta función/),
    })
  })

  describe('with a download corrupted on the way', () => {
    /** The PC installing with a fetch that rewrites the answer of the events (or the copy). */
    async function corrupt(change: (route: string, body: Record<string, unknown>) => void) {
      const { net, old, owner, restaurantId } = await setUp(1150)
      const locationId = await locationOf(owner, restaurantId)
      const reference = newPc(net)
      await untilInstalled(reference, owner, restaurantId, locationId)
      const expected = eventIds(reference.db, restaurantId)
      net.reset()
      let spoil = true
      const spoiled = new Net(world)
      const realFetch = spoiled.fetch
      const fetchWith: typeof fetch = async (input, init) => {
        const response = await realFetch(input, init)
        const url = new URL(String(input))
        if (!spoil || !/\/v1\/hubs\/(events|copy)$/.test(url.pathname)) return response
        const body = (await response.json()) as Record<string, unknown>
        change(url.pathname + url.search, body)
        return new Response(JSON.stringify(body), { status: 200 })
      }
      const dir = folder()
      const db = openDatabase(':memory:')
      applyMigrations(db)
      let installed = 0
      const app = createSetupServer({
        db,
        dataDir: dir,
        cloud: new SetupCloud({ url: URL_CLOUD, fetch: fetchWith }),
        instance: 'new-pc',
        clock: () => world.clock.now,
        probe: async () => false,
        onInstalled: () => {
          installed += 1
        },
      })
      const post = async (route: string, body: unknown = {}) => {
        const r = await app.inject({
          method: 'POST',
          url: `/api/setup/${route}`,
          payload: body as object,
          remoteAddress: '127.0.0.1',
        })
        return { status: r.statusCode, body: r.json() as Record<string, unknown> }
      }
      await post('sign-in', owner)
      const first = await post('install', {
        restaurant_id: restaurantId,
        location_id: locationId,
        replace: true,
      })
      return {
        db,
        dir,
        first,
        expected,
        old,
        installed: () => installed,
        fixCloud: () => {
          spoil = false
        },
        resume: () => post('resume'),
      }
    }

    it('an event the hub cannot save rolls back the whole import, and resuming later completes', async () => {
      const w = await corrupt((_route, body) => {
        const events = body.events as Record<string, unknown>[] | undefined
        if (events && _route.includes('after=0') && events[5]) delete events[5]?.user_id
      })
      expect(w.first.status).toBe(500)
      expect(nothingInstalled(w.db)).toEqual(
        Object.fromEntries(Object.keys(nothingInstalled(w.db)).map((t) => [t, 0])),
      )
      expect(existsSync(join(w.dir, PENDING_FILE))).toBe(true)
      expect(w.installed()).toBe(0)
      w.fixCloud()
      const resumed = await w.resume()
      expect(resumed.status).toBe(200)
      expect(eventIds(w.db, w.old.m.restaurantId)).toEqual(w.expected)
    }, 120_000)

    it('events out of order inside a page are saved in order', async () => {
      const w = await corrupt((_route, body) => {
        const events = body.events as Record<string, unknown>[] | undefined
        events?.reverse()
      })
      expect(w.first.status, JSON.stringify(w.first.body)).toBe(200)
      expect(eventIds(w.db, w.old.m.restaurantId)).toEqual(w.expected)
    }, 120_000)

    it('events repeated by the cloud are saved once, or refused with nothing half done', async () => {
      const w = await corrupt((_route, body) => {
        const events = body.events as Record<string, unknown>[] | undefined
        if (events) events.push(...events.slice(-5).map((e) => ({ ...e })))
      })
      if (w.first.status === 200) {
        expect(eventIds(w.db, w.old.m.restaurantId)).toEqual(w.expected)
      } else {
        expect(w.first.status).toBeGreaterThanOrEqual(500)
        expect(nothingInstalled(w.db).events).toBe(0)
        expect(nothingInstalled(w.db).restaurants).toBe(0)
      }
    }, 120_000)

    it('a copy without the location or the restaurant is refused, and nothing is installed', async () => {
      const w = await corrupt((_route, body) => {
        const content = body.content as { tables?: Record<string, unknown[]> } | undefined
        if (content?.tables) content.tables.locations = []
      })
      expect(w.first.status).toBe(502)
      expect(w.first.body.error).toBe('invalid_copy')
      expect(nothingInstalled(w.db).users).toBe(0)
      expect(w.installed()).toBe(0)
    }, 120_000)
  })
})
