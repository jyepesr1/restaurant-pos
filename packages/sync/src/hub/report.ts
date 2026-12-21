import {
  type OrderEvent,
  type OrderState,
  type ReportInput,
  type ReportSummary,
  rebuild,
  type ShiftReconciliation,
  shiftReconciliation,
  summarize,
  sumSummaries,
  type TipDays,
  tipDays,
  tipPoolMovements,
} from '@pos/core'
import type { HubStore } from './store'

// What the hub gathers from the database for reports (task 1.9, docs/KPIS.md): the orders that
// closed in the period, the events recorded in it and the register closings. The calculation is
// done by `report` in @pos/core; here we only query.

/** What counts on the day it was recorded (KPIS.md#período). */
const PERIOD_EVENT_TYPES = [
  'PaymentRecorded',
  'PaymentVoided',
  'RefundRecorded',
  'ItemVoided',
  'OrderCanceled',
  'CashMovementRecorded',
  'CashMovementVoided',
  'CashDrawerOpened',
]

/** What moves the tip pool (`tipPoolBalance`): its balance before a period comes from them. */
export const TIP_POOL_EVENT_TYPES = [
  'PaymentRecorded',
  'PaymentVoided',
  'RefundRecorded',
  'CashMovementRecorded',
  'CashMovementVoided',
]

/** The business day before `day` (YYYY-MM-DD). */
export function dayBefore(day: string): string {
  const t = Date.parse(`${day}T00:00:00Z`) - 86_400_000
  return new Date(t).toISOString().slice(0, 10)
}

/**
 * The tip pool's balance at the start of `day`: every tip recorded minus every payout before it
 * (DINERO.md#fondo-de-propinas). It reads every earlier money event: the hub has years at most of
 * them, and they go through the `events_by_type_and_day` index. A hub installed from the cloud
 * starts from what the cloud gave it for the days before its history (`tipPoolCarried`) and adds
 * its own days from there; before that day it only knows that balance (the cloud's reports give
 * their own opening): for a `day` before `since` it returns the balance at `since`, so callers
 * must not use it there (the reports ask the cloud, or start at `since`).
 */
export function tipPoolBefore(store: HubStore, day: string): number {
  const carried = store.tipPoolCarried?.() ?? null
  const until = dayBefore(day)
  const start = carried ? Object.values(carried.days).reduce((a, n) => a + n, 0) : 0
  if (carried && day <= carried.since) return start
  // With the payments and payouts their voids take out, even from a later day: the balance is then
  // exactly what the earlier days' reports moved, day by day.
  const events = withOriginalMovements(
    store,
    withOriginalPayments(
      store,
      store.periodEvents(TIP_POOL_EVENT_TYPES, carried?.since ?? '0000-01-01', until),
    ),
  )
  const { tips, paidOut } = tipPoolMovements(
    events,
    (e) =>
      e.business_day !== undefined &&
      e.business_day <= until &&
      (!carried || e.business_day >= carried.since),
  )
  return start + tips - paidOut
}

/**
 * The tips each business day still has to pay out, now (`tipDays` of @pos/core): what a payout
 * chooses from. Over every stored money event, from the cloud's days if the hub was installed from
 * there.
 */
export function tipPoolDays(store: HubStore): TipDays {
  return tipDays(store.periodEvents(TIP_POOL_EVENT_TYPES, '0000-01-01', '9999-12-31'), {
    carried: store.tipPoolCarried?.() ?? null,
  })
}

/** A closed shift, with its reconciliation and who opened and closed it. */
export interface ShiftClose {
  reconciliation: ShiftReconciliation
  /** The business day it was closed (that of the report that lists it). */
  businessDay: string
  /** The business day it was opened: that of the sales in its Z report. */
  openingDay: string
  openedBy: string
  closedBy: string
  eventId: string
  /** The `ShiftClosed`'s sequence: the order of the closes when summing days (task 1.11c-3). */
  sequence: number
}

/** A table close in the period: the order at closing and at its previous close. */
export type OrderClose = NonNullable<ReportInput['closings']>[number]

export type ReportData = Omit<ReportInput, 'config' | 'closings' | 'closedIds'> & {
  closings: OrderClose[]
  registerClosings: ShiftClose[]
}

/**
 * Adds to the events the payments that their voids and refunds reverse, even if they were
 * recorded on another day: without them we do not know which method the money comes from.
 */
function withOriginalPayments(store: HubStore, events: OrderEvent[]): OrderEvent[] {
  const ids = new Set(events.map((e) => e.id))
  const extra: OrderEvent[] = []
  for (const e of events) {
    if (e.type !== 'PaymentVoided' && e.type !== 'RefundRecorded') continue
    const paymentId = e.data.payment_id
    const payment = store
      .aggregateEvents(e.aggregate_id)
      .find((p) => p.type === 'PaymentRecorded' && p.data.payment_id === paymentId)
    if (payment && !ids.has(payment.id)) {
      ids.add(payment.id)
      extra.push(payment)
    }
  }
  return [...events, ...extra].sort((a, b) => a.sequence - b.sequence)
}

/**
 * Adds to the events the movements that their voids (`CashMovementVoided`) take out, even if they
 * were recorded on another day: without them the void does not know how much it returns.
 */
function withOriginalMovements(store: HubStore, events: OrderEvent[]): OrderEvent[] {
  const ids = new Set(events.map((e) => e.id))
  const extra: OrderEvent[] = []
  for (const e of events) {
    if (e.type !== 'CashMovementVoided') continue
    const movement = store
      .aggregateEvents(e.aggregate_id)
      .find((m) => m.type === 'CashMovementRecorded' && m.data.movement_id === e.data.movement_id)
    if (movement && !ids.has(movement.id)) {
      ids.add(movement.id)
      extra.push(movement)
    }
  }
  return [...events, ...extra].sort((a, b) => a.sequence - b.sequence)
}

const ordersById = (store: HubStore, ids: Iterable<string>): OrderState[] =>
  [...new Set(ids)]
    .map((id) => rebuild(store.aggregateEvents(id), id))
    .filter((p): p is OrderState => p !== null)

/**
 * A shift's reconciliation from what is stored in the database (also works for one already
 * closed). `shiftEvents` are the shift's events if they were already read.
 */
export function savedReconciliation(
  store: HubStore,
  shiftId: string,
  shiftEvents: OrderEvent[] = store.aggregateEvents(shiftId),
): ShiftReconciliation | null {
  const opening = shiftEvents.find((e) => e.type === 'ShiftOpened')
  if (!opening) return null
  const events = withOriginalPayments(store, [
    ...shiftEvents,
    ...store.shiftCharges(shiftId, opening.business_day),
  ])
  return shiftReconciliation(events, shiftId)
}

/** A shift's close, if it is closed. */
export function shiftClose(store: HubStore, shiftId: string): ShiftClose | null {
  const events = store.aggregateEvents(shiftId)
  const opening = events.find((e) => e.type === 'ShiftOpened')
  const closeout = events.find((e) => e.type === 'ShiftClosed')
  if (!opening || !closeout) return null
  const reconciliation = savedReconciliation(store, shiftId, events)
  if (!reconciliation?.closed) return null
  return {
    reconciliation,
    businessDay: closeout.business_day,
    openingDay: opening.business_day,
    openedBy: opening.user_id,
    closedBy: closeout.user_id,
    eventId: closeout.id,
    sequence: closeout.sequence,
  }
}

/**
 * What the report of a period needs. `tipPoolOpening`, the tip pool's balance before the period:
 * computed from the store unless it is given (the cloud computes it in Postgres instead of loading
 * every earlier money event).
 */
export function reportData(
  store: HubStore,
  from: string,
  until: string,
  options: { tipPoolOpening?: number } = {},
): ReportData {
  // Each order's events, read once.
  const fromOrder = new Map<string, OrderEvent[]>()
  const eventsOf = (id: string) => {
    const all = fromOrder.get(id) ?? store.aggregateEvents(id)
    fromOrder.set(id, all)
    return all
  }
  /** The order as it was after the event at that sequence (or just before, with `<`). */
  const stateUntil = (id: string, sequence: number, included = true) =>
    rebuild(
      eventsOf(id).filter((x) => (included ? x.sequence <= sequence : x.sequence < sequence)),
      id,
    )

  // Each table close in the period adds what changed since its previous close: an order
  // reopened on another day does not change what was already reported
  // (DINERO.md#día-operativo-e-informes).
  const closings: OrderClose[] = []
  // A close the hub did not apply (`unapplied`: the order was already closed or canceled, task
  // 1.7b) is not a close.
  for (const c of store.periodEvents(['OrderClosed'], from, until)) {
    if (c.unapplied) continue
    const after = stateUntil(c.aggregate_id, c.sequence)
    if (!after) continue
    const previous = eventsOf(c.aggregate_id)
      .filter((x) => x.type === 'OrderClosed' && x.aggregate_id === c.aggregate_id && !x.unapplied)
      .filter((x) => x.sequence < c.sequence)
      .at(-1)
    closings.push({
      before: previous ? stateUntil(c.aggregate_id, previous.sequence) : null,
      after,
      sequence: c.sequence,
    })
  }
  const events = withOriginalMovements(
    store,
    withOriginalPayments(store, store.periodEvents(PERIOD_EVENT_TYPES, from, until)),
  )
  const related = ordersById(
    store,
    events
      .filter((e) => e.type === 'ItemVoided' || e.type === 'OrderCanceled')
      .map((e) => e.aggregate_id),
  )
  // The order just before each void: the item may have moved to another table later.
  const onVoid = new Map<string, OrderState>()
  for (const e of events) {
    if (e.type !== 'ItemVoided') continue
    const before = stateUntil(e.aggregate_id, e.sequence, false)
    if (before) onVoid.set(e.id, before)
  }
  return {
    from,
    until,
    closings,
    related,
    onVoid,
    events,
    tipPoolOpening: options.tipPoolOpening ?? tipPoolBefore(store, from),
    registerClosings: store
      .periodEvents(['ShiftClosed'], from, until)
      .map((e) => shiftClose(store, e.aggregate_id))
      .filter((c): c is ShiftClose => c !== null),
  }
}

/** A register close as the reports list it (`ReportClose` in apps/pos): hub, cloud and panel. */
export const closingJson = (c: ShiftClose) => ({
  shiftId: c.reconciliation.shiftId,
  businessDay: c.businessDay,
  openedAt: c.reconciliation.openedAt,
  openedBy: c.openedBy,
  closedBy: c.closedBy,
  base: c.reconciliation.base,
  byMethod: c.reconciliation.byMethod,
  closed: c.reconciliation.closed,
})

export type ClosingJson = ReturnType<typeof closingJson>

/**
 * The reports of a period before their last step (task 1.11c-3, docs/KPIS.md#sumar-períodos): the
 * report's summable parts and the register closes, each with its `ShiftClosed`'s sequence. The
 * cloud keeps one per business day and sums them for any period: the same as `reportData` and
 * `report` over the whole period.
 */
export interface PeriodSummary {
  report: ReportSummary
  closings: { rank: number; closing: ClosingJson }[]
}

/** The summary of what `reportData` gathered. */
export function periodSummary(data: ReportData, config: ReportInput['config']): PeriodSummary {
  return {
    report: summarize({ ...data, config }),
    closings: data.registerClosings.map((c) => ({ rank: c.sequence, closing: closingJson(c) })),
  }
}

/** Sums periods (business days, in any order) computed with the same configuration. */
export function sumPeriodSummaries(
  summaries: readonly PeriodSummary[],
  config: ReportInput['config'],
): PeriodSummary {
  return {
    report: sumSummaries(
      summaries.map((s) => s.report),
      config,
    ),
    closings: summaries.flatMap((s) => s.closings).sort((a, b) => a.rank - b.rank),
  }
}
