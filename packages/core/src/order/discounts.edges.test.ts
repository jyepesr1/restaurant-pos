import { describe, expect, it } from 'vitest'
import { newId } from '../id'
import { event, itemCopy } from '../testing/factory'
import { applyAll, orderOpened } from '../testing/helpers'
import { type DiscountSpec, discountData, reapplyDiscount } from './discounts'
import type { OrderState } from './state'
import { orderTotals } from './totals'

// Edge cases of giving a discount again and of the amounts around voided lines.

function lines(prices: number[]) {
  const { order, status } = orderOpened()
  const ids = prices.map(() => newId())
  const state = applyAll(
    prices.map((p, i) =>
      event(order, 'ItemAdded', itemCopy({ item_id: ids[i] as string, unit_price: p })),
    ),
    status,
  )
  return { order, ids, state }
}

function give(order: string, state: OrderState, spec: DiscountSpec) {
  const r = discountData(state, spec, newId())
  if (!r.ok) throw new Error(r.reason)
  return {
    id: r.data.discount_id,
    state: applyAll([event(order, 'DiscountApplied', r.data, { reason: 'x' })], state),
  }
}

describe('reapplyDiscount: what it refuses', () => {
  it('a discount that does not exist or one of a single line is not reapplied', () => {
    const { order, ids, state } = lines([40_000, 20_000])
    expect(reapplyDiscount(state, newId(), newId())).toEqual({
      ok: false,
      reason: 'Ese descuento no es de toda la cuenta',
    })
    const item = give(order, state, {
      scope: 'item',
      itemId: ids[0] as string,
      rule: 'percent',
      points: 1_000,
    })
    expect(reapplyDiscount(item.state, item.id, newId()).ok).toBe(false)
    const comp = give(order, state, {
      scope: 'item',
      itemId: ids[1] as string,
      rule: 'comp',
      units: 1,
    })
    expect(reapplyDiscount(comp.state, comp.id, newId()).ok).toBe(false)
  })

  it('reapplying leaves the original untouched (the order given is not mutated)', () => {
    const { order, state } = lines([40_000, 20_000])
    const d = give(order, state, { scope: 'order', rule: 'percent', points: 1_000 })
    const before = JSON.stringify(d.state)
    const r = reapplyDiscount(d.state, d.id, newId())
    expect(r.ok).toBe(true)
    expect(JSON.stringify(d.state)).toBe(before)
  })
})

describe('amounts around other discounts', () => {
  it('a 100 % on a line leaves it at 0 and a later order percent skips that line', () => {
    const { order, ids, state } = lines([40_000, 20_000])
    const free = give(order, state, {
      scope: 'item',
      itemId: ids[0] as string,
      rule: 'percent',
      points: 10_000,
    })
    const r = discountData(free.state, { scope: 'order', rule: 'percent', points: 1_000 }, newId())
    expect(r.ok && r.data.amounts).toEqual([{ item_id: ids[1], amount: 2_000 }])
  })

  it('a comp of more units than there are is refused, and none of an already comped line', () => {
    const { order, ids, state } = lines([40_000])
    expect(
      discountData(
        state,
        { scope: 'item', itemId: ids[0] as string, rule: 'comp', units: 2 },
        newId(),
      ).ok,
    ).toBe(false)
    const c = give(order, state, {
      scope: 'item',
      itemId: ids[0] as string,
      rule: 'comp',
      units: 1,
    })
    expect(orderTotals(c.state).net).toBe(0)
    expect(
      discountData(
        c.state,
        { scope: 'item', itemId: ids[0] as string, rule: 'comp', units: 1 },
        newId(),
      ).ok,
    ).toBe(false)
  })

  it('invalid values: 0 pesos, a fractional peso and a percent over 100 are refused', () => {
    const { ids, state } = lines([40_000])
    const item = ids[0] as string
    for (const spec of [
      { scope: 'item', itemId: item, rule: 'value', pesos: 0 },
      { scope: 'item', itemId: item, rule: 'value', pesos: 10.5 },
      { scope: 'item', itemId: item, rule: 'percent', points: 10_001 },
      { scope: 'order', rule: 'percent', points: 0 },
      { scope: 'order', rule: 'value', pesos: -1 },
    ] satisfies DiscountSpec[])
      expect(discountData(state, spec, newId()).ok).toBe(false)
  })
})
