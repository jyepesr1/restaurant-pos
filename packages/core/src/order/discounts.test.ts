import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { newId } from '../id'
import { cashPaymentData, event, itemCopy } from '../testing/factory'
import { applyAll, orderOpened } from '../testing/helpers'
import { applyEvent } from './apply'
import {
  type DiscountSpec,
  discountAmount,
  discountData,
  linesOutsideDiscount,
  percentMatches,
  reapplyDiscount,
} from './discounts'
import type { OrderState } from './state'
import { itemTotals, orderTotals } from './totals'

// Discounts and comps from the app (docs/DINERO.md#descuentos): the examples of the document and
// that the reducer always accepts what `discountData` gives.

function withLines(prices: number[], quantities: number[] = []) {
  const { order, status } = orderOpened()
  const ids = prices.map(() => newId())
  const state = applyAll(
    prices.map((p, i) =>
      event(
        order,
        'ItemAdded',
        itemCopy({ item_id: ids[i] as string, unit_price: p, quantity: quantities[i] ?? 1 }),
      ),
    ),
    status,
  )
  return { order, ids, state }
}

/** Applies the discount data to the order (with its reason) and fails if it does not apply. */
function give(order: string, state: OrderState, spec: DiscountSpec) {
  const r = discountData(state, spec, newId())
  if (!r.ok) throw new Error(r.reason)
  return applyAll([event(order, 'DiscountApplied', r.data, { reason: 'Cliente frecuente' })], state)
}

describe('discountData', () => {
  it('15 % of a line of $12.950 is $1.943 (rounded once)', () => {
    const { order, ids, state } = withLines([12_950])
    const r = discountData(
      state,
      { scope: 'item', itemId: ids[0] as string, rule: 'percent', points: 1500 },
      newId(),
    )
    expect(r.ok && r.data.amounts).toEqual([{ item_id: ids[0], amount: 1_943 }])
    expect(r.ok && r.data.value).toBe(1500)
    const after = give(order, state, {
      scope: 'item',
      itemId: ids[0] as string,
      rule: 'percent',
      points: 1500,
    })
    expect(orderTotals(after).net).toBe(11_007)
  })

  it('$5.000 to a pizza of $40.900 leaves it at $35.900', () => {
    const { order, ids, state } = withLines([40_900])
    const after = give(order, state, {
      scope: 'item',
      itemId: ids[0] as string,
      rule: 'value',
      pesos: 5_000,
    })
    expect(itemTotals(after, after.items[ids[0] as string] as never).net).toBe(35_900)
  })

  it('a comp of 1 of 3 beers of $14.900 is $14.900, with its units', () => {
    const { ids, state } = withLines([14_900], [3])
    const r = discountData(
      state,
      { scope: 'item', itemId: ids[0] as string, rule: 'comp', units: 1 },
      newId(),
    )
    expect(r.ok && r.data).toMatchObject({
      scope: 'item',
      rule: 'comp',
      unit_count: 1,
      value: 14_900,
      amounts: [{ item_id: ids[0], amount: 14_900 }],
    })
  })

  it('$5.000 to the order over 40.900 + 12.900 is allocated 3.801 + 1.199', () => {
    const { ids, state } = withLines([40_900, 12_900])
    const r = discountData(state, { scope: 'order', rule: 'value', pesos: 5_000 }, newId())
    expect(r.ok && r.data.amounts).toEqual([
      { item_id: ids[0], amount: 3_801 },
      { item_id: ids[1], amount: 1_199 },
    ])
  })

  it('3 beers comped + pizza, then 10 % to the order: 4.090 all to the pizza, never negative', () => {
    const { order, ids, state } = withLines([14_900, 40_900], [3, 1])
    const comped = give(order, state, {
      scope: 'item',
      itemId: ids[0] as string,
      rule: 'comp',
      units: 3,
    })
    const r = discountData(comped, { scope: 'order', rule: 'percent', points: 1000 }, newId())
    expect(r.ok && r.data.amounts).toEqual([{ item_id: ids[1], amount: 4_090 }])
    const after = give(order, comped, { scope: 'order', rule: 'percent', points: 1000 })
    expect(orderTotals(after).net).toBe(36_810)
  })

  it('an order percent is on Σ neto_tras_linea, without cascading on another order discount', () => {
    const { order, state } = withLines([50_000, 50_000])
    const first = give(order, state, { scope: 'order', rule: 'percent', points: 1000 })
    const r = discountData(first, { scope: 'order', rule: 'percent', points: 1000 }, newId())
    // 10 % of 100.000 both times: the second does not see the first.
    expect(r.ok && r.data.amounts.reduce((a, m) => a + m.amount, 0)).toBe(10_000)
  })

  it('a line percent ignores the voided units', () => {
    const { order, ids, state } = withLines([10_000], [3])
    const sent = applyAll(
      [
        event(order, 'ItemsSent', {
          tickets: [{ ticket_id: newId(), station_id: newId(), item_ids: [ids[0] as string] }],
        }),
        event(
          order,
          'ItemVoided',
          { item_id: ids[0] as string, quantity: 1, already_prepared: false, ticket_id: newId() },
          { reason: 'Error' },
        ),
      ],
      state,
    )
    const r = discountData(
      sent,
      { scope: 'item', itemId: ids[0] as string, rule: 'percent', points: 5000 },
      newId(),
    )
    expect(r.ok && r.data.amounts[0]?.amount).toBe(10_000)
  })

  it.each<[string, DiscountSpec]>([
    ['a value larger than the line', { scope: 'item', itemId: 'X', rule: 'value', pesos: 50_000 }],
    ['a value larger than the order', { scope: 'order', rule: 'value', pesos: 50_000 }],
    ['0 %', { scope: 'order', rule: 'percent', points: 0 }],
    ['more than 100 %', { scope: 'order', rule: 'percent', points: 10_001 }],
    ['$0', { scope: 'order', rule: 'value', pesos: 0 }],
    ['a comp of more units than there are', { scope: 'item', itemId: 'X', rule: 'comp', units: 2 }],
  ])('rejects %s, with the reason in words', (_name, spec) => {
    const { ids, state } = withLines([40_900])
    const real = 'itemId' in spec ? { ...spec, itemId: ids[0] as string } : spec
    const r = discountData(state, real as DiscountSpec, newId())
    expect(r.ok).toBe(false)
    expect(!r.ok && r.reason.length).toBeGreaterThan(5)
  })

  it('rejects a split or closed order and a product that is not there', () => {
    const { order, ids, state } = withLines([40_900])
    expect(
      discountData({ ...state, checks: [] }, { scope: 'order', rule: 'value', pesos: 1 }, newId())
        .ok,
    ).toBe(false)
    expect(
      discountData(
        { ...state, status: 'closed' },
        { scope: 'order', rule: 'value', pesos: 1 },
        newId(),
      ).ok,
    ).toBe(false)
    expect(
      discountData(state, { scope: 'item', itemId: newId(), rule: 'value', pesos: 1 }, newId()).ok,
    ).toBe(false)
    expect(order && ids.length).toBe(1)
  })

  it('a 100 % to the order leaves it at $0 and the reducer accepts it', () => {
    const { order, state } = withLines([12_900, 12_950, 12_950])
    const after = give(order, state, { scope: 'order', rule: 'percent', points: 10_000 })
    expect(orderTotals(after).net).toBe(0)
  })

  it('property: what discountData gives always applies, adds up and leaves no line below 0', () => {
    fc.assert(
      fc.property(
        fc.array(fc.integer({ min: 1, max: 200_000 }), { minLength: 1, maxLength: 6 }),
        fc.array(
          fc.oneof(
            fc.record({
              kind: fc.constant('percent' as const),
              v: fc.integer({ min: 1, max: 10_000 }),
            }),
            fc.record({
              kind: fc.constant('value' as const),
              v: fc.integer({ min: 1, max: 300_000 }),
            }),
            fc.record({
              kind: fc.constant('line' as const),
              v: fc.integer({ min: 1, max: 10_000 }),
              i: fc.nat(),
            }),
          ),
          { maxLength: 4 },
        ),
        (prices, specs) => {
          const { order, ids, state } = withLines(prices)
          let s = state
          for (const spec of specs) {
            const choice: DiscountSpec =
              spec.kind === 'line'
                ? {
                    scope: 'item',
                    itemId: ids[(spec as { i: number }).i % ids.length] as string,
                    rule: 'percent',
                    points: spec.v,
                  }
                : spec.kind === 'percent'
                  ? { scope: 'order', rule: 'percent', points: spec.v }
                  : { scope: 'order', rule: 'value', pesos: spec.v }
            const r = discountData(s, choice, newId())
            if (!r.ok) continue
            const total = r.data.amounts.reduce((a, m) => a + m.amount, 0)
            if (r.data.rule === 'value') expect(total).toBe(r.data.value)
            const applied = applyEvent(
              s,
              event(order, 'DiscountApplied', r.data, {
                reason: 'Prueba',
                sequence: s.lastSequence + 1,
              } as never),
            )
            expect(applied.issue).toBeNull()
            s = applied.status as OrderState
            for (const item of Object.values(s.items))
              expect(itemTotals(s, item).net).toBeGreaterThanOrEqual(0)
          }
        },
      ),
      { numRuns: 150 },
    )
  })
})

describe('an order discount and what arrives later', () => {
  it('what is added after a 10 % is outside it; giving it again covers everything', () => {
    const { order, state } = withLines([100_000])
    const discounted = give(order, state, { scope: 'order', rule: 'percent', points: 1000 })
    const later = applyAll(
      [event(order, 'ItemAdded', itemCopy({ unit_price: 50_000 }))],
      discounted,
    )
    const d = Object.values(later.discounts)[0]
    if (!d) throw new Error('missing discount')
    expect(orderTotals(later).net).toBe(140_000)
    expect(linesOutsideDiscount(later, d)).toHaveLength(1)
    const again = reapplyDiscount(later, d.id, newId())
    expect(again.ok && again.data.amounts.reduce((a, m) => a + m.amount, 0)).toBe(15_000)
    if (!again.ok) return
    const reapplied = applyAll(
      [
        event(order, 'DiscountRemoved', { discount_id: d.id }, { reason: 'Reaplicar' }),
        event(order, 'DiscountApplied', again.data, { reason: 'Reaplicar' }),
      ],
      later,
    )
    expect(orderTotals(reapplied).net).toBe(135_000)
    const now = Object.values(reapplied.discounts)[0]
    expect(now && linesOutsideDiscount(reapplied, now)).toEqual([])
    expect(now && discountAmount(now)).toBe(15_000)
  })

  it('a paid order cannot get a discount that leaves the balance negative', () => {
    const { order, ids, state } = withLines([40_000])
    const paid = applyAll([event(order, 'PaymentRecorded', cashPaymentData(40_000))], state)
    const r = discountData(paid, { scope: 'order', rule: 'value', pesos: 1_000 }, newId())
    expect(r).toEqual({ ok: false, reason: expect.stringContaining('ya se pagó') })
    const line = discountData(
      paid,
      { scope: 'item', itemId: ids[0] as string, rule: 'value', pesos: 1_000 },
      newId(),
    )
    expect(line.ok).toBe(false)
    // The reducer refuses it too, if a device sent it anyway.
    const applied = applyEvent(
      paid,
      event(
        order,
        'DiscountApplied',
        {
          discount_id: newId(),
          scope: 'order',
          rule: 'value',
          value: 1_000,
          unit_count: null,
          amounts: [{ item_id: ids[0] as string, amount: 1_000 }],
        },
        { reason: 'X' },
      ),
    )
    expect(applied.issue?.type).toBe('negative_balance')
  })

  it('reapplying when part was paid: refused before removing anything', () => {
    // 10 % on 100.000; a table of 50.000 joins (net 140.000); 137.000 are paid. Giving the 10 %
    // again would be 15.000 (net 135.000 < paid): refused, the original discount stays.
    const { order, state } = withLines([100_000])
    const discounted = give(order, state, { scope: 'order', rule: 'percent', points: 1000 })
    const later = applyAll(
      [
        event(order, 'ItemAdded', itemCopy({ unit_price: 50_000 })),
        event(order, 'PaymentRecorded', cashPaymentData(137_000)),
      ],
      discounted,
    )
    const d = Object.values(later.discounts)[0]
    if (!d) throw new Error('missing discount')
    expect(reapplyDiscount(later, d.id, newId())).toEqual({
      ok: false,
      reason: expect.stringContaining('ya se pagó'),
    })
  })

  it('a line the largest remainder gives $0 is still covered, not «arrived later»', () => {
    const { order, state } = withLines([10_000, 10_000])
    const one = give(order, state, { scope: 'order', rule: 'value', pesos: 1 })
    const d = Object.values(one.discounts)[0]
    if (!d) throw new Error('missing discount')
    expect(Object.values(d.amounts).sort()).toEqual([0, 1])
    expect(linesOutsideDiscount(one, d)).toEqual([])
  })
})

describe('percentMatches: the hub checks the amounts of a percentage', () => {
  it('the amounts discountData gives match (half_up or half_even); others do not', () => {
    const { ids, state } = withLines([12_950, 40_900])
    const item = ids[0] as string
    for (const mode of ['half_up', 'half_even'] as const) {
      const r = discountData(
        state,
        { scope: 'item', itemId: item, rule: 'percent', points: 1500 },
        newId(),
        mode,
      )
      if (!r.ok) throw new Error(r.reason)
      expect(percentMatches(state, 'item', 1500, r.data.amounts)).toBe(true)
      const o = discountData(
        state,
        { scope: 'order', rule: 'percent', points: 1000 },
        newId(),
        mode,
      )
      if (!o.ok) throw new Error(o.reason)
      expect(percentMatches(state, 'order', 1000, o.data.amounts)).toBe(true)
    }
    expect(percentMatches(state, 'item', 1500, [{ item_id: item, amount: 1_000 }])).toBe(false)
    expect(percentMatches(state, 'order', 1000, [{ item_id: item, amount: 26_925 }])).toBe(false)
    expect(percentMatches(state, 'item', 1500, [{ item_id: newId(), amount: 1 }])).toBe(false)
  })
})
