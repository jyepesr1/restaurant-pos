import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { STOCK_LIMIT, STOCK_VALUE_LIMIT } from './quantities'
import {
  correctCost,
  costInLocation,
  EMPTY_STOCK,
  enterStock,
  initialStock,
  type LocatedStock,
  moveStock,
  pesosPerUnit,
  type Stock,
  type StockChange,
  StockLimitError,
  unitCost,
} from './stock'

// The cases of docs/DINERO.md#inventario-existencias-costo-y-margen (E1 to E12) and the
// properties that keep them true for any movement.

const KG = 1_000_000
const perKilo = (pesos: number) => unitCost(pesos, KG)
/** Quantity, value in pesos and average in pesos per kilo, as the table shows them. */
const shown = (s: Stock) => [s.quantity, s.value / 100, s.average && pesosPerUnit(s.average, KG)]

describe('stock, value and weighted average', () => {
  const e1 = initialStock(5 * KG, perKilo(4000)).after
  const e2 = enterStock(e1, 10 * KG, 4_600_000).after
  const e4 = moveStock(initialStock(300_000, perKilo(4400)).after, -500_000).after

  it('E1: an initial stock is worth its quantity at its cost', () => {
    expect(shown(e1)).toEqual([5 * KG, 20_000, 4000])
    expect(e1.average).toEqual({ n: 2n, d: 5n })
  })

  it('E2: an entry weighs what there was and what comes in', () => {
    expect(shown(e2)).toEqual([15 * KG, 66_000, 4400])
  })

  it('E3: an exit leaves the average and takes its value', () => {
    const e3 = moveStock(e2, -250_000)
    expect(shown(e3.after)).toEqual([14_750_000, 64_900, 4400])
    expect(e3.value).toBe(-110_000)
  })

  it('E4: the stock goes below zero at the same average', () => {
    expect(shown(e4)).toEqual([-200_000, -880, 4400])
  })

  it('E5: with a negative stock the average becomes the cost of the entry', () => {
    const e5 = enterStock(e4, KG, 480_000)
    expect(shown(e5.after)).toEqual([800_000, 3840, 4800])
    expect(e5.value).toBe(472_000)
  })

  it('an entry that does not cover what was missing leaves the rest at the new cost', () => {
    const after = enterStock(e4, 50_000, 24_000).after
    expect(shown(after)).toEqual([-150_000, -720, 4800])
  })

  it('E6: at zero, too', () => {
    const empty = moveStock(e1, -5 * KG).after
    expect(shown(empty)).toEqual([0, 0, 4000])
    expect(shown(enterStock(empty, KG, 500_000).after)).toEqual([KG, 5000, 5000])
  })

  it('E7: a purchase unit that is not round keeps its exact value', () => {
    const e7 = initialStock(3 * 453_592, unitCost(5000, 453_592)).after
    expect(e7.value).toBe(1_500_000)
  })

  it('a half goes away from zero, the same above and below it', () => {
    // 0,5 hundredths a thousandth: three thousandths are worth 1,5.
    const half = unitCost(5000, KG)
    expect(initialStock(3, half).after.value).toBe(2)
    expect(moveStock(initialStock(0, half).after, -3).after.value).toBe(-2)
    expect(moveStock(initialStock(0, half).after, -1).after.value).toBe(-1)
  })

  it('E8: a thousand tiny exits add up exactly to what there was', () => {
    let stock = initialStock(1000, perKilo(2000)).after
    expect(stock.value).toBe(200)
    let sum = 0
    for (let i = 0; i < 1000; i++) {
      const c = moveStock(stock, -1)
      sum += c.value
      stock = c.after
    }
    expect([stock.quantity, stock.value, sum]).toEqual([0, 0, -200])
  })

  it('E9: without a known cost it is worth nothing until someone says it', () => {
    const unknown = initialStock(2 * KG, null).after
    expect(shown(unknown)).toEqual([2 * KG, 0, null])
    expect(moveStock(unknown, -KG).after.value).toBe(0)
    const fixed = correctCost(unknown, perKilo(3000))
    expect(shown(fixed.after)).toEqual([2 * KG, 6000, 3000])
    expect([fixed.quantity, fixed.value]).toEqual([0, 600_000])
  })

  it('an entry over a stock of unknown cost gives it its own', () => {
    const unknown = initialStock(KG, null).after
    expect(shown(enterStock(unknown, KG, 300_000).after)).toEqual([2 * KG, 6000, 3000])
  })

  it('an initial stock of zero leaves only the cost; a free entry costs zero', () => {
    expect(shown(initialStock(0, perKilo(4000)).after)).toEqual([0, 0, 4000])
    expect(enterStock(EMPTY_STOCK, KG, 0).after.average).toEqual({ n: 0n, d: 1n })
  })

  it('E12: what was sold before anyone said how much there was is not taken twice', () => {
    const sold = moveStock(EMPTY_STOCK, -250_000).after
    const e12 = initialStock(5 * KG, perKilo(4000), sold)
    expect(shown(e12.after)).toEqual([5 * KG, 20_000, 4000])
    expect([e12.quantity, e12.value]).toEqual([5_250_000, 2_000_000])
  })

  it('E10: the location weighs its warehouses', () => {
    const at = (s: Stock, costSequence: number | null): LocatedStock => ({ ...s, costSequence })
    const a = initialStock(KG, perKilo(4000)).after
    const b = initialStock(3 * KG, perKilo(5000)).after
    const cost = (stocks: LocatedStock[]) => {
      const c = costInLocation(stocks)
      return c && pesosPerUnit(c, KG)
    }
    expect(cost([at(a, 1), at(b, 2)])).toBe(4750)
    // A warehouse at zero or below, or without a cost, does not weigh.
    const spent = moveStock(b, -4 * KG).after
    expect(cost([at(a, 1), at(spent, 2), at(initialStock(KG, null).after, null)])).toBe(4000)
    // With nothing anywhere, the cost recorded last, in whichever order they come.
    const none = moveStock(a, -KG).after
    expect(cost([at(spent, 7), at(none, 5)])).toBe(5000)
    expect(cost([at(none, 5), at(spent, 7)])).toBe(5000)
    expect(cost([at(spent, 2), at(none, 5)])).toBe(4000)
    expect(cost([])).toBeNull()
    expect(cost([at(initialStock(KG, null).after, null)])).toBeNull()
    // A stock too small to be worth a hundredth of a peso still says its cost.
    expect(cost([at(initialStock(1, perKilo(2000)).after, 1)])).toBe(2000)
  })

  it('refuses a cost beyond the dearest price per gram: it would not fit where it is shown', () => {
    const most = unitCost(100_000_000, 1000)
    expect(pesosPerUnit(initialStock(1, most).after.average as never, 10_000_000_000)).toBe(
      10 ** 15,
    )
    expect(() => initialStock(0, unitCost(100_000_000, 999))).toThrow(StockLimitError)
    expect(() => correctCost(e1, unitCost(100_000_000, 1))).toThrow(StockLimitError)
    expect(() => enterStock(EMPTY_STOCK, 1, 10_000_001)).toThrow(StockLimitError)
  })

  it('refuses what does not fit, and quantities that are not integers', () => {
    expect(() => moveStock(e1, STOCK_LIMIT)).toThrow(StockLimitError)
    expect(() => moveStock(e1, -2 * STOCK_LIMIT)).toThrow(StockLimitError)
    expect(() => initialStock(STOCK_LIMIT, unitCost(100_000_000, 1))).toThrow(StockLimitError)
    expect(() => initialStock(-1, null)).toThrow(RangeError)
    expect(() => enterStock(e1, 0, 100)).toThrow(RangeError)
    expect(() => enterStock(e1, 1, 1.5)).toThrow(RangeError)
    expect(() => moveStock(e1, 0.5)).toThrow(RangeError)
    expect(() => unitCost(-1, KG)).toThrow(RangeError)
    expect(() => unitCost(1, 0)).toThrow(RangeError)
  })

  it('for any movements: the value is the quantity at the average and the movements add up', () => {
    const step = fc.oneof(
      fc.record({
        t: fc.constant('in' as const),
        q: fc.integer({ min: 1, max: 10 ** 8 }),
        c: fc.integer({ min: 0, max: 10 ** 9 }),
      }),
      fc.record({
        t: fc.constant('move' as const),
        q: fc.integer({ min: -(10 ** 8), max: 10 ** 8 }),
        c: fc.constant(0),
      }),
      fc.record({
        t: fc.constant('cost' as const),
        q: fc.integer({ min: 1, max: 10 ** 7 }),
        c: fc.integer({ min: 0, max: 10 ** 6 }),
      }),
    )
    fc.assert(
      fc.property(fc.array(step, { maxLength: 40 }), (steps) => {
        let stock = EMPTY_STOCK
        let quantity = 0
        let value = 0
        for (const s of steps) {
          let change: StockChange
          try {
            change =
              s.t === 'in'
                ? enterStock(stock, s.q, s.c)
                : s.t === 'move'
                  ? moveStock(stock, s.q)
                  : correctCost(stock, unitCost(s.c, s.q))
          } catch (e) {
            // Beyond the limit nothing changes.
            expect(e).toBeInstanceOf(StockLimitError)
            continue
          }
          // An entry over a stock keeps every hundredth it cost.
          if (s.t === 'in' && stock.quantity > 0 && stock.average) expect(change.value).toBe(s.c)
          stock = change.after
          quantity += change.quantity
          value += change.value
          expect(Math.abs(stock.value)).toBeLessThanOrEqual(STOCK_VALUE_LIMIT)
          if (stock.average) {
            const { n, d } = stock.average
            const twice = 2n * (BigInt(stock.value) * d - BigInt(stock.quantity) * n)
            expect(twice <= d && twice >= -d).toBe(true)
          } else expect(stock.value).toBe(0)
          if (stock.quantity === 0) expect(stock.value).toBe(0)
        }
        expect([stock.quantity, stock.value]).toEqual([quantity, value])
      }),
      { seed: 20261222, numRuns: 500 },
    )
  })
})
