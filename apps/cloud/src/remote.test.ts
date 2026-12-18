import {
  type AuthorizationRequest,
  CHANNEL_REVOKED,
  newId,
  REMOTE_AUTHORIZATION_TTL_MS,
  type RemoteCommand,
} from '@pos/core'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { type ApiEnv, handle } from './api'
import { HUB_HEADER, hubTag } from './hub-channel-protocol'
import { type LiveRooms, roomOf } from './live-protocol'
import { EXPIRY_GRACE_MS } from './remote'
import { type Channels, realChannels } from './testing/channels'
import { type FakeSocket, type RuntimeResponse, stubRuntime } from './testing/durable-object'
import { panelRequest, putSnapshot } from './testing/panel'
import { person, publish, signInAs } from './testing/session'
import { ADMIN, createWorld, flatEvent, NOW, type TestHub, type World } from './testing/world'

// The panel's remote actions in the API (task 1.11d, ADR-020): the hub's channel (who opens it and
// where it lands), the commands from the panel (permissions, a location with no connection, what
// the hub answers), the waiters' remote authorization requests, revocation closing the channel and
// what the panel acts on (menu with sold-out items, staff with who is blocked). All with the
// faro_data role under row security, as in production.

let m: World
let h: TestHub
let ch: Channels
let notices: { room: string; reason: string }[]
let environment: Partial<ApiEnv>

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  stubRuntime()
  m = await createWorld()
  h = await m.newHub()
  ch = realChannels()
  notices = []
  const live: LiveRooms = {
    connect: async () => new Response(null, { status: 500 }),
    notify: async (room, reason) => void notices.push({ room, reason }),
    closeSession: async () => {},
  }
  environment = { ...ch.environment, live }
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

const room = () => roomOf(h.restaurantId, h.hub.locationId)

/** A hub request with its credential and the channels (and the live fake). */
function hubRequest(
  hub: TestHub,
  method: string,
  route: string,
  body?: unknown,
  headers: Record<string, string> = {},
) {
  return handle(
    new Request(`https://cloud.faro.test${route}`, {
      method,
      headers: {
        authorization: `Bearer ${hub.credential}`,
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    { sql: m.sql, adminToken: ADMIN, clock: () => m.clock.now, ...environment },
  )
}

/** The hub opens its channel; returns its socket in the Durable Object. */
async function openChannel(hub = h): Promise<FakeSocket> {
  const r = (await hubRequest(hub, 'GET', '/v1/hubs/channel', undefined, {
    upgrade: 'websocket',
  })) as unknown as RuntimeResponse
  expect(r.status).toBe(101)
  const sockets = ch.sockets(roomOf(hub.restaurantId, hub.hub.locationId))
  return sockets.at(-1) as FakeSocket
}

async function signedIn(permissions: string[], name = 'Dueña') {
  const p = person(['remote_access', ...permissions], name)
  await publish(m, h, [p])
  return { p, cookie: await signInAs(m, h, p) }
}

const panel = (method: string, route: string, cookie: string, body?: unknown) =>
  panelRequest(m, method, route, { cookie, body }, environment)

const commandsSent = (s: FakeSocket) =>
  s.sent.map((x) => JSON.parse(x)).filter((x) => x.type === 'command') as {
    command: RemoteCommand
  }[]

function request(overrides: Partial<AuthorizationRequest> = {}): AuthorizationRequest {
  return {
    id: newId(),
    action: 'void_sent_item',
    aggregate_id: newId(),
    summary: {
      table: 'Mesa 4',
      order_number: 12,
      product: 'Aperol Spritz',
      quantity: 1,
      amount: 32000,
      reason: 'Se equivocó de mesa',
    },
    requested_by: { user_id: newId(), name: 'Luis' },
    device_name: 'Celular de Luis',
    created_at: NOW.toISOString(),
    expires_at: new Date(NOW.getTime() + REMOTE_AUTHORIZATION_TTL_MS).toISOString(),
    status: 'pending',
    decided_by: null,
    decided_at: null,
    reason: null,
    ...overrides,
  }
}

describe('the hub channel', () => {
  it('only a registered hub opens it, into its own location’s object, with the hub the Worker checked', async () => {
    expect((await m.request('GET', '/v1/hubs/channel')).status).toBe(426)
    const anonymous = await handle(
      new Request('https://cloud.faro.test/v1/hubs/channel', { headers: { upgrade: 'websocket' } }),
      { sql: m.sql, ...environment },
    )
    expect(anonymous.status).toBe(401)
    // A made-up hub id in the handshake is replaced by the real one.
    const r = (await hubRequest(h, 'GET', '/v1/hubs/channel', undefined, {
      upgrade: 'websocket',
      [HUB_HEADER]: newId(),
    })) as unknown as RuntimeResponse
    expect(r.status).toBe(101)
    const s = ch.sockets(room())[0] as FakeSocket
    expect(s.tags).toEqual([hubTag(h.hub.id)])
  })

  it('without channels in the Worker the hub hears 503 and retries', async () => {
    environment = {}
    const r = await hubRequest(h, 'GET', '/v1/hubs/channel', undefined, { upgrade: 'websocket' })
    expect(r.status).toBe(503)
  })

  it('revoking the hub closes its channel', async () => {
    const s = await openChannel()
    const r = await hubRequest(
      h,
      'POST',
      '/v1/admin/hubs/revoke',
      { hub_id: h.hub.id },
      {
        authorization: `Bearer ${ADMIN}`,
      },
    )
    expect(r.status).toBe(204)
    await ch.settle()
    expect(s.closed?.code).toBe(CHANNEL_REVOKED)
    // And the revoked credential no longer opens it.
    const again = await hubRequest(h, 'GET', '/v1/hubs/channel', undefined, {
      upgrade: 'websocket',
    })
    expect(again.status).toBe(401)
  })

  it('a revoked hub whose close never reached the channel gets no command and is closed', async () => {
    const s = await openChannel()
    const { cookie } = await signedIn(['mark_product_sold_out'])
    // Revoked in Postgres; the call that closes its socket failed (or its connection had been
    // checked before and reached the object after).
    await m.db.query('UPDATE hubs SET revoked_at = $2 WHERE id = $1', [h.hub.id, NOW.toISOString()])
    const list = await (await panel('GET', '/v1/panel/actions', cookie)).json()
    expect(list.hub).toEqual({ connected: false })
    expect(s.closed?.code).toBe(CHANNEL_REVOKED)
    const r = await panel('POST', '/v1/panel/commands', cookie, {
      kind: 'product_availability',
      data: { product_id: newId(), variant_id: null, sold_out: true },
    })
    expect(r.status).toBe(409)
    expect(commandsSent(s)).toEqual([])
  })
})

describe('a blocked person in the panel (sessions before ADR-019)', () => {
  it('the hub uploads them without access: the cookie ends now and unblocking does not revive it', async () => {
    const p = person(['remote_access', 'view_reports'], 'Gerente')
    await publish(m, h, [p])
    const cookie = await signInAs(m, h, p)
    expect((await panel('GET', '/v1/panel/me', cookie)).status).toBe(200)
    // Blocked: the hub leaves them out of remote_users; unblocked: back, with no request between.
    await publish(m, h, [], environment)
    await ch.settle()
    await publish(m, h, [p], environment)
    expect((await panel('GET', '/v1/panel/me', cookie)).status).toBe(401)
    expect(await signInAs(m, h, p)).toBeTruthy()
  })
})

describe('commands from the panel', () => {
  it('a location without connection: said before trying, nothing recorded or sent', async () => {
    const { cookie } = await signedIn(['mark_product_sold_out'])
    const list = await (await panel('GET', '/v1/panel/actions', cookie)).json()
    expect(list.hub).toEqual({ connected: false })
    const r = await panel('POST', '/v1/panel/commands', cookie, {
      kind: 'product_availability',
      data: { product_id: newId(), variant_id: null, sold_out: true },
    })
    expect(r.status).toBe(409)
    expect(await r.json()).toMatchObject({
      error: 'hub_offline',
      message: 'El local no tiene conexión: no se puede aplicar ahora',
    })
    const rows = await m.db.query('SELECT 1 FROM remote_commands')
    expect(rows.rows).toHaveLength(0)
  })

  it('sold out: sent to the hub, «applied» when it answers, and every panel hears it', async () => {
    const s = await openChannel()
    const { p, cookie } = await signedIn(['mark_product_sold_out'])
    const product = newId()
    const r = await panel('POST', '/v1/panel/commands', cookie, {
      kind: 'product_availability',
      data: { product_id: product, variant_id: null, sold_out: true },
    })
    expect(r.status).toBe(201)
    const { id } = (await r.json()) as { id: string }
    await ch.settle()
    const [sent] = commandsSent(s)
    expect(sent?.command).toMatchObject({
      id,
      kind: 'product_availability',
      data: { product_id: product, variant_id: null, sold_out: true },
      by: { user_id: p.user_id, name: 'Dueña' },
    })
    expect(notices).toContainEqual({ room: room(), reason: 'actions' })
    let list = await (await panel('GET', '/v1/panel/actions', cookie)).json()
    expect(list.hub).toEqual({ connected: true })
    expect(list.commands[0]).toMatchObject({ id, status: 'sent' })

    notices = []
    const done = await hubRequest(h, 'POST', '/v1/hubs/commands/results', {
      results: [{ id, status: 'applied', reason: null, message: null }],
    })
    expect(done.status).toBe(204)
    await ch.settle()
    expect(notices).toEqual([{ room: room(), reason: 'actions' }])
    list = await (await panel('GET', '/v1/panel/actions', cookie)).json()
    expect(list.commands[0]).toMatchObject({ id, status: 'applied', reason: null })

    // The same result again changes nothing and tells nobody.
    notices = []
    await hubRequest(h, 'POST', '/v1/hubs/commands/results', {
      results: [{ id, status: 'rejected', reason: 'late', message: null }],
    })
    await ch.settle()
    expect(notices).toEqual([])
    list = await (await panel('GET', '/v1/panel/actions', cookie)).json()
    expect(list.commands[0].status).toBe('applied')
  })

  it('a rejection carries the hub’s reason; one never answered is «expired» after its time', async () => {
    await openChannel()
    const { cookie } = await signedIn(['manage_users'])
    const post = async () =>
      (await (
        await panel('POST', '/v1/panel/commands', cookie, {
          kind: 'close_sessions',
          data: { user_id: newId() },
        })
      ).json()) as { id: string; expires_at: string }
    const a = await post()
    const b = await post()
    await hubRequest(h, 'POST', '/v1/hubs/commands/results', {
      results: [
        { id: a.id, status: 'rejected', reason: 'no_user', message: 'Esa persona no existe' },
      ],
    })
    m.clock.now = new Date(Date.parse(b.expires_at) + EXPIRY_GRACE_MS + 1)
    const list = await (await panel('GET', '/v1/panel/actions', cookie)).json()
    const byId = new Map(list.commands.map((c: { id: string }) => [c.id, c]))
    expect(byId.get(a.id)).toMatchObject({
      status: 'rejected',
      reason: 'no_user',
      message: 'Esa persona no existe',
    })
    expect(byId.get(b.id)).toMatchObject({ status: 'expired' })
  })

  it('the list shows each person only the kinds of command they could send', async () => {
    await openChannel()
    const gerente = person(['remote_access', 'manage_users'], 'Gerente')
    const cocina = person(['remote_access', 'mark_product_sold_out'], 'Cocina')
    await publish(m, h, [gerente, cocina])
    const manager = { cookie: await signInAs(m, h, gerente) }
    const seller = { cookie: await signInAs(m, h, cocina) }
    const block = await panel('POST', '/v1/panel/commands', manager.cookie, {
      kind: 'block_user',
      data: { user_id: newId(), reason: 'Motivo privado' },
    })
    expect(block.status).toBe(201)
    const soldOut = await panel('POST', '/v1/panel/commands', seller.cookie, {
      kind: 'product_availability',
      data: { product_id: newId(), variant_id: null, sold_out: true },
    })
    expect(soldOut.status).toBe(201)
    const kinds = async (cookie: string) =>
      (
        (await (await panel('GET', '/v1/panel/actions', cookie)).json()).commands as {
          kind: string
        }[]
      ).map((c) => c.kind)
    expect(await kinds(manager.cookie)).toEqual(['block_user'])
    // A block's reason is not for whoever cannot manage the staff.
    expect(await kinds(seller.cookie)).toEqual(['product_availability'])
  })

  it('each command asks for its own permission; blocking needs a reason and not oneself', async () => {
    await openChannel()
    const { p, cookie } = await signedIn([])
    const sold = await panel('POST', '/v1/panel/commands', cookie, {
      kind: 'product_availability',
      data: { product_id: newId(), variant_id: null, sold_out: true },
    })
    expect(sold.status).toBe(403)
    const block = await panel('POST', '/v1/panel/commands', cookie, {
      kind: 'block_user',
      data: { user_id: newId(), reason: 'x' },
    })
    expect(block.status).toBe(403)
    const unknown = await panel('POST', '/v1/panel/commands', cookie, { kind: 'drop', data: {} })
    expect(unknown.status).toBe(400)

    const admin = await signedIn(['manage_users'], 'Admin')
    const noReason = await panel('POST', '/v1/panel/commands', admin.cookie, {
      kind: 'block_user',
      data: { user_id: p.user_id, reason: '   ' },
    })
    expect(noReason.status).toBe(400)
    expect((await noReason.json()).message).toBe('Escribe el motivo del bloqueo')
    const self = await panel('POST', '/v1/panel/commands', admin.cookie, {
      kind: 'block_user',
      data: { user_id: admin.p.user_id, reason: 'prueba' },
    })
    expect(self.status).toBe(409)
    const ok = await panel('POST', '/v1/panel/commands', admin.cookie, {
      kind: 'block_user',
      data: { user_id: p.user_id, reason: 'Dejó de trabajar aquí' },
    })
    expect(ok.status).toBe(201)
  })

  it('a POST from another origin is refused', async () => {
    await openChannel()
    const { cookie } = await signedIn(['manage_users'])
    const r = await panelRequest(
      m,
      'POST',
      '/v1/panel/commands',
      { cookie, origin: 'https://evil.test', body: { kind: 'close_sessions', data: {} } },
      environment,
    )
    expect(r.status).toBe(403)
  })

  it('a hub cannot answer for another location’s commands', async () => {
    await openChannel()
    const { cookie } = await signedIn(['manage_users'])
    const { id } = (await (
      await panel('POST', '/v1/panel/commands', cookie, {
        kind: 'close_sessions',
        data: { user_id: newId() },
      })
    ).json()) as { id: string }
    const intruder = await m.newHub()
    const r = await hubRequest(intruder, 'POST', '/v1/hubs/commands/results', {
      results: [{ id, status: 'applied', reason: null, message: null }],
    })
    expect(r.status).toBe(204)
    const list = await (await panel('GET', '/v1/panel/actions', cookie)).json()
    expect(list.commands[0].status).toBe('sent')
  })

  it('a hub that is gone (no heartbeat) makes the command «not delivered»', async () => {
    const s = await openChannel()
    const { cookie } = await signedIn(['manage_users'])
    s.closed = { code: 1006 }
    const r = await panel('POST', '/v1/panel/commands', cookie, {
      kind: 'close_sessions',
      data: { user_id: newId() },
    })
    expect(r.status).toBe(409)
  })
})

describe('remote authorization requests', () => {
  it('only whoever can authorize remotely sees them; a decision goes down the channel', async () => {
    const s = await openChannel()
    const waiter = person([], 'Luis')
    const authorizer = person(['remote_access', 'authorize_remotely'], 'Ana')
    const viewer = person(['remote_access'], 'Pedro')
    await publish(m, h, [waiter, authorizer, viewer])
    const req = request({ requested_by: { user_id: waiter.user_id, name: 'Luis' } })
    expect(
      (await hubRequest(h, 'POST', '/v1/hubs/authorization-requests', { requests: [req] })).status,
    ).toBe(204)
    await ch.settle()
    expect(notices).toContainEqual({ room: room(), reason: 'actions' })

    const viewerCookie = await signInAs(m, h, viewer)
    expect((await (await panel('GET', '/v1/panel/actions', viewerCookie)).json()).requests).toEqual(
      [],
    )
    const cookie = await signInAs(m, h, authorizer)
    const list = await (await panel('GET', '/v1/panel/actions', cookie)).json()
    expect(list.requests).toHaveLength(1)
    expect(list.requests[0]).toMatchObject({
      id: req.id,
      action: 'void_sent_item',
      status: 'pending',
      summary: { table: 'Mesa 4', product: 'Aperol Spritz', amount: 32000 },
      requested_by: { name: 'Luis' },
    })

    const denied = await panel('POST', '/v1/panel/commands', viewerCookie, {
      kind: 'authorization_decision',
      data: { request_id: req.id, approve: true, reason: null },
    })
    expect(denied.status).toBe(403)
    const yes = await panel('POST', '/v1/panel/commands', cookie, {
      kind: 'authorization_decision',
      data: { request_id: req.id, approve: true, reason: null },
    })
    expect(yes.status).toBe(201)
    // A second tap while the first is on its way does not send two.
    const twice = await panel('POST', '/v1/panel/commands', cookie, {
      kind: 'authorization_decision',
      data: { request_id: req.id, approve: false, reason: 'no' },
    })
    expect(twice.status).toBe(409)
    expect(commandsSent(s).map((c) => c.command.kind)).toEqual(['authorization_decision'])

    // The hub approves and uploads the request decided: it stays decided.
    const decided = {
      ...req,
      status: 'approved' as const,
      decided_by: { user_id: authorizer.user_id, name: 'Ana' },
      decided_at: NOW.toISOString(),
    }
    await hubRequest(h, 'POST', '/v1/hubs/authorization-requests', { requests: [decided] })
    await hubRequest(h, 'POST', '/v1/hubs/authorization-requests', {
      requests: [{ ...req, status: 'canceled' }],
    })
    const after = await (await panel('GET', '/v1/panel/actions', cookie)).json()
    expect(after.requests[0]).toMatchObject({
      status: 'approved',
      decided_by: { user_id: authorizer.user_id, name: 'Ana' },
    })
  })

  it('whoever asked cannot authorize their own request', async () => {
    await openChannel()
    const both = person(['remote_access', 'authorize_remotely'], 'Ana')
    await publish(m, h, [both])
    const req = request({ requested_by: { user_id: both.user_id, name: 'Ana' } })
    await hubRequest(h, 'POST', '/v1/hubs/authorization-requests', { requests: [req] })
    const cookie = await signInAs(m, h, both)
    const r = await panel('POST', '/v1/panel/commands', cookie, {
      kind: 'authorization_decision',
      data: { request_id: req.id, approve: true, reason: null },
    })
    expect(r.status).toBe(409)
  })

  it('an expired request shows as expired and cannot be decided', async () => {
    await openChannel()
    const { cookie } = await signedIn(['authorize_remotely'])
    const req = request()
    await hubRequest(h, 'POST', '/v1/hubs/authorization-requests', { requests: [req] })
    m.clock.now = new Date(NOW.getTime() + REMOTE_AUTHORIZATION_TTL_MS + 1)
    vi.setSystemTime(m.clock.now)
    // The hub's heartbeat keeps the channel alive.
    const s = ch.sockets(room()).at(-1) as FakeSocket
    ch.state(room()).autoResponded.set(s, m.clock.now)
    const list = await (await panel('GET', '/v1/panel/actions', cookie)).json()
    expect(list.requests[0].status).toBe('expired')
    const r = await panel('POST', '/v1/panel/commands', cookie, {
      kind: 'authorization_decision',
      data: { request_id: req.id, approve: true, reason: null },
    })
    expect(r.status).toBe(409)
  })

  it('works for the five authorizable actions and refuses anything else', async () => {
    for (const action of [
      'void_sent_item',
      'cancel_order',
      'apply_discount',
      'comp',
      'reassign_table',
    ]) {
      const r = await hubRequest(h, 'POST', '/v1/hubs/authorization-requests', {
        requests: [request({ action })],
      })
      expect(r.status).toBe(204)
    }
    const bad = await hubRequest(h, 'POST', '/v1/hubs/authorization-requests', {
      requests: [request({ action: 'void_payment' })],
    })
    expect(bad.status).toBe(400)
    expect((await m.db.query('SELECT 1 FROM authorization_requests')).rows).toHaveLength(5)
  })

  it('another restaurant’s hub never sees or changes them (row security)', async () => {
    const req = request()
    await hubRequest(h, 'POST', '/v1/hubs/authorization-requests', { requests: [req] })
    const other = await m.newHub()
    await hubRequest(other, 'POST', '/v1/hubs/authorization-requests', {
      requests: [{ ...req, status: 'rejected', reason: 'intruso' }],
    })
    const rows = await m.db.query<{ restaurant_id: string; status: string }>(
      'SELECT restaurant_id, status FROM authorization_requests ORDER BY restaurant_id',
    )
    // The intruder's write created its own row in its own restaurant; the original stays pending.
    const mine = rows.rows.find((r) => r.restaurant_id === h.restaurantId)
    expect(mine?.status).toBe('pending')
  })
})

describe('what the panel acts on', () => {
  it('the menu with what is sold out now in the location', async () => {
    const { cookie } = await signedIn(['mark_product_sold_out'])
    const product = newId()
    const variant = newId()
    const other = newId()
    await putSnapshot(m, h, 'catalog', {
      categories: [
        {
          id: newId(),
          name: 'Spritz',
          products: [
            {
              id: product,
              name: 'Aperol',
              price: 32000,
              variants: [{ id: variant, name: 'Jarra' }],
            },
            { id: other, name: 'Hugo', price: 30000, variants: [] },
          ],
        },
      ],
    })
    const ev = (n: number, type: string, productId: string, variantId: string | null) =>
      flatEvent(n, {
        type,
        aggregate_type: 'product',
        aggregate_id: productId,
        data: { product_id: productId, variant_id: variantId },
      })
    const r = await m.request(
      'POST',
      '/v1/events',
      {
        events: [
          ev(1, 'ProductSoldOut', product, null),
          ev(2, 'ProductSoldOut', product, variant),
          ev(3, 'ProductAvailable', product, null),
          ev(4, 'ProductSoldOut', other, null),
        ],
      },
      h.credential,
    )
    expect(r.status).toBe(200)
    const menu = await (await panel('GET', '/v1/panel/menu', cookie)).json()
    expect(menu.categories[0].products.map((p: { name: string }) => p.name)).toEqual([
      'Aperol',
      'Hugo',
    ])
    expect(menu.sold_out.sort()).toEqual([`${product}:${variant}`, `${other}:`].sort())
  })

  it('the staff with who is blocked, only for whoever manages people', async () => {
    const viewer = await signedIn([])
    expect((await panel('GET', '/v1/panel/staff', viewer.cookie)).status).toBe(403)
    const { cookie, p } = await signedIn(['manage_users'], 'Admin')
    const blocked = newId()
    const screen = newId()
    await putSnapshot(m, h, 'roles', [
      { id: 'waiter', name: 'Mesero', permissions: [], active: true },
    ])
    await putSnapshot(m, h, 'people', [
      { id: p.user_id, name: 'Admin', role_id: 'waiter', active: true },
      {
        id: blocked,
        name: 'Beto',
        role_id: 'waiter',
        active: true,
        blocked: { at: NOW.toISOString(), by: p.user_id, reason: 'Llegó tomado' },
      },
      { id: screen, name: 'Cocina', role_id: 'waiter', active: true, screen: true },
      { id: newId(), name: 'Archivada', role_id: 'waiter', active: false },
    ])
    const staff = await (await panel('GET', '/v1/panel/staff', cookie)).json()
    expect(staff.people).toEqual([
      { id: p.user_id, name: 'Admin', role: 'Mesero', blocked: null },
      {
        id: blocked,
        name: 'Beto',
        role: 'Mesero',
        blocked: { at: NOW.toISOString(), by: p.user_id, by_name: 'Admin', reason: 'Llegó tomado' },
      },
    ])
  })
})
