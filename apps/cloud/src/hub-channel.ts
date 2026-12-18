import { DurableObject } from 'cloudflare:workers'
import {
  CHANNEL_PING,
  CHANNEL_PONG,
  CHANNEL_REPLACED,
  CHANNEL_REVOKED,
  type CloudToHub,
  HubToCloud,
  RemoteCommand,
} from '@pos/core'
import {
  type ChannelAttachment,
  CONNECTED_WITHIN_MS,
  HUB_HEADER,
  hubTag,
  PENDING_PREFIX,
  pendingKey,
} from './hub-channel-protocol'

// The cloud → hub channel (task 1.11d, docs/SYNC.md#camino-nube--hub-tarea-111d, ADR-020): one
// Durable Object per location, named `${restaurantId}:${locationId}`, separate from the panels'
// `PanelLive`. The location's register PC opens a WebSocket to it (outbound, no open ports) and the
// object keeps it with the Hibernation API. The panel's actions arrive as commands with an id: the
// object stores each one until the hub acknowledges it, and sends what is pending again when the
// hub reconnects. The hub answers with the result over HTTP (`POST /v1/hubs/commands/results`),
// where Postgres keeps it; this object never holds the restaurant's data, only the commands in
// flight. No alarms and no timers: they would keep it awake (docs/integraciones/cloudflare-nube-a-hub.md).

const ULID = /^[0-9A-HJKMNP-TV-Z]{26}$/

/** Close code for something the hub never sends. */
const POLICY_VIOLATION = 1008
const RESERVED_CODES = new Set([1005, 1006, 1015])

function attachmentOf(ws: HibernatableWebSocket): ChannelAttachment | null {
  try {
    const a = ws.deserializeAttachment() as Partial<ChannelAttachment> | null
    return a && typeof a.hubId === 'string' && typeof a.connectedAt === 'number'
      ? { hubId: a.hubId, connectedAt: a.connectedAt }
      : null
  } catch {
    return null
  }
}

function closeQuietly(ws: HibernatableWebSocket, code: number, reason: string) {
  try {
    ws.close(code, reason)
  } catch {}
}

function sendQuietly(ws: HibernatableWebSocket, message: CloudToHub): boolean {
  try {
    ws.send(JSON.stringify(message))
    return true
  } catch {
    return false
  }
}

/** A command waiting for its PC's ack: only that PC gets it again. */
interface Pending {
  hubId: string
  command: RemoteCommand
}

export class HubChannel extends DurableObject {
  constructor(ctx: DurableObjectState, env: unknown) {
    super(ctx, env)
    // The hub's heartbeat is answered without waking the object (or charging duration).
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair(CHANNEL_PING, CHANNEL_PONG))
  }

  /** The hub connects. Only the Worker gets here, after checking its credential. */
  async fetch(request: Request): Promise<Response> {
    if (request.headers.get('upgrade')?.toLowerCase() !== 'websocket')
      return new Response('Expected a WebSocket', { status: 426 })
    const hubId = request.headers.get(HUB_HEADER) ?? ''
    if (!ULID.test(hubId)) return new Response('Missing hub', { status: 400 })
    // One register PC per location (ADR-018): the newest socket wins. A reconnect after a network
    // drop, whose old socket the edge has not closed yet, does not leave two.
    for (const old of this.ctx.getWebSockets()) closeQuietly(old, CHANNEL_REPLACED, 'replaced')
    const pair = new WebSocketPair()
    const [client, server] = [pair[0], pair[1]]
    this.ctx.acceptWebSocket(server, [hubTag(hubId)])
    server.serializeAttachment({ hubId, connectedAt: Date.now() } satisfies ChannelAttachment)
    return new Response(null, { status: 101, webSocket: client })
  }

  /** The active hub's sockets that are alive: their heartbeat is recent. */
  private alive(activeHubId: string | null): HibernatableWebSocket[] {
    if (activeHubId === null) return []
    const now = Date.now()
    return this.ctx.getWebSockets(hubTag(activeHubId)).filter((ws) => {
      const a = attachmentOf(ws)
      if (a?.hubId !== activeHubId) return false
      const beat = this.ctx.getWebSocketAutoResponseTimestamp(ws)?.getTime() ?? 0
      return now - Math.max(a.connectedAt, beat) < CONNECTED_WITHIN_MS
    })
  }

  /**
   * Whether the location's active hub (as Postgres says now) is connected. Any other hub's socket
   * is a revoked or replaced PC that the close did not reach (a failed call, or a connection
   * checked before the revocation that arrived after it): it closes here, with what was pending
   * for it.
   */
  async status(activeHubId: string | null): Promise<{ connected: boolean }> {
    await this.onlyActive(activeHubId)
    return { connected: this.alive(activeHubId).length > 0 }
  }

  /**
   * Stores the command and sends it to the location's active hub only. Without it connected
   * nothing is stored: the panel says so and the action is not left half done.
   */
  async send(raw: RemoteCommand, activeHubId: string | null): Promise<{ delivered: boolean }> {
    const parsed = RemoteCommand.safeParse(raw)
    if (!parsed.success) return { delivered: false }
    await this.onlyActive(activeHubId)
    const sockets = this.alive(activeHubId)
    if (activeHubId === null || sockets.length === 0) return { delivered: false }
    const command = parsed.data
    // Pending for that PC only: another one that takes the location never gets it.
    await this.ctx.storage.put(pendingKey(command.id), {
      hubId: activeHubId,
      command,
    } satisfies Pending)
    for (const ws of sockets) sendQuietly(ws, { type: 'command', command })
    return { delivered: true }
  }

  /** Closes every socket that is not the active hub's, and drops what was pending for them. */
  private async onlyActive(activeHubId: string | null) {
    for (const ws of this.ctx.getWebSockets())
      if (attachmentOf(ws)?.hubId !== activeHubId) closeQuietly(ws, CHANNEL_REVOKED, 'revoked')
    await this.dropPending((p) => p.hubId !== activeHubId)
  }

  /** The hub was revoked: its sockets close and nothing pending is sent to anyone. */
  async closeHub(hubId: string): Promise<number> {
    if (!ULID.test(hubId)) return 0
    const list = this.ctx.getWebSockets(hubTag(hubId))
    for (const ws of list) closeQuietly(ws, CHANNEL_REVOKED, 'revoked')
    await this.dropPending((p) => p.hubId === hubId)
    return list.length
  }

  /** Another hub took the location: every socket that is not that hub's closes. */
  async closeOthers(hubId: string): Promise<number> {
    let closed = 0
    for (const ws of this.ctx.getWebSockets())
      if (attachmentOf(ws)?.hubId !== hubId) {
        closeQuietly(ws, CHANNEL_REVOKED, 'revoked')
        closed++
      }
    // Commands meant for the old PC name its requests and its people as it had them: they go
    // even if it was not connected.
    await this.dropPending((p) => p.hubId !== hubId)
    return closed
  }

  private async dropPending(which: (p: Pending) => boolean) {
    for (const [key, p] of await this.ctx.storage.list<Pending>({ prefix: PENDING_PREFIX }))
      if (which(p)) await this.ctx.storage.delete(key)
  }

  /**
   * «hello» right after connecting: the object answers «welcome» and sends again whatever the hub
   * has not acknowledged (one that already expired is dropped instead: the hub would refuse it).
   * «ack»: the hub stored the command, it is forgotten here. Anything else closes the socket.
   */
  async webSocketMessage(ws: HibernatableWebSocket, message: string | ArrayBuffer): Promise<void> {
    if (message === CHANNEL_PING) {
      try {
        ws.send(CHANNEL_PONG)
      } catch {}
      return
    }
    let parsed: ReturnType<typeof HubToCloud.safeParse> | null = null
    try {
      parsed = typeof message === 'string' ? HubToCloud.safeParse(JSON.parse(message)) : null
    } catch {
      parsed = null
    }
    if (!parsed?.success || !attachmentOf(ws)) {
      closeQuietly(ws, POLICY_VIOLATION, 'unexpected message')
      return
    }
    const m = parsed.data
    const hubId = attachmentOf(ws)?.hubId
    if (m.type === 'ack') {
      const p = await this.ctx.storage.get<Pending>(pendingKey(m.id))
      if (p?.hubId === hubId) await this.ctx.storage.delete(pendingKey(m.id))
      return
    }
    sendQuietly(ws, { type: 'welcome' })
    const now = Date.now()
    for (const [key, p] of await this.ctx.storage.list<Pending>({ prefix: PENDING_PREFIX })) {
      if (!(Date.parse(p.command.expires_at) > now)) {
        await this.ctx.storage.delete(key)
        continue
      }
      if (p.hubId === hubId) sendQuietly(ws, { type: 'command', command: p.command })
    }
  }

  async webSocketClose(ws: HibernatableWebSocket, code: number, reason: string): Promise<void> {
    closeQuietly(ws, RESERVED_CODES.has(code) ? 1000 : code, reason)
  }

  async webSocketError(): Promise<void> {}
}
