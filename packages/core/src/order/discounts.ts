import type { NewEvent } from '../events/order'
import type { RoundingMode } from '../money/arithmetic'
import { allocateOrderDiscount, comp, percent } from '../money/discounts'
import type { OrderDiscount, OrderItem, OrderState } from './state'
import { itemTotals, orderTotals, pricePerUnit } from './totals'

// Discounts and comps as the app gives them (docs/DINERO.md#descuentos): the amounts are computed
// here, once, and travel already fixed in `DiscountApplied`; the reducer only checks that no line
// goes below 0. Percentages in basis points, values in pesos with tax included.

/** What the cashier (or the waiter, with authorization) chose. */
export type DiscountSpec =
  | { scope: 'item'; itemId: string; rule: 'percent'; points: number }
  | { scope: 'item'; itemId: string; rule: 'value'; pesos: number }
  | { scope: 'item'; itemId: string; rule: 'comp'; units: number }
  | { scope: 'order'; rule: 'percent'; points: number }
  | { scope: 'order'; rule: 'value'; pesos: number }

export type DiscountData = Extract<NewEvent, { type: 'DiscountApplied' }>['data']

export type DiscountResult = { ok: true; data: DiscountData } | { ok: false; reason: string }

/** The lines still standing, in the order they were added (it breaks ties in allocations). */
const standing = (order: OrderState): OrderItem[] =>
  Object.values(order.items)
    .filter((i) => i.status !== 'voided' && i.quantity > i.voidedQuantity)
    .sort((a, b) => a.position - b.position)

/** Σ of the line's own discounts (scope `item`): what the order discounts do not see. */
function lineDiscounts(order: OrderState, itemId: string): number {
  return Object.values(order.discounts)
    .filter((d) => d.scope === 'item')
    .reduce((a, d) => a + (d.amounts[itemId] ?? 0), 0)
}

/**
 * The line's gross with the units still standing: quantity × (price + extras), without what was
 * voided (a voided unit is no longer charged, so it is not discounted either).
 */
export const standingGross = (item: OrderItem) =>
  (item.quantity - item.voidedQuantity) * pricePerUnit(item)

/** `neto_tras_linea`: what the line has after its own discounts, the base of an order percent. */
export const netAfterLine = (order: OrderState, item: OrderItem) =>
  standingGross(item) - lineDiscounts(order, item.id)

const fail = (reason: string): DiscountResult => ({ ok: false, reason })

/** What was already paid stays paid: a discount cannot take more than what is left to charge. */
const PAID = 'El descuento es mayor que lo que falta por cobrar: ya se pagó parte de la cuenta'

/**
 * Whether the amounts of a percentage discount are those of its rule on this order (the hub checks
 * what a device computed). One peso of tolerance: the rounding mode is the restaurant's.
 */
export function percentMatches(
  order: OrderState,
  scope: 'item' | 'order',
  points: number,
  amounts: readonly { item_id: string; amount: number }[],
): boolean {
  const total = amounts.reduce((a, m) => a + m.amount, 0)
  let base: number
  if (scope === 'item') {
    const item = order.items[amounts[0]?.item_id ?? '']
    if (!item) return false
    base = standingGross(item)
  } else base = standing(order).reduce((a, i) => a + Math.max(0, netAfterLine(order, i)), 0)
  return Math.abs(total - percent(base, points, 'half_up')) <= 1
}

/**
 * The `DiscountApplied` data for that choice on this order, with every amount already in pesos
 * (DINERO.md#descuentos):
 * - % to a line: `round(gross × bp / 10000)` of the units still standing;
 * - value to a line: the value;
 * - comp: `k × (price + extras)`;
 * - % to the order: `round(Σ neto_tras_linea × bp / 10000)`, without cascading on other order
 *   discounts;
 * - value to the order: the value.
 *
 * An order discount is allocated by largest remainder in proportion to what each line has left
 * after the discounts already applied. It is rejected (with the reason in words) if it would leave
 * a line or the order below 0, or if it is $0.
 */
export function discountData(
  order: OrderState,
  spec: DiscountSpec,
  discountId: string,
  mode?: RoundingMode,
): DiscountResult {
  if (order.status !== 'open') return fail('La cuenta está cerrada: hay que reabrirla')
  if (order.checks) return fail('La cuenta está dividida: primero deshaz la división')
  if (spec.scope === 'item') {
    const item = order.items[spec.itemId]
    if (!item || item.status === 'voided' || item.quantity <= item.voidedQuantity)
      return fail('Ese producto ya no está en la cuenta')
    const left = itemTotals(order, item).net
    let amount: number
    let value: number
    let units: number | null = null
    if (spec.rule === 'percent') {
      if (!validPoints(spec.points)) return fail('El porcentaje va de 0,01 % a 100 %')
      value = spec.points
      amount = percent(standingGross(item), spec.points, mode)
    } else if (spec.rule === 'value') {
      if (!validPesos(spec.pesos)) return fail('Escribe el valor del descuento')
      value = spec.pesos
      amount = spec.pesos
    } else {
      const available = item.quantity - item.voidedQuantity
      if (!Number.isSafeInteger(spec.units) || spec.units < 1 || spec.units > available)
        return fail(`Elige de 1 a ${available} unidades`)
      units = spec.units
      amount = comp(
        spec.units,
        item.unitPrice,
        item.modifiers.map((m) => m.extraPrice),
      )
      value = amount
    }
    if (amount === 0) return fail('El descuento da $0: revisa el valor')
    if (amount > left) return fail('El descuento deja el producto por debajo de $0')
    if (amount > orderTotals(order).balance) return fail(PAID)
    return {
      ok: true,
      data: {
        discount_id: discountId,
        scope: 'item',
        rule: spec.rule,
        value,
        unit_count: units,
        amounts: [{ item_id: item.id, amount }],
      },
    }
  }
  const lines = standing(order)
  let total: number
  let value: number
  if (spec.rule === 'percent') {
    if (!validPoints(spec.points)) return fail('El porcentaje va de 0,01 % a 100 %')
    value = spec.points
    const base = lines.reduce((a, i) => a + Math.max(0, netAfterLine(order, i)), 0)
    total = percent(base, spec.points, mode)
  } else {
    if (!validPesos(spec.pesos)) return fail('Escribe el valor del descuento')
    value = spec.pesos
    total = spec.pesos
  }
  if (total === 0) return fail('El descuento da $0: revisa el valor')
  const leftover = lines.map((i) => Math.max(0, itemTotals(order, i).net))
  const parts = allocateOrderDiscount(total, leftover)
  if (!parts) return fail('El descuento es mayor que lo que queda por cobrar de los productos')
  if (total > orderTotals(order).balance) return fail(PAID)
  // Every line with something left is covered, even if the largest remainder gave it $0: so it is
  // not taken for one that arrived later (`linesOutsideDiscount`).
  const amounts = lines
    .map((i, k) => ({ item_id: i.id, amount: parts[k] ?? 0, left: leftover[k] ?? 0 }))
    .filter((m) => m.left > 0)
    .map(({ item_id, amount }) => ({ item_id, amount }))
  if (amounts.length === 0) return fail('No queda nada que descontar')
  return {
    ok: true,
    data: {
      discount_id: discountId,
      scope: 'order',
      rule: spec.rule,
      value,
      unit_count: null,
      amounts,
    },
  }
}

const validPoints = (bp: number) => Number.isSafeInteger(bp) && bp >= 1 && bp <= 10_000
const validPesos = (pesos: number) => Number.isSafeInteger(pesos) && pesos >= 1

/** Σ of a discount's amounts in pesos. */
export const discountAmount = (d: OrderDiscount) =>
  Object.values(d.amounts).reduce((a, b) => a + b, 0)

/** The order as it would be without that discount (to give it again on what there is now). */
export function withoutDiscount(order: OrderState, discountId: string): OrderState {
  const discounts = { ...order.discounts }
  delete discounts[discountId]
  return { ...order, discounts }
}

/**
 * The lines with something to charge that an order discount does not cover: what arrived after it
 * (a product added later, or the lines of a joined table, `OrdersMerged`). The discount stays fixed
 * in pesos on the lines it had (DINERO.md#descuentos); to cover these it is given again.
 */
export function linesOutsideDiscount(order: OrderState, discount: OrderDiscount): OrderItem[] {
  if (discount.scope !== 'order') return []
  return standing(order).filter(
    (i) => discount.amounts[i.id] === undefined && itemTotals(order, i).net > 0,
  )
}

/**
 * Giving an order discount again on everything there is now: the same rule and value on the order
 * without it. The app records `DiscountRemoved` and then `DiscountApplied` with these data.
 */
export function reapplyDiscount(
  order: OrderState,
  discountId: string,
  newId: string,
  mode?: RoundingMode,
): DiscountResult {
  const d = order.discounts[discountId]
  if (d?.scope !== 'order') return fail('Ese descuento no es de toda la cuenta')
  const spec: DiscountSpec =
    d.rule === 'percent'
      ? { scope: 'order', rule: 'percent', points: d.value }
      : { scope: 'order', rule: 'value', pesos: d.value }
  return discountData(withoutDiscount(order, discountId), spec, newId, mode)
}
