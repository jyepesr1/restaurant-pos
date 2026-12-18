import {
  AuthorizationRequest,
  type AuthorizationStatus,
  type AuthorizationSummary,
  COMMAND_DATA,
  COMMAND_KINDS,
  COMMAND_PERMISSION,
  COMMAND_TTL_MS,
  type CommandKind,
  CommandResult,
  newId,
  type RemoteCommand,
} from '@pos/core'
import { z } from 'zod'
import { type AuthenticatedHub, inRestaurant } from './cloud'
import type { PanelSession } from './panel'
import { locationScopes, scopeFilter } from './reports'
import { readSnapshot } from './snapshots'
import type { Sql } from './sql'

// The panel's actions on the location (task 1.11d, ADR-020), in Postgres: the commands sent to the
// register PC and how they ended, and the waiters' remote authorization requests. The hub decides
// everything (ADR-017): the cloud checks the panel's permissions first only so as not to send
// what the hub would refuse, and keeps the record.

/** How long the panel lists finished commands and decided requests. */
export const RECENT_MS = 12 * 60 * 60_000
/** At most this many recent commands in the answer. */
export const RECENT_COMMANDS = 40
/** A command «sent» this long after it expired is shown as expired (the hub's clock may lag). */
export const EXPIRY_GRACE_MS = 15_000

export const MAX_RESULTS_PER_CALL = 100
export const MAX_REQUESTS_PER_CALL = 100

export const ResultsBody = z.strictObject({
  results: z.array(CommandResult).min(1).max(MAX_RESULTS_PER_CALL),
})
export const RequestsBody = z.strictObject({
  requests: z.array(AuthorizationRequest).min(1).max(MAX_REQUESTS_PER_CALL),
})
export const CommandBody = z.strictObject({ kind: z.string().max(40), data: z.unknown() })

export type CommandStatus = 'sent' | 'not_delivered' | 'applied' | 'rejected' | 'expired'

/** A command as the panel sees it. */
export interface PanelCommand {
  id: string
  kind: CommandKind
  data: unknown
  requested_by: { user_id: string; name: string }
  created_at: string
  expires_at: string
  status: CommandStatus
  reason: string | null
  message: string | null
  finished_at: string | null
}

/** A remote authorization request as the panel sees it. */
export interface PanelRequest {
  id: string
  action: string
  aggregate_id: string
  summary: AuthorizationSummary
  requested_by: { user_id: string; name: string }
  device_name: string
  created_at: string
  expires_at: string
  status: AuthorizationStatus
  decided_by: { user_id: string; name: string } | null
  decided_at: string | null
  reason: string | null
}

export interface ActionsAnswer {
  server_now: string
  /** Whether the location's register PC is connected to the channel now. */
  hub: { connected: boolean }
  commands: PanelCommand[]
  /** Only for whoever can authorize remotely; empty for the rest. */
  requests: PanelRequest[]
}

export type CommandRefusal =
  | { ok: false; status: 400; code: 'invalid_data'; message: string }
  | { ok: false; status: 403; code: 'no_permission'; message: string }
  | { ok: false; status: 409; code: 'not_pending' | 'self'; message: string }

const iso = (v: unknown) =>
  v === null || v === undefined ? null : new Date(v as string).toISOString()

const NO_PERMISSION: Record<CommandKind, string> = {
  product_availability: 'Tu rol no puede marcar productos agotados',
  close_sessions: 'Tu rol no puede administrar el personal',
  block_user: 'Tu rol no puede administrar el personal',
  unblock_user: 'Tu rol no puede administrar el personal',
  authorization_decision: 'Tu rol no puede autorizar a distancia',
  records_changed: 'Acción desconocida',
}

export class RemoteActions {
  private readonly sql: Sql
  private readonly clock: () => Date

  constructor(sql: Sql, clock: () => Date = () => new Date()) {
    this.sql = sql
    this.clock = clock
  }

  // ── From the panel ──

  /**
   * Checks what the panel asks and records the command as «sent»; the caller then hands it to the
   * channel. The hub checks everything again with its own rules.
   */
  async createCommand(
    s: PanelSession,
    body: unknown,
  ): Promise<{ ok: true; command: RemoteCommand } | CommandRefusal> {
    const parsed = CommandBody.safeParse(body)
    const kind = parsed.success ? parsed.data.kind : ''
    // `records_changed` is the cloud's own notice to the hubs (task 1.11b), never the panel's.
    if (!parsed.success || !Object.hasOwn(COMMAND_DATA, kind) || kind === 'records_changed')
      return { ok: false, status: 400, code: 'invalid_data', message: 'Acción desconocida' }
    const k = kind as CommandKind
    const data = COMMAND_DATA[k].safeParse(parsed.data.data)
    if (!data.success)
      return {
        ok: false,
        status: 400,
        code: 'invalid_data',
        message:
          k === 'block_user' ? 'Escribe el motivo del bloqueo' : 'Datos con formato inesperado',
      }
    if (!s.user.permissions.includes(COMMAND_PERMISSION[k]))
      return { ok: false, status: 403, code: 'no_permission', message: NO_PERMISSION[k] }
    const d = data.data as Record<string, unknown>
    if ((k === 'block_user' || k === 'close_sessions') && d.user_id === s.user.id)
      return {
        ok: false,
        status: 409,
        code: 'self',
        message:
          k === 'block_user'
            ? 'No puedes bloquearte a ti mismo'
            : 'Para cerrar tus propias sesiones, sal desde cada equipo',
      }
    const now = this.clock()
    const command: RemoteCommand = {
      id: newId(),
      kind: k,
      data: data.data,
      by: { user_id: s.user.id, name: s.user.name.slice(0, 120) },
      issued_at: now.toISOString(),
      expires_at: new Date(now.getTime() + COMMAND_TTL_MS).toISOString(),
    }
    return inRestaurant(this.sql, s.restaurant.id, async (tx) => {
      if (k === 'authorization_decision') {
        const [request] = await tx.query<{
          status: string
          expires_at: unknown
          requested_by: string
        }>(
          `SELECT status, expires_at, requested_by FROM authorization_requests
           WHERE restaurant_id = $1 AND id = $2 AND location_id = $3 FOR UPDATE`,
          [s.restaurant.id, d.request_id, s.locationId],
        )
        if (
          request?.status !== 'pending' ||
          !(new Date(request.expires_at as string).getTime() > now.getTime())
        )
          return {
            ok: false,
            status: 409,
            code: 'not_pending',
            message: 'Esa solicitud ya no está esperando respuesta',
          } as const
        if (request.requested_by === s.user.id)
          return {
            ok: false,
            status: 409,
            code: 'self',
            message: 'Otra persona con el permiso debe autorizar lo que tú pediste',
          } as const
        // One answer at a time: a second tap while the first is on its way does not send two.
        const [inFlight] = await tx.query(
          `SELECT 1 FROM remote_commands
           WHERE restaurant_id = $1 AND kind = 'authorization_decision' AND status = 'sent'
             AND data->>'request_id' = $2 AND expires_at > $3`,
          [s.restaurant.id, d.request_id, now.toISOString()],
        )
        if (inFlight)
          return {
            ok: false,
            status: 409,
            code: 'not_pending',
            message: 'Ya se envió una respuesta a esa solicitud',
          } as const
      }
      await tx.query(
        `INSERT INTO remote_commands (restaurant_id, id, location_id, kind, data, requested_by,
           requested_by_name, session_id, created_at, expires_at, status)
         VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7, $8, $9, $10, 'sent')`,
        [
          s.restaurant.id,
          command.id,
          s.locationId,
          k,
          JSON.stringify(command.data),
          command.by.user_id,
          command.by.name,
          s.sessionId,
          command.issued_at,
          command.expires_at,
        ],
      )
      return { ok: true as const, command }
    })
  }

  /** The channel had no hub: the command is recorded as never sent. */
  async notDelivered(s: PanelSession, commandId: string): Promise<void> {
    await inRestaurant(this.sql, s.restaurant.id, (tx) =>
      tx.query(
        `UPDATE remote_commands SET status = 'not_delivered', finished_at = $3
         WHERE restaurant_id = $1 AND id = $2 AND status = 'sent'`,
        [s.restaurant.id, commandId, this.clock().toISOString()],
      ),
    )
  }

  /** What the panel shows: the recent commands and, for whoever authorizes, the requests. */
  async list(s: PanelSession, connected: boolean): Promise<ActionsAnswer> {
    const now = this.clock()
    const since = new Date(now.getTime() - RECENT_MS).toISOString()
    return inRestaurant(
      this.sql,
      s.restaurant.id,
      async (tx) => {
        // Only the kinds this person could send: a block's reason or an authorization's answer is
        // not for whoever cannot manage the staff or authorize.
        const kinds = COMMAND_KINDS.filter(
          (k) => k !== 'records_changed' && s.user.permissions.includes(COMMAND_PERMISSION[k]),
        )
        const commands =
          kinds.length === 0
            ? []
            : await tx.query<Record<string, unknown>>(
                `SELECT id, kind, data, requested_by, requested_by_name, created_at, expires_at,
                        status, reason, message, finished_at
                 FROM remote_commands
                 WHERE restaurant_id = $1 AND location_id = $2 AND created_at >= $3
                   AND kind = ANY($5::text[])
                 ORDER BY created_at DESC, id DESC LIMIT $4`,
                [s.restaurant.id, s.locationId, since, RECENT_COMMANDS, kinds],
              )
        const requests = s.user.permissions.includes('authorize_remotely')
          ? await tx.query<Record<string, unknown>>(
              `SELECT id, action, aggregate_id, summary, requested_by, requested_by_name, device_name,
                      created_at, expires_at, status, decided_by, decided_by_name, decided_at, reason
               FROM authorization_requests
               WHERE restaurant_id = $1 AND location_id = $2
                 AND (status = 'pending' OR created_at >= $3)
               ORDER BY created_at DESC, id DESC LIMIT 100`,
              [s.restaurant.id, s.locationId, since],
            )
          : []
        return {
          server_now: now.toISOString(),
          hub: { connected },
          commands: commands.map((c) => commandOf(c, now)),
          requests: requests.map((r) => requestOf(r, now)),
        }
      },
      { readOnly: true },
    )
  }

  // ── From the hub ──

  /**
   * The hub says how its commands ended. Only a «sent» command of its own location changes (once):
   * a repeated result changes nothing. Returns how many changed.
   */
  async saveResults(hub: AuthenticatedHub, results: readonly CommandResult[]): Promise<number> {
    const now = this.clock().toISOString()
    return inRestaurant(this.sql, hub.restaurantId, async (tx) => {
      let changed = 0
      for (const r of results) {
        const rows = await tx.query(
          `UPDATE remote_commands SET status = $4, reason = $5, message = $6, hub_id = $7,
             finished_at = $8
           WHERE restaurant_id = $1 AND id = $2 AND location_id = $3
             AND status IN ('sent', 'not_delivered')
           RETURNING id`,
          [
            hub.restaurantId,
            r.id,
            hub.locationId,
            r.status,
            r.status === 'rejected' ? (r.reason ?? 'rejected') : null,
            r.message,
            hub.id,
            now,
          ],
        )
        changed += rows.length
      }
      return changed
    })
  }

  /**
   * The hub's authorization requests: new ones are added, and a pending one takes the status the
   * hub gives it. A final status is never changed back. Returns how many changed.
   */
  async saveRequests(
    hub: AuthenticatedHub,
    requests: readonly AuthorizationRequest[],
  ): Promise<number> {
    const now = this.clock().toISOString()
    return inRestaurant(this.sql, hub.restaurantId, async (tx) => {
      let changed = 0
      for (const r of requests) {
        const rows = await tx.query(
          `INSERT INTO authorization_requests (restaurant_id, id, location_id, hub_id, action,
             aggregate_id, summary, requested_by, requested_by_name, device_name, created_at,
             expires_at, status, decided_by, decided_by_name, decided_at, reason, updated_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9, $10, $11, $12, $13, $14, $15, $16,
                   $17, $18)
           ON CONFLICT (restaurant_id, id) DO UPDATE
           SET status = EXCLUDED.status, decided_by = EXCLUDED.decided_by,
               decided_by_name = EXCLUDED.decided_by_name, decided_at = EXCLUDED.decided_at,
               reason = EXCLUDED.reason, updated_at = EXCLUDED.updated_at
           WHERE authorization_requests.status = 'pending' AND EXCLUDED.status <> 'pending'
             AND authorization_requests.location_id = EXCLUDED.location_id
           RETURNING id`,
          [
            hub.restaurantId,
            r.id,
            hub.locationId,
            hub.id,
            r.action,
            r.aggregate_id,
            JSON.stringify(r.summary),
            r.requested_by.user_id,
            r.requested_by.name,
            r.device_name,
            r.created_at,
            r.expires_at,
            r.status,
            r.decided_by?.user_id ?? null,
            r.decided_by?.name ?? null,
            r.decided_at,
            r.reason,
            now,
          ],
        )
        changed += rows.length
      }
      return changed
    })
  }

  // ── What the panel acts on ──

  /** The menu with what is sold out in the location now (the products and their variants). */
  async menu(s: PanelSession) {
    return inRestaurant(
      this.sql,
      s.restaurant.id,
      async (tx) => {
        const catalog = await readSnapshot(tx, s.restaurant.id, s.locationId, 'catalog')
        const scopes = await locationScopes(tx, s.restaurant.id, s.locationId)
        const live = scopes.live
        const soldOut: string[] = []
        if (live.hubIds.length > 0) {
          const f = scopeFilter(live, 3)
          const rows = await tx.query<{ product: string; variant: string | null; type: string }>(
            `SELECT DISTINCT ON (e.aggregate_id, coalesce(e.content->'data'->>'variant_id', ''))
                    e.aggregate_id AS product, e.content->'data'->>'variant_id' AS variant, e.type
             FROM events e
             WHERE e.restaurant_id = $1 AND e.hub_id = ANY($2::text[])
               AND e.type IN ('ProductSoldOut', 'ProductAvailable')${f.sql}
             ORDER BY e.aggregate_id, coalesce(e.content->'data'->>'variant_id', ''),
                      e.hub_sequence DESC`,
            [s.restaurant.id, live.hubIds, ...f.params],
          )
          for (const r of rows)
            if (r.type === 'ProductSoldOut') soldOut.push(`${r.product}:${r.variant ?? ''}`)
        }
        return {
          server_now: this.clock().toISOString(),
          categories: menuOf(catalog),
          sold_out: soldOut,
        }
      },
      { readOnly: true },
    )
  }

  /** The location's active register PC (one per location, ADR-018), or null. */
  async activeHub(s: PanelSession): Promise<string | null> {
    const [hub] = await inRestaurant(this.sql, s.restaurant.id, (tx) =>
      tx.query<{ id: string }>(
        `SELECT id FROM hubs WHERE restaurant_id = $1 AND location_id = $2 AND revoked_at IS NULL
         ORDER BY created_at DESC, id DESC LIMIT 1`,
        [s.restaurant.id, s.locationId],
      ),
    )
    return hub?.id ?? null
  }

  /** The location's staff as the hub uploaded it, with who is blocked. No kitchen screens. */
  async staff(s: PanelSession) {
    return inRestaurant(
      this.sql,
      s.restaurant.id,
      async (tx) => {
        const people = (await readSnapshot(tx, s.restaurant.id, s.locationId, 'people')) ?? []
        const roles = (await readSnapshot(tx, s.restaurant.id, s.locationId, 'roles')) ?? []
        const roleNames = new Map(roles.map((r) => [r.id, r.name]))
        const names = new Map(people.map((p) => [p.id, p.name]))
        return {
          server_now: this.clock().toISOString(),
          people: people
            .filter((p) => p.active && !p.screen)
            .map((p) => ({
              id: p.id,
              name: p.name,
              role: p.role_id ? (roleNames.get(p.role_id) ?? null) : null,
              blocked: p.blocked
                ? {
                    at: p.blocked.at,
                    by: p.blocked.by,
                    by_name: p.blocked.by ? (names.get(p.blocked.by) ?? null) : null,
                    reason: p.blocked.reason,
                  }
                : null,
            }))
            .sort((a, b) => a.name.localeCompare(b.name, 'es')),
        }
      },
      { readOnly: true },
    )
  }
}

/** The menu's categories with only what the panel shows (names, prices and variants). */
function menuOf(catalog: Record<string, unknown> | null) {
  const categories = Array.isArray(catalog?.categories) ? catalog.categories : []
  const text = (v: unknown) => (typeof v === 'string' ? v : '')
  return categories.flatMap((c) => {
    if (!c || typeof c !== 'object') return []
    const cat = c as Record<string, unknown>
    const products = Array.isArray(cat.products) ? cat.products : []
    return [
      {
        id: text(cat.id),
        name: text(cat.name),
        products: products.flatMap((p) => {
          if (!p || typeof p !== 'object') return []
          const product = p as Record<string, unknown>
          const variants = Array.isArray(product.variants) ? product.variants : []
          return [
            {
              id: text(product.id),
              name: text(product.name),
              price: typeof product.price === 'number' ? product.price : 0,
              variants: variants.flatMap((v) =>
                v && typeof v === 'object'
                  ? [
                      {
                        id: text((v as Record<string, unknown>).id),
                        name: text((v as Record<string, unknown>).name),
                      },
                    ]
                  : [],
              ),
            },
          ]
        }),
      },
    ]
  })
}

function commandOf(c: Record<string, unknown>, now: Date): PanelCommand {
  const status = String(c.status) as CommandStatus
  const expires = new Date(c.expires_at as string).getTime()
  return {
    id: String(c.id),
    kind: String(c.kind) as CommandKind,
    data: c.data,
    requested_by: { user_id: String(c.requested_by), name: String(c.requested_by_name) },
    created_at: iso(c.created_at) as string,
    expires_at: iso(c.expires_at) as string,
    status: status === 'sent' && now.getTime() > expires + EXPIRY_GRACE_MS ? 'expired' : status,
    reason: (c.reason as string | null) ?? null,
    message: (c.message as string | null) ?? null,
    finished_at: iso(c.finished_at),
  }
}

function requestOf(r: Record<string, unknown>, now: Date): PanelRequest {
  const status = String(r.status) as AuthorizationStatus
  const expired = status === 'pending' && now.getTime() > new Date(r.expires_at as string).getTime()
  return {
    id: String(r.id),
    action: String(r.action),
    aggregate_id: String(r.aggregate_id),
    summary: r.summary as AuthorizationSummary,
    requested_by: { user_id: String(r.requested_by), name: String(r.requested_by_name) },
    device_name: String(r.device_name),
    created_at: iso(r.created_at) as string,
    expires_at: iso(r.expires_at) as string,
    status: expired ? 'expired' : status,
    decided_by: r.decided_by
      ? { user_id: String(r.decided_by), name: String(r.decided_by_name ?? '') }
      : null,
    decided_at: iso(r.decided_at),
    reason: (r.reason as string | null) ?? null,
  }
}
