import type { ApplicableEvent } from '../events/order'

// The tips still to pay out of each business day (DINERO.md#fondo-de-propinas, closing of the
// Phase 1 money items). The pool is one for all the days; this says which days the money in it
// comes from, so a payout names the days it pays and cannot pay the same days twice.
//
// It is a fold over the pool's events in their order (their `sequence`):
// - a payment's tip adds to the payment's own day; its void or a refund of its tip takes it out of
//   that same day, whenever they happen;
// - a payout fills the days it names, oldest first, up to what each one has pending; what is left
//   (a payout from before the days were chosen, or one the pool covered with other days) fills the
//   oldest pending days up to its own; past that, it stays as a negative on its own day;
// - a payout voided by mistake gives back to each day what it took.
// So the days always add up to the pool's balance (`tipPoolBalance`), and a day can be negative
// only if its tips were refunded after being paid out (the pool owes them: the next payout cannot
// leave the pool below 0).

/** What each business day still has to pay out (YYYY-MM-DD → pesos; negative: paid in excess). */
export type TipDays = Map<string, number>

/**
 * The days before `since` as the cloud computed them when this register PC was installed (task
 * 1.12): only the events from `since` on are folded on top. A void or refund from `since` on of a
 * payment from before it still takes the tip out of that payment's day.
 */
export interface TipDaysCarried {
  since: string
  days: Readonly<Record<string, number>>
}

const add = (days: TipDays, day: string, amount: number) => {
  if (amount === 0) return
  const n = (days.get(day) ?? 0) + amount
  if (n === 0) days.delete(day)
  else days.set(day, n)
}

export interface TipDaysOptions {
  /** The days before `carried.since`, already computed: only the events from it on are folded. */
  carried?: TipDaysCarried | null
  /** Only the events of the business days before this one are folded (the cloud, at install). */
  before?: string
}

/**
 * The pool's days after these events (any order: they are sorted by `sequence`). The payments and
 * payouts that voids and refunds reverse must be among them, even if they are from other days.
 */
export function tipDays(
  events: readonly ApplicableEvent[],
  { carried = null, before }: TipDaysOptions = {},
): TipDays {
  const days: TipDays = new Map()
  if (carried) for (const [d, n] of Object.entries(carried.days)) add(days, d, n)
  const sorted = [...events].sort((a, b) => (a.sequence ?? 0) - (b.sequence ?? 0))
  // Every payment and payout, from any day: a void finds what it reverses even if it was before
  // `since` (as `chargedBy` and `tipPoolMovements` do).
  const payments = new Map<string, { day: string; tip: number }>()
  const payouts = new Map<string, { day: string; amount: number }>()
  for (const e of sorted) {
    if (e.type === 'PaymentRecorded')
      payments.set(e.data.payment_id, { day: e.business_day ?? '', tip: e.data.tip })
    else if (e.type === 'CashMovementRecorded' && e.data.type === 'tip_payout' && !e.unapplied)
      payouts.set(e.data.movement_id, { day: e.business_day ?? '', amount: e.data.amount })
  }
  const taken = new Map<string, Map<string, number>>()
  const voidedPayouts = new Set<string>()
  for (const e of sorted) {
    if (e.unapplied) continue
    if (carried && (e.business_day === undefined || e.business_day < carried.since)) continue
    if (before !== undefined && (e.business_day === undefined || e.business_day >= before)) continue
    const day = e.business_day ?? ''
    if (e.type === 'PaymentRecorded') add(days, day, e.data.tip)
    else if (e.type === 'PaymentVoided') {
      const p = payments.get(e.data.payment_id)
      if (p) add(days, p.day, -p.tip)
    } else if (e.type === 'RefundRecorded') {
      // Without its payment (it should not happen) the refund still leaves the pool, on its day.
      add(days, payments.get(e.data.payment_id)?.day ?? day, -e.data.tip_amount)
    } else if (e.type === 'CashMovementRecorded' && e.data.type === 'tip_payout') {
      taken.set(e.data.movement_id, allocate(days, e.data.amount, e.data.days, day))
    } else if (e.type === 'CashMovementVoided' && !voidedPayouts.has(e.data.movement_id)) {
      const payout = payouts.get(e.data.movement_id)
      if (!payout) continue
      voidedPayouts.add(e.data.movement_id)
      const back = taken.get(e.data.movement_id)
      if (back) for (const [d, n] of back) add(days, d, n)
      // A payout from before `since` (it cannot be voided in a real register: it is another
      // shift's): its amount goes back to its own day.
      else add(days, payout.day, payout.amount)
    }
  }
  return days
}

/** Takes the payout out of the days, as `tipDays` says; returns what it took from each one. */
function allocate(
  days: TipDays,
  amount: number,
  named: readonly string[],
  payoutDay: string,
): Map<string, number> {
  const took = new Map<string, number>()
  let left = amount
  const take = (day: string, n: number) => {
    if (n <= 0) return
    add(days, day, -n)
    took.set(day, (took.get(day) ?? 0) + n)
    left -= n
  }
  for (const d of [...new Set(named)].sort()) {
    if (left === 0) break
    take(d, Math.min(left, Math.max(0, days.get(d) ?? 0)))
  }
  if (left > 0)
    for (const d of [...days.keys()].sort()) {
      if (left === 0 || d > payoutDay) break
      take(d, Math.min(left, Math.max(0, days.get(d) ?? 0)))
    }
  if (left > 0) take(payoutDay, left)
  return took
}

/** What the named days have pending to pay out (the negative ones count as 0). */
export function pendingOfDays(days: TipDays, named: readonly string[]): number {
  let total = 0
  for (const d of new Set(named)) total += Math.max(0, days.get(d) ?? 0)
  return total
}

/** The days with tips pending, oldest first. */
export function pendingTipDays(days: TipDays): { day: string; pending: number }[] {
  return [...days]
    .filter(([, n]) => n > 0)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([day, pending]) => ({ day, pending }))
}
