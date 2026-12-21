import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import type { ApplicableEvent } from '../events/order'
import { tipPoolBalance } from './report'
import { pendingTipDays, tipDays } from './tip-days'

// Odd histories the register should not produce but a sync can: voids repeated, voids before what
// they reverse, events out of order. The days must still add up to the pool.

const ev = (type: string, day: string, sequence: number, data: unknown) =>
  ({
    id: `e${sequence}`,
    type,
    business_day: day,
    sequence,
    data,
    aggregate_id: 'a',
  }) as ApplicableEvent

const sum = (days: Map<string, number>) => [...days.values()].reduce((a, b) => a + b, 0)
const day = (i: number) => `2026-12-${String(1 + (i % 9)).padStart(2, '0')}`

type Raw =
  | { k: 'pay'; p: number; tip: number; d: number }
  | { k: 'void'; p: number; d: number }
  | { k: 'refund'; p: number; tip: number; d: number }
  | { k: 'payout'; m: number; amount: number; d: number; named: number[] }
  | { k: 'unvoid'; m: number; d: number }

const raw: fc.Arbitrary<Raw> = fc.oneof(
  fc.record({ k: fc.constant('pay' as const), p: fc.nat(4), tip: fc.nat(9000), d: fc.nat(8) }),
  fc.record({ k: fc.constant('void' as const), p: fc.nat(4), d: fc.nat(8) }),
  fc.record({
    k: fc.constant('refund' as const),
    p: fc.nat(4),
    tip: fc.integer({ min: 1, max: 3000 }),
    d: fc.nat(8),
  }),
  fc.record({
    k: fc.constant('payout' as const),
    m: fc.nat(3),
    amount: fc.integer({ min: 1, max: 20000 }),
    d: fc.nat(8),
    named: fc.array(fc.nat(8), { maxLength: 3 }),
  }),
  fc.record({ k: fc.constant('unvoid' as const), m: fc.nat(3), d: fc.nat(8) }),
)

function build(ops: Raw[]): ApplicableEvent[] {
  const seenPay = new Set<number>()
  const seenPayout = new Set<number>()
  const out: ApplicableEvent[] = []
  ops.forEach((o, i) => {
    const s = i + 1
    if (o.k === 'pay') {
      if (seenPay.has(o.p)) return
      seenPay.add(o.p)
      out.push(ev('PaymentRecorded', day(o.d), s, { payment_id: `p${o.p}`, tip: o.tip }))
    } else if (o.k === 'void') out.push(ev('PaymentVoided', day(o.d), s, { payment_id: `p${o.p}` }))
    else if (o.k === 'refund')
      out.push(
        ev('RefundRecorded', day(o.d), s, {
          payment_id: `p${o.p}`,
          tip_amount: o.tip,
          sale_amount: 0,
        }),
      )
    else if (o.k === 'payout') {
      if (seenPayout.has(o.m)) return
      seenPayout.add(o.m)
      out.push(
        ev('CashMovementRecorded', day(o.d), s, {
          movement_id: `m${o.m}`,
          type: 'tip_payout',
          amount: o.amount,
          days: o.named.map(day),
        }),
      )
    } else out.push(ev('CashMovementVoided', day(o.d), s, { movement_id: `m${o.m}` }))
  })
  return out
}

describe('tipDays on odd histories', () => {
  it('adds up to the pool even with repeated or early voids (property)', () => {
    fc.assert(
      fc.property(fc.array(raw, { maxLength: 40 }), (ops) => {
        const events = build(ops)
        expect(sum(tipDays(events))).toBe(tipPoolBalance(events))
      }),
      { numRuns: 500 },
    )
  })

  it('does not depend on the order the events are given in (property)', () => {
    fc.assert(
      fc.property(fc.array(raw, { maxLength: 40 }), fc.integer(), (ops, seed) => {
        const events = build(ops)
        const shuffled = [...events].sort(
          (a, b) => (((a.sequence ?? 0) * seed) % 7) - (((b.sequence ?? 0) * seed) % 7),
        )
        const a = [...tipDays(events)].sort()
        const b = [...tipDays(shuffled)].sort()
        // Equal only if the sort is by sequence alone: compare against the sorted copy.
        expect([...tipDays([...shuffled].reverse())].sort()).toEqual(b)
        expect(a).toEqual(b)
      }),
      { numRuns: 200 },
    )
  })

  it('never lists a day with nothing pending', () => {
    fc.assert(
      fc.property(fc.array(raw, { maxLength: 40 }), (ops) => {
        for (const d of pendingTipDays(tipDays(build(ops)))) expect(d.pending).toBeGreaterThan(0)
      }),
      { numRuns: 200 },
    )
  })

  it('a payout voided twice gives back only once', () => {
    const events = [
      ev('PaymentRecorded', '2026-12-01', 1, { payment_id: 'p', tip: 5000 }),
      ev('CashMovementRecorded', '2026-12-02', 2, {
        movement_id: 'm',
        type: 'tip_payout',
        amount: 3000,
        days: ['2026-12-01'],
      }),
      ev('CashMovementVoided', '2026-12-02', 3, { movement_id: 'm' }),
      ev('CashMovementVoided', '2026-12-02', 4, { movement_id: 'm' }),
    ]
    expect(tipDays(events).get('2026-12-01')).toBe(5000)
    expect(tipPoolBalance(events)).toBe(5000)
  })

  it('a payment voided twice takes its tip out only once', () => {
    const events = [
      ev('PaymentRecorded', '2026-12-01', 1, { payment_id: 'p', tip: 5000 }),
      ev('PaymentVoided', '2026-12-01', 2, { payment_id: 'p' }),
      ev('PaymentVoided', '2026-12-01', 3, { payment_id: 'p' }),
    ]
    expect(sum(tipDays(events))).toBe(tipPoolBalance(events))
  })
})
