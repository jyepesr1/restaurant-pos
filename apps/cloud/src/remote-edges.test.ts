import {
  type AuthorizationRequest,
  CHANNEL_REVOKED,
  COMMAND_TTL_MS,
  newId,
  REMOTE_AUTHORIZATION_TTL_MS,
  type RemoteCommand,
} from '@pos/core'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { type ApiEnv, handle } from './api'
import { inRestaurant } from './cloud'
import { HubChannel } from './hub-channel'
import { HUB_HEADER, hubTag, pendingKey } from './hub-channel-protocol'
import { type LiveRooms, roomOf } from './live-protocol'
import { RECENT_MS } from './remote'
import { type Channels, realChannels } from './testing/channels'
import {
  type FakeSocket,
  FakeState,
  type RuntimeResponse,
  stubRuntime,
} from './testing/durable-object'
import { panelRequest } from './testing/panel'
import { person, publish, signInAs } from './testing/session'
import { ADMIN, createWorld, NOW, type TestHub, type World } from './testing/world'

// Edge cases of the panel's remote actions in the cloud (task 1.11d, ADR-020), all with the
// faro_data role under row security: two locations of one restaurant, two restaurants, results
// and requests that arrive twice or out of order, final states that never go back, and the
// channel's Durable Object with odd messages.

let m: World
let h: TestHub
let ch: Channels
let environment: Partial<ApiEnv>

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  stubRuntime()
  m = await createWorld()
  h = await m.newHub()
  ch = realChannels()
  const live: LiveRooms = {
    connect: async () => new Response(null, { status: 500 }),
    notify: async () => {},
    closeSession: async () => {},
  }
  environment = { ...ch.environment, live }
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

function hubRequest(hub: TestHub, method: string, route: string, body?: unknown, raw?: string) {
  return handle(
    new Request(`https://cloud.faro.test${route}`, {
      method,
      headers: {
        authorization: `Bearer ${hub.credential}`,
        ...(body !== undefined || raw !== undefined ? { 'content-type': 'application/json' } : {}),
      },
      body: raw ?? (body === undefined ? undefined : JSON.stringify(body)),
    }),
    { sql: m.sql, adminToken: ADMIN, clock: () => m.clock.now, ...environment },
  )
}

async function openChannel(hub: TestHub): Promise<FakeSocket> {
  const r = (await handle(
    new Request('https://cloud.faro.test/v1/hubs/channel', {
      headers: { authorization: `Bearer ${hub.credential}`, upgrade: 'websocket' },
    }),
    { sql: m.sql, clock: () => m.clock.now, ...environment },
  )) as unknown as RuntimeResponse
  expect(r.status).toBe(101)
  return ch.sockets(roomOf(hub.restaurantId, hub.hub.locationId)).at(-1) as FakeSocket
}

async function signedIn(hub: TestHub, permissions: string[], name = 'Dueña') {
  const p = person(['remote_access', ...permissions], name)
  await publish(m, hub, [p])
  return { p, cookie: await signInAs(m, hub, p) }
}

/** Several people published together (each publish replaces the location's whole list). */
async function signedInAll(hub: TestHub, who: [string[], string][]) {
  const people = who.map(([permissions, name]) => person(['remote_access', ...permissions], name))
  await publish(m, hub, people)
  return Promise.all(people.map(async (p) => ({ p, cookie: await signInAs(m, hub, p) })))
}

const keepAlive = (hub: TestHub) => {
  const room = roomOf(hub.restaurantId, hub.hub.locationId)
  const sock = ch.sockets(room).at(-1) as FakeSocket
  ch.state(room).autoResponded.set(sock, m.clock.now)
}

const panel = (method: string, route: string, cookie: string, body?: unknown) =>
  panelRequest(m, method, route, { cookie, body }, environment)

const decision = (request_id: string, approve = true) => ({
  kind: 'authorization_decision',
  data: { request_id, approve, reason: approve ? null : 'No' },
})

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
      reason: null,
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

const upload = (hub: TestHub, ...requests: AuthorizationRequest[]) =>
  hubRequest(hub, 'POST', '/v1/hubs/authorization-requests', { requests })
const rowOf = async (id: string) =>
  (
    await m.db.query<{ status: string; location_id: string; reason: string | null }>(
      'SELECT status, location_id, reason FROM authorization_requests WHERE id = $1',
      [id],
    )
  ).rows

describe('two locations of the same restaurant', () => {
  it('one location’s hub cannot answer, overwrite or see the other’s commands and requests', async () => {
    // The panel signs in to the restaurant's current location: A first, then the second location.
    const a = await signedIn(h, ['manage_users', 'authorize_remotely'])
    // The newest hub decides the location a sign-in lands in.
    m.clock.now = new Date(NOW.getTime() + 1000)
    vi.setSystemTime(m.clock.now)
    const other = await m.newHub(h.restaurantId)
    expect(other.hub.locationId).not.toBe(h.hub.locationId)
    await openChannel(h)
    const b = await signedIn(other, ['manage_users', 'authorize_remotely'], 'Otra sede')
    const sent = (await (
      await panel('POST', '/v1/panel/commands', a.cookie, {
        kind: 'close_sessions',
        data: { user_id: newId() },
      })
    ).json()) as { id: string }
    const req = request()
    await upload(h, req)

    // The other location's hub says it applied A's command and decided A's request: nothing moves.
    await hubRequest(other, 'POST', '/v1/hubs/commands/results', {
      results: [{ id: sent.id, status: 'applied', reason: null, message: null }],
    })
    await upload(other, { ...req, status: 'approved' })
    expect(await rowOf(req.id)).toEqual([
      { status: 'pending', location_id: h.hub.locationId, reason: null },
    ])
    const listA = await (await panel('GET', '/v1/panel/actions', a.cookie)).json()
    expect(listA.commands[0].status).toBe('sent')

    // And the other location's panel sees nothing of A, nor can it decide A's request.
    const listB = await (await panel('GET', '/v1/panel/actions', b.cookie)).json()
    expect(listB.commands).toEqual([])
    expect(listB.requests).toEqual([])
    await openChannel(other)
    const r = await panel('POST', '/v1/panel/commands', b.cookie, decision(req.id))
    expect(r.status).toBe(409)
    expect((await m.db.query('SELECT 1 FROM remote_commands')).rows).toHaveLength(1)
  })
})

describe('row security between restaurants', () => {
  it('a restaurant’s transaction reads and writes only its own commands and requests', async () => {
    const req = request()
    await upload(h, req)
    await openChannel(h)
    const { cookie } = await signedIn(h, ['manage_users'])
    await panel('POST', '/v1/panel/commands', cookie, {
      kind: 'close_sessions',
      data: { user_id: newId() },
    })
    const other = await m.newHub()
    const seen = await inRestaurant(m.sql, other.restaurantId, async (tx) => ({
      requests: await tx.query('SELECT id FROM authorization_requests'),
      commands: await tx.query('SELECT id FROM remote_commands'),
      mine: await tx.query('SELECT id FROM authorization_requests WHERE id = $1', [req.id]),
    }))
    expect(seen.requests).toEqual([])
    expect(seen.commands).toEqual([])
    expect(seen.mine).toEqual([])
    // Writing a row for another restaurant is refused by the policy, not silently accepted.
    await expect(
      inRestaurant(m.sql, other.restaurantId, (tx) =>
        tx.query(
          `INSERT INTO remote_commands (restaurant_id, id, location_id, kind, data, requested_by,
             requested_by_name, session_id, created_at, expires_at, status)
           VALUES ($1, $2, $3, 'close_sessions', '{}'::jsonb, $4, 'x', $5, $6, $6, 'sent')`,
          [h.restaurantId, newId(), h.hub.locationId, newId(), newId(), NOW.toISOString()],
        ),
      ),
    ).rejects.toThrow()
    // Nor can it change the other's rows.
    await inRestaurant(m.sql, other.restaurantId, (tx) =>
      tx.query("UPDATE authorization_requests SET status = 'rejected'"),
    )
    expect((await rowOf(req.id))[0]?.status).toBe('pending')
  })

  it('a decision for another restaurant’s request is «not pending» and sends nothing', async () => {
    const other = await m.newHub()
    const foreign = request()
    await upload(other, foreign)
    await openChannel(h)
    const { cookie } = await signedIn(h, ['authorize_remotely'])
    const r = await panel('POST', '/v1/panel/commands', cookie, decision(foreign.id))
    expect(r.status).toBe(409)
    expect((await m.db.query('SELECT 1 FROM remote_commands')).rows).toHaveLength(0)
  })
})

describe('results and requests that arrive twice or out of order', () => {
  it('a final state is never changed back or to another final one', async () => {
    const finals = ['approved', 'rejected', 'canceled', 'expired'] as const
    for (const first of finals) {
      const req = request()
      await upload(h, req)
      await upload(h, { ...req, status: first })
      for (const next of [...finals, 'pending' as const])
        await upload(h, { ...req, status: next, reason: 'otro' })
      expect((await rowOf(req.id))[0], first).toMatchObject({ status: first })
    }
  })

  it('a request first seen already decided is stored as such; sending it pending later changes nothing', async () => {
    const req = request({ status: 'canceled' })
    await upload(h, req)
    await upload(h, { ...req, status: 'pending' })
    expect((await rowOf(req.id))[0]?.status).toBe('canceled')
  })

  it('a batch with several requests keeps each one’s own state', async () => {
    const a = request()
    const b = request()
    await upload(h, a, b)
    await upload(h, { ...a, status: 'approved' }, b)
    expect((await rowOf(a.id))[0]?.status).toBe('approved')
    expect((await rowOf(b.id))[0]?.status).toBe('pending')
  })

  it('results: unknown ids are ignored, the known ones in the same batch still apply', async () => {
    await openChannel(h)
    const { cookie } = await signedIn(h, ['manage_users'])
    const { id } = (await (
      await panel('POST', '/v1/panel/commands', cookie, {
        kind: 'close_sessions',
        data: { user_id: newId() },
      })
    ).json()) as { id: string }
    const r = await hubRequest(h, 'POST', '/v1/hubs/commands/results', {
      results: [
        { id: newId(), status: 'applied', reason: null, message: null },
        { id, status: 'rejected', reason: null, message: 'No' },
      ],
    })
    expect(r.status).toBe(204)
    const list = await (await panel('GET', '/v1/panel/actions', cookie)).json()
    // A rejection with no reason still says it was rejected.
    expect(list.commands[0]).toMatchObject({
      status: 'rejected',
      reason: 'rejected',
      message: 'No',
    })
  })

  it('a result for a command the panel saw «not delivered» still counts (the hub did apply it)', async () => {
    const s = await openChannel(h)
    const { cookie } = await signedIn(h, ['manage_users'])
    const { id } = (await (
      await panel('POST', '/v1/panel/commands', cookie, {
        kind: 'close_sessions',
        data: { user_id: newId() },
      })
    ).json()) as { id: string }
    await m.db.query("UPDATE remote_commands SET status = 'not_delivered' WHERE id = $1", [id])
    expect(s.closed).toBeNull()
    await hubRequest(h, 'POST', '/v1/hubs/commands/results', {
      results: [{ id, status: 'applied', reason: null, message: 'Se cerró 1 sesión' }],
    })
    const list = await (await panel('GET', '/v1/panel/actions', cookie)).json()
    expect(list.commands[0]).toMatchObject({ status: 'applied', message: 'Se cerró 1 sesión' })
  })

  it('a result that comes after the panel showed «expired» still settles the command', async () => {
    await openChannel(h)
    const { cookie } = await signedIn(h, ['manage_users'])
    const { id } = (await (
      await panel('POST', '/v1/panel/commands', cookie, {
        kind: 'close_sessions',
        data: { user_id: newId() },
      })
    ).json()) as { id: string }
    m.clock.now = new Date(NOW.getTime() + COMMAND_TTL_MS + 60_000)
    let list = await (await panel('GET', '/v1/panel/actions', cookie)).json()
    expect(list.commands[0].status).toBe('expired')
    await hubRequest(h, 'POST', '/v1/hubs/commands/results', {
      results: [{ id, status: 'applied', reason: null, message: null }],
    })
    list = await (await panel('GET', '/v1/panel/actions', cookie)).json()
    expect(list.commands[0].status).toBe('applied')
  })

  it('odd bodies: empty, too many, unknown status, extra fields, huge, not JSON, no credential', async () => {
    const ok = { id: newId(), status: 'applied', reason: null, message: null }
    const bad: unknown[] = [
      { results: [] },
      { results: Array.from({ length: 101 }, () => ({ ...ok, id: newId() })) },
      { results: [{ ...ok, status: 'received' }] },
      { results: [{ ...ok, extra: 1 }] },
      { results: [{ ...ok, id: 'no-es-ulid' }] },
      { results: [ok], more: true },
      [],
    ]
    for (const body of bad)
      expect((await hubRequest(h, 'POST', '/v1/hubs/commands/results', body)).status).toBe(400)
    expect(
      (await hubRequest(h, 'POST', '/v1/hubs/commands/results', undefined, 'no json')).status,
    ).toBe(400)
    expect(
      (await hubRequest(h, 'POST', '/v1/hubs/commands/results', undefined, 'x'.repeat(300 * 1024)))
        .status,
    ).toBe(413)
    const anonymous = await handle(
      new Request('https://cloud.faro.test/v1/hubs/commands/results', {
        method: 'POST',
        body: JSON.stringify({ results: [ok] }),
      }),
      { sql: m.sql, clock: () => m.clock.now, ...environment },
    )
    expect(anonymous.status).toBe(401)
  })

  it('odd requests: a bad action, a long summary, a bad status or the wrong shape are refused whole', async () => {
    const good = request()
    const cases = [
      request({ action: 'open_cash_drawer' }),
      request({ status: 'done' as never }),
      request({ summary: { ...good.summary, product: 'x'.repeat(161) } }),
      request({ summary: { ...good.summary, amount: -1 } }),
      request({ summary: { ...good.summary, extra: 1 } as never }),
      { ...request(), id: 'no' },
    ]
    for (const c of cases) expect((await upload(h, good, c)).status).toBe(400)
    // «good» was in each batch but nothing of a refused batch is stored.
    expect(await rowOf(good.id)).toEqual([])
  })

  it('text Postgres cannot store (NUL, a broken surrogate) is a 400, not a 500', async () => {
    const nul = String.fromCharCode(0)
    const broken = '\uD800'
    for (const message of [`hola${nul}`, `mal ${broken}`])
      expect(
        (
          await hubRequest(h, 'POST', '/v1/hubs/commands/results', {
            results: [{ id: newId(), status: 'rejected', reason: 'invalid', message }],
          })
        ).status,
      ).toBe(400)
    const good = request()
    for (const product of [`Aperol${nul}`, `Aperol ${broken}`])
      expect((await upload(h, request({ summary: { ...good.summary, product } }))).status).toBe(400)
    expect(
      (await upload(h, request({ requested_by: { user_id: newId(), name: `Luis${nul}` } }))).status,
    ).toBe(400)
  })

  it('a revoked hub can no longer post results or requests', async () => {
    const r = await hubRequest(h, 'POST', '/v1/admin/hubs/revoke', { hub_id: h.hub.id })
    expect(r.status).toBe(401)
    await handle(
      new Request('https://cloud.faro.test/v1/admin/hubs/revoke', {
        method: 'POST',
        headers: { authorization: `Bearer ${ADMIN}`, 'content-type': 'application/json' },
        body: JSON.stringify({ hub_id: h.hub.id }),
      }),
      { sql: m.sql, adminToken: ADMIN, clock: () => m.clock.now, ...environment },
    )
    expect((await upload(h, request())).status).toBe(401)
    expect(
      (
        await hubRequest(h, 'POST', '/v1/hubs/commands/results', {
          results: [{ id: newId(), status: 'applied', reason: null, message: null }],
        })
      ).status,
    ).toBe(401)
  })
})

describe('decisions from the panel', () => {
  it('two answers at the very same time: only one goes to the hub', async () => {
    const s = await openChannel(h)
    const both = await signedInAll(h, [
      [['authorize_remotely'], 'Ana'],
      [['authorize_remotely'], 'Beto'],
    ])
    const a = both[0] as { cookie: string }
    const b = both[1] as { cookie: string }
    const req = request()
    await upload(h, req)
    const [x, y] = await Promise.all([
      panel('POST', '/v1/panel/commands', a.cookie, decision(req.id)),
      panel('POST', '/v1/panel/commands', b.cookie, decision(req.id, false)),
    ])
    expect([x.status, y.status].sort()).toEqual([201, 409])
    await ch.settle()
    expect(s.sent.map((x) => JSON.parse(x)).filter((x) => x.type === 'command')).toHaveLength(1)
  })

  it('if the hub rejected the answer, or it expired unanswered, the request can be answered again', async () => {
    await openChannel(h)
    const a = await signedIn(h, ['authorize_remotely'])
    const req = request()
    await upload(h, req)
    const first = (await (
      await panel('POST', '/v1/panel/commands', a.cookie, decision(req.id))
    ).json()) as {
      id: string
    }
    expect((await panel('POST', '/v1/panel/commands', a.cookie, decision(req.id))).status).toBe(409)
    await hubRequest(h, 'POST', '/v1/hubs/commands/results', {
      results: [{ id: first.id, status: 'rejected', reason: 'no_permission', message: null }],
    })
    const second = await panel('POST', '/v1/panel/commands', a.cookie, decision(req.id))
    expect(second.status).toBe(201)
    // The second never gets an answer: after its time (2 min) a third try is possible while the
    // request (5 min) is still waiting.
    m.clock.now = new Date(NOW.getTime() + COMMAND_TTL_MS + 1000)
    vi.setSystemTime(m.clock.now)
    keepAlive(h)
    expect((await panel('POST', '/v1/panel/commands', a.cookie, decision(req.id))).status).toBe(201)
  })

  it('the 5 minutes are exact: at the instant it expires the answer is refused; a tick before it goes', async () => {
    await openChannel(h)
    const a = await signedIn(h, ['authorize_remotely'])
    const req = request()
    await upload(h, req)
    const expires = Date.parse(req.expires_at)
    const hubAlive = () => {
      const sock = ch.sockets(roomOf(h.restaurantId, h.hub.locationId)).at(-1) as FakeSocket
      ch.state(roomOf(h.restaurantId, h.hub.locationId)).autoResponded.set(sock, new Date(expires))
    }
    m.clock.now = new Date(expires)
    vi.setSystemTime(m.clock.now)
    hubAlive()
    expect((await panel('POST', '/v1/panel/commands', a.cookie, decision(req.id))).status).toBe(409)
    m.clock.now = new Date(expires - 1)
    vi.setSystemTime(m.clock.now)
    hubAlive()
    expect((await panel('POST', '/v1/panel/commands', a.cookie, decision(req.id))).status).toBe(201)
  })

  it('a decision with data of the wrong shape, an unknown id or a blank rejection reason does no harm', async () => {
    await openChannel(h)
    const a = await signedIn(h, ['authorize_remotely'])
    for (const data of [
      {},
      { request_id: 'x', approve: true },
      { request_id: newId(), approve: 'si' },
    ]) {
      const r = await panel('POST', '/v1/panel/commands', a.cookie, {
        kind: 'authorization_decision',
        data,
      })
      expect(r.status).toBe(400)
    }
    expect((await panel('POST', '/v1/panel/commands', a.cookie, decision(newId()))).status).toBe(
      409,
    )
    expect((await m.db.query('SELECT 1 FROM remote_commands')).rows).toHaveLength(0)
  })

  it('a pending request nobody closed shows as expired, even older than the list’s window', async () => {
    const a = await signedIn(h, ['authorize_remotely'])
    const old = request()
    await upload(h, old)
    m.clock.now = new Date(NOW.getTime() + RECENT_MS + 60_000)
    const list = await (await panel('GET', '/v1/panel/actions', a.cookie)).json()
    expect(list.requests.map((r: { id: string; status: string }) => [r.id, r.status])).toEqual([
      [old.id, 'expired'],
    ])
  })

  it('someone with the permission in a published list who lost it no longer sees requests', async () => {
    await openChannel(h)
    const a = await signedIn(h, ['authorize_remotely'])
    await upload(h, request())
    expect(
      (await (await panel('GET', '/v1/panel/actions', a.cookie)).json()).requests,
    ).toHaveLength(1)
    // The hub publishes the list again without the permission: their open session follows it.
    await publish(m, h, [{ ...a.p, permissions: ['remote_access'] }], environment)
    const r = await panel('GET', '/v1/panel/actions', a.cookie)
    if (r.status === 200) expect((await r.json()).requests).toEqual([])
    else expect([401, 403]).toContain(r.status)
    const d = await panel('POST', '/v1/panel/commands', a.cookie, decision(newId()))
    expect([401, 403]).toContain(d.status)
  })
})

describe('the channel’s Durable Object with odd traffic', () => {
  let ctx: FakeState
  let channel: HubChannel
  const hub = newId()
  beforeEach(() => {
    ctx = new FakeState()
    channel = new HubChannel(ctx, {})
  })
  const connect = async (id = hub) => {
    const r = (await channel.fetch({
      headers: new Headers({ upgrade: 'websocket', [HUB_HEADER]: id }),
    } as Request)) as unknown as RuntimeResponse
    expect(r.status).toBe(101)
    return ctx.sockets.at(-1) as FakeSocket
  }
  const command = (n: number): RemoteCommand => ({
    id: `01ARZ3NDEKTSV4RRFFQ69G5F${String(n)
      .padStart(2, '0')
      .replace(/[0-9]/g, (d) => 'ABCDEFGHJK'[Number(d)] as string)}`,
    kind: 'close_sessions',
    data: { user_id: newId() },
    by: { user_id: newId(), name: 'Ana' },
    issued_at: new Date().toISOString(),
    expires_at: new Date(Date.now() + COMMAND_TTL_MS).toISOString(),
  })

  it('«hello» twice: each time it answers «welcome» and sends what is pending, in order', async () => {
    const s = await connect()
    const [a, b, c] = [command(1), command(2), command(3)] as [
      RemoteCommand,
      RemoteCommand,
      RemoteCommand,
    ]
    for (const x of [c, a, b]) await channel.send(x, hub)
    s.sent = []
    await channel.webSocketMessage(s, JSON.stringify({ type: 'hello' }))
    await channel.webSocketMessage(s, JSON.stringify({ type: 'hello' }))
    const types = s.sent.map((x) => JSON.parse(x))
    expect(types.map((x) => x.type)).toEqual([
      'welcome',
      'command',
      'command',
      'command',
      'welcome',
      'command',
      'command',
      'command',
    ])
    expect(types.slice(1, 4).map((x) => x.command.id)).toEqual([a.id, b.id, c.id])
  })

  it('an ack for a command it never had, or twice, changes nothing and closes nothing', async () => {
    const s = await connect()
    const c = command(1)
    await channel.send(c, hub)
    await channel.webSocketMessage(s, JSON.stringify({ type: 'ack', id: command(9).id }))
    await channel.webSocketMessage(s, JSON.stringify({ type: 'ack', id: c.id }))
    await channel.webSocketMessage(s, JSON.stringify({ type: 'ack', id: c.id }))
    expect(s.closed).toBeNull()
    expect(ctx.storage.data.size).toBe(0)
  })

  it('binary frames, a text «ping», extra fields and a socket without attachment', async () => {
    const s = await connect()
    await channel.webSocketMessage(s, 'ping')
    expect(s.sent.at(-1)).toBe('pong')
    expect(s.closed).toBeNull()
    for (const junk of [
      new ArrayBuffer(4),
      JSON.stringify({ type: 'hello', extra: 1 }),
      '[]',
      'null',
    ]) {
      const t = await connect()
      await channel.webSocketMessage(t, junk)
      expect(t.closed?.code, String(junk)).toBe(1008)
    }
    const orphan = await connect()
    orphan.attachment = null
    await channel.webSocketMessage(orphan, JSON.stringify({ type: 'hello' }))
    expect(orphan.closed?.code).toBe(1008)
  })

  it('a reserved close code from the hub is answered with a normal close', async () => {
    const s = await connect()
    await channel.webSocketClose(s, 1006, '')
    expect(s.closed?.code).toBe(1000)
    const t = await connect()
    await channel.webSocketClose(t, CHANNEL_REVOKED, 'bye')
    expect(t.closed?.code).toBe(CHANNEL_REVOKED)
  })

  it('a command sent to a location with two live sockets (replacement not yet closed) reaches the live one', async () => {
    const old = await connect()
    const fresh = await connect()
    expect(old.closed).not.toBeNull()
    await channel.send(command(1), hub)
    expect(old.sent).toEqual([])
    expect(fresh.sent).toHaveLength(1)
    expect(fresh.tags).toEqual([hubTag(hub)])
  })

  it('a command is stored under its own key so a reconnect after an eviction finds it', async () => {
    await connect()
    const c = command(1)
    await channel.send(c, hub)
    expect([...ctx.storage.data.keys()]).toEqual([pendingKey(c.id)])
  })
})
