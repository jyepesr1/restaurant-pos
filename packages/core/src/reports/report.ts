import type { ApplicableEvent } from '../events/order'
import { type RoundingMode, roundDiv, toInteger } from '../money/arithmetic'
import type { OrderState } from '../order/state'
import {
  addTaxes,
  type ItemizedTax,
  itemTotals,
  orderTotals,
  pricePerUnit,
  roundTaxes,
  type TaxGroup,
} from '../order/totals'
import {
  type ChargedByMethod,
  chargedBy,
  chargedByEach,
  type UnappliedMovement,
  unappliedMoney,
  withoutZero,
} from '../register/shift'

// The basic reports (task 1.9), with the formulas in docs/KPIS.md. The hub gathers the period's
// orders and events; here we only compute, so the screen, the CSV and the Z report always say the
// same thing.

export interface ReportInput {
  /** Business days of the period, inclusive (YYYY-MM-DD). */
  from: string
  until: string
  /**
   * Each `OrderClosed` of the period: the order when closed (`after`) and as it was at its
   * previous close (`before`, null if it is the first). An order reopened on another day adds only
   * the difference on that day: what was already reported for a day does not change
   * (DINERO.md#día-operativo-e-informes).
   */
  closings?: readonly {
    before: OrderState | null
    after: OrderState
    /** The `OrderClosed`'s sequence: the order of the period when summing days (task 1.11c-3). */
    sequence?: number
  }[]
  /** Test shortcut: orders closed for the first time in the period (closes with no `before`). */
  closedIds?: readonly OrderState[]
  /** The orders named by the period's events (for voids and cancellations). */
  related: readonly OrderState[]
  /**
   * For each `ItemVoided` (its id), the order as it was right before: the voided item may later
   * have gone to another table (move or merge) and no longer be in its order.
   */
  onVoid?: ReadonlyMap<string, OrderState>
  /**
   * The events recorded in the period (payments, payment voids, refunds, product voids,
   * cancellations and cash movements) and, even if they are from another day, the payments those
   * voids and refunds reverse.
   */
  events: readonly ApplicableEvent[]
  config: {
    sales_by_waiter: 'added_by' | 'assigned_waiter'
    rounding_mode: RoundingMode
  }
  /**
   * The tip pool's balance before the period (`tipPoolBalance` of every earlier day): the pool is
   * a balance carried from day to day (DINERO.md#fondo-de-propinas). Absent: 0.
   */
  tipPoolOpening?: number
}

export interface SalesSummary {
  gross: number
  voided: number
  discounts: number
  net: number
  /** Σ cash rounding adjustment in those orders' payments (DINERO.md: Z report line). */
  roundingAdjustments: number
  taxes: ItemizedTax[]
  tips: number
  checks: number
  guests: number
  averageTicket: number
  spendPerGuest: number
}

export interface WaiterSales {
  userId: string
  net: number
  checks: number
  averageTicket: number
}

export interface ProductSales {
  productId: string
  variantId: string | null
  name: string
  units: number
  net: number
}

export interface VoidEntry {
  eventId: string
  orderId: string
  /** The order's number for its day, if known. */
  orderNumber: number | null
  name: string
  units: number
  value: number
  reason: string | null
  alreadyPrepared: boolean
  userId: string
  authorizedById: string | null
  time: string
}

export interface Cancellation {
  eventId: string
  orderId: string
  orderNumber: number | null
  value: number
  reason: string | null
  userId: string
  authorizedById: string | null
  time: string
}

export interface ReportDiscount {
  orderId: string
  orderNumber: number | null
  rule: 'percent' | 'value' | 'comp'
  value: number
  amount: number
  reason: string | null
}

/** A payment void whose payment is not among the events (the report warns about it). */
export interface OrphanVoid {
  eventId: string
  orderId: string
  paymentId: string
  time: string
}

export interface Report {
  from: string
  until: string
  sales: SalesSummary
  byMethod: ChargedByMethod[]
  byWaiter: WaiterSales[]
  byProduct: ProductSales[]
  voids: VoidEntry[]
  cancellations: Cancellation[]
  discounts: ReportDiscount[]
  /**
   * The tip pool: what it had before the period (`opening`), the tips recorded in it (net of voids
   * and refunds), what was paid out of the register (net of voided payouts) and the balance it
   * ends with (`opening + tips − paidOut`).
   */
  tipPool: { opening: number; tips: number; paidOut: number; balance: number }
  /** Payment voids of the period whose payment is not among the events: warned, never silent. */
  orphanVoids: OrphanVoid[]
  /**
   * Money events of the period the hub did not apply (task 1.7b): outside every other figure
   * (docs/KPIS.md#eventos-guardados-como-conflicto).
   */
  unapplied: UnappliedMovement[]
}

/** a ÷ b rounded to pesos with the restaurant's mode; 0 if b is 0. Symmetric for negative a. */
function average(a: number, b: number, mode: RoundingMode): number {
  if (b === 0) return 0
  const abs = toInteger(roundDiv(BigInt(Math.abs(a)), BigInt(b), mode))
  return a < 0 ? -abs : abs
}

const timeOf = (e: ApplicableEvent) => e.received_at ?? e.hub_estimated_time

/** Whether a business day (YYYY-MM-DD) falls in the period. */
const inPeriod = (day: string | undefined, from: string, until: string) =>
  day !== undefined && day >= from && day <= until

// ── The summable parts (task 1.11c-3, docs/KPIS.md#sumar-períodos) ───────

/**
 * Where an entry first appeared, compared position by position: the close's sequence (or the
 * event's) and the place inside it. Summing days keeps the order the whole period would give.
 */
export type Rank = readonly number[]

/** Lexicographic: the first different position decides. */
export function compareRanks(a: Rank, b: Rank): number {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const d = (a[i] ?? 0) - (b[i] ?? 0)
    if (d !== 0) return d
  }
  return 0
}

type Ranked<T> = T & { rank: Rank }

/**
 * A report before its last step: only what can be summed (totals, each tax group's hundredths,
 * the counts and the lists), each entry with where it first appeared. The report of a period is
 * the sum of its business days' summaries (`sumSummaries`, then `summaryReport`) and gives exactly
 * what `report` gives over the whole period: the cloud keeps one per day (task 1.11c-3). What is
 * not summed (averages, the tax in pesos, the order of the lists) is computed at the end.
 */
export interface ReportSummary {
  /** The configuration it was computed with: summaries with another one are not summed. */
  config: ReportInput['config']
  sales: {
    gross: number
    voided: number
    discounts: number
    net: number
    roundingAdjustments: number
    tips: number
    checks: number
    guests: number
  }
  /** Each tax group with its exact hundredths: rounded to pesos only at the end. */
  taxes: Ranked<TaxGroup>[]
  /** Every method, also those at 0 (`first`: its first event's sequence). */
  byMethod: Ranked<ChargedByMethod>[]
  /** Every waiter with a line, also at 0; `checks` counts first closes (never in two days). */
  byWaiter: Ranked<{ userId: string; net: number; checks: number }>[]
  /** Every product or variant with something, also at 0 after a reopening. */
  byProduct: Ranked<ProductSales>[]
  voids: Ranked<VoidEntry>[]
  cancellations: Ranked<Cancellation>[]
  discounts: Ranked<ReportDiscount>[]
  /** Paid out from the register to the team (`tip_payout`), net of the payouts voided. */
  paidOut: number
  orphanVoids: Ranked<OrphanVoid>[]
  unapplied: Ranked<UnappliedMovement>[]
}

/** The report of a period (docs/KPIS.md): `summarize` and then `summaryReport`. */
export function report(entry: ReportInput): Report {
  return summaryReport(summarize(entry), entry.from, entry.until, entry.tipPoolOpening ?? 0)
}

/** The summable parts of the report (`ReportSummary`). */
export function summarize(entry: ReportInput): ReportSummary {
  const { config, from, until } = entry
  const mode = config.rounding_mode
  const closings = [
    ...(entry.closings ?? []),
    ...(entry.closedIds ?? []).map((after) => ({ before: null, after, sequence: undefined })),
  ]

  // Sales: what each close of the period added (the order at close minus its previous close).
  const sales = {
    gross: 0,
    voided: 0,
    discounts: 0,
    net: 0,
    roundingAdjustments: 0,
    tips: 0,
    checks: 0,
    guests: 0,
  }
  const waiters = new Map<string, Ranked<{ userId: string; net: number; checks: number }>>()
  const products = new Map<string, Ranked<ProductSales>>()
  const taxGroups = new Map<string, Ranked<TaxGroup>>()
  const discountList: Ranked<ReportDiscount>[] = []
  const add = (p: OrderState, sign: 1 | -1, firstClose: boolean, at: number) => {
    const t = orderTotals(p)
    sales.gross += sign * t.gross
    sales.voided += sign * t.voided
    sales.discounts += sign * t.discount
    sales.net += sign * t.net
    sales.roundingAdjustments += sign * t.roundingAdjustments
    sales.tips += sign * t.tips
    // A check and its guests are counted once: at the first close.
    if (firstClose) {
      sales.guests += p.guests
      if (t.net > 0) sales.checks += 1
    }
    const phase = sign === 1 ? 0 : 1
    let line = 0
    for (const item of Object.values(p.items)) {
      const rank = [at, phase, line++]
      const ti = itemTotals(p, item)
      const waiter = config.sales_by_waiter === 'added_by' ? item.addedBy : p.assignedWaiterId
      const m = waiters.get(waiter) ?? { userId: waiter, net: 0, checks: 0, rank }
      m.net += sign * ti.net
      if (firstClose && ti.net > 0 && !counted.has(`${waiter}|${p.id}`)) {
        counted.add(`${waiter}|${p.id}`)
        m.checks += 1
      }
      waiters.set(waiter, m)
      const units = Math.max(0, item.quantity - item.voidedQuantity)
      if (units === 0 && ti.net === 0) continue
      const key = `${item.productId}:${item.variantId ?? ''}`
      const v = products.get(key) ?? {
        productId: item.productId,
        variantId: item.variantId,
        name: item.name,
        units: 0,
        net: 0,
        rank,
      }
      v.units += sign * units
      v.net += sign * ti.net
      products.set(key, v)
    }
  }
  /** Which waiter already counted which order (`checks`: orders with a line of theirs). */
  const counted = new Set<string>()
  const amountOf = (d: OrderState['discounts'][string]) =>
    Object.values(d.amounts).reduce((a, b) => a + b, 0)
  for (const [position, { before, after, sequence }] of closings.entries()) {
    const at = sequence ?? position
    add(after, 1, before === null, at)
    if (before) add(before, -1, false, at)
    // The discounts new since the previous close; one removed on reopening subtracts.
    let n = 0
    for (const d of Object.values(after.discounts))
      if (!before?.discounts[d.id])
        discountList.push({
          orderId: after.id,
          orderNumber: after.dayNumber,
          rule: d.rule,
          value: d.value,
          amount: amountOf(d),
          reason: d.reason,
          rank: [at, n++],
        })
    for (const d of Object.values(before?.discounts ?? {}))
      if (!after.discounts[d.id])
        discountList.push({
          orderId: after.id,
          orderNumber: after.dayNumber,
          rule: d.rule,
          value: d.value,
          amount: plain(-amountOf(d)),
          reason: d.reason,
          rank: [at, n++],
        })
  }
  // The taxes: every close first, then what is subtracted (as `taxesOfOrders`).
  for (const [position, c] of closings.entries())
    addTaxes(taxGroups, c.after, 1, mode, (g, line) => ({
      ...g,
      rank: [0, c.sequence ?? position, line],
    }))
  for (const [position, c] of closings.entries())
    if (c.before)
      addTaxes(taxGroups, c.before, -1, mode, (g, line) => ({
        ...g,
        rank: [1, c.sequence ?? position, line],
      }))

  // What was recorded in the period: payments by method, voids, cancellations and the pool.
  const fromPeriod = (e: ApplicableEvent) => inPeriod(e.business_day, from, until)
  const sequenceOf = new Map<string, number>()
  for (const [position, e] of entry.events.entries()) sequenceOf.set(e.id, e.sequence ?? position)
  // The order as it is (`related`) over its state at a close of the period: a canceled order is
  // worth what it had when canceled, whichever days the period covers (task 1.11c-3).
  const ordersById = new Map(
    [...closings.map((c) => c.after), ...entry.related].map((p) => [p.id, p] as const),
  )
  const voids: Ranked<VoidEntry>[] = []
  const cancellations: Ranked<Cancellation>[] = []
  const pool = tipPoolMovements(entry.events, fromPeriod)
  const knownPayments = new Set(
    entry.events.flatMap((e) => (e.type === 'PaymentRecorded' ? [e.data.payment_id] : [])),
  )
  const orphanVoids: Ranked<OrphanVoid>[] = []
  for (const e of entry.events) {
    if (
      e.type === 'PaymentVoided' &&
      fromPeriod(e) &&
      !e.unapplied &&
      !knownPayments.has(e.data.payment_id)
    )
      orphanVoids.push({
        eventId: e.id,
        orderId: e.aggregate_id,
        paymentId: e.data.payment_id,
        time: timeOf(e),
        rank: [sequenceOf.get(e.id) ?? 0],
      })
    // What the hub did not apply changed nothing: a void or cancellation of it would count twice.
    if (!fromPeriod(e) || e.unapplied) continue
    const rank = [sequenceOf.get(e.id) ?? 0]
    if (e.type === 'ItemVoided') {
      const order = entry.onVoid?.get(e.id) ?? ordersById.get(e.aggregate_id)
      const item = order?.items[e.data.item_id]
      voids.push({
        eventId: e.id,
        orderId: e.aggregate_id,
        orderNumber: order?.dayNumber ?? null,
        name: item?.name ?? 'Producto',
        units: e.data.quantity,
        value: item ? e.data.quantity * pricePerUnit(item) : 0,
        reason: e.reason,
        alreadyPrepared: e.data.already_prepared,
        userId: e.user_id,
        authorizedById: e.authorized_by_id ?? null,
        time: timeOf(e),
        rank,
      })
    } else if (e.type === 'OrderCanceled') {
      const order = ordersById.get(e.aggregate_id)
      cancellations.push({
        eventId: e.id,
        orderId: e.aggregate_id,
        orderNumber: order?.dayNumber ?? null,
        value: order ? orderTotals(order).net : 0,
        reason: e.reason,
        userId: e.user_id,
        authorizedById: e.authorized_by_id ?? null,
        time: timeOf(e),
        rank,
      })
    }
  }

  return {
    config: { sales_by_waiter: config.sales_by_waiter, rounding_mode: config.rounding_mode },
    sales,
    taxes: [...taxGroups.values()],
    byMethod: chargedByEach(entry.events, fromPeriod).map(({ first, ...m }) => ({
      ...m,
      rank: [first],
    })),
    byWaiter: [...waiters.values()],
    byProduct: [...products.values()],
    voids,
    cancellations,
    discounts: discountList,
    paidOut: pool.paidOut,
    orphanVoids,
    unapplied: unappliedMoney(entry.events, fromPeriod).map((u) => ({
      ...u,
      rank: [sequenceOf.get(u.eventId) ?? 0],
    })),
  }
}

/** Ordered by where each entry first appeared (a sort that keeps the ties). */
const byRank = <T extends { rank: Rank }>(list: T[]) =>
  list.sort((a, b) => compareRanks(a.rank, b.rank))

/**
 * Sums summaries (a period's business days, in any order): totals and hundredths add up, the
 * keyed entries join by their key (keeping where they first appeared) and the lists are put in
 * the order of the whole period. They must have the same configuration.
 */
export function sumSummaries(
  summaries: readonly ReportSummary[],
  config?: ReportSummary['config'],
) {
  const first = summaries[0]
  const wanted = config ?? first?.config
  if (!wanted) throw new Error('Para sumar reportes hace falta la configuración')
  for (const s of summaries)
    if (
      s.config.sales_by_waiter !== wanted.sales_by_waiter ||
      s.config.rounding_mode !== wanted.rounding_mode
    )
      throw new Error('No se suman reportes calculados con otra configuración')
  const keyed = <T extends { rank: Rank }>(
    pick: (s: ReportSummary) => readonly T[],
    keyOf: (x: T) => string,
    join: (a: T, b: T) => void,
  ): T[] => {
    const out = new Map<string, T>()
    for (const s of summaries)
      for (const x of pick(s)) {
        const key = keyOf(x)
        const had = out.get(key)
        if (!had) {
          out.set(key, { ...x })
          continue
        }
        join(had, x)
        // The name (and the rest) of where it first appeared, as over the whole period.
        if (compareRanks(x.rank, had.rank) < 0) out.set(key, { ...had, ...pickFirst(x, had) })
      }
    return byRank([...out.values()])
  }
  const list = <T extends { rank: Rank }>(pick: (s: ReportSummary) => readonly T[]) =>
    byRank(summaries.flatMap((s) => pick(s)))
  const sales = {
    gross: 0,
    voided: 0,
    discounts: 0,
    net: 0,
    roundingAdjustments: 0,
    tips: 0,
    checks: 0,
    guests: 0,
  }
  for (const s of summaries)
    for (const k of Object.keys(sales) as (keyof typeof sales)[]) sales[k] += s.sales[k]
  return {
    config: { ...wanted },
    sales,
    taxes: keyed(
      (s) => s.taxes,
      (g) => `${g.type}:${g.rate}`,
      (a, b) => {
        a.net += b.net
        a.hundredths += b.hundredths
      },
    ),
    byMethod: keyed(
      (s) => s.byMethod,
      (m) => `${m.method}:${m.customMethodId ?? ''}`,
      (a, b) => {
        a.sale += b.sale
        a.tip += b.tip
        a.payments += b.payments
      },
    ),
    byWaiter: keyed(
      (s) => s.byWaiter,
      (w) => w.userId,
      (a, b) => {
        a.net += b.net
        a.checks += b.checks
      },
    ),
    byProduct: keyed(
      (s) => s.byProduct,
      (p) => `${p.productId}:${p.variantId ?? ''}`,
      (a, b) => {
        a.units += b.units
        a.net += b.net
      },
    ),
    voids: list((s) => s.voids),
    cancellations: list((s) => s.cancellations),
    discounts: list((s) => s.discounts),
    paidOut: summaries.reduce((a, s) => a + s.paidOut, 0),
    orphanVoids: list((s) => s.orphanVoids),
    unapplied: list((s) => s.unapplied),
  } satisfies ReportSummary
}

/**
 * The fields that say where an entry first appeared (its rank, and a product's name): the sums
 * stay those of the entry that already joined them.
 */
function pickFirst<T extends { rank: Rank }>(x: T, had: T): Partial<T> {
  const out: Partial<T> = { rank: x.rank } as Partial<T>
  if ('name' in x && 'name' in had) (out as { name?: unknown }).name = x.name
  return out
}

/** −0 as 0: it does not survive JSON (the cloud keeps the summaries as JSON). */
const plain = (n: number) => n + 0

/**
 * The report from its summable parts: averages, taxes in pesos and the lists in order.
 * `tipPoolOpening` is the tip pool's balance before the period (it is not a sum of the period's
 * days: DINERO.md#fondo-de-propinas).
 */
export function summaryReport(
  summary: ReportSummary,
  from: string,
  until: string,
  tipPoolOpening = 0,
): Report {
  const mode = summary.config.rounding_mode
  const s = summary.sales
  const strip = <T extends { rank: Rank }>({ rank: _, ...rest }: T) => rest
  const byMethod = withoutZero(summary.byMethod.map(strip)).map((m) => ({
    ...m,
    sale: plain(m.sale),
    tip: plain(m.tip),
    payments: plain(m.payments),
  }))
  const recordedTips = byMethod.reduce((a, m) => a + m.tip, 0)
  return {
    from,
    until,
    sales: {
      gross: plain(s.gross),
      voided: plain(s.voided),
      discounts: plain(s.discounts),
      net: plain(s.net),
      roundingAdjustments: plain(s.roundingAdjustments),
      taxes: roundTaxes(summary.taxes, mode),
      tips: plain(s.tips),
      checks: s.checks,
      guests: s.guests,
      averageTicket: plain(average(s.net, s.checks, mode)),
      spendPerGuest: plain(average(s.net, s.guests, mode)),
    },
    byMethod,
    byWaiter: summary.byWaiter
      .filter((m) => m.net !== 0 || m.checks > 0)
      .map((m) => ({
        userId: m.userId,
        net: plain(m.net),
        checks: m.checks,
        averageTicket: plain(average(m.net, m.checks, mode)),
      }))
      .sort((a, b) => b.net - a.net),
    byProduct: summary.byProduct
      .map(strip)
      .filter((p) => p.units !== 0 || p.net !== 0)
      .map((p) => ({ ...p, units: plain(p.units), net: plain(p.net) }))
      .sort((a, b) => b.net - a.net || b.units - a.units),
    voids: summary.voids.map(strip),
    cancellations: summary.cancellations.map(strip),
    discounts: summary.discounts.map(strip),
    tipPool: {
      opening: plain(tipPoolOpening),
      tips: plain(recordedTips),
      paidOut: plain(summary.paidOut),
      balance: plain(tipPoolOpening + recordedTips - summary.paidOut),
    },
    orphanVoids: summary.orphanVoids.map(strip),
    unapplied: summary.unapplied.map(strip),
  }
}

/**
 * What moves the tip pool among the events that `check` accepts (by the day each one was
 * recorded): the tips recorded (`chargedBy`: net of payment voids and refunds, so the tip of a
 * voided payment leaves the pool on the day of the void) and what was paid out of the register
 * (`tip_payout`), minus the payouts voided by mistake (`CashMovementVoided`, on the void's day).
 * The voided movements must be among the events even if they are from another day.
 */
export function tipPoolMovements(
  events: readonly ApplicableEvent[],
  check: (e: ApplicableEvent) => boolean,
): { tips: number; paidOut: number } {
  const tips = chargedBy(events, check).reduce((a, m) => a + m.tip, 0)
  const payouts = new Map<string, number>()
  for (const e of events)
    if (e.type === 'CashMovementRecorded' && e.data.type === 'tip_payout' && !e.unapplied)
      payouts.set(e.data.movement_id, e.data.amount)
  let paidOut = 0
  const voided = new Set<string>()
  for (const e of events) {
    if (e.unapplied || !check(e)) continue
    if (e.type === 'CashMovementRecorded' && e.data.type === 'tip_payout') paidOut += e.data.amount
    else if (e.type === 'CashMovementVoided' && !voided.has(e.data.movement_id)) {
      voided.add(e.data.movement_id)
      paidOut -= payouts.get(e.data.movement_id) ?? 0
    }
  }
  return { tips, paidOut }
}

/**
 * The tip pool's balance with these events: every tip recorded minus every payout (both net of
 * voids). The hub passes every event before a day to get the balance the pool starts it with, and
 * every event up to now to control a payout (it cannot pay out more than the pool has).
 */
export function tipPoolBalance(events: readonly ApplicableEvent[]): number {
  const { tips, paidOut } = tipPoolMovements(events, () => true)
  return tips - paidOut
}
