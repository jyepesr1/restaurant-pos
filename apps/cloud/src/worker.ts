import { Client } from 'pg'
import { settledWithin } from './after'
import { handle, type RateLimiter } from './api'
import type { HubChannel } from './hub-channel'
import type { HubChannels } from './hub-channel-protocol'
import type { PanelLive } from './live-object'
import type { LiveRooms } from './live-protocol'
import { lazySql, sqlFromPg } from './pg'
import type { PhotoBucket } from './photos'

// The Durable Object classes must be exported by the Worker's main module.
export { HubChannel } from './hub-channel'
export { PanelLive } from './live-object'

// The Cloudflare Worker (ADR-016): the cloud API connected to Neon through Hyperdrive. One `pg`
// client per request, as Cloudflare asks (Hyperdrive keeps the pool), and only if the route
// needs the database. The panel's files (apps/pos/dist-panel) are served by Workers Static Assets
// without running the Worker: it only runs for /v1/* (`run_worker_first` in wrangler.jsonc).

export interface Env {
  HYPERDRIVE: { connectionString: string }
  /** Worker secret (`wrangler secret put TOKEN_ADMIN`). */
  TOKEN_ADMIN?: string
  /** Rate Limiting binding for panel sign-ins (`ratelimits` in wrangler.jsonc); optional. */
  PANEL_LIMITER?: RateLimiter
  /** The panel's address if it is not the Worker's own (a Worker variable); optional. */
  PANEL_ORIGIN?: string
  /** One Durable Object per location for the live panel (`durable_objects` in wrangler.jsonc). */
  PANEL_LIVE?: DurableObjectNamespace<PanelLive>
  /** One Durable Object per location for the cloud → hub channel (task 1.11d, ADR-020). */
  HUB_CHANNEL?: DurableObjectNamespace<HubChannel>
  /** The product photos (R2 bucket `faro-photos`, task 1.11b); optional: without it, no photos. */
  PHOTOS?: PhotoBucket
}

/**
 * The live rooms over the binding: the WebSocket by `fetch` (as Cloudflare's example), the rest by
 * RPC. Not exported: the main module exports only the handler and the Durable Object class.
 */
function liveRooms(namespace: DurableObjectNamespace<PanelLive>): LiveRooms {
  return {
    connect: (room, request) => namespace.getByName(room).fetch(request),
    notify: (room, reason) => namespace.getByName(room).notify(reason),
    closeSession: (room, sessionId) => namespace.getByName(room).closeSession(sessionId),
  }
}

/** The hub channels over the binding: the hub's WebSocket by `fetch`, the rest by RPC. */
function hubChannels(namespace: DurableObjectNamespace<HubChannel>): HubChannels {
  return {
    connect: (room, request) => namespace.getByName(room).fetch(request),
    send: (room, command, activeHubId) => namespace.getByName(room).send(command, activeHubId),
    status: (room, activeHubId) => namespace.getByName(room).status(activeHubId),
    closeHub: (room, hubId) => namespace.getByName(room).closeHub(hubId),
    closeOthers: (room, hubId) => namespace.getByName(room).closeOthers(hubId),
  }
}

interface ExecutionContext {
  waitUntil(promise: Promise<unknown>): void
}

export default {
  async fetch(req: Request, environment: Env, context: ExecutionContext): Promise<Response> {
    let client: Client | null = null
    /** What goes on after the answer: some of it uses the connection (the stock, task 2.3). */
    const after: Promise<unknown>[] = []
    const sql = lazySql(async () => {
      client = new Client({ connectionString: environment.HYPERDRIVE.connectionString })
      // A connection drop midway through the request must not go unhandled.
      client.on('error', (e) => console.error('Database connection lost:', e.message))
      await client.connect()
      return sqlFromPg(client)
    })
    try {
      return await handle(req, {
        sql,
        adminToken: environment.TOKEN_ADMIN,
        limiter: environment.PANEL_LIMITER,
        panelOrigin: environment.PANEL_ORIGIN,
        live: environment.PANEL_LIVE ? liveRooms(environment.PANEL_LIVE) : undefined,
        channels: environment.HUB_CHANNEL ? hubChannels(environment.HUB_CHANNEL) : undefined,
        waitUntil: (promise) => {
          after.push(promise)
          context.waitUntil(promise)
        },
        photos: environment.PHOTOS,
      })
    } finally {
      const opened = client as Client | null
      // Closing it cuts whatever is still running on it.
      if (opened)
        context.waitUntil(
          settledWithin(after)
            .then(() => opened.end())
            .catch(() => {}),
        )
    }
  },
}
