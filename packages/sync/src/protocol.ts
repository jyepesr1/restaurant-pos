import type { AcceptanceData, OrderEvent } from '@pos/core'
import { z } from 'zod'

// Messages between device and hub (docs/SYNC.md#mensajes-por-websocket). Whatever arrives from the
// other side is validated with these schemas; events are validated separately with their own
// schema.

export const BATCH_SIZE = 100
export const PAGE_SIZE = 500

// ── Device → hub ───────────────────────────────────────────────────────

export const DeviceMessage = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('hello'),
    token: z.string().min(1).max(500),
    hub_instance: z.string().max(100).nullable(),
    until: z.int().min(0),
    version_app: z.string().max(50),
  }),
  z.strictObject({
    type: z.literal('push'),
    batch_id: z.string().min(1).max(100),
    // Each event is validated one by one: an invalid event must not sink the batch.
    events: z.array(z.unknown()).min(1).max(BATCH_SIZE),
  }),
  z.strictObject({ type: z.literal('pull'), from: z.int().min(0) }),
  z.strictObject({ type: z.literal('ping'), stamp: z.string().max(100) }),
])
export type DeviceMessage = z.infer<typeof DeviceMessage>

// ── Hub → device ────────────────────────────────────────────────────────

/** Result of each event in a batch. */
export type EventResult =
  | { id: string; status: 'confirmed'; acceptance: AcceptanceData; conflict: string | null }
  | { id: string; status: 'rejected'; reason: string }
  | { id: string; status: 'quarantine' }

export type ErrorCode = 'invalid_token' | 'revoked_token' | 'invalid_message' | 'outdated_app'

export type HubMessage =
  | { type: 'welcome'; hub_instance: string; max_sequence: number; hub_time: string }
  | { type: 'error'; code: ErrorCode; message: string }
  | { type: 'result'; batch_id: string; results: EventResult[] }
  | { type: 'events'; events: OrderEvent[]; until: number; has_more: boolean }
  /** `previous_until`: how far the device must have reached for this message to be contiguous. */
  | { type: 'new'; event: OrderEvent; previous_until: number; until: number }
  | { type: 'pong'; stamp: string }
  | { type: 'heartbeat' }
  /** The catalog changed and is now at this version: the device fetches it again over HTTP. */
  | { type: 'catalog'; version: number }
  /** Status of the ticket printers; sent on connect and every time one changes (ADR-015). */
  | { type: 'printers'; printers: PrinterStatus[] }
  /** How the upload to the cloud is going; sent on connect and every time it changes (ADR-016). */
  | { type: 'cloud'; cloud: CloudStatus }
  /**
   * These sessions were closed (from the panel or the staff screen, task 1.11d): a device whose
   * session is among them leaves it right away instead of waiting for its next request.
   */
  | { type: 'sessions_closed'; session_ids: string[] }
  /** A remote authorization this device asked for changed (task 1.11d): it reads it again. */
  | { type: 'remote_authorization'; id: string; status: string }

/**
 * The hub's upload to the cloud (task 1.11):
 * - `not_connected`: this register PC was never connected to the cloud;
 * - `up_to_date`: everything is in the cloud;
 * - `uploading`: sending what is pending;
 * - `offline`: no internet or the cloud did not answer; it retries on its own;
 * - `revoked`: the cloud no longer accepts this register PC; it needs a new code;
 * - `stuck`: an event the cloud cannot save stops the upload; someone must review it.
 */
export type CloudState =
  | 'not_connected'
  | 'up_to_date'
  | 'uploading'
  | 'offline'
  | 'revoked'
  | 'stuck'

export interface CloudStatus {
  state: CloudState
  /** Changes saved in the hub that the cloud has not confirmed yet. */
  pending: number
  /** When the cloud last confirmed an upload (or said it was up to date). */
  last_upload_at: string | null
  /**
   * Confirmed connectivity: the last request this hub made to the cloud got a good answer. Kept
   * apart from `state`, which says how the upload goes (`uploading` is shown before an attempt
   * that may fail). Missing in a hub from before task 1.15: taken as no.
   */
  reachable?: boolean
  /**
   * Faro's WhatsApp number (digits with the country code), as the cloud last said it, for
   * «Escribir a Faro por WhatsApp». Missing while Faro has not set one, and in an older hub.
   */
  support_whatsapp?: string | null
}

/**
 * Whether the register PC has internet now, by the cloud's last answer (not by the upload's
 * state). The hub and the app judge it the same way: with it, whoever has a temporary password of
 * their Faro account can only change it; without it they keep working (ADR-019).
 */
export function cloudReachable(status: CloudStatus | null | undefined): boolean {
  return (
    status?.reachable === true && status.state !== 'revoked' && status.state !== 'not_connected'
  )
}

/** A ticket printer as seen from the devices. */
export interface PrinterStatus {
  id: string
  name: string
  /** `failed`: did not respond to the last attempt; `ready`: printed or has had no job yet. */
  status: 'ready' | 'failed'
  /** What happened, in words for the register. */
  error: string | null
  /** Tickets waiting on that printer. */
  pendingList: number
}

/** Device types and what each one sees (docs/SYNC.md#mensajes-por-websocket). */
export type DeviceType = 'waiter' | 'register' | 'kds'
