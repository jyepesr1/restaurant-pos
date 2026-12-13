import { createWorld, type World } from '@pos/cloud/testing'
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { cleanFolders, Net, newPc, nothingInstalled, ownerOf, richOldPc, ticketOf } from './testing'

// The installation screen answers only from this same PC (task 1.12, `FARO_SETUP=cloud`), and only
// one installation runs at a time.

let world: World
beforeAll(async () => {
  world = await createWorld()
})
beforeEach(() => {
  world.clock.now = new Date('2026-10-26T15:00:00.000Z')
})
afterEach(cleanFolders)

const REMOTE = [
  '10.0.0.5',
  '192.168.1.20',
  '172.16.0.9',
  '::ffff:10.0.0.5',
  'fe80::1',
  '127.0.0.2',
  '0.0.0.0',
  '8.8.8.8',
]
const LOCAL = ['127.0.0.1', '::1', '::ffff:127.0.0.1']
const ROUTES = ['sign-in', 'password', 'install', 'resume']

describe('only from this PC', () => {
  it('every setup route is refused from any address that is not this PC, with nothing changed', async () => {
    const net = new Net(world)
    const pc = newPc(net)
    for (const ip of REMOTE)
      for (const route of ROUTES) {
        const r = await pc.post(route, { email: 'a@b.co', password: 'x' }, ip)
        expect(r.status, `${route} from ${ip}`).toBe(403)
        expect(r.body.error).toBe('only_here')
      }
    expect(net.calls).toEqual([])
    expect(nothingInstalled(pc.db).restaurants).toBe(0)
  })

  it('this PC gets through on loopback in any of its forms', async () => {
    const net = new Net(world)
    const pc = newPc(net)
    for (const [i, ip] of LOCAL.entries()) {
      const r = await pc.post('sign-in', { email: `otro${i}@b.co`, password: 'x' }, ip)
      expect(r.status, ip).toBe(401)
    }
  })

  it('a header that says it is local does not make a remote one local', async () => {
    const net = new Net(world)
    const pc = newPc(net)
    const r = await pc.app.inject({
      method: 'POST',
      url: '/api/setup/sign-in',
      payload: { email: 'a@b.co', password: 'x' },
      remoteAddress: '10.0.0.5',
      headers: {
        'x-forwarded-for': '127.0.0.1',
        'x-real-ip': '127.0.0.1',
        forwarded: 'for=127.0.0.1',
      },
    })
    expect(r.statusCode).toBe(403)
    expect(net.calls).toEqual([])
  })

  it('a web page that points its own name at 127.0.0.1 (another Host) is refused', async () => {
    const net = new Net(world)
    const pc = newPc(net)
    for (const host of [
      'evil.example.com',
      'evil.example.com:4000',
      '127.0.0.1.evil.com',
      'localhost.evil.com',
    ]) {
      const r = await pc.app.inject({
        method: 'POST',
        url: '/api/setup/sign-in',
        payload: { email: 'a@b.co', password: 'x' },
        remoteAddress: '127.0.0.1',
        headers: { host },
      })
      expect(r.statusCode, `Host «${host}»`).toBe(403)
    }
    for (const [i, host] of [
      'localhost',
      'localhost:4000',
      '127.0.0.1:4000',
      '[::1]:4000',
    ].entries()) {
      const r = await pc.app.inject({
        method: 'POST',
        url: '/api/setup/sign-in',
        payload: { email: `nadie${i}@b.co`, password: 'x' },
        remoteAddress: '127.0.0.1',
        headers: { host },
      })
      expect(r.statusCode, `Host «${host}»`).toBe(401)
    }
  })

  it('from outside it says only that the PC is not installed: no session, no pending detail of the account', async () => {
    const net = new Net(world)
    const old = await richOldPc(world, net)
    const owner = await ownerOf(
      world,
      old.m.restaurantId,
      `l-${old.m.restaurantId}@r.co`.toLowerCase(),
    )
    const pc = newPc(net)
    expect((await pc.post('sign-in', owner)).status).toBe(200)
    const inside = await pc.state()
    expect((inside.body.session as { account: { email: string } }).account.email).toBe(
      owner.email.toLowerCase(),
    )
    const outside = await pc.call('GET', '/api/setup', undefined, '10.0.0.5')
    expect(outside.status).toBe(200)
    expect(outside.body).toMatchObject({ state: 'setup', local: false, session: null })
    expect(JSON.stringify(outside.body)).not.toContain(owner.email)
    // The rest of the hub is not there yet, from anywhere.
    for (const ip of ['127.0.0.1', '10.0.0.5']) {
      expect((await pc.call('GET', '/api/catalog', undefined, ip)).status, ip).toBe(503)
      expect((await pc.call('GET', '/api/devices', undefined, ip)).status, ip).toBe(503)
    }
    expect((await pc.call('GET', '/api/health', undefined, '10.0.0.5')).body.status).toBe('setup')
  })
})

describe('one installation at a time', () => {
  it('a second click while installing is refused, and the PC is registered once', async () => {
    const net = new Net(world)
    const old = await richOldPc(world, net)
    const owner = await ownerOf(
      world,
      old.m.restaurantId,
      `b-${old.m.restaurantId}@r.co`.toLowerCase(),
    )
    const location = (await ticketOf(world, owner.email)).restaurants[0]?.locations[0]?.id
    const pc = newPc(net)
    await pc.post('sign-in', owner)
    const body = { restaurant_id: old.m.restaurantId, location_id: location, replace: true }
    const [a, b, c] = await Promise.all([
      pc.post('install', body),
      pc.post('install', body),
      pc.post('resume'),
    ])
    const statuses = [a.status, b.status, c.status].sort()
    expect(statuses.filter((s) => s === 200)).toHaveLength(1)
    expect([a, b, c].filter((r) => r.status === 409).every((r) => r.body.error === 'busy')).toBe(
      true,
    )
    expect(pc.installed()).toBe(0) // `onInstalled` runs after the answer has left
    await new Promise((r) => setImmediate(r))
    expect(pc.installed()).toBe(1)
    const hubs = await world.db.query<{ n: number }>(
      'SELECT count(*)::int AS n FROM hubs WHERE restaurant_id = $1 AND revoked_at IS NULL',
      [old.m.restaurantId],
    )
    expect(hubs.rows[0]?.n).toBe(1)
    // Once installed, nothing else installs.
    const again = await pc.post('install', body)
    expect([401, 409]).toContain(again.status)
  })

  it('invalid data is refused before anything is asked of the cloud', async () => {
    const net = new Net(world)
    const old = await richOldPc(world, net)
    const owner = await ownerOf(
      world,
      old.m.restaurantId,
      `i-${old.m.restaurantId}@r.co`.toLowerCase(),
    )
    const pc = newPc(net)
    await pc.post('sign-in', owner)
    net.calls.length = 0
    for (const body of [
      {},
      { restaurant_id: 'corto', location_id: null },
      { restaurant_id: old.m.restaurantId },
      { restaurant_id: old.m.restaurantId, location_id: null, replace: 'si' },
      { restaurant_id: old.m.restaurantId, location_id: null, extra: 1 },
      { restaurant_id: old.m.restaurantId, location_id: null, location_name: 'x'.repeat(61) },
    ]) {
      const r = await pc.post('install', body)
      expect(r.status, JSON.stringify(body)).toBe(400)
    }
    expect(net.calls).toEqual([])
  })
})
