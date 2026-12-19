import { z } from 'zod'
import { AUTHORIZABLE_PERMISSIONS, type Permission } from '../access/permissions'
import { Day, IsoTime, Ulid } from '../events/common'
import { ORDER_TOTAL_LIMIT } from '../money/arithmetic'

// Actions from the owner's panel (task 1.11d, ADR-020), shared by the cloud and the hub. The
// panel asks, the cloud sends a command to the location's register PC through its channel
// (a WebSocket the hub opens to a Durable Object) and the hub decides with its own rules and
// permissions. The 1.11b reuses the channel for the menu: a command is a kind, an id, data,
// who asked and until when it is valid.

/** A remote authorization request waits this long for an answer (owner's decision, 18-dic-2026). */
export const REMOTE_AUTHORIZATION_TTL_MS = 5 * 60_000

/** A command not applied within this time is no longer applied (the panel says «venció»). */
export const COMMAND_TTL_MS = 2 * 60_000

/** The hub's heartbeat on the channel: «ping» answered with «pong» without waking the object. */
export const CHANNEL_PING = 'ping'
export const CHANNEL_PONG = 'pong'

/** Close code when the cloud revoked the hub: it does not reconnect with that credential. */
export const CHANNEL_REVOKED = 4403
/** Close code when a newer socket of the same hub replaced this one. */
export const CHANNEL_REPLACED = 4409

export const COMMAND_KINDS = [
  'product_availability',
  'close_sessions',
  'block_user',
  'unblock_user',
  'authorization_decision',
  // A hint, not an action (task 1.11b): the restaurant's data changed in the cloud; the hub
  // downloads it (`GET /v1/hubs/records`). It has no result and no row in `remote_commands`.
  'records_changed',
] as const
export type CommandKind = (typeof COMMAND_KINDS)[number]

/** A reason someone types (blocking, rejecting): trimmed, 1 to 200 characters. */
export const ActionReason = z.string().trim().min(1).max(200)

export const COMMAND_DATA = {
  /** Sold out (`sold_out: true`) or available again, for a product or one of its variants. */
  product_availability: z.strictObject({
    product_id: Ulid,
    variant_id: Ulid.nullable(),
    sold_out: z.boolean(),
  }),
  /** Closes every open session of the person on every device of the location. */
  close_sessions: z.strictObject({ user_id: Ulid }),
  /** Closes their sessions and keeps them out (PIN and email) until unblocked. */
  block_user: z.strictObject({ user_id: Ulid, reason: ActionReason }),
  unblock_user: z.strictObject({ user_id: Ulid }),
  /** Approves or rejects a remote authorization request. */
  authorization_decision: z.strictObject({
    request_id: Ulid,
    approve: z.boolean(),
    reason: ActionReason.nullable(),
  }),
  /** The cloud's counter after the change: the hub downloads up to it. */
  records_changed: z.strictObject({ version: z.int().min(1) }),
} as const satisfies Record<CommandKind, z.ZodType>

export type CommandData<K extends CommandKind> = z.infer<(typeof COMMAND_DATA)[K]>

/** The permission each command needs, in the panel and again in the hub. */
export const COMMAND_PERMISSION: Record<CommandKind, Permission> = {
  product_availability: 'mark_product_sold_out',
  close_sessions: 'manage_users',
  block_user: 'manage_users',
  unblock_user: 'manage_users',
  authorization_decision: 'authorize_remotely',
  // Not checked: the hub only downloads, and what it downloads was already checked in the cloud.
  records_changed: 'edit_catalog',
}

/** Who asked from the panel: the person of the restaurant (the hub's `users.id`). */
export const CommandAuthor = z.strictObject({
  user_id: Ulid,
  name: z.string().max(120),
})

const CommandBase = z.strictObject({
  id: Ulid,
  kind: z.enum(COMMAND_KINDS),
  data: z.unknown(),
  by: CommandAuthor,
  issued_at: IsoTime,
  expires_at: IsoTime,
})

/** A command with its data checked against its kind. */
export const RemoteCommand = CommandBase.superRefine((c, ctx) => {
  const r = COMMAND_DATA[c.kind].safeParse(c.data)
  if (!r.success) ctx.addIssue({ code: 'custom', message: 'Datos del comando inválidos' })
})
export type RemoteCommand = z.infer<typeof CommandBase>

/** What the cloud sends the hub on the channel. */
export type CloudToHub = { type: 'welcome' } | { type: 'command'; command: RemoteCommand }

/** What the hub sends the cloud on the channel (besides the text «ping»). */
export const HubToCloud = z.discriminatedUnion('type', [
  /** Just connected: the object answers with what is still pending. */
  z.strictObject({ type: z.literal('hello') }),
  /** The hub stored the command: the object forgets it (the result goes over HTTP). */
  z.strictObject({ type: z.literal('ack'), id: Ulid }),
])
export type HubToCloud = z.infer<typeof HubToCloud>

/** How a command ended in the hub. */
export const CommandResult = z.strictObject({
  id: Ulid,
  status: z.enum(['applied', 'rejected']),
  /** A code (`no_permission`, `expired`, …) when rejected. */
  reason: z.string().max(60).nullable(),
  /** The hub's words for the panel. */
  message: z.string().max(300).nullable(),
})
export type CommandResult = z.infer<typeof CommandResult>

// ── Remote authorization (ADR-020) ─────────────────────────────────────

/** What the person in the panel sees of the request: table, product, amount and why. */
export const AuthorizationSummary = z.strictObject({
  table: z.string().max(80).nullable(),
  order_number: z.int().min(0).max(1_000_000).nullable(),
  product: z.string().max(160).nullable(),
  quantity: z.int().min(0).max(10_000).nullable(),
  /** In pesos: what is voided, discounted or the order's total (an order's own cap). */
  amount: z.int().min(0).max(ORDER_TOTAL_LIMIT).nullable(),
  reason: z.string().max(200).nullable(),
  /** Anything else worth reading before deciding («Pasa a Luis» when passing a table). */
  detail: z.string().max(160).nullable().optional(),
})
export type AuthorizationSummary = z.infer<typeof AuthorizationSummary>

export const AUTHORIZATION_STATUSES = [
  'pending',
  'approved',
  'rejected',
  'canceled',
  'expired',
] as const
export type AuthorizationStatus = (typeof AUTHORIZATION_STATUSES)[number]

/** The request as the hub uploads it (created, and each time its status changes). */
export const AuthorizationRequest = z.strictObject({
  id: Ulid,
  action: z.string().refine((a) => AUTHORIZABLE_PERMISSIONS.has(a as Permission)),
  aggregate_id: Ulid,
  summary: AuthorizationSummary,
  requested_by: CommandAuthor,
  device_name: z.string().max(80),
  created_at: IsoTime,
  expires_at: IsoTime,
  status: z.enum(AUTHORIZATION_STATUSES),
  decided_by: CommandAuthor.nullable(),
  decided_at: IsoTime.nullable(),
  reason: z.string().max(200).nullable(),
})
export type AuthorizationRequest = z.infer<typeof AuthorizationRequest>

/** The authorizable actions as the panel and the device say them. */
export const AUTHORIZABLE_ACTION_NAMES: Record<string, string> = {
  void_sent_item: 'Anular lo enviado a cocina',
  cancel_order: 'Cancelar el pedido',
  apply_discount: 'Dar un descuento',
  comp: 'Dar una cortesía',
  reassign_table: 'Pasar la mesa a otro mesero',
}

// ── Failed sign-ins (task «Caja y dinero», cierre de pendientes) ────────

/**
 * A failed sign-in on a register PC as it goes up to the cloud for the owner's panel: the kind,
 * who it was for (the name or email typed, or the person when the hub knows them), from which
 * device and whether it locked them for a while. Never what was typed.
 */
export const SignInFailure = z.strictObject({
  id: Ulid,
  at: IsoTime,
  business_day: Day,
  kind: z.enum(['pin', 'password']),
  user_id: Ulid.nullable(),
  label: z.string().min(1).max(200),
  device_id: Ulid.nullable(),
  /** The device's name on the register PC when it knows it. */
  device_name: z.string().max(80).nullable(),
  locked: z.boolean(),
})
export type SignInFailure = z.infer<typeof SignInFailure>
