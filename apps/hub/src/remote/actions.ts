import {
  AUTHORIZABLE_PERMISSIONS,
  type AuthorizationRequest,
  type AuthorizationStatus,
  AuthorizationSummary,
  authorizableFingerprint,
  COMMAND_DATA,
  COMMAND_PERMISSION,
  type CommandData,
  type CommandResult,
  type NewEvent,
  newId,
  type OrderState,
  orderTotals,
  permissionFor,
  pricePerUnit,
  REMOTE_AUTHORIZATION_TTL_MS,
  RemoteCommand,
  signEvent,
  validateNewEvent,
} from '@pos/core'
import { inTransaction, type SqliteDatabase } from '@pos/db'
import type { Connection, FloorSync } from '@pos/sync'
import type { Author } from '../access/records'
import type { AccessError, AccessService } from '../access/service'
import {
  blockStaffMember,
  closeStaffSessions,
  StaffError,
  unblockStaffMember,
} from '../access/staff'
import type { RemoteSource } from '../cloud/remote-reporter'

// The owner's panel acting on the location (task 1.11d, ADR-020), on the register PC:
// - the commands that arrive through the cloud's channel (sold out, close sessions, block,
//   unblock, answer a remote authorization). The hub decides with its own rules and permissions,
//   as for anything a device does (ADR-017), records who, from which device and when, and reports
//   how it ended;
// - the waiters' remote authorization requests: the 5 actions a supervisor's PIN authorizes, asked
//   from the device when nobody with the PIN is around. An approval from the panel becomes the
//   same `authorizations` row a PIN gives, bound to the same event and session.

/** How a rejected command is told in the panel, by its reason. */
const REASONS: Record<string, string> = {
  expired: 'Llegó tarde al local: vuelve a intentarlo',
  no_permission: 'En el local tu rol no permite esto',
  no_author: 'En el local tu usuario no está activo o está bloqueado',
  no_user: 'Esa persona ya no está en el local',
  no_product: 'Ese producto ya no está en la carta del local',
  not_pending: 'Esa solicitud ya no está esperando respuesta',
  self: 'Otra persona con el permiso debe autorizar lo que tú pediste',
  already_authorized: 'Esa acción ya tiene una autorización',
  event_rejected: 'El local no aceptó el cambio',
  internal_error: 'Algo falló en la caja del local',
  interrupted: 'La caja se apagó mientras lo aplicaba: revisa en el local si quedó hecho',
}

export interface RemoteActionsOptions {
  db: SqliteDatabase
  restaurantId: string
  access: AccessService
  /** The floor, to submit the panel's events and tell the devices (null while starting). */
  floor: () => FloorSync | null
  /** The order as the hub has it now; by default the floor's (`FloorSync.order`). */
  order?: (id: string) => OrderState | null
  /** Whether the cloud's channel is open now: without it a remote authorization is not asked. */
  connected?: () => boolean
  /** Something changed that the cloud must hear (a result, a request): the reporter goes. */
  onReport?: () => void
  /** The staff changed (blocked or unblocked): the devices and the cloud's copy read it again. */
  onStaffChange?: () => void
  clock?: () => string
  timers?: { set: (job: () => void, ms: number) => unknown; clear: (handle: unknown) => void }
  onFailure?: (error: unknown) => void
}

type Rejection = { reason: string; message?: string }

const rejected = (reason: string, message?: string): Rejection => ({ reason, message })

/** The events a remote request describes to the panel (ADR-019's five authorizable actions). */
const DESCRIBED: ReadonlySet<string> = new Set([
  'ItemVoided',
  'OrderCanceled',
  'DiscountApplied',
  'WaiterAssigned',
])

/** The stored summary; one that does not parse goes as it is, for the reporter to set aside. */
function summaryOf(raw: unknown): AuthorizationSummary {
  try {
    const value: unknown = JSON.parse(String(raw))
    const parsed = AuthorizationSummary.safeParse(value)
    return parsed.success ? parsed.data : (value as AuthorizationSummary)
  } catch {
    return null as unknown as AuthorizationSummary
  }
}

export interface RemoteRequestInput {
  sessionId: string
  secret: string
  /**
   * The event to authorize, not signed yet. The hub takes from it the action and the fingerprint,
   * and describes it for the panel from its own order: the device does not say what it is.
   */
  event: unknown
}

export interface RemoteRequestState {
  id: string
  status: AuthorizationStatus
  expires_at: string
  /** Once approved: the approval the device puts in its event (`authorization_id`). */
  authorization_id: string | null
  decided_by: string | null
  reason: string | null
}

const err = (code: AccessError['code'], message: string): AccessError => ({
  ok: false,
  code,
  message,
})

export class RemoteActions implements RemoteSource {
  private readonly o: RemoteActionsOptions
  private readonly clock: () => string
  private readonly timers: NonNullable<RemoteActionsOptions['timers']>
  private readonly expiries = new Map<string, unknown>()

  constructor(options: RemoteActionsOptions) {
    this.o = options
    this.clock = options.clock ?? (() => new Date().toISOString())
    this.timers = options.timers ?? {
      set: (job, ms) => {
        const t = setTimeout(job, ms)
        t.unref?.()
        return t
      },
      clear: (handle) => clearTimeout(handle as NodeJS.Timeout),
    }
  }

  private get db() {
    return this.o.db
  }

  private get restaurantId() {
    return this.o.restaurantId
  }

  // ── Commands from the panel ──────────────────────────────────────────

  /**
   * A command arrived through the channel: it is stored once (a resent one changes nothing) and
   * applied. Returns true once stored and finished, so the channel acknowledges it. If the PC
   * stopped halfway, the cloud resends it (it was not acknowledged) and it is finished then.
   */
  receive(raw: RemoteCommand): boolean {
    const parsed = RemoteCommand.safeParse(raw)
    if (!parsed.success) return true
    const c = parsed.data as RemoteCommand
    const known = this.db
      .prepare('SELECT status FROM remote_commands WHERE restaurant_id = ? AND id = ?')
      .get(this.restaurantId, c.id)
    if (known && known.status !== 'received') return true
    if (!known)
      this.db
        .prepare(
          `INSERT INTO remote_commands (id, restaurant_id, kind, data, requested_by,
             requested_by_name, issued_at, expires_at, received_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          c.id,
          this.restaurantId,
          c.kind,
          JSON.stringify(c.data),
          c.by.user_id,
          c.by.name,
          c.issued_at,
          c.expires_at,
          this.clock(),
        )
    this.finish(c)
    this.o.onReport?.()
    return true
  }

  /**
   * Applies a stored command and records how it ended. Everything but sold out is only database
   * work: it goes in one transaction with its outcome, and a rejection leaves nothing behind (a
   * savepoint undoes what was done before refusing). Sold out goes through `receiveBatch`, which
   * has its own transaction and the floor's memory: repeating it after a stop is harmless.
   */
  private finish(c: RemoteCommand) {
    const save = (outcome: Rejection | { message: string } | null) => {
      const isRejection = outcome !== null && 'reason' in outcome
      this.db
        .prepare(
          `UPDATE remote_commands SET status = ?, reason = ?, message = ?, finished_at = ?
           WHERE restaurant_id = ? AND id = ?`,
        )
        .run(
          isRejection ? 'rejected' : 'applied',
          isRejection ? (outcome as Rejection).reason : null,
          isRejection
            ? ((outcome as Rejection).message ?? REASONS[(outcome as Rejection).reason] ?? null)
            : ((outcome as { message: string } | null)?.message ?? null),
          this.clock(),
          this.restaurantId,
          c.id,
        )
    }
    try {
      if (c.kind === 'product_availability') {
        save(this.apply(c))
        return
      }
      inTransaction(this.db, () => {
        this.db.exec('SAVEPOINT remote_command')
        let outcome: Rejection | { message: string } | null
        try {
          outcome = this.apply(c)
        } catch (error) {
          this.db.exec('ROLLBACK TO remote_command')
          this.db.exec('RELEASE remote_command')
          throw error
        }
        if (outcome !== null && 'reason' in outcome) this.db.exec('ROLLBACK TO remote_command')
        this.db.exec('RELEASE remote_command')
        save(outcome)
      })
    } catch (error) {
      this.o.onFailure?.(error)
      save(rejected('internal_error'))
    }
  }

  /**
   * At start: a command left halfway whose time is over will not be resent, so it ends as
   * interrupted (it may or may not have been applied: the panel says to check).
   */
  recover() {
    const now = this.clock()
    // A sold out whose event was stored before the stop: applied, not interrupted.
    const applied = this.db
      .prepare(
        `UPDATE remote_commands SET status = 'applied', reason = NULL,
           message = CASE (SELECT type FROM events e
                           WHERE e.restaurant_id = remote_commands.restaurant_id
                             AND e.id = remote_commands.id)
                     WHEN 'ProductSoldOut' THEN 'Agotado' ELSE 'Disponible otra vez' END,
           finished_at = ?
         WHERE restaurant_id = ? AND status = 'received' AND kind = 'product_availability'
           AND EXISTS (SELECT 1 FROM events e
                       WHERE e.restaurant_id = remote_commands.restaurant_id
                         AND e.id = remote_commands.id)`,
      )
      .run(now, this.restaurantId)
    const changed = this.db
      .prepare(
        `UPDATE remote_commands SET status = 'rejected', reason = 'interrupted', message = ?,
           finished_at = ?
         WHERE restaurant_id = ? AND status = 'received' AND expires_at <= ?`,
      )
      .run(REASONS.interrupted ?? null, now, this.restaurantId, now)
    if (Number(changed.changes) + Number(applied.changes) > 0) this.o.onReport?.()
  }

  /** Applies the command; a rejection says why. `null` or a message: applied. */
  private apply(c: RemoteCommand): Rejection | { message: string } | null {
    // Sold out is its own transaction (the floor's): if the PC stopped after it and before the
    // result, the resent command finds its event and ends as applied, without a second one.
    const done = this.availabilityDone(c)
    if (done) return done
    const now = this.clock()
    if (!(Date.parse(c.expires_at) > Date.parse(now))) return rejected('expired')
    const author = c.by.user_id
    if (!this.o.access.canAct(author)) return rejected('no_author')
    // The hub is the authority: the panel's access too, not only the command's permission (the
    // cloud's copy of the permissions may be late).
    if (
      !this.o.access.can(author, 'remote_access') ||
      !this.o.access.can(author, COMMAND_PERMISSION[c.kind])
    )
      return rejected('no_permission')
    const data = COMMAND_DATA[c.kind].parse(c.data)
    const by: Author = { userId: author, deviceId: this.o.access.panelDevice(now).deviceId }
    try {
      switch (c.kind) {
        case 'product_availability':
          return this.availability(c.id, author, data as CommandData<'product_availability'>, now)
        case 'close_sessions': {
          const d = data as CommandData<'close_sessions'>
          const ids = closeStaffSessions(this.db, this.restaurantId, d.user_id, by, now)
          this.o.floor()?.closeSessions(ids)
          return {
            message:
              ids.length === 0
                ? 'No tenía sesiones abiertas'
                : ids.length === 1
                  ? 'Se cerró 1 sesión'
                  : `Se cerraron ${ids.length} sesiones`,
          }
        }
        case 'block_user': {
          const d = data as CommandData<'block_user'>
          const r = blockStaffMember(this.db, this.restaurantId, d.user_id, d.reason, by, now)
          this.o.floor()?.closeSessions(r.sessionIds)
          if (r.changed) this.o.onStaffChange?.()
          return { message: r.changed ? 'Bloqueada' : 'Ya estaba bloqueada' }
        }
        case 'unblock_user': {
          const d = data as CommandData<'unblock_user'>
          const r = unblockStaffMember(this.db, this.restaurantId, d.user_id, by, now)
          if (r.changed) this.o.onStaffChange?.()
          return { message: r.changed ? 'Desbloqueada' : 'No estaba bloqueada' }
        }
        case 'authorization_decision':
          return this.decide(author, c.by.name, data as CommandData<'authorization_decision'>)
        case 'records_changed':
          // The connection downloads the records before this (`cloud/records.ts`): nothing to do.
          return null
      }
    } catch (e) {
      if (e instanceof StaffError) {
        const gone =
          e.message === 'Esa persona no existe' || e.message === 'Esa persona está archivada'
        return rejected(gone ? 'no_user' : 'invalid', e.message)
      }
      throw e
    }
    return null
  }

  /**
   * Sold out or available again: the event is signed in a session of that person on the panel's
   * device and goes through the same checks as one from a phone (`receiveBatch`).
   */
  private availability(
    commandId: string,
    userId: string,
    d: CommandData<'product_availability'>,
    now: string,
  ): Rejection | { message: string } {
    const product = this.db
      .prepare('SELECT 1 FROM products WHERE restaurant_id = ? AND id = ? AND active = 1')
      .get(this.restaurantId, d.product_id)
    const variant =
      d.variant_id === null
        ? true
        : this.db
            .prepare(
              'SELECT 1 FROM variants WHERE restaurant_id = ? AND id = ? AND product_id = ? AND active = 1',
            )
            .get(this.restaurantId, d.variant_id, d.product_id)
    if (!product || !variant) return rejected('no_product')
    const floor = this.o.floor()
    if (!floor) return rejected('internal_error')
    const session = this.o.access.openPanelSession(userId, now)
    try {
      const max = this.db
        .prepare('SELECT coalesce(max(sequence), 0) AS m FROM events WHERE restaurant_id = ?')
        .get(this.restaurantId)
      const event = {
        // The command's id: a command applied twice (resent after a stop) is one event.
        id: commandId,
        schema_version: 1,
        type: d.sold_out ? 'ProductSoldOut' : 'ProductAvailable',
        aggregate_type: 'product',
        aggregate_id: d.product_id,
        related: [],
        session_id: session.sessionId,
        user_id: userId,
        device_id: session.connection.deviceId,
        authorization_id: null,
        reason: null,
        device_time: now,
        hub_estimated_time: now,
        base_sequence: Number(max?.m ?? 0),
        data: { product_id: d.product_id, variant_id: d.variant_id },
      } as NewEvent
      const signed = { ...event, signature: signEvent(event, session.secret) }
      const [result] = floor.submit(session.connection, [signed])
      if (result?.status !== 'confirmed')
        return rejected(
          'event_rejected',
          result?.status === 'rejected'
            ? `El local no aceptó el cambio (${result.reason})`
            : undefined,
        )
      return { message: d.sold_out ? 'Agotado' : 'Disponible otra vez' }
    } finally {
      this.o.access.closePanelSession(session.sessionId)
    }
  }

  /** A sold-out command whose event is already stored: applied (null: not that case). */
  private availabilityDone(c: RemoteCommand): { message: string } | null {
    if (c.kind !== 'product_availability') return null
    const e = this.db
      .prepare('SELECT type FROM events WHERE restaurant_id = ? AND id = ?')
      .get(this.restaurantId, c.id)
    if (!e) return null
    return { message: e.type === 'ProductSoldOut' ? 'Agotado' : 'Disponible otra vez' }
  }

  unreportedResults(): CommandResult[] {
    return this.db
      .prepare(
        `SELECT id, status, reason, message FROM remote_commands
         WHERE restaurant_id = ? AND status <> 'received' AND reported_at IS NULL
         ORDER BY received_at, id LIMIT 500`,
      )
      .all(this.restaurantId)
      .map((r) => ({
        id: String(r.id),
        status: String(r.status) as 'applied' | 'rejected',
        reason: r.reason === null ? null : String(r.reason).slice(0, 60),
        message: r.message === null ? null : String(r.message).slice(0, 300),
      }))
  }

  markResultsReported(ids: readonly string[]) {
    const now = this.clock()
    const mark = this.db.prepare(
      'UPDATE remote_commands SET reported_at = ? WHERE restaurant_id = ? AND id = ?',
    )
    inTransaction(this.db, () => {
      for (const id of ids) mark.run(now, this.restaurantId, id)
    })
  }

  // ── Remote authorization (the device asks) ───────────────────────────

  /**
   * The waiter asks for a remote authorization of an authorizable action, for the exact event
   * (its `fingerprint`), from their open session. Without the cloud's channel it is not asked (the
   * device says to ask for the PIN). Asking again for the same event gives the same request.
   */
  request(
    connection: Connection,
    data: RemoteRequestInput,
  ): { ok: true; state: RemoteRequestState } | AccessError {
    const session = this.o.access.actingUser(connection, data)
    if (!session.ok) return session
    const valid = validateNewEvent(data.event)
    if (!valid.ok) return err('invalid_data', 'Datos con formato inesperado')
    const event = valid.event
    if (event.signature !== undefined || event.authorization_id !== null)
      return err('invalid_data', 'Datos con formato inesperado')
    if (
      event.session_id !== data.sessionId ||
      event.user_id !== session.userId ||
      event.device_id !== connection.deviceId
    )
      return err('invalid_data', 'Esa acción no es de tu sesión')
    const order = (this.o.order ?? ((id) => this.o.floor()?.order(id) ?? null))(event.aggregate_id)
    if (!order) return err('invalid_data', 'La caja todavía no tiene ese pedido: espera un momento')
    const action = permissionFor(event, order)
    // Only what the panel can describe as it is: removing a discount or taking extras off a sent
    // item need the same permissions, but would show as «Dar un descuento» or with no detail.
    if (!action || !AUTHORIZABLE_PERMISSIONS.has(action) || !DESCRIBED.has(event.type))
      return err('invalid_data', 'Esa acción no se autoriza a distancia: pide el PIN')
    const fingerprint = authorizableFingerprint(event)
    // Checked before storing: a summary the cloud would refuse never enters the queue.
    const described = AuthorizationSummary.safeParse(this.summarize(event, order))
    if (!described.success) return err('invalid_data', 'Esa acción no se puede describir al panel')
    const summary = described.data
    this.expire()
    const existing = this.db
      .prepare(
        `SELECT * FROM remote_authorizations WHERE restaurant_id = ? AND event_id = ?
           AND session_id = ? AND status IN ('pending', 'approved')
         ORDER BY created_at DESC LIMIT 1`,
      )
      .get(this.restaurantId, event.id, data.sessionId)
    if (
      existing &&
      existing.content_hash === fingerprint &&
      Number(existing.order_sequence) === order.lastSequence
    )
      return { ok: true, state: this.stateOf(existing) }
    const authorized = this.db
      .prepare('SELECT 1 FROM authorizations WHERE restaurant_id = ? AND event_id = ?')
      .get(this.restaurantId, event.id)
    if (authorized) return err('already_authorized', 'Esa acción ya tiene una autorización')
    if (!(this.o.connected?.() ?? false))
      return err('offline', 'La caja no tiene conexión con la nube: pide el PIN de un supervisor')
    const now = this.clock()
    const id = newId()
    const expiresAt = new Date(Date.parse(now) + REMOTE_AUTHORIZATION_TTL_MS).toISOString()
    this.db
      .prepare(
        `INSERT INTO remote_authorizations (id, restaurant_id, session_id, requested_by, device_id,
           action, aggregate_id, event_id, content_hash, order_sequence, summary, created_at,
           expires_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        this.restaurantId,
        data.sessionId,
        session.userId,
        connection.deviceId,
        action,
        event.aggregate_id,
        event.id,
        fingerprint,
        order.lastSequence,
        JSON.stringify(summary),
        now,
        expiresAt,
        now,
      )
    // When it expires the device and the cloud hear it, even if nobody asks.
    this.expiries.set(
      id,
      this.timers.set(() => {
        this.expiries.delete(id)
        this.expire()
      }, REMOTE_AUTHORIZATION_TTL_MS + 1000),
    )
    this.o.onReport?.()
    return { ok: true, state: this.stateOf(this.row(id)) }
  }

  /**
   * What the panel shows before deciding, taken from the hub's own order (never from the device):
   * the table, the order's number, the product, how many and how much (docs/DINERO.md: the
   * line's price per unit with its modifiers; the order's net when canceling).
   */
  private summarize(event: NewEvent, order: OrderState): AuthorizationSummary {
    const tables = [order.tableId, ...order.mergedTables]
      .filter((t): t is string => t !== null)
      .map(
        (t) =>
          this.db
            .prepare('SELECT name FROM dining_tables WHERE restaurant_id = ? AND id = ?')
            .get(this.restaurantId, t)?.name,
      )
      .filter((n) => n !== undefined && n !== null)
      .map(String)
    const base = {
      table: tables.length > 0 ? `Mesa ${tables.join(' + ')}`.slice(0, 80) : null,
      order_number: order.dayNumber,
      product: null as string | null,
      quantity: null as number | null,
      amount: null as number | null,
      reason: event.reason?.slice(0, 200) ?? null,
      detail: null as string | null,
    }
    const itemName = (id: string) => order.items[id]?.name.slice(0, 160) ?? null
    switch (event.type) {
      case 'ItemVoided': {
        const item = order.items[event.data.item_id]
        return {
          ...base,
          product: itemName(event.data.item_id),
          quantity: event.data.quantity,
          amount: item ? event.data.quantity * pricePerUnit(item) : null,
        }
      }
      case 'OrderCanceled':
        return { ...base, amount: orderTotals(order).net }
      case 'DiscountApplied': {
        const only = event.data.amounts.length === 1 ? event.data.amounts[0] : undefined
        return {
          ...base,
          product: event.data.scope === 'item' && only ? itemName(only.item_id) : null,
          quantity: event.data.unit_count,
          amount: event.data.amounts.reduce((a, m) => a + m.amount, 0),
        }
      }
      case 'DiscountRemoved': {
        // Removing gives the money back to the check: the panel reads what it was and on what.
        const d = order.discounts[event.data.discount_id]
        const ids = d ? Object.keys(d.amounts) : []
        const kind = d?.rule === 'comp' ? 'la cortesía' : 'el descuento'
        return {
          ...base,
          product: d?.scope === 'item' && ids[0] ? itemName(ids[0]) : null,
          amount: d ? Object.values(d.amounts).reduce((a, b) => a + b, 0) : null,
          detail: `Quitar ${kind}${d?.scope === 'order' ? ' de toda la cuenta' : ''}: la cuenta vuelve a cobrarlo`,
        }
      }
      case 'WaiterAssigned': {
        const to = this.o.access.nameOf(event.data.waiter_id)
        return { ...base, detail: to ? `Pasa a ${to}`.slice(0, 160) : null }
      }
      default:
        return base
    }
  }

  /** The request as the device that asked sees it (only from its session). */
  state(
    connection: Connection,
    data: { sessionId: string; secret: string; id: string },
  ): { ok: true; state: RemoteRequestState } | AccessError {
    const session = this.o.access.actingUser(connection, data)
    if (!session.ok) return session
    this.expire()
    const r = this.row(data.id)
    if (!r || r.session_id !== data.sessionId) return err('invalid_data', 'Esa solicitud no existe')
    return { ok: true, state: this.stateOf(r) }
  }

  /** The waiter cancels it before the answer (only one still waiting). */
  cancel(
    connection: Connection,
    data: { sessionId: string; secret: string; id: string },
  ): { ok: true; state: RemoteRequestState } | AccessError {
    const session = this.o.access.actingUser(connection, data)
    if (!session.ok) return session
    this.expire()
    const r = this.row(data.id)
    if (!r || r.session_id !== data.sessionId) return err('invalid_data', 'Esa solicitud no existe')
    if (r.status !== 'pending') return { ok: true, state: this.stateOf(r) }
    const now = this.clock()
    this.db
      .prepare(
        `UPDATE remote_authorizations SET status = 'canceled', updated_at = ?, reported_at = NULL
         WHERE restaurant_id = ? AND id = ? AND status = 'pending'`,
      )
      .run(now, this.restaurantId, data.id)
    this.clearExpiry(data.id)
    this.o.onReport?.()
    return { ok: true, state: this.stateOf(this.row(data.id)) }
  }

  /**
   * The panel's answer. Whoever decides needs «Autorizar a distancia», must be active and not
   * blocked, and is not whoever asked. Approving issues the same single-use approval a PIN gives,
   * bound to the event's content and the waiter's session, and names the request.
   */
  private decide(
    deciderId: string,
    deciderName: string,
    d: CommandData<'authorization_decision'>,
  ): Rejection | { message: string } {
    this.expire()
    const now = this.clock()
    return inTransaction(this.db, () => {
      const r = this.row(d.request_id)
      if (!r) return rejected('not_pending', 'Esa solicitud no existe en el local')
      if (r.status !== 'pending')
        return rejected(
          'not_pending',
          r.status === 'canceled'
            ? 'El mesero ya la canceló'
            : r.status === 'expired'
              ? 'Ya venció'
              : 'Ya tenía respuesta',
        )
      if (r.requested_by === deciderId) return rejected('self')
      const name = (this.o.access.nameOf(deciderId) ?? deciderName).slice(0, 120)
      let authorizationId: string | null = null
      if (d.approve) {
        const already = this.db
          .prepare('SELECT 1 FROM authorizations WHERE restaurant_id = ? AND event_id = ?')
          .get(this.restaurantId, String(r.event_id))
        if (already) return rejected('already_authorized')
        authorizationId = newId()
        this.db
          .prepare(
            `INSERT INTO authorizations (id, restaurant_id, supervisor_id, action, aggregate_id,
               event_id, issued_at, content_hash, session_id, remote_request_id)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            authorizationId,
            this.restaurantId,
            deciderId,
            String(r.action),
            String(r.aggregate_id),
            String(r.event_id),
            now,
            String(r.content_hash),
            String(r.session_id),
            String(r.id),
          )
      }
      this.db
        .prepare(
          `UPDATE remote_authorizations SET status = ?, decided_by = ?, decided_by_name = ?,
             decided_at = ?, reason = ?, authorization_id = ?, updated_at = ?, reported_at = NULL
           WHERE restaurant_id = ? AND id = ?`,
        )
        .run(
          d.approve ? 'approved' : 'rejected',
          deciderId,
          name,
          now,
          d.approve ? null : d.reason,
          authorizationId,
          now,
          this.restaurantId,
          String(r.id),
        )
      this.clearExpiry(String(r.id))
      this.o
        .floor()
        ?.notifyAuthorization(
          String(r.device_id),
          String(r.id),
          d.approve ? 'approved' : 'rejected',
        )
      return { message: d.approve ? 'Autorizada' : 'Rechazada' }
    })
  }

  /** The requests whose 5 minutes passed are expired now; the device and the cloud hear it. */
  expire() {
    const now = this.clock()
    const gone = this.db
      .prepare(
        `UPDATE remote_authorizations SET status = 'expired', updated_at = ?, reported_at = NULL
         WHERE restaurant_id = ? AND status = 'pending' AND expires_at <= ?
         RETURNING id, device_id`,
      )
      .all(now, this.restaurantId, now)
    for (const g of gone) {
      this.clearExpiry(String(g.id))
      this.o.floor()?.notifyAuthorization(String(g.device_id), String(g.id), 'expired')
    }
    if (gone.length > 0) this.o.onReport?.()
  }

  unreportedRequests(): { request: AuthorizationRequest; updatedAt: string }[] {
    this.expire()
    return this.db
      .prepare(
        `SELECT a.*, u.name AS requested_by_name, d.name AS device_name
         FROM remote_authorizations a
         LEFT JOIN users u ON u.id = a.requested_by
         LEFT JOIN devices d ON d.id = a.device_id
         WHERE a.restaurant_id = ? AND a.reported_at IS NULL
         ORDER BY a.created_at, a.id LIMIT 500`,
      )
      .all(this.restaurantId)
      .map((r) => ({
        updatedAt: String(r.updated_at),
        request: {
          id: String(r.id),
          action: String(r.action),
          aggregate_id: String(r.aggregate_id),
          // A row that does not pass (stored by an older version) is left as it is: the reporter
          // sets it aside by the schema, and the rest of both queues goes on.
          summary: summaryOf(r.summary),
          requested_by: {
            user_id: String(r.requested_by),
            name: String(r.requested_by_name ?? '').slice(0, 120),
          },
          device_name: String(r.device_name ?? '').slice(0, 80),
          created_at: String(r.created_at),
          expires_at: String(r.expires_at),
          status: String(r.status) as AuthorizationStatus,
          decided_by:
            r.decided_by === null
              ? null
              : {
                  user_id: String(r.decided_by),
                  name: String(r.decided_by_name ?? '').slice(0, 120),
                },
          decided_at: r.decided_at === null ? null : String(r.decided_at),
          reason: r.reason === null ? null : String(r.reason).slice(0, 200),
        },
      }))
  }

  markRequestsReported(items: readonly { id: string; updatedAt: string }[]) {
    const now = this.clock()
    const mark = this.db.prepare(
      'UPDATE remote_authorizations SET reported_at = ? WHERE restaurant_id = ? AND id = ? AND updated_at = ?',
    )
    inTransaction(this.db, () => {
      for (const i of items) mark.run(now, this.restaurantId, i.id, i.updatedAt)
    })
  }

  /** Stops the expiry timers (closing the hub). */
  stop() {
    for (const t of this.expiries.values()) this.timers.clear(t)
    this.expiries.clear()
  }

  private clearExpiry(id: string) {
    const t = this.expiries.get(id)
    if (t !== undefined) this.timers.clear(t)
    this.expiries.delete(id)
  }

  private row(id: string) {
    return this.db
      .prepare('SELECT * FROM remote_authorizations WHERE restaurant_id = ? AND id = ?')
      .get(this.restaurantId, id)
  }

  private stateOf(r: Record<string, unknown> | undefined): RemoteRequestState {
    if (!r) throw new Error('Missing remote authorization')
    return {
      id: String(r.id),
      status: String(r.status) as AuthorizationStatus,
      expires_at: String(r.expires_at),
      authorization_id: r.authorization_id === null ? null : String(r.authorization_id),
      decided_by: r.decided_by_name === null ? null : String(r.decided_by_name),
      reason: r.reason === null ? null : String(r.reason),
    }
  }
}
