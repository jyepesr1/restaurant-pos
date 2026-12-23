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
    /**
     * Which of them a hub had already confirmed before being restored. Only to a hub that says it
     * understands it (`takes_resent`): an earlier one refuses the whole message.
     */
    resent: z.array(z.string().max(100)).max(BATCH_SIZE).optional(),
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
  | {
      type: 'welcome'
      hub_instance: string
      max_sequence: number
      hub_time: string
      /** This hub understands `resent` in a `push`; an earlier one does not say it. */
      takes_resent?: boolean
    }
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

// What the device takes from the hub (pending from 0.10: it only dropped what had no `type`). Each
// type is checked with its shape before it reaches the client; unknown fields are let through, so
// a newer hub still talks to this app. An event is checked as an envelope the hub accepted (its
// fields and types); its data is the device reducer's to judge, which already skips what it does
// not understand.
const Sequence = z.int().min(0)
const HubEvent = z
  .object({
    id: z.string().min(1).max(100),
    type: z.string().min(1).max(100),
    aggregate_type: z.string().min(1).max(50),
    aggregate_id: z.string().min(1).max(100),
    related: z.array(z.string()),
    data: z.record(z.string(), z.unknown()),
    user_id: z.string(),
    device_id: z.string(),
    sequence: z.int().min(1),
    received_at: z.string(),
    business_day: z.string(),
    // What the device reads from the hub's fields: with their kind, or a bad one would break the
    // store (`affects` is iterated) or the verdict (Codex, closing of phase 1).
    assignments: z.record(z.string(), z.unknown()).optional(),
    affects: z.array(z.string()).optional(),
    authorized_by_id: z.string().nullable().optional(),
    unapplied: z.literal(true).optional(),
  })
  .loose()
const Acceptance = z
  .object({
    sequence: z.int().min(1),
    received_at: z.string(),
    business_day: z.string(),
    assignments: z.record(z.string(), z.unknown()),
    affects: z.array(z.string()),
    authorized_by_id: z.string().nullable(),
    unapplied: z.literal(true).optional(),
  })
  .loose()
const Result = z.union([
  z
    .object({
      id: z.string(),
      status: z.literal('confirmed'),
      acceptance: Acceptance,
      conflict: z.string().nullable(),
    })
    .loose(),
  z.object({ id: z.string(), status: z.literal('rejected'), reason: z.string() }).loose(),
  z.object({ id: z.string(), status: z.literal('quarantine') }).loose(),
])
const HubMessageSchema = z.discriminatedUnion('type', [
  z
    .object({
      type: z.literal('welcome'),
      hub_instance: z.string(),
      max_sequence: Sequence,
      hub_time: z.string(),
      takes_resent: z.boolean().optional(),
    })
    .loose(),
  z.object({ type: z.literal('error'), code: z.string(), message: z.string() }).loose(),
  z.object({ type: z.literal('result'), batch_id: z.string(), results: z.array(Result) }).loose(),
  z
    .object({
      type: z.literal('events'),
      events: z.array(HubEvent),
      until: Sequence,
      has_more: z.boolean(),
    })
    .loose(),
  z
    .object({
      type: z.literal('new'),
      event: HubEvent,
      previous_until: Sequence,
      until: Sequence,
    })
    .loose(),
  z.object({ type: z.literal('pong'), stamp: z.string() }).loose(),
  z.object({ type: z.literal('heartbeat') }).loose(),
  z.object({ type: z.literal('catalog'), version: Sequence }).loose(),
  z
    .object({
      type: z.literal('printers'),
      printers: z.array(
        z
          .object({
            id: z.string(),
            name: z.string(),
            status: z.enum(['ready', 'failed']),
            error: z.string().nullable(),
            pendingList: Sequence,
          })
          .loose(),
      ),
    })
    .loose(),
  z
    .object({
      type: z.literal('cloud'),
      cloud: z
        .object({
          state: z.enum([
            'not_connected',
            'up_to_date',
            'uploading',
            'offline',
            'revoked',
            'stuck',
          ]),
          pending: Sequence,
          last_upload_at: z.string().nullable(),
          reachable: z.boolean().optional(),
        })
        .loose(),
    })
    .loose(),
  z.object({ type: z.literal('sessions_closed'), session_ids: z.array(z.string()) }).loose(),
  z.object({ type: z.literal('remote_authorization'), id: z.string(), status: z.string() }).loose(),
])

/**
 * A message from the hub as the device takes it: checked with the schema of its type, or `null`
 * (not JSON, an unknown type, or a field of the wrong kind) and the device ignores it.
 */
export function parseHubMessage(raw: unknown): HubMessage | null {
  const result = HubMessageSchema.safeParse(raw)
  return result.success ? (result.data as unknown as HubMessage) : null
}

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
