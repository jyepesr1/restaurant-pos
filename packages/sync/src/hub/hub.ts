import {
  applyEvent,
  businessDay,
  fullConfig,
  type IssueType,
  isLargeVariance,
  type NewEvent,
  newId,
  type OrderEvent,
  type OrderState,
  otherMethodsReconciliation,
  pendingOfDays,
  percentMatches,
  permissionFor,
  rebuild,
  type ShiftReconciliation,
  shiftReconciliation,
  type TipDays,
  tipDays,
  validateNewEvent,
} from '@pos/core'
import { eventFingerprint, fingerprint } from '../fingerprint'
import { ordersOf } from '../orders'
import { type DeviceType, type EventResult, type HubMessage, PAGE_SIZE } from '../protocol'
import {
  type ReportData,
  reportData,
  type ShiftClose,
  savedReconciliation,
  shiftClose,
} from './report'
import { type ConflictType, type HubStore, IMPORTED_FINGERPRINT } from './store'

export interface ConfigHub {
  restaurantId: string
  timeZone: string
  businessDayStart: string
  /**
   * Changes when the hub is reinstalled or restored; stored outside the database
   * (docs/SYNC.md#fallas-y-qué-pasa).
   */
  instance: string
  clock: () => string
  /** Sessions, permissions and supervisor approvals (docs/SYNC.md#seguridad). */
  access: AccessControl
  /** An event made the hub fail and was rejected as `internal_error`: for the log. */
  onInternalError?: (error: unknown, eventId: string) => void
  /**
   * Compares what an item copied (price, extras, tax) with the catalog at its
   * `catalog_version` (docs/DINERO.md#precio-copiado). Without it, nothing is checked.
   */
  prices?: PriceChecker
  /**
   * Runs inside the event's transaction, once it is saved: whatever it writes is kept or lost with
   * it (the print jobs for the tickets, ADR-015). It receives each order the event touches, before
   * and after applying it. If it fails, the event is still accepted and the failure goes to
   * `onSaveFailure`: a misconfigured printer cannot hold up orders.
   */
  onSave?: (event: OrderEvent, orders: OrderChange[]) => void
  onSaveFailure?: (error: unknown, eventId: string) => void
  /**
   * The restaurant's current checkout rules (task 1.6): a cash payment carries its rounding
   * rule (docs/DINERO.md#pagos), the method is enabled and the card names an active
   * card terminal. Without them, nothing is checked.
   */
  checkoutRules?: () => {
    multiple: number
    mode: string
    methods: readonly string[]
    /** The restaurant's active custom methods. */
    customMethods?: readonly string[]
    cardTerminals: readonly string[]
    /** Variance from which the register close asks for a justification (task 1.7). */
    varianceThreshold?: number
  }
  /**
   * Whether a register device is still in use here (active and not withdrawn): another register
   * goes on with its open shift (`ShiftRegisterChanged`) only if it is not. Without it, none can.
   */
  registerInUse?: (deviceId: string) => boolean
  /**
   * Whether the event waits because its order has money in quarantine that may still be recorded
   * (docs/DINERO.md): taking it could leave the same money twice. `resent`: a hub had already
   * confirmed it before being restored, and its device sends it again. Without it, nothing is
   * checked.
   */
  heldMoney?: (event: NewEvent, resent: boolean) => boolean
  /**
   * Whether a table is on the floor plan (`active`), was archived or never existed (`null`). Opening
   * on a table that does not exist is rejected; moving or merging also needs it active. Without
   * it, nothing is checked.
   */
  tableState?: (tableId: string) => 'active' | 'archived' | null
  /**
   * The table lock by waiter (`table_lock_by_waiter`, ADR-011): when it is on, only the order's
   * waiter changes it; whoever may reassign tables (`exempt`) too. Without it, there is no lock.
   */
  tableLock?: { enabled(): boolean; exempt(userId: string, event: NewEvent): boolean }
}

/** An open register shift (tasks 1.6 and 1.7): closed with `ShiftClosed`. */
export interface RegisterShift {
  id: string
  /** The register device where it was opened (for now each register is one device). */
  registerId: string
  base: number
  openedAt: string
  userId: string
}

export interface OrderChange {
  before: OrderState | null
  after: OrderState | null
}

/**
 * Returns what does not match the catalog, or `null` if everything matches. `order`: the order as
 * the hub has it before the event (a change of options is checked against its line).
 */
export interface PriceChecker {
  review(event: NewEvent, order?: OrderState | null): string | null
}

/** What the hub knows about a connection's device (given by its token). */
export interface Connection {
  deviceId: string
  type: DeviceType
  /** If the device was revoked, when. */
  revokedAt: string | null
}

export type AccessVerdict =
  | { ok: true; authorizedById: string | null; authorizationId: string | null }
  | { ok: false; reason: string; quarantine?: boolean }

/**
 * Who can create each event. The hub does not trust the user the event claims: it compares it
 * with the session, which must belong to that device and be open at the event's time. The
 * permission is checked against the role on receipt; without it, a supervisor approval is valid.
 */
export interface AccessControl {
  /** `order`: the order's state before the event (some permissions depend on it). */
  verify(connection: Connection, event: NewEvent, order: OrderState | null): AccessVerdict
  /** The event was saved: runs in the same transaction (uses the approval and the session). */
  recordUse(event: NewEvent, verdict: Extract<AccessVerdict, { ok: true }>): void
}

/** Window in which the device's estimated time is accepted for the business day. */
const BEFORE_MAX_MS = 12 * 60 * 60 * 1000
const AFTER_MAX_MS = 60 * 1000

/** A real event takes a few hundred bytes; more than this is a bug or abuse. */
const MAX_CONTENT = 64 * 1024
/** Quarantined events per device: more than this is rejected. */
const MAX_QUARANTINE = 500

/**
 * Reducer issues that, if the device was not up to date, are a conflict (accepted and flagged
 * at the register) rather than a rejection (docs/SYNC.md#rechazos-cuarentena-y-conflictos).
 */
const CONFLICTS: Partial<Record<IssueType, ConflictType>> = {
  item_not_found: 'item_not_found',
  item_already_sent: 'item_already_sent',
  invalid_item_status: 'item_already_sent',
  item_already_voided: 'item_already_voided',
  // Removing more than what is left: another device already removed part of it.
  invalid_quantity: 'item_already_voided',
  order_closed: 'order_closed',
}

/**
 * Whether an open order occupies that table: its own or one merged into it (task 1.5). One that
 * moved all its products to another table, or had all of them voided, no longer occupies it; one
 * just opened, or one where the waiter removed what had not been sent yet, does.
 */
const occupies = (p: OrderState, tableId: string) =>
  p.status === 'open' &&
  (p.tableId === tableId || p.mergedTables.includes(tableId)) &&
  (Object.values(p.items).some((i) => i.status !== 'voided') ||
    (Object.keys(p.items).length === 0 && !p.emptiedOnMove))

/**
 * The tables an event makes an order occupy that it did not occupy before: on opening, moving or
 * merging, but also on reopening a check or adding to an emptied order.
 */
function tablesItTakes(before: OrderState | null, after: OrderState | null): string[] {
  if (!after || after.tableId === null) return []
  return [after.tableId, ...after.mergedTables].filter(
    (m) => occupies(after, m) && !(before && occupies(before, m)),
  )
}

/** Moving to or merging with an occupied table requires being up to date: done online. */
const ENTRY_ONLINE = new Set(['OrderMovedTable', 'TablesMerged'])

/** The close justification threshold if the restaurant's does not arrive (the default one). */
const REGISTER_VARIANCE_THRESHOLD = fullConfig().register_variance_threshold

/** Events of a waiter on someone else's order that the table lock stops (ADR-011). */
const LOCKED_PERMISSIONS = new Set(['take_order', 'remove_unsent_item'])

/** The tables an event names, for the hub to check they exist. */
function tablesNamed(event: NewEvent): { ids: string[]; mustBeActive: boolean } {
  switch (event.type) {
    case 'OrderOpened':
      // An offline waiter may have opened on a table archived meanwhile: the floor shows it apart.
      return { ids: event.data.table_id ? [event.data.table_id] : [], mustBeActive: false }
    case 'OrderMovedTable':
      return { ids: [event.data.target_table_id], mustBeActive: true }
    case 'TablesMerged':
      return { ids: event.data.table_ids, mustBeActive: true }
    case 'TableMarkedDirty':
    case 'TableCleaned':
    case 'TableReserved':
    case 'TableReservationCanceled':
      return { ids: [event.data.table_id], mustBeActive: false }
    default:
      return { ids: [], mustBeActive: false }
  }
}

/** Moving and merging require a connection with the hub: they are never a conflict. */
const ALWAYS_ONLINE = new Set(['ItemsMoved', 'OrdersMerged'])

export { ordersOf }

/**
 * Orders named by an event that may be malformed (a format rejection must not sink the
 * batch or the hub).
 */
function aggregatesFromRaw(raw: unknown): string[] {
  if (typeof raw !== 'object' || raw === null) return []
  const { aggregate_id, related } = raw as { aggregate_id?: unknown; related?: unknown }
  return [
    ...(typeof aggregate_id === 'string' ? [aggregate_id] : []),
    ...(Array.isArray(related) ? related.filter((r): r is string => typeof r === 'string') : []),
  ]
}

/** What the hub needs from an event before validating it: id, fingerprint and if it is usable. */
interface Identified {
  id: string
  fingerprint: string
  /** What is stored in the rejection (valid JSON). */
  content: string
  /** Whether it is too large or too deeply nested to even validate. */
  issue: string | null
}

/**
 * The event without the hub's verdict (`unapplied`, task 1.7b), if a device sends it: only the hub
 * gives it (an app cached from before resends what it stored after a restore). Without it the
 * event keeps its fingerprint, so it is recognized as the same one.
 */
function withoutVerdict(raw: unknown): unknown {
  if (
    typeof raw !== 'object' ||
    raw === null ||
    Array.isArray(raw) ||
    !Object.hasOwn(raw, 'unapplied')
  )
    return raw
  const { unapplied: _u, ...rest } = raw as Record<string, unknown>
  return rest
}

function identify(raw: unknown): Identified {
  const candidate = (raw as { id?: unknown } | null)?.id
  const id = typeof candidate === 'string' && candidate.length <= 100 ? candidate : ''
  let content: string
  try {
    content = JSON.stringify(raw) ?? 'null'
  } catch {
    return { id, fingerprint: 'no-fingerprint', content: '"omitted"', issue: 'too_deeply_nested' }
  }
  if (content.length > MAX_CONTENT)
    return { id, fingerprint: 'no-fingerprint', content: '"omitted"', issue: 'too_large' }
  try {
    return { id, fingerprint: eventFingerprint(raw), content, issue: null }
  } catch {
    return { id, fingerprint: 'no-fingerprint', content: '"omitted"', issue: 'too_deeply_nested' }
  }
}

/** Other devices do not receive the session of whoever created the event. */
const forDevice = (event: OrderEvent, deviceId: string | null): OrderEvent =>
  event.device_id === deviceId || event.session_id === null ? event : { ...event, session_id: null }

/** The events that move the tip pool (`tipPoolBalance`). */
const TIP_POOL_TYPES: ReadonlySet<string> = new Set([
  'PaymentRecorded',
  'PaymentVoided',
  'RefundRecorded',
  'CashMovementRecorded',
  'CashMovementVoided',
])

/**
 * The sync hub: authority over the floor. Validates, numbers and saves each event. Keeps in memory
 * the projection of the open orders (rebuilt from the events at startup); that of a closed order
 * is rebuilt from the database when needed.
 */
/** Aggregates only the register receives: the cash of its shifts and the audit. */
const ONLY_REGISTER_SEES: readonly string[] = ['register_shift', 'system']

export class HubSync {
  /** Only open orders: closed ones are rebuilt from the database. */
  private readonly orders = new Map<string, OrderState>()
  /** Open register shifts, by id. */
  private readonly shifts = new Map<string, RegisterShift>()
  /** The events of each open shift: its opening, payments, movements and counts. */
  private readonly shiftEvents = new Map<string, OrderEvent[]>()
  /**
   * What moves the tip pool (DINERO.md#fondo-de-propinas), of every day: payments, their voids and
   * refunds, tip payouts and their voids. A payout cannot leave the pool below 0.
   */
  private readonly tipPoolEvents: OrderEvent[] = []
  /**
   * What is sold out now (`ProductSoldOut` not followed by `ProductAvailable`): the whole product
   * (`product:`) or one of its variants (`product:variant`), folded as the devices fold it.
   */
  private readonly soldOut = new Set<string>()
  private readonly store: HubStore
  private readonly config: ConfigHub

  constructor(store: HubStore, config: ConfigHub) {
    this.store = store
    this.config = config
    this.rebuildProjections()
  }

  /**
   * Whether the table has an open order, its own or a merged group's (then it is not archived in
   * the floor plan).
   */
  hasOpenOrder(tableId: string): boolean {
    for (const p of this.orders.values()) if (occupies(p, tableId)) return true
    return false
  }

  /** The open shift of a register, if any. */
  openShift(registerId: string): RegisterShift | null {
    for (const t of this.shifts.values()) if (t.registerId === registerId) return t
    return null
  }

  /**
   * The tips each business day still has to pay out (`tipDays`): from what the cloud gave for the
   * days before this hub's history, if it was installed from there.
   */
  tipPoolDays(): TipDays {
    return tipDays(this.tipPoolEvents, { carried: this.store.tipPoolCarried?.() ?? null })
  }

  /**
   * The tip pool's balance now: every tip recorded minus every payout (both net of voids), the
   * sum of its days.
   */
  tipPool(): number {
    let total = 0
    for (const n of this.tipPoolDays().values()) total += n
    return total
  }

  /** Current projection of an order. */
  order(id: string): OrderState | null {
    return this.orders.get(id) ?? rebuild(this.store.aggregateEvents(id), id)
  }

  welcomeMessage(): Extract<HubMessage, { type: 'welcome' }> {
    return {
      type: 'welcome',
      hub_instance: this.config.instance,
      max_sequence: this.store.maxSequence(),
      hub_time: this.config.clock(),
      takes_resent: true,
    }
  }

  /** Events after `from`, by pages, with `until` even if the view filters some out. */
  pull(
    from: number,
    type: DeviceType,
    deviceId: string | null = null,
  ): Extract<HubMessage, { type: 'events' }> {
    const page = this.store.eventsSince(from, PAGE_SIZE)
    return {
      type: 'events',
      events: page.filter((e) => this.sees(type, e)).map((e) => forDevice(e, deviceId)),
      until: page.at(-1)?.sequence ?? from,
      has_more: page.length === PAGE_SIZE,
    }
  }

  /**
   * Which events each device type sees (closing of phase 1, docs/SYNC.md#suscripciones-por-tipo-de-dispositivo):
   * the register everything; a waiter's phone and a kitchen screen neither the cash of the
   * register shifts nor the audit. A device that becomes a register pulls again from 0.
   */
  sees(type: DeviceType, event: OrderEvent): boolean {
    return type === 'register' || !ONLY_REGISTER_SEES.includes(event.aggregate_type)
  }

  /**
   * `new` message to broadcast an accepted event. `previous_until` is the last sequence before it
   * that this device type sees: everything in between is not for it, so a device whose cursor is
   * there or later has nothing missing.
   */
  fresh(
    event: OrderEvent,
    deviceId: string | null = null,
    type: DeviceType = 'register',
    previousUntil: number = this.previousUntil(event, type),
  ): Extract<HubMessage, { type: 'new' }> {
    return {
      type: 'new',
      event: forDevice(event, deviceId),
      previous_until: previousUntil,
      until: event.sequence,
    }
  }

  /** The last sequence before this event that the type sees (one lookup per type and event). */
  previousUntil(event: OrderEvent, type: DeviceType): number {
    return type === 'register'
      ? event.sequence - 1
      : this.store.lastSequenceBefore(event.sequence, ONLY_REGISTER_SEES)
  }

  /**
   * Processes a batch: one event per transaction, in order. If one is rejected, the following ones
   * for the same order in the batch are too (they depend on it). Returns the result of each one and
   * the accepted ones, to broadcast them. `resent`: the ones its device says a hub had already
   * confirmed before being restored.
   */
  receiveBatch(
    connection: Connection,
    events: readonly unknown[],
    resent: ReadonlySet<string> = new Set(),
  ): { results: EventResult[]; acceptedEvents: OrderEvent[] } {
    const rejectedList = new Set<string>()
    const results: EventResult[] = []
    const acceptedEvents: OrderEvent[] = []
    for (const sent of events) {
      const raw = withoutVerdict(sent)
      const data = identify(raw)
      let processed: { result: EventResult; accepted: OrderEvent | null }
      try {
        processed = this.store.transaction(() =>
          this.processEvent(connection, raw, data, rejectedList, resent.has(data.id)),
        )
      } catch (error) {
        // If the rejection cannot be saved either, the store is down: let the hub restart
        // (it throws). If it can, the problem is this event: rejecting it keeps it from crashing
        // the hub every time the device resends it.
        processed = this.store.transaction(() =>
          this.reject(connection, data, 'internal_error', this.config.clock()),
        )
        this.config.onInternalError?.(error, data.id)
      }
      const { result, accepted } = processed
      results.push(result)
      if (accepted) {
        acceptedEvents.push(accepted)
        this.applyToProjections(accepted)
      }
      if (result.status === 'rejected') {
        for (const id of aggregatesFromRaw(raw)) rejectedList.add(id)
      }
    }
    return { results, acceptedEvents }
  }

  conflicts() {
    return this.store.conflicts()
  }

  /**
   * Records a sensitive action the hub itself did for someone (`ActionAudited`: a Z report
   * reprinted, the drawer tested, a ticket discarded). No device creates these events (the access
   * rules reject them, `hub_only`): the hub route that did the action already checked the
   * session's permission. Returns the saved event, or throws if it is not an audited action.
   */
  recordAudit(raw: NewEvent): OrderEvent {
    const validation = validateNewEvent(raw)
    if (!validation.ok) throw new Error(`Invalid audited action: ${validation.errors[0]}`)
    const event = validation.event
    if (event.type !== 'ActionAudited') throw new Error(`Not an audited action: ${event.type}`)
    return this.store.transaction(() => {
      const saved = this.store.byId(event.id)
      if (saved) return saved.event
      const receivedAt = this.config.clock()
      const day = businessDay(
        this.timeForDay(event.hub_estimated_time, receivedAt),
        this.config.timeZone,
        this.config.businessDayStart,
      )
      const candidate = {
        ...event,
        sequence: this.store.maxSequence() + 1,
        received_at: receivedAt,
        business_day: day,
        assignments: {},
        affects: [],
        authorized_by_id: null,
      } as OrderEvent
      this.store.saveEvent(candidate, eventFingerprint(event), [event.aggregate_id])
      if (this.config.onSave) {
        try {
          this.config.onSave(candidate, [])
        } catch (error) {
          this.config.onSaveFailure?.(error, candidate.id)
        }
      }
      return candidate
    })
  }

  // ── Internals ────────────────────────────────────────────────────────

  /**
   * Goes through every event and keeps the open orders. With years of data this gets slow:
   * in Phase 1 the projections are stored in the database.
   */
  private rebuildProjections() {
    const all = new Map<string, OrderState>()
    let from = 0
    for (;;) {
      const page = this.store.eventsSince(from, PAGE_SIZE)
      for (const event of page) {
        this.applyToShifts(event)
        this.applyToSoldOut(event)
        if (event.aggregate_type !== 'order') continue
        for (const id of ordersOf(event)) {
          const r = applyEvent(all.get(id) ?? null, event)
          if (r.status) all.set(id, r.status)
        }
      }
      if (page.length < PAGE_SIZE) break
      from = page.at(-1)?.sequence ?? from
    }
    for (const [id, order] of all) if (order.status === 'open') this.orders.set(id, order)
  }

  /**
   * Tracks the open shifts and the events of each one (task 1.7): the reconciliation at close is
   * computed from them. A close removes the shift; a payment can no longer land in it.
   */
  private applyToShifts(event: OrderEvent) {
    const add = (shiftId: string, ...events: OrderEvent[]) =>
      this.shiftEvents.get(shiftId)?.push(...events)
    if (TIP_POOL_TYPES.has(event.type)) this.tipPoolEvents.push(event)
    switch (event.type) {
      case 'ShiftOpened':
        this.shifts.set(event.aggregate_id, {
          id: event.aggregate_id,
          registerId: event.data.register_id,
          base: event.data.base,
          openedAt: event.received_at,
          userId: event.user_id,
        })
        this.shiftEvents.set(event.aggregate_id, [event])
        break
      case 'PaymentRecorded':
        add(event.data.register_shift_id, event)
        break
      case 'PaymentVoided':
      case 'RefundRecorded': {
        // The void or refund lands in the shift where it is recorded: that shift needs the payment
        // it reverses (its method), even if it was charged in another shift.
        const payment = this.store
          .aggregateEvents(event.aggregate_id)
          .find((e) => e.type === 'PaymentRecorded' && e.data.payment_id === event.data.payment_id)
        const list = this.shiftEvents.get(event.data.register_shift_id)
        if (payment && list && !list.some((e) => e.id === payment.id))
          add(event.data.register_shift_id, payment)
        add(event.data.register_shift_id, event)
        break
      }
      case 'ShiftRegisterChanged': {
        const shift = this.shifts.get(event.aggregate_id)
        if (shift) this.shifts.set(shift.id, { ...shift, registerId: event.data.register_id })
        add(event.aggregate_id, event)
        break
      }
      case 'CashMovementRecorded':
      case 'CashMovementVoided':
      case 'CashDrawerOpened':
      case 'CashCountRecorded':
        add(event.aggregate_id, event)
        break
      case 'ShiftClosed':
        this.shifts.delete(event.aggregate_id)
        this.shiftEvents.delete(event.aggregate_id)
        break
    }
  }

  /**
   * The reconciliation of a shift (what was charged, the movements and the expected cash): an open
   * one from memory; a closed one from the database.
   */
  reconciliation(shiftId: string): ShiftReconciliation | null {
    const opened = this.shiftEvents.get(shiftId)
    return opened ? shiftReconciliation(opened, shiftId) : savedReconciliation(this.store, shiftId)
  }

  /** What the report for a period of business days needs (task 1.9). */
  reportData(from: string, until: string): ReportData {
    return reportData(this.store, from, until)
  }

  /** The close of an already closed shift, to reprint its Z report. */
  shiftClose(shiftId: string): ShiftClose | null {
    return shiftClose(this.store, shiftId)
  }

  /**
   * Register rules that do not depend on the order (task 1.6): a register opens one shift at a
   * time, and each payment, void or refund lands in an open shift of the register recording it.
   * A payment uses an enabled method, an active card terminal and the restaurant's rounding rule.
   */
  private registerIssue(event: NewEvent): string | null {
    if (event.type === 'ShiftOpened') {
      if (event.data.register_id !== event.device_id) return 'register_mismatch'
      if (
        this.shifts.has(event.aggregate_id) ||
        this.store.aggregateEvents(event.aggregate_id).length > 0
      )
        return 'shift_already_exists'
      if (this.openShift(event.data.register_id)) return 'shift_already_open'
      return null
    }
    if (event.type === 'ShiftRegisterChanged') {
      // This register goes on with a shift whose register is no longer here (task 1.12): never
      // with one still in use, which would leave two drawers on one count.
      if (event.data.register_id !== event.device_id) return 'register_mismatch'
      const shift = this.shifts.get(event.aggregate_id)
      if (!shift) return 'no_shift'
      if (shift.registerId !== event.data.previous_register_id) return 'register_mismatch'
      if (this.openShift(event.device_id)) return 'shift_already_open'
      if (this.config.registerInUse?.(shift.registerId) ?? true) return 'register_in_use'
      return null
    }
    if (
      event.type === 'CashMovementRecorded' ||
      event.type === 'CashMovementVoided' ||
      event.type === 'CashDrawerOpened' ||
      event.type === 'CashCountRecorded' ||
      event.type === 'ShiftClosed'
    ) {
      const shift = this.shifts.get(event.aggregate_id)
      if (!shift) return 'no_shift'
      if (shift.registerId !== event.device_id) return 'other_register_shift'
      const events = this.shiftEvents.get(shift.id) ?? []
      const movement = (id: string) =>
        events.find((e) => e.type === 'CashMovementRecorded' && e.data.movement_id === id)
      if (event.type === 'CashMovementRecorded') {
        // The same movement twice would count twice: its id is used once.
        if (movement(event.data.movement_id)) return 'movement_already_exists'
        // The tips are paid out of the pool: never more than it has, nor than the days it names
        // have pending (DINERO.md#fondo-de-propinas).
        if (event.data.type === 'tip_payout') {
          const days = this.tipPoolDays()
          let pool = 0
          for (const n of days.values()) pool += n
          if (event.data.amount > pool) return 'tip_pool_exceeded'
          if (event.data.amount > pendingOfDays(days, event.data.days)) return 'tip_days_exceeded'
        }
        return null
      }
      if (event.type === 'CashMovementVoided') {
        // Only a movement of this shift, once: the original stays, the void takes it out.
        if (!movement(event.data.movement_id)) return 'movement_not_found'
        if (
          events.some(
            (e) => e.type === 'CashMovementVoided' && e.data.movement_id === event.data.movement_id,
          )
        )
          return 'movement_already_voided'
        return null
      }
      if (event.type !== 'ShiftClosed') return null
      // The close must match what the hub recorded: the count exists and is the same one, the
      // expected amount is what the reconciliation gives, and a large variance has a justification.
      const reconciliation = this.reconciliation(shift.id)
      const cashCount = reconciliation?.cashCounts.find((a) => a.id === event.data.cash_count_id)
      if (!reconciliation || !cashCount) return 'cash_count_not_found'
      // With the latest count, made after the shift's last cash movement.
      if (reconciliation.cashCounts.at(-1)?.id !== cashCount.id) return 'cash_count_not_latest'
      // Only what moves this shift's expected cash: not money the hub did not apply (task 1.7b),
      // nor another shift's payment brought in for a void recorded here (that void is what moves
      // it). A count made before them is still current, as the register screen sees it.
      const placement = (types: readonly string[]) =>
        events.findLastIndex(
          (e) =>
            types.includes(e.type) &&
            !e.unapplied &&
            (e.type !== 'PaymentRecorded' || e.data.register_shift_id === shift.id),
        )
      if (
        placement([
          'PaymentRecorded',
          'PaymentVoided',
          'RefundRecorded',
          'CashMovementRecorded',
          'CashMovementVoided',
        ]) > placement(['CashCountRecorded'])
      )
        return 'stale_cash_count'
      if (cashCount.counted !== event.data.counted_cash) return 'counted_mismatch'
      if (reconciliation.cash.expected !== event.data.expected_cash) return 'expected_mismatch'
      // The other methods (task 1.8): each one with what the hub recorded and what its close said
      // in the count, no more and no less.
      const asText = (l: {
        method: string
        customMethodId: string | null
        expected: number
        reported: number
      }) => `${l.method}:${l.customMethodId ?? ''}:${l.expected}:${l.reported}`
      const others = otherMethodsReconciliation(reconciliation, cashCount)
      const fromEvent = (event.data.other_methods ?? []).map((o) => ({
        method: o.method,
        customMethodId: o.custom_method_id,
        expected: o.expected,
        reported: o.reported,
      }))
      if (others.map(asText).sort().join('|') !== fromEvent.map(asText).sort().join('|'))
        return 'other_methods_mismatch'
      const threshold =
        this.config.checkoutRules?.().varianceThreshold ?? REGISTER_VARIANCE_THRESHOLD
      const large = (d: number) => isLargeVariance(d, threshold)
      // Money of the shift the hub did not apply (task 1.7b) also asks for a justification: the
      // cashier says what happened with it (DINERO.md#caja). So does a payment void without its
      // payment, which subtracted nothing.
      if (
        (large(event.data.variance) ||
          others.some((o) => large(o.variance)) ||
          reconciliation.unapplied.length > 0 ||
          reconciliation.orphanVoids.length > 0) &&
        !event.data.justification
      )
        return 'missing_justification'
      return null
    }
    if (
      event.type !== 'PaymentRecorded' &&
      event.type !== 'PaymentVoided' &&
      event.type !== 'RefundRecorded'
    )
      return null
    const shift = this.shifts.get(event.data.register_shift_id)
    if (!shift) return 'no_shift'
    if (shift.registerId !== event.device_id) return 'other_register_shift'
    if (event.type === 'PaymentRecorded' && this.config.checkoutRules) {
      const rules = this.config.checkoutRules()
      const { rounding, method, cardTerminal, custom_method_id } = event.data
      if (
        method === 'other'
          ? !custom_method_id || !(rules.customMethods ?? []).includes(custom_method_id)
          : !rules.methods.includes(method)
      )
        return 'method_not_enabled'
      if (cardTerminal && !rules.cardTerminals.includes(cardTerminal.card_terminal_id))
        return 'unknown_card_terminal'
      if (rounding && (rounding.multiple !== rules.multiple || rounding.mode !== rules.mode))
        return 'rounding_mismatch'
    }
    return null
  }

  /** A product event the hub applied changes what is sold out. */
  private applyToSoldOut(event: OrderEvent) {
    if (event.unapplied) return
    if (event.type !== 'ProductSoldOut' && event.type !== 'ProductAvailable') return
    const key = `${event.data.product_id}:${event.data.variant_id ?? ''}`
    if (event.type === 'ProductSoldOut') this.soldOut.add(key)
    else this.soldOut.delete(key)
  }

  /** Why an added line was sold out, or null: the whole product, or the variant it was ordered in. */
  /** More units of a line whose product (or size) is sold out; fewer, or another field, nothing. */
  private moreUnitsSoldOut(
    event: Extract<NewEvent, { type: 'ItemChanged' }>,
    order: OrderState | null,
  ): string | null {
    const line = order?.items[event.data.item_id]
    const quantity = event.data.quantity
    if (!line || quantity === undefined || quantity <= line.quantity) return null
    return this.soldOutNotice({
      product_id: line.productId,
      variant_id: line.variantId,
      name: line.name,
    })
  }

  private soldOutNotice(data: {
    product_id: string
    variant_id: string | null
    name: string
  }): string | null {
    const { product_id, variant_id, name } = data
    if (this.soldOut.has(`${product_id}:`)) return `«${name}» estaba agotado cuando se pidió`
    if (variant_id && this.soldOut.has(`${product_id}:${variant_id}`))
      return `«${name}» estaba agotado en ese tamaño cuando se pidió`
    return null
  }

  private applyToProjections(event: OrderEvent) {
    this.applyToShifts(event)
    this.applyToSoldOut(event)
    if (event.aggregate_type !== 'order') return
    for (const id of ordersOf(event)) {
      const r = applyEvent(this.order(id), event)
      if (r.status?.status === 'open') this.orders.set(id, r.status)
      else this.orders.delete(id)
    }
  }

  private processEvent(
    connection: Connection,
    raw: unknown,
    data: Identified,
    rejectedInBatch: ReadonlySet<string>,
    saidResent: boolean,
  ): { result: EventResult; accepted: OrderEvent | null } {
    const receivedAt = this.config.clock()
    const { id, fingerprint: content } = data
    if (data.issue) return this.reject(connection, data, `schema: ${data.issue}`, receivedAt)

    // 1. Idempotency: the same id with the same content gets the same response.
    const previous = this.store.rejection(this.rejectionKey(data), content)
    if (previous)
      return { result: { id, status: 'rejected', reason: previous.reason }, accepted: null }
    const saved = id ? this.store.byId(id) : undefined
    if (saved) {
      if (saved.fingerprint === content)
        return { result: this.confirmed(saved.event), accepted: null }
      // An event downloaded from the cloud (task 1.12) has no device fingerprint: the device that
      // sends it again gets it confirmed if it says the same (type, aggregate and data: an amount
      // that differs is another event, not a resend).
      if (saved.fingerprint === IMPORTED_FINGERPRINT && sameAction(raw, saved.event))
        return { result: this.confirmed(saved.event), accepted: null }
      return this.reject(connection, data, 'duplicate_id', receivedAt)
    }

    // 2. Format.
    const validation = validateNewEvent(raw)
    if (!validation.ok)
      return this.reject(connection, data, `schema: ${validation.errors[0]}`, receivedAt)
    const event = validation.event

    // 3. Device.
    if (event.device_id !== connection.deviceId) {
      return this.reject(connection, data, 'device_mismatch', receivedAt)
    }
    if (connection.revokedAt) {
      // What was done before revoking it is reviewed by the manager; what came after is not valid.
      const before = Date.parse(event.hub_estimated_time) < Date.parse(connection.revokedAt)
      return before
        ? this.toQuarantine(connection, data, 'revoked_device', receivedAt)
        : this.reject(connection, data, 'revoked_device', receivedAt)
    }

    // 3b. Session and permission. A session the hub does not know (e.g. after restoring it) goes
    // to quarantine: the event may have been legitimate.
    // A product event has no order: nothing needs rebuilding to judge it.
    const previousOrder = event.aggregate_type === 'order' ? this.order(event.aggregate_id) : null
    // Resent after a restore, it says it knows nothing of what this hub has (`resendAll`).
    const resent = saidResent && event.base_sequence === 0
    if (!resent && this.meantEmpty(event, previousOrder))
      return this.reject(connection, data, 'order_not_empty', receivedAt)
    const access = this.config.access.verify(connection, event, previousOrder)
    if (!access.ok) {
      return access.quarantine
        ? this.toQuarantine(connection, data, access.reason, receivedAt)
        : this.reject(connection, data, access.reason, receivedAt)
    }

    // 3c. The tables it names exist (and are on the plan, to move or merge onto them).
    const named = tablesNamed(event)
    if (this.config.tableState) {
      for (const tableId of named.ids) {
        const state = this.config.tableState(tableId)
        if (state === null) return this.reject(connection, data, 'unknown_table', receivedAt)
        if (state === 'archived' && named.mustBeActive)
          return this.reject(connection, data, 'table_archived', receivedAt)
      }
    }

    // 4. Dependencies within the batch and base sequence.
    const aggregates = ordersOf(event)
    if (aggregates.some((a) => rejectedInBatch.has(a))) {
      return this.reject(connection, data, 'depends_on_rejected', receivedAt)
    }
    const max = this.store.maxSequence()
    if (event.base_sequence > max) {
      return this.reject(connection, data, 'invalid_base_sequence', receivedAt)
    }

    // 5. What the hub adds.
    const day = businessDay(
      this.timeForDay(event.hub_estimated_time, receivedAt),
      this.config.timeZone,
      this.config.businessDayStart,
    )
    const candidate = {
      ...event,
      sequence: max + 1,
      received_at: receivedAt,
      business_day: day,
      assignments: this.assignments(event, day),
      affects: [],
      authorized_by_id: access.authorizedById,
    } as OrderEvent

    // 5b. Register: open shift and the restaurant's rounding.
    const fromRegister = this.registerIssue(event)
    if (fromRegister) return this.reject(connection, data, fromRegister, receivedAt)
    if (this.config.heldMoney?.(event, resent))
      return this.reject(connection, data, 'money_held', receivedAt)

    // 6. Apply to each order and decide. A product event (sold out) does not touch orders.
    const isOrder = event.aggregate_type === 'order'
    const before = isOrder ? aggregates.map((orderId) => this.order(orderId)) : []
    // A percentage discount travels with its amounts: they must be those of its rule on the order
    // as the hub has it (DINERO.md#descuentos). The reducer reads them as they come.
    if (event.type === 'DiscountApplied' && event.data.rule === 'percent') {
      const order = before[0]
      if (order && !percentMatches(order, event.data.scope, event.data.value, event.data.amounts))
        return this.reject(connection, data, 'discount_mismatch', receivedAt)
    }
    const results = before.map((order) => applyEvent(order, candidate))
    const issue = results.find((r) => r.issue && r.issue.type !== 'items_omitted')?.issue
    // Up to date: there is nothing from other devices in those orders that it did not know about.
    const upToDate =
      this.store.lastSequenceOf(aggregates, connection.deviceId) <= event.base_sequence

    // Everything the register should review about this event, one of each type (migration 0011).
    const conflicts: { type: ConflictType; description: string; aggregateId: string }[] = []
    // 6a. The table lock (ADR-011): someone else's order is not changed by another waiter. If they
    // knew it was someone else's, it is rejected; if not (offline), it is accepted and flagged.
    if (!issue && isOrder && this.lockedFor(event, before)) {
      if (upToDate) return this.reject(connection, data, 'table_locked', receivedAt)
      conflicts.push({
        type: 'table_locked',
        description: 'Un mesero cambió la mesa de otro sin estar al día',
        aggregateId: event.aggregate_id,
      })
    }
    if (issue) {
      const type = CONFLICTS[issue.type]
      if (!type || upToDate || ALWAYS_ONLINE.has(event.type)) {
        return this.reject(connection, data, issue.type, receivedAt)
      }
      conflicts.push({ type, description: issue.description, aggregateId: event.aggregate_id })
      // Saved, but its order does not apply it: the verdict goes with the event (task 1.7b), so its
      // money counts nowhere and every node skips it the same way.
      candidate.unapplied = true
    }
    const table = issue
      ? null
      : this.occupiedTable(
          event,
          aggregates,
          before.flatMap((order, i) => tablesItTakes(order, results[i]?.status ?? null)),
        )
    if (table === 'reject') return this.reject(connection, data, 'table_occupied', receivedAt)
    if (table) conflicts.push(table)
    // A price that does not match the catalog is accepted (the item was already ordered, maybe
    // offline) and the register reviews it (docs/SYNC.md#rechazos-cuarentena-y-conflictos): the
    // price of a new line, and the options changed on a line already sent.
    const variance =
      !issue && (event.type === 'ItemAdded' || event.type === 'ItemModifiedAfterSend')
        ? (this.config.prices?.review(event, before[0] ?? null) ?? null)
        : null
    if (variance)
      conflicts.push({
        type: 'price_mismatch',
        description: variance,
        aggregateId: event.aggregate_id,
      })
    // A product sold out when it was added: accepted (it may already be on the table) and flagged,
    // so the register sees it (it was only a notice on the waiter's screen).
    // Also one more unit of a line already there (`ItemChanged` with a larger quantity, which is how
    // the app adds the same product again): Codex, closing of phase 1.
    const soldOut = issue
      ? null
      : event.type === 'ItemAdded'
        ? this.soldOutNotice(event.data)
        : event.type === 'ItemChanged'
          ? this.moreUnitsSoldOut(event, before[0] ?? null)
          : null
    if (soldOut)
      conflicts.push({ type: 'sold_out', description: soldOut, aggregateId: event.aggregate_id })

    // 7. Save.
    this.store.saveEvent(candidate, content, aggregates)
    this.config.access.recordUse(event, access)
    for (const conflict of conflicts)
      this.store.saveConflict({ id: newId(), eventId: id, detectedAt: receivedAt, ...conflict })
    if (this.config.onSave) {
      try {
        this.config.onSave(
          candidate,
          before.map((order, i) => ({ before: order, after: results[i]?.status ?? null })),
        )
      } catch (error) {
        this.config.onSaveFailure?.(error, id)
      }
    }
    return { result: this.confirmed(candidate), accepted: candidate }
  }

  /**
   * Whether it cancels an order that, as its device saw it, had no products (it freed a table) and
   * that by now has some: another device added them. What it saw is what it did itself and what was
   * here up to its `base_sequence`. Refused to anyone: whoever may cancel orders did not see them.
   */
  private meantEmpty(event: NewEvent, order: OrderState | null): boolean {
    if (event.type !== 'OrderCanceled' || !order || Object.keys(order.items).length === 0)
      return false
    const seen = rebuild(
      this.store
        .aggregateEvents(order.id)
        .filter((e) => e.sequence <= event.base_sequence || e.device_id === event.device_id),
      order.id,
    )
    return seen !== null && Object.keys(seen.items).length === 0
  }

  /**
   * Whether the table lock stops this event: it is on, the person may not reassign tables and an
   * order it changes (the one it is on, or the other one when moving or joining) belongs to another
   * waiter. Opening an order is never stopped: the table is free.
   */
  private lockedFor(event: NewEvent, orders: readonly (OrderState | null)[]): boolean {
    const lock = this.config.tableLock
    if (!lock?.enabled() || event.type === 'OrderOpened') return false
    // Freeing a table without products needs less than canceling an order: the lock covers it too.
    const permission = permissionFor(
      event,
      event.type === 'OrderCanceled' ? (orders[0] ?? null) : null,
    )
    if (!permission || !LOCKED_PERMISSIONS.has(permission)) return false
    if (lock.exempt(event.user_id, event)) return false
    return orders.some(
      (o) => o !== null && o.status === 'open' && o.assignedWaiterId !== event.user_id,
    )
  }

  /**
   * Two open orders on the same table: if the device already knew about the other one, it is
   * rejected; if it did not (it was offline), both are accepted and the register is alerted.
   */
  private occupiedTable(
    event: NewEvent,
    aggregates: readonly string[],
    tables: readonly string[],
  ): { type: ConflictType; description: string; aggregateId: string } | 'reject' | null {
    if (tables.length === 0) return null
    let other: OrderState | undefined
    for (const p of this.orders.values())
      if (!aggregates.includes(p.id) && tables.some((m) => occupies(p, m))) {
        other = p
        break
      }
    if (!other) return null
    if (ENTRY_ONLINE.has(event.type) || ALWAYS_ONLINE.has(event.type)) return 'reject'
    const knewIt = this.store.lastSequenceOf([other.id], event.device_id) <= event.base_sequence
    if (knewIt) return 'reject'
    return {
      type: 'duplicate_table',
      description: 'Dos pedidos abiertos en la misma mesa: únelos en caja',
      aggregateId: event.aggregate_id,
    }
  }

  /**
   * Numbers the hub assigns: the order's daily number on opening, and one per ticket on sending,
   * consecutive within the business day (ADR-006 and ADR-015).
   */
  private assignments(event: NewEvent, day: string): OrderEvent['assignments'] {
    if (event.type === 'OrderOpened') return { day_number: this.store.dayOpenings(day) + 1 }
    if (event.type === 'ItemsSent') {
      // Only tickets that actually send something to the kitchen: what another device already sent
      // uses no number, and the kitchen sees no gaps (#1, #3).
      const before = this.order(event.aggregate_id)
      const nonEmpty = event.data.tickets.filter((c) =>
        c.item_ids.some((id) => before?.items[id]?.status === 'pending'),
      )
      const base = this.store.ticketsOfDay(day)
      return {
        ticket_numbers: Object.fromEntries(nonEmpty.map((c, i) => [c.ticket_id, base + i + 1])),
      }
    }
    return {}
  }

  /** The corrected device time is used if it falls in a reasonable window; otherwise the hub's. */
  private timeForDay(estimatedTime: string, receivedAt: string): string {
    const variance = Date.parse(receivedAt) - Date.parse(estimatedTime)
    return variance <= BEFORE_MAX_MS && variance >= -AFTER_MAX_MS ? estimatedTime : receivedAt
  }

  private confirmed(event: OrderEvent): EventResult {
    const { sequence, received_at, business_day, assignments, affects, authorized_by_id } = event
    return {
      id: event.id,
      status: 'confirmed',
      acceptance: {
        sequence,
        received_at,
        business_day,
        assignments,
        affects,
        authorized_by_id,
        ...(event.unapplied ? { unapplied: true as const } : {}),
      },
      conflict: this.store.conflictOf(event.id)?.type ?? null,
    }
  }

  /** The device sets the time: that is why quarantine has a per-device cap. */
  private toQuarantine(
    connection: Connection,
    data: Identified,
    reason: string,
    receivedAt: string,
  ): { result: EventResult; accepted: null } {
    if (this.store.quarantinesOf(connection.deviceId) >= MAX_QUARANTINE)
      return this.reject(connection, data, reason, receivedAt)
    this.store.saveQuarantine({
      eventId: data.id,
      deviceId: connection.deviceId,
      reason,
      content: data.content,
      receivedAt,
    })
    return { result: { id: data.id, status: 'quarantine' }, accepted: null }
  }

  /** An event without an id is identified by its fingerprint. */
  private rejectionKey(data: Identified) {
    return data.id || `no-id-${data.fingerprint}`
  }

  private reject(
    connection: Connection,
    data: Identified,
    reason: string,
    receivedAt: string,
  ): { result: EventResult; accepted: null } {
    this.store.saveRejection({
      eventId: this.rejectionKey(data),
      fingerprint: data.fingerprint,
      deviceId: connection.deviceId,
      reason,
      content: data.content,
      receivedAt,
    })
    return { result: { id: data.id, status: 'rejected', reason }, accepted: null }
  }
}

/** Whether a resent event says the same as the stored one: type, aggregate and data. */
function sameAction(raw: unknown, saved: OrderEvent): boolean {
  if (typeof raw !== 'object' || raw === null) return false
  const r = raw as Record<string, unknown>
  try {
    return (
      fingerprint([r.type, r.aggregate_id, r.data]) ===
      fingerprint([saved.type, saved.aggregate_id, saved.data])
    )
  } catch {
    return false
  }
}
