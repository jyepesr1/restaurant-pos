import { newId, type OrderState } from '@pos/core'
import type { LocalEvent } from '@pos/sync'
import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import {
  byAmounts,
  byGuests,
  byProducts,
  type CheckoutRules,
  checkoutOptions,
  orderKeyOf,
  suggestedTipOf,
} from './checks'
import { openOrders } from './projection'
import { inOrder, itemData, local, opening } from './testing'

// Splitting by free amounts, by parts of a shared product and by the order's people, and the order
// of the payment methods at checkout (task «Caja y dinero», DINERO.md#división-de-la-cuenta).

const RULES: CheckoutRules = {
  paymentMethods: ['cash', 'card', 'nequi'],
  customMethods: [{ id: 'SODEXO', name: 'Sodexo' }],
  suggestedTip: 1000,
  roundingMode: 'half_up',
  cashRounding: 100,
  cashRoundingMode: 'nearest_half_down',
  printsPreBill: false,
}

const ids = () => {
  let n = 0
  return () => `check-${++n}`
}

function orderWith(products: { price: number; guest?: number | null }[]): {
  status: OrderState
  items: string[]
} {
  const id = newId()
  const items = products.map((p) => itemData({ unit_price: p.price, guest: p.guest ?? null }))
  const events = [
    local('OrderOpened', id, opening),
    ...items.map((i) => local('ItemAdded', id, i)),
  ] as LocalEvent[]
  const visible = openOrders(inOrder(events)).find((p) => p.status.id === id)
  if (!visible) throw new Error('no order')
  return { status: visible.status, items: items.map((i) => i.item_id) }
}

describe('byAmounts', () => {
  it('each check pays what was typed; the rest stays unassigned, the tips add up', () => {
    const { status } = orderWith([{ price: 100_000 }])
    const r = byAmounts(status, [30_000, 50_000], RULES, ids())
    expect(r?.checks.map((c) => c.amount)).toEqual([30_000, 50_000])
    expect(r?.unassigned).toBe(20_000)
    // The order's tip on 80.000 (before INC), allocated 3:5 by largest remainder.
    const tips = r?.checks.map((c) => c.suggested_tip) ?? []
    expect(tips.reduce((a, b) => a + b, 0)).toBe(suggestedTipOf(status, 80_000, RULES))
    expect(tips).toEqual([2_778, 4_629])
  })

  it('more than the balance, negative or with decimals: null', () => {
    const { status } = orderWith([{ price: 10_000 }])
    expect(byAmounts(status, [6_000, 5_000], RULES, ids())).toBeNull()
    expect(byAmounts(status, [-1, 5_000], RULES, ids())).toBeNull()
    expect(byAmounts(status, [1.5, 5_000], RULES, ids())).toBeNull()
  })

  it('property: the checks plus what is unassigned are the balance', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 500_000 }),
        fc.array(fc.nat({ max: 200_000 }), { minLength: 2, maxLength: 10 }),
        (price, amounts) => {
          const { status } = orderWith([{ price }])
          const r = byAmounts(status, amounts, RULES, ids())
          const total = amounts.reduce((a, b) => a + b, 0)
          if (total > price) expect(r).toBeNull()
          else
            expect((r?.checks ?? []).reduce((a, c) => a + c.amount, 0) + (r?.unassigned ?? 0)).toBe(
              price,
            )
        },
      ),
      { numRuns: 100 },
    )
  })
})

describe('byProducts with parts', () => {
  it('a bottle of $90.000 shared 2 to 1 is 60.000 + 30.000, with its fraction', () => {
    const { status, items } = orderWith([{ price: 90_000 }])
    const bottle = items[0] as string
    const r = byProducts(status, new Map([[bottle, [0, 0, 1]]]), 2, RULES, ids())
    expect(r.checks.map((c) => c.amount)).toEqual([60_000, 30_000])
    expect(r.checks[0]?.items).toEqual([{ item_id: bottle, fraction: { n: 2, d: 3 } }])
    expect(r.checks[1]?.items).toEqual([{ item_id: bottle, fraction: { n: 1, d: 3 } }])
    expect(r.unassigned).toBe(0)
  })

  it('a third each of $100.000 is 33.334 + 33.333 + 33.333 (largest remainder)', () => {
    const { status, items } = orderWith([{ price: 100_000 }])
    const r = byProducts(status, new Map([[items[0] as string, [0, 1, 2]]]), 3, RULES, ids())
    expect(r.checks.map((c) => c.amount)).toEqual([33_334, 33_333, 33_333])
  })
})

describe('byGuests: «Usar las personas del pedido»', () => {
  it('each product to the check of its person; without a person, unassigned', () => {
    const { status, items } = orderWith([
      { price: 10_000, guest: 2 },
      { price: 20_000, guest: 1 },
      { price: 5_000, guest: null },
      { price: 7_000, guest: 2 },
    ])
    const g = byGuests(status)
    expect(g?.checks).toBe(2)
    expect(g?.guests).toEqual([1, 2])
    expect(g && [...g.assigned]).toEqual([
      [items[0], [1]],
      [items[1], [0]],
      [items[3], [1]],
    ])
    if (!g) return
    const r = byProducts(status, g.assigned, g.checks, RULES, ids())
    expect(r.checks.map((c) => c.amount)).toEqual([20_000, 17_000])
    expect(r.unassigned).toBe(5_000)
  })

  it('more than 10 people: not offered (a fraction would go past 100 parts)', () => {
    const many = Array.from({ length: 11 }, (_, k) => ({ price: 1_000, guest: k + 1 }))
    expect(byGuests(orderWith(many).status)).toBeNull()
    expect(byGuests(orderWith(many.slice(0, 10)).status)?.checks).toBe(10)
  })

  it('with fewer than two people there is nothing to split by them', () => {
    expect(
      byGuests(
        orderWith([
          { price: 1, guest: 1 },
          { price: 1, guest: 1 },
        ]).status,
      ),
    ).toBeNull()
    expect(byGuests(orderWith([{ price: 1 }]).status)).toBeNull()
  })
})

describe('checkoutOptions in the restaurant order', () => {
  it('without an order: methods as configured, then the custom ones', () => {
    expect(checkoutOptions(RULES).map((o) => o.key)).toEqual([
      'cash',
      'credit',
      'debit',
      'nequi',
      'SODEXO',
    ])
  })

  it('with an order: the listed ones first (card credit and debit together), the rest after', () => {
    const o = checkoutOptions({ ...RULES, order: ['nequi', 'SODEXO', 'card'] })
    expect(o.map((x) => x.key)).toEqual(['nequi', 'SODEXO', 'credit', 'debit', 'cash'])
    expect(o.map(orderKeyOf)).toEqual(['nequi', 'SODEXO', 'card', 'card', 'cash'])
  })

  it('unknown keys in the order are ignored', () => {
    expect(checkoutOptions({ ...RULES, order: ['ghost', 'cash'] }).map((x) => x.key)[0]).toBe(
      'cash',
    )
  })
})
