import {
  CHANNEL_REPLACED,
  CHANNEL_REVOKED,
  COMMAND_TTL_MS,
  newId,
  type RemoteCommand,
} from '@pos/core'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HubChannel } from './hub-channel'
import { CONNECTED_WITHIN_MS, HUB_HEADER, hubTag, pendingKey } from './hub-channel-protocol'
import {
  type FakeSocket,
  FakeState,
  type RuntimeResponse,
  stubRuntime,
} from './testing/durable-object'

// The cloud → hub channel's Durable Object with a fake `ctx` (task 1.11d, ADR-020): who it accepts,
// the heartbeat without waking it, commands kept until acknowledged and sent again on reconnecting,
// expired ones dropped, revocation and a hub that is gone.

const NOW = new Date('2026-12-18T15:00:00.000Z')
let ctx: FakeState
let channel: HubChannel

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  stubRuntime()
  ctx = new FakeState()
  channel = new HubChannel(ctx, {})
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

const upgrade = (hubId: string, extra: Record<string, string> = {}) =>
  ({ headers: new Headers({ upgrade: 'websocket', [HUB_HEADER]: hubId, ...extra }) }) as Request

async function connect(hubId: string) {
  const r = (await channel.fetch(upgrade(hubId))) as unknown as RuntimeResponse
  expect(r.status).toBe(101)
  return ctx.sockets.at(-1) as FakeSocket
}

function command(overrides: Partial<RemoteCommand> = {}): RemoteCommand {
  return {
    id: newId(),
    kind: 'close_sessions',
    data: { user_id: newId() },
    by: { user_id: newId(), name: 'Ana' },
    issued_at: new Date().toISOString(),
    expires_at: new Date(Date.now() + COMMAND_TTL_MS).toISOString(),
    ...overrides,
  }
}

const messages = (s: FakeSocket) => s.sent.map((m) => JSON.parse(m))

describe('HubChannel', () => {
  it('answers «ping» with «pong» without waking and uses no timers', () => {
    expect(ctx.autoResponse).toEqual({ request: 'ping', response: 'pong' })
  })

  it('accepts only an upgrade with the hub the Worker checked, tagged with it', async () => {
    const hub = newId()
    const s = await connect(hub)
    expect(s.tags).toEqual([hubTag(hub)])
    expect(s.attachment).toEqual({ hubId: hub, connectedAt: NOW.getTime() })
    const plain = { headers: new Headers({}) } as Request
    expect(((await channel.fetch(plain)) as unknown as RuntimeResponse).status).toBe(426)
    expect(((await channel.fetch(upgrade('x'))) as unknown as RuntimeResponse).status).toBe(400)
  })

  it('a reconnect replaces the old socket of the location (one register PC)', async () => {
    const hub = newId()
    const old = await connect(hub)
    const fresh = await connect(hub)
    expect(old.closed?.code).toBe(CHANNEL_REPLACED)
    expect(fresh.closed).toBeNull()
  })

  it('without a hub nothing is stored and the panel hears «not delivered»', async () => {
    expect(await channel.status()).toEqual({ connected: false })
    expect(await channel.send(command())).toEqual({ delivered: false })
    expect(ctx.storage.data.size).toBe(0)
  })

  it('a hub whose heartbeat stopped counts as gone, even with its socket open', async () => {
    const s = await connect(newId())
    expect(await channel.status()).toEqual({ connected: true })
    vi.setSystemTime(NOW.getTime() + CONNECTED_WITHIN_MS - 1)
    expect(await channel.status()).toEqual({ connected: true })
    vi.setSystemTime(NOW.getTime() + CONNECTED_WITHIN_MS + 1)
    expect(await channel.status()).toEqual({ connected: false })
    // A recent «pong» from the auto-response keeps it alive.
    ctx.autoResponded.set(s, new Date())
    expect(await channel.status()).toEqual({ connected: true })
    expect((await channel.send(command())).delivered).toBe(true)
  })

  it('sends the command, keeps it until the ack, and forgets it after', async () => {
    const s = await connect(newId())
    const c = command()
    expect(await channel.send(c)).toEqual({ delivered: true })
    expect(messages(s)).toEqual([{ type: 'command', command: c }])
    expect(await ctx.storage.get(pendingKey(c.id))).toEqual(c)
    await channel.webSocketMessage(s, JSON.stringify({ type: 'ack', id: c.id }))
    expect(ctx.storage.data.size).toBe(0)
    expect(s.closed).toBeNull()
  })

  it('a reconnecting hub gets again what it did not acknowledge, after the object woke up', async () => {
    const hub = newId()
    const first = await connect(hub)
    const a = command()
    const b = command()
    await channel.send(a)
    await channel.send(b)
    await channel.webSocketMessage(first, JSON.stringify({ type: 'ack', id: a.id }))
    // The connection drops; the runtime evicts the object; the hub comes back.
    first.closed = { code: 1006 }
    channel = new HubChannel(ctx, {})
    const second = await connect(hub)
    await channel.webSocketMessage(second, JSON.stringify({ type: 'hello' }))
    expect(messages(second)).toEqual([{ type: 'welcome' }, { type: 'command', command: b }])
  })

  it('an expired pending command is dropped instead of sent again', async () => {
    const hub = newId()
    const first = await connect(hub)
    const c = command()
    await channel.send(c)
    first.closed = { code: 1006 }
    vi.setSystemTime(NOW.getTime() + COMMAND_TTL_MS + 1)
    const second = await connect(hub)
    await channel.webSocketMessage(second, JSON.stringify({ type: 'hello' }))
    expect(messages(second)).toEqual([{ type: 'welcome' }])
    expect(ctx.storage.data.size).toBe(0)
  })

  it('a malformed command is not stored or sent', async () => {
    const s = await connect(newId())
    const bad = command({ kind: 'block_user', data: { user_id: newId() } })
    expect(await channel.send(bad)).toEqual({ delivered: false })
    expect(s.sent).toEqual([])
  })

  it('anything else the hub sends closes its socket with 1008', async () => {
    for (const m of ['{"type":"result"}', 'no-json', '{"type":"ack","id":"x"}']) {
      const s = await connect(newId())
      await channel.webSocketMessage(s, m)
      expect(s.closed?.code).toBe(1008)
    }
  })

  it('revoking the hub closes its socket with 4403 and drops what was pending', async () => {
    const hub = newId()
    const s = await connect(hub)
    await channel.send(command())
    expect(await channel.closeHub(hub)).toBe(1)
    expect(s.closed?.code).toBe(CHANNEL_REVOKED)
    expect(ctx.storage.data.size).toBe(0)
    expect(await channel.status()).toEqual({ connected: false })
  })

  it('closeHub of another hub leaves the location’s socket alone', async () => {
    const s = await connect(newId())
    expect(await channel.closeHub(newId())).toBe(0)
    expect(s.closed).toBeNull()
  })

  it('a replacing PC closes every other hub’s socket', async () => {
    const old = await connect(newId())
    const replacement = newId()
    expect(await channel.closeOthers(replacement)).toBe(1)
    expect(old.closed?.code).toBe(CHANNEL_REVOKED)
    const fresh = await connect(replacement)
    expect(await channel.closeOthers(replacement)).toBe(0)
    expect(fresh.closed).toBeNull()
  })

  it('a broken socket does not throw when sending', async () => {
    const s = await connect(newId())
    s.broken = true
    expect((await channel.send(command())).delivered).toBe(true)
  })
})
