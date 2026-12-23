import {
  addFractions,
  type Fraction,
  PRICE_LIMIT,
  reduceFraction,
  roundSigned,
  toInteger,
} from '../money/arithmetic'
import { STOCK_LIMIT, STOCK_VALUE_LIMIT, THOUSANDTHS } from './quantities'

// A stock and its weighted average (ADR-022, docs/DINERO.md#existencia-valor-y-promedio). The value
// is always the quantity at the average, rounded once; what a movement is worth is the difference
// it makes, so the movements of a warehouse always add up to its value.

/** What a warehouse has of an ingredient. */
export interface Stock {
  /** Thousandths of the base unit; negative when more was sold than Faro thought there was. */
  quantity: number
  /** Hundredths of a peso, with the quantity's sign. */
  value: number
  /** Hundredths of a peso per thousandth, or null while nobody has said what it costs. */
  average: Fraction | null
}

export const EMPTY_STOCK: Stock = { quantity: 0, value: 0, average: null }

/** A stock after a movement, and what the movement did. */
export interface StockChange {
  after: Stock
  quantity: number
  value: number
}

/** The movement leaves a stock beyond what Faro keeps: refused, nothing is stored. */
export class StockLimitError extends Error {
  constructor() {
    super('Esa cantidad o ese costo es demasiado grande: revisa la unidad')
  }
}

function requireQuantity(quantity: number, lowest: number) {
  if (!Number.isSafeInteger(quantity) || quantity < lowest)
    throw new RangeError(`Expected an integer quantity ≥ ${lowest}, got ${quantity}`)
}

/** What `pesos` per purchase unit is per thousandth of the base unit. */
export function unitCost(pesos: number, factor: number): Fraction {
  if (!Number.isSafeInteger(pesos) || pesos < 0 || !Number.isSafeInteger(factor) || factor <= 0)
    throw new RangeError(`Expected pesos ≥ 0 and a factor > 0, got ${pesos} and ${factor}`)
  return reduceFraction({ n: BigInt(pesos) * 100n, d: BigInt(factor) })
}

/** An average as whole pesos per purchase unit, to show it: rounded only for the screen. */
export const pesosPerUnit = (average: Fraction, factor: number): number =>
  toInteger(roundSigned(average.n * BigInt(factor), average.d * 100n))

const worth = (quantity: number, average: Fraction | null): bigint =>
  average ? roundSigned(BigInt(quantity) * average.n, average.d) : 0n

/** The most a gram (or a millilitre, or a unit) costs is what the dearest dish does. */
const tooDear = (average: Fraction) =>
  average.n * BigInt(THOUSANDTHS) > BigInt(PRICE_LIMIT) * 100n * average.d

function change(before: Stock, quantity: bigint, average: Fraction | null): StockChange {
  if (quantity > BigInt(STOCK_LIMIT) || quantity < -BigInt(STOCK_LIMIT)) throw new StockLimitError()
  if (average && tooDear(average)) throw new StockLimitError()
  const q = Number(quantity)
  const value = worth(q, average)
  if (value > BigInt(STOCK_VALUE_LIMIT) || value < -BigInt(STOCK_VALUE_LIMIT))
    throw new StockLimitError()
  const after = { quantity: q, value: Number(value), average }
  return { after, quantity: q - before.quantity, value: after.value - before.value }
}

/**
 * What someone says there is of an ingredient in a warehouse, and what it costs, for the first
 * time. `before` is what the sales took until then (task 2.3): what is there now is what counts.
 */
export function initialStock(
  quantity: number,
  cost: Fraction | null,
  before: Stock = EMPTY_STOCK,
): StockChange {
  requireQuantity(quantity, 0)
  return change(before, BigInt(quantity), cost)
}

/**
 * What comes in with a known total cost, in hundredths of a peso (a purchase, task 2.4). With
 * stock, the average weighs both; at zero or below it, or without a known cost, it becomes this
 * entry's, and what was missing is revalued.
 */
export function enterStock(before: Stock, quantity: number, cost: number): StockChange {
  requireQuantity(quantity, 1)
  requireQuantity(cost, 0)
  const after = BigInt(before.quantity) + BigInt(quantity)
  const average =
    before.quantity > 0 && before.average
      ? { n: BigInt(before.value) + BigInt(cost), d: after }
      : { n: BigInt(cost), d: BigInt(quantity) }
  return change(before, after, reduceFraction(average))
}

/** An exit or an adjustment, by its difference: at the average of this moment, which stays. */
export function moveStock(before: Stock, difference: number): StockChange {
  requireQuantity(difference, Number.MIN_SAFE_INTEGER)
  return change(before, BigInt(before.quantity) + BigInt(difference), before.average)
}

/** Corrects what it costs; the quantity stays. */
export const correctCost = (before: Stock, cost: Fraction): StockChange =>
  change(before, BigInt(before.quantity), cost)

/** A stock with when its cost was last recorded, to know which one is the latest. */
export interface LocatedStock extends Stock {
  /**
   * The movement that last said what it costs (an initial stock with its cost, a correction, a
   * purchase): it grows along the restaurant. Null while nobody has.
   */
  costSequence: number | null
}

/**
 * What an ingredient costs in a location, over its warehouses: weighted by what each one has; if
 * none has any, the cost recorded last (an exit from another warehouse says nothing of it); null
 * if nobody has said what it costs.
 */
export function costInLocation(stocks: readonly LocatedStock[]): Fraction | null {
  let total: Fraction = { n: 0n, d: 1n }
  let quantity = 0n
  let latest: LocatedStock | null = null
  for (const s of stocks) {
    if (!s.average) continue
    if (!latest || (s.costSequence ?? 0) > (latest.costSequence ?? 0)) latest = s
    if (s.quantity <= 0) continue
    total = addFractions(total, { n: BigInt(s.quantity) * s.average.n, d: s.average.d })
    quantity += BigInt(s.quantity)
  }
  if (quantity > 0n) return reduceFraction({ n: total.n, d: total.d * quantity })
  return latest?.average ?? null
}
