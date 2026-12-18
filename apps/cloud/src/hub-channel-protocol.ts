import type { RemoteCommand } from '@pos/core'

// What the Worker and the hub channel's Durable Object agree on (task 1.11d, ADR-020). Apart from
// hub-channel.ts so that api.ts, which the hub's tests import, never imports the Workers runtime.

/** The header the Worker adds once it checked the hub's credential (any `x-faro-*` is dropped). */
export const HUB_HEADER = 'x-faro-hub-id'

/**
 * A socket counts as connected while the hub's heartbeat («ping» every 30 s, answered by the
 * auto-response) is newer than this, or the socket is younger. Three heartbeats: a hub whose
 * internet dropped is seen as gone within 90 s even if the edge has not closed the socket yet.
 */
export const CONNECTED_WITHIN_MS = 90_000

/** What each hub socket remembers through hibernation. */
export interface ChannelAttachment {
  hubId: string
  /** When it connected (ms since the epoch). */
  connectedAt: number
}

export const hubTag = (hubId: string) => `hub:${hubId}`

/** The storage key of a command not yet acknowledged by the hub. */
export const pendingKey = (commandId: string) => `pending:${commandId}`
export const PENDING_PREFIX = 'pending:'

/** The channel's rooms as the Worker reaches them (one Durable Object per location). */
export interface HubChannels {
  /** Hands the hub's WebSocket over; its 101 goes back untouched. */
  connect(room: string, request: Request): Promise<Response>
  /**
   * Stores the command and sends it to the location's active hub (as Postgres says now; null:
   * none). `delivered: false`: it is not connected, nothing is kept and the panel says the
   * location has no connection. Any other hub's socket closes.
   */
  send(
    room: string,
    command: RemoteCommand,
    activeHubId: string | null,
  ): Promise<{ delivered: boolean }>
  /** Whether the location's active hub is connected right now (any other hub's socket closes). */
  status(room: string, activeHubId: string | null): Promise<{ connected: boolean }>
  /** The hub was revoked: its socket closes and what was pending for it is dropped. */
  closeHub(room: string, hubId: string): Promise<unknown>
  /** A new hub replaced the location's PC: every other hub's socket closes. */
  closeOthers(room: string, hubId: string): Promise<unknown>
}
