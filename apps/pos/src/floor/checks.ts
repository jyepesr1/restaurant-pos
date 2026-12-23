import {
  allocateTip,
  type CashRoundingMode,
  type ChargedByMethod,
  chargedInCash,
  chargedInShift,
  checkBalance,
  checkPendingTip,
  equalParts,
  itemTotals,
  METHOD_NAME,
  methodName as methodNameOf,
  type OrderState,
  orderTip,
  orderTotals,
  type PaymentMethod,
  requirePesos,
  shiftReconciliation,
  splitByItems,
} from '@pos/core'
import type { Catalog, LocalEvent } from '@pos/sync'
import type { HeldPayment } from './engine'

// Pre-bill, split and checkout (task 1.6, docs/DINERO.md): every amount comes from the money code
// of `@pos/core` with the restaurant's rules that come with the menu. The screens only show what
// is calculated here.

export type CheckoutRules = NonNullable<Catalog['restaurant']['checkout']>

/** A checkout option: a method, the card as credit or debit, or a custom method. */
export interface CheckoutOption {
  key: string
  name: string
  method: PaymentMethod
  cardType: 'credit' | 'debit' | null
  customMethodId: string | null
}

/**
 * The key a method goes by in the checkout order (`checkout_order`): the method, the id of a
 * custom one. The card goes as `card` (credit and debit stay together).
 */
export const orderKeyOf = (o: Pick<CheckoutOption, 'method' | 'customMethodId'>) =>
  o.method === 'other' && o.customMethodId ? o.customMethodId : o.method

/**
 * What shows at checkout: the enabled methods (the card, as credit and as debit) and the
 * restaurant's custom ones (task 1.6), in the order the restaurant chose in «Caja y pagos»
 * (`checkout_order`). What is not in that order goes after, as it comes.
 */
export function checkoutOptions(rules: CheckoutRules): CheckoutOption[] {
  const natural = naturalOptions(rules)
  const order = rules.order ?? []
  if (order.length === 0) return natural
  const rank = (o: CheckoutOption) => {
    const i = order.indexOf(orderKeyOf(o))
    return i === -1 ? order.length : i
  }
  return natural
    .map((o, i) => ({ o, i }))
    .sort((a, b) => rank(a.o) - rank(b.o) || a.i - b.i)
    .map(({ o }) => o)
}

function naturalOptions(rules: CheckoutRules): CheckoutOption[] {
  const options: CheckoutOption[] = []
  const base = { cardType: null, customMethodId: null }
  for (const method of rules.paymentMethods) {
    if (method === 'card') {
      options.push(
        { ...base, key: 'credit', name: 'Tarjeta crédito', method, cardType: 'credit' },
        { ...base, key: 'debit', name: 'Tarjeta débito', method, cardType: 'debit' },
      )
    } else options.push({ ...base, key: method, name: METHOD_NAME[method], method })
  }
  for (const m of rules.customMethods ?? [])
    options.push({ ...base, key: m.id, name: m.name, method: 'other', customMethodId: m.id })
  return options
}

/** The name of a method in a payment: a custom one by its name (even if archived, «Otro»). */
export const methodName = (
  method: PaymentMethod,
  customMethodId: string | null | undefined,
  rules: CheckoutRules | null,
) =>
  methodNameOf(method, customMethodId, [
    ...(rules?.customMethods ?? []),
    ...(rules?.archivedCustomMethods ?? []),
  ])

/** Common nouns go in lowercase inside a sentence («en efectivo»); names stay («en Nequi»). */
const COMMON_NOUNS: ReadonlySet<PaymentMethod> = new Set(['cash', 'card', 'transfer', 'voucher'])

/** A method's name inside a sentence: «en efectivo», «en Nequi», «en QR Bancolombia». */
export function methodInSentence(
  method: PaymentMethod,
  customMethodId: string | null | undefined,
  rules: CheckoutRules | null,
): string {
  const name = methodName(method, customMethodId, rules)
  return COMMON_NOUNS.has(method) ? name.toLowerCase() : name
}

/** The same for a way to pay: «en tarjeta crédito», «en Nequi». */
export const optionInSentence = (o: CheckoutOption) =>
  COMMON_NOUNS.has(o.method) ? o.name.toLowerCase() : o.name

/** «INC 8 %», «IVA 19 %», «Exento» (the same name as the printed pre-bill). */
export function taxName(type: 'inc' | 'iva' | 'exempt', rate: number): string {
  if (type === 'exempt' || rate === 0) return 'Exento'
  return `${type.toUpperCase()} ${`${rate / 100}`.replace('.', ',')} %`
}

/** The restaurant's checkout rules; a hub from before 1.6 does not send them. */
export const rulesOf = (catalog: Catalog | null): CheckoutRules | null =>
  catalog?.restaurant.checkout ?? null

const configOf = (r: CheckoutRules) => ({
  suggested_tip: r.suggestedTip,
  rounding_mode: r.roundingMode,
})

/** Suggested tip on `amount` of the order (the balance, a check or what is being charged now). */
export const suggestedTipOf = (order: OrderState, amount: number, rules: CheckoutRules) =>
  amount <= 0 ? 0 : orderTip(order, amount, configOf(rules))

/**
 * In cash, the tip is suggested rounded to the cash multiple so it can be paid
 * with bills; the cashier can change it. With the other methods it is exact (DINERO.md).
 */
export const cashTip = (tip: number, rules: CheckoutRules) =>
  chargedInCash(tip, rules.cashRounding, rules.cashRoundingMode)

/**
 * The suggested tip of a payment of `value` on what is left (`available`): the tip on what is
 * left before the payment minus the one on what will be left after. That way partial payments
 * add up to the whole tip, without an extra peso from rounding (docs/DINERO.md#propina-sugerida).
 */
export function paymentTip(
  order: OrderState,
  check: { amount: number; suggestedTip: number } | null,
  available: number,
  value: number,
  rules: CheckoutRules,
): number {
  if (value <= 0 || value > available) return 0
  const pending = (balance: number) =>
    check ? checkPendingTip(check, balance) : suggestedTipOf(order, balance, rules)
  return Math.max(0, pending(available) - pending(available - value))
}

/**
 * The tip of a payment with another percentage (5 %, 15 %…) in basis points, by the same rule
 * as the suggested one: on the pre-tax base of what is charged.
 */
export const tipWithPercent = (
  order: OrderState,
  available: number,
  value: number,
  points: number,
  rules: CheckoutRules,
) => paymentTip(order, null, available, value, { ...rules, suggestedTip: points })

/** A pre-bill line: what still stands, with its net. */
export interface CheckLine {
  id: string
  quantity: number
  name: string
  options: string[]
  net: number
}

export function linesOf(order: OrderState): CheckLine[] {
  return Object.values(order.items)
    .filter((i) => i.status !== 'voided' && i.quantity > i.voidedQuantity)
    .sort((a, b) => a.position - b.position)
    .map((i) => ({
      id: i.id,
      quantity: i.quantity - i.voidedQuantity,
      name: i.name,
      options: i.modifiers.map((m) => m.name),
      net: itemTotals(order, i).net,
    }))
}

/** A check of a split order, with what it still has to pay. */
export interface VisibleCheck {
  id: string
  name: string
  amount: number
  balance: number
  /** The tip set when splitting. */
  suggestedTip: number
  /** What is left of that tip, according to what is left of the check. */
  pendingTip: number
}

/**
 * What is left to charge: the split's checks with their balance and, separately, what did not end
 * up in any check (added after splitting, or what was not allocated).
 */
export function outstanding(order: OrderState): {
  balance: number
  checks: VisibleCheck[]
  unassigned: number
} {
  const { balance } = orderTotals(order)
  if (!order.checks) return { balance, checks: [], unassigned: 0 }
  const checks = order.checks
    .map((c) => ({
      id: c.id,
      name: c.name,
      amount: c.amount,
      balance: Math.max(0, checkBalance(order, c.id) ?? 0),
      suggestedTip: c.suggestedTip,
    }))
    .map((c) => ({ ...c, pendingTip: checkPendingTip(c, c.balance) }))
  const inChecks = checks.reduce((a, c) => a + c.balance, 0)
  return { balance, checks, unassigned: Math.max(0, balance - inChecks) }
}

/** The data of `CheckSplit`: fixed amounts and the tip of each check. */
export interface NewCheck {
  check_id: string
  name: string
  amount: number
  suggested_tip: number
  items: { item_id: string; fraction: { n: number; d: number } }[]
}

/**
 * The tip of each check: the one on what is split, allocated in proportion to what each one
 * pays (DINERO.md#propina-sugerida).
 */
function withTips(order: OrderState, amounts: readonly number[], rules: CheckoutRules): number[] {
  const total = amounts.reduce((a, m) => a + m, 0)
  return total === 0
    ? amounts.map(() => 0)
    : allocateTip(suggestedTipOf(order, total, rules), amounts)
}

/** The balance in `people` equal parts by largest remainder (100.000 ÷ 3 = 33.334 + 33.333 + 33.333). */
export function inEqualParts(
  order: OrderState,
  people: number,
  rules: CheckoutRules,
  newId: () => string,
): NewCheck[] {
  const { balance } = orderTotals(order)
  const amounts = equalParts(balance, people)
  const tips = withTips(order, amounts, rules)
  return amounts.map((amount, i) => ({
    check_id: newId(),
    name: `Persona ${i + 1}`,
    amount,
    suggested_tip: tips[i] ?? 0,
    items: [],
  }))
}

/**
 * Each product to the check that pays for it; one that several checks share is split among them in
 * equal parts. What nobody takes stays unassigned and is charged separately. Only before the first
 * payment: after that the balance is split in equal parts (DINERO.md#división-de-la-cuenta).
 */
export function byProducts(
  order: OrderState,
  assignedChecks: ReadonlyMap<string, readonly number[]>,
  checks: number,
  rules: CheckoutRules,
  newId: () => string,
): { checks: NewCheck[]; unassigned: number } {
  const lines = linesOf(order)
  // A product that another device voided while splitting no longer counts.
  const currentItemIds = new Set(lines.map((l) => l.id))
  // A check listed twice for the same product pays two parts of it (2/3 of the bottle).
  const assignments = [...assignedChecks]
    .filter(([itemId]) => currentItemIds.has(itemId))
    .flatMap(([itemId, src]) => {
      const valid = src.filter((c) => c < checks)
      return [...new Set(valid)].map((check) => ({
        check,
        itemId,
        fraction: { n: valid.filter((c) => c === check).length, d: valid.length },
      }))
    })
  const { amounts, unassigned } = splitByItems(
    lines.map((l) => ({ itemId: l.id, net: l.net })),
    assignments,
    checks,
  )
  const tips = withTips(order, amounts, rules)
  return {
    checks: amounts.map((amount, i) => ({
      check_id: newId(),
      name: `Cuenta ${i + 1}`,
      amount,
      suggested_tip: tips[i] ?? 0,
      items: assignments
        .filter((a) => a.check === i)
        .map((a) => ({ item_id: a.itemId, fraction: a.fraction })),
    })),
    unassigned,
  }
}

/**
 * The balance split by free amounts (DINERO.md#división-de-la-cuenta): each check pays what was
 * typed; what is left stays unassigned and is charged separately. The suggested tip of each one is
 * the order's tip allocated in proportion to its amount. Null if the amounts add up to more than
 * the balance.
 */
export function byAmounts(
  order: OrderState,
  amounts: readonly number[],
  rules: CheckoutRules,
  newId: () => string,
): { checks: NewCheck[]; unassigned: number } | null {
  const { balance } = orderTotals(order)
  const total = amounts.reduce((a, m) => a + m, 0)
  if (amounts.some((m) => !Number.isSafeInteger(m) || m < 0) || total > balance) return null
  const tips = withTips(order, amounts, rules)
  return {
    checks: amounts.map((amount, i) => ({
      check_id: newId(),
      name: `Cuenta ${i + 1}`,
      amount,
      suggested_tip: tips[i] ?? 0,
      items: [],
    })),
    unassigned: balance - total,
  }
}

/**
 * «Usar las personas del pedido»: each product to the check of the person (seat) it was ordered
 * for, in one tap. Checks in seat order; what has no person stays unassigned. Null if fewer than
 * two people have something.
 */
/** The most checks a split by products has (the «Cuentas» counter goes to 10). */
export const MAX_GUEST_CHECKS = 10

export function byGuests(
  order: OrderState,
): { checks: number; assigned: Map<string, number[]>; guests: number[] } | null {
  const lines = Object.values(order.items).filter(
    (i) => i.status !== 'voided' && i.quantity > i.voidedQuantity,
  )
  const guests = [...new Set(lines.flatMap((i) => (i.guest === null ? [] : [i.guest])))].sort(
    (a, b) => a - b,
  )
  // At most 10 checks, as by hand: 10 checks × 9 parts keeps a fraction's denominator ≤ 100.
  if (guests.length < 2 || guests.length > MAX_GUEST_CHECKS) return null
  const assigned = new Map<string, number[]>()
  for (const i of lines) if (i.guest !== null) assigned.set(i.id, [guests.indexOf(i.guest)])
  return { checks: guests.length, assigned, guests }
}

/** When removing checks, what was in the ones that no longer exist goes back to «sin asignar». */
export function trimAssignments(
  assignedChecks: ReadonlyMap<string, readonly number[]>,
  checks: number,
): Map<string, number[]> {
  const trimmed = new Map<string, number[]>()
  for (const [item, src] of assignedChecks) {
    const kept = src.filter((c) => c < checks)
    if (kept.length > 0) trimmed.set(item, kept)
  }
  return trimmed
}

export interface CashCalculation {
  /** What is charged for the sale: the amount, rounded only if it leaves the balance at 0. */
  charged: number
  adjustment: number
  /** Sale + tip: the minimum the customer hands over. */
  amountDue: number
  change: number
  /** What is missing if what was tendered is not enough (0 if it is). */
  missing: number
  /** The rounding rule that goes in the event, only in the payment that leaves the balance at 0. */
  rounding: { multiple: number; mode: CashRoundingMode } | null
}

/**
 * A cash payment (DINERO.md#pagos): `tendered = amount + rounding_adjustment + tip + change`.
 * Rounding goes only in the payment that leaves the balance at 0 (`balance` is the check's
 * available amount).
 */
export function cashPayment(
  p: { balance: number; amount: number; tip: number; tendered: number },
  rules: CheckoutRules,
): CashCalculation {
  for (const [name, value] of Object.entries(p)) requirePesos(value, name)
  if (p.amount <= 0 || p.amount > p.balance)
    throw new RangeError(`El monto debe ser mayor que 0 y no pasar del saldo (${p.balance})`)
  const closes = p.amount === p.balance
  const charged = closes
    ? chargedInCash(p.balance, rules.cashRounding, rules.cashRoundingMode)
    : p.amount
  const amountDue = charged + p.tip
  const excess = p.tendered - amountDue
  return {
    charged,
    adjustment: charged - p.amount,
    amountDue,
    change: Math.max(0, excess),
    missing: Math.max(0, -excess),
    rounding:
      closes && charged !== p.amount
        ? { multiple: rules.cashRounding, mode: rules.cashRoundingMode }
        : null,
  }
}

/** The open shift of a register (task 1.6): the latest current `ShiftOpened` from that device. */
export interface VisibleShift {
  id: string
  base: number
  openedAt: string
  /** The register it belongs to now (another one may have gone on with it, task 1.12). */
  registerId: string
  /** Who opened it. */
  userId: string
  /** Not yet confirmed by the hub. */
  pendingConfirmation: boolean
}

/** The shifts that are open, with the register each one belongs to now. */
export function openShifts(locals: readonly LocalEvent[]): VisibleShift[] {
  // A shift whose close is confirmed is no longer open (task 1.7); a pending one stays open
  // until the hub accepts it, in case it rejects it.
  const closedIds = new Set(
    locals
      .filter((l) => l.event.type === 'ShiftClosed' && l.status === 'confirmed')
      .map((l) => l.event.aggregate_id),
  )
  const shifts = new Map<string, VisibleShift>()
  for (const l of locals) {
    if (closedIds.has(l.event.aggregate_id)) continue
    if (l.status !== 'confirmed' && l.status !== 'pending') continue
    const e = l.event
    if (e.type === 'ShiftOpened')
      shifts.set(e.aggregate_id, {
        id: e.aggregate_id,
        base: e.data.base,
        openedAt: e.received_at ?? e.hub_estimated_time,
        registerId: e.data.register_id,
        userId: e.user_id,
        pendingConfirmation: l.status === 'pending',
      })
    else if (e.type === 'ShiftRegisterChanged') {
      const shift = shifts.get(e.aggregate_id)
      if (shift)
        shifts.set(shift.id, {
          ...shift,
          registerId: e.data.register_id,
          pendingConfirmation: shift.pendingConfirmation || l.status === 'pending',
        })
    }
  }
  return [...shifts.values()]
}

export function shiftOfRegister(
  locals: readonly LocalEvent[],
  registerId: string,
): VisibleShift | null {
  let shift: VisibleShift | null = null
  for (const candidate of openShifts(locals))
    if (candidate.registerId === registerId && (!shift || candidate.openedAt > shift.openedAt))
      shift = candidate
  return shift
}

/**
 * The confirmed open shifts of other registers: if one's register was on the PC that was replaced
 * (or was withdrawn), this register can go on with it (task 1.12). The hub checks that it is so.
 */
export const otherRegistersShifts = (locals: readonly LocalEvent[], registerId: string) =>
  openShifts(locals).filter((t) => t.registerId !== registerId && !t.pendingConfirmation)

/** What was charged in a shift, by payment method (calculated by `@pos/core`, same as the hub). */
export interface ShiftSummary {
  byMethod: ChargedByMethod[]
  payments: number
}

export function shiftSummary(locals: readonly LocalEvent[], shiftId: string): ShiftSummary {
  const byMethod = chargedInShift(currentOf(locals), shiftId)
  return { byMethod, payments: byMethod.reduce((a, m) => a + m.payments, 0) }
}

/** The shift reconciliation with what is stored here (confirmed and pending). */
export const registerReconciliation = (locals: readonly LocalEvent[], shiftId: string) =>
  shiftReconciliation(currentOf(locals), shiftId)

const currentOf = (locals: readonly LocalEvent[]) =>
  locals.filter((l) => l.status === 'confirmed' || l.status === 'pending').map((l) => l.event)

/** The money events that belong to a shift: payments, voids, refunds and drawer movements. */
const SHIFT_MONEY: ReadonlySet<string> = new Set([
  'PaymentRecorded',
  'PaymentVoided',
  'RefundRecorded',
  'CashMovementRecorded',
  'CashMovementVoided',
])

/**
 * How many money events of the shift this device has not had confirmed by the hub yet (task
 * 1.7b): the register is not closed while there are any, since the hub may still not apply one
 * and the expected amount would change.
 */
export function pendingMoneyOf(locals: readonly LocalEvent[], shiftId: string): number {
  return locals.filter((l) => {
    if (!l.own || l.status !== 'pending' || !SHIFT_MONEY.has(l.event.type)) return false
    const e = l.event
    return e.type === 'CashMovementRecorded' || e.type === 'CashMovementVoided'
      ? e.aggregate_id === shiftId
      : 'register_shift_id' in e.data && e.data.register_shift_id === shiftId
  }).length
}

/** The money of an order: set aside by the hub, it may still be recorded from its review. */
const ORDER_MONEY = ['PaymentRecorded', 'PaymentVoided', 'RefundRecorded'] as const
export const isOrderMoney = (type: string): type is (typeof ORDER_MONEY)[number] =>
  ORDER_MONEY.some((t) => t === type)

/** What this device saw the hub set aside, with the payment it records or undoes. */
export interface SetAsideHere extends HeldPayment {
  payment_id: string
}

/**
 * The money of this device the hub set aside for review (quarantine), as the hub lists it. One that
 * was recorded again from there (same payment or refund, another event) is no longer held; one that
 * was discarded, only the hub knows.
 */
export function setAsideHere(locals: readonly LocalEvent[]): SetAsideHere[] {
  const held = locals.filter((l) => l.status === 'quarantine' && isOrderMoney(l.event.type))
  if (held.length === 0) return []
  const moneyKey = ({ event: e }: LocalEvent) =>
    e.type === 'RefundRecorded'
      ? `refund ${e.data.refund_id}`
      : e.type === 'PaymentRecorded' || e.type === 'PaymentVoided'
        ? `${e.type} ${e.data.payment_id}`
        : null
  const taken = new Set(
    locals.filter((l) => l.status === 'confirmed' || l.status === 'pending').map(moneyKey),
  )
  const payments = new Map(
    locals.flatMap((l) =>
      l.event.type === 'PaymentRecorded' ? [[l.event.data.payment_id, l.event.data] as const] : [],
    ),
  )
  return held.flatMap((l): SetAsideHere[] => {
    const e = l.event
    if (taken.has(moneyKey(l))) return []
    const base = {
      event_id: e.id,
      kind: 'quarantined' as const,
      order_id: e.aggregate_id,
      shift_id: (e.data as { register_shift_id: string }).register_shift_id,
      reason: '',
      received_at: e.hub_estimated_time,
    }
    if (e.type === 'RefundRecorded')
      return [
        {
          ...base,
          type: e.type,
          payment_id: e.data.payment_id,
          method: e.data.method,
          amount: e.data.sale_amount,
          tip: e.data.tip_amount,
        },
      ]
    if (e.type !== 'PaymentRecorded' && e.type !== 'PaymentVoided') return []
    const p = payments.get(e.data.payment_id)
    return [
      {
        ...base,
        type: e.type,
        payment_id: e.data.payment_id,
        method: p?.method ?? null,
        amount: p ? p.amount + p.rounding_adjustment : 0,
        tip: p?.tip ?? 0,
      },
    ]
  })
}
