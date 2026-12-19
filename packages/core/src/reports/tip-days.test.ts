import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import type { ApplicableEvent } from '../events/order'
import { tipPoolBalance, tipPoolMovements } from './report'
import { pendingOfDays, pendingTipDays, tipDays } from './tip-days'

// The tips pending per business day (DINERO.md#fondo-de-propinas): the days add up to the pool,
// a payout fills the days it names, and the days a new register PC brings from the cloud plus its
// own events give the same as the whole history.

let n = 0
const id = () => `01J${String(++n).padStart(23, '0')}`

type Op =
  | { kind: 'payment'; tip: number }
  | { kind: 'void'; which: number }
  | { kind: 'refund'; which: number; part: number }
  | { kind: 'payout'; amount: number; back: number; span: number }
  | { kind: 'payout_void'; which: number }
  | { kind: 'next_day' }

const base = (type: string, day: string, sequence: number, data: unknown) =>
  ({ id: id(), type, business_day: day, sequence, data, aggregate_id: id() }) as ApplicableEvent

const dayOf = (i: number) => new Date(Date.UTC(2026, 11, 1 + i)).toISOString().slice(0, 10)

/** Events from the operations, as a register would record them (days only go forward). */
function history(ops: readonly Op[]): ApplicableEvent[] {
  const events: ApplicableEvent[] = []
  const payments: { id: string; tip: number; refunded: number; voided: boolean }[] = []
  const payouts: { id: string; voided: boolean }[] = []
  let day = 0
  let seq = 0
  for (const op of ops) {
    const d = dayOf(day)
    if (op.kind === 'next_day') day += 1
    else if (op.kind === 'payment') {
      const p = { id: id(), tip: op.tip, refunded: 0, voided: false }
      payments.push(p)
      events.push(base('PaymentRecorded', d, ++seq, { payment_id: p.id, tip: op.tip }))
    } else if (op.kind === 'void' && payments.length > 0) {
      const p = payments[op.which % payments.length]
      if (!p || p.voided || p.refunded > 0) continue
      p.voided = true
      events.push(base('PaymentVoided', d, ++seq, { payment_id: p.id }))
    } else if (op.kind === 'refund' && payments.length > 0) {
      const p = payments[op.which % payments.length]
      if (!p || p.voided) continue
      const tip = Math.min(op.part, p.tip - p.refunded)
      if (tip <= 0) continue
      p.refunded += tip
      events.push(
        base('RefundRecorded', d, ++seq, { payment_id: p.id, tip_amount: tip, sale_amount: 0 }),
      )
    } else if (op.kind === 'payout') {
      const from = Math.max(0, day - op.back)
      const named = Array.from({ length: Math.min(op.span, day - from + 1) }, (_, i) =>
        dayOf(from + i),
      )
      const m = { id: id(), voided: false }
      payouts.push(m)
      events.push(
        base('CashMovementRecorded', d, ++seq, {
          movement_id: m.id,
          type: 'tip_payout',
          amount: op.amount,
          days: named,
        }),
      )
    } else if (op.kind === 'payout_void' && payouts.length > 0) {
      const m = payouts[op.which % payouts.length]
      if (!m || m.voided) continue
      m.voided = true
      events.push(base('CashMovementVoided', d, ++seq, { movement_id: m.id }))
    }
  }
  return events
}

const op: fc.Arbitrary<Op> = fc.oneof(
  {
    weight: 5,
    arbitrary: fc.record({ kind: fc.constant('payment' as const), tip: fc.nat(20_000) }),
  },
  { weight: 1, arbitrary: fc.record({ kind: fc.constant('void' as const), which: fc.nat(50) }) },
  {
    weight: 1,
    arbitrary: fc.record({
      kind: fc.constant('refund' as const),
      which: fc.nat(50),
      part: fc.integer({ min: 1, max: 20_000 }),
    }),
  },
  {
    weight: 2,
    arbitrary: fc.record({
      kind: fc.constant('payout' as const),
      amount: fc.integer({ min: 1, max: 60_000 }),
      back: fc.nat(5),
      span: fc.integer({ min: 1, max: 6 }),
    }),
  },
  {
    weight: 1,
    arbitrary: fc.record({ kind: fc.constant('payout_void' as const), which: fc.nat(20) }),
  },
  { weight: 2, arbitrary: fc.constant({ kind: 'next_day' as const }) },
)

const sum = (days: Map<string, number>) => [...days.values()].reduce((a, b) => a + b, 0)

describe('tipDays', () => {
  it('a payment adds to its day, its void and refunds take it out of that same day', () => {
    const p = id()
    const events = [
      base('PaymentRecorded', '2026-12-01', 1, { payment_id: p, tip: 5000 }),
      base('PaymentRecorded', '2026-12-01', 2, { payment_id: id(), tip: 3000 }),
      base('RefundRecorded', '2026-12-03', 3, { payment_id: p, tip_amount: 1000, sale_amount: 0 }),
    ]
    expect([...tipDays(events)]).toEqual([['2026-12-01', 7000]])
  })

  it('a payout fills the days it names, oldest first', () => {
    const events = [
      base('PaymentRecorded', '2026-12-01', 1, { payment_id: id(), tip: 4000 }),
      base('PaymentRecorded', '2026-12-02', 2, { payment_id: id(), tip: 6000 }),
      base('PaymentRecorded', '2026-12-03', 3, { payment_id: id(), tip: 9000 }),
      base('CashMovementRecorded', '2026-12-03', 4, {
        movement_id: id(),
        type: 'tip_payout',
        amount: 7000,
        days: ['2026-12-02', '2026-12-01'],
      }),
    ]
    const days = tipDays(events)
    expect(pendingTipDays(days)).toEqual([
      { day: '2026-12-02', pending: 3000 },
      { day: '2026-12-03', pending: 9000 },
    ])
    expect(pendingOfDays(days, ['2026-12-01', '2026-12-02'])).toBe(3000)
  })

  it('what the named days do not cover comes from the oldest days up to the payout', () => {
    const events = [
      base('PaymentRecorded', '2026-12-01', 1, { payment_id: id(), tip: 4000 }),
      base('PaymentRecorded', '2026-12-02', 2, { payment_id: id(), tip: 6000 }),
      // Paid before the days could be chosen: «today» only, controlled against the whole pool.
      base('CashMovementRecorded', '2026-12-02', 3, {
        movement_id: id(),
        type: 'tip_payout',
        amount: 8000,
        days: ['2026-12-02'],
      }),
    ]
    expect([...tipDays(events)]).toEqual([['2026-12-01', 2000]])
  })

  it('a tip refunded after it was paid out leaves its day negative, and the pool too', () => {
    const p = id()
    const events = [
      base('PaymentRecorded', '2026-12-01', 1, { payment_id: p, tip: 5000 }),
      base('CashMovementRecorded', '2026-12-01', 2, {
        movement_id: id(),
        type: 'tip_payout',
        amount: 5000,
        days: ['2026-12-01'],
      }),
      base('RefundRecorded', '2026-12-02', 3, { payment_id: p, tip_amount: 2000, sale_amount: 0 }),
    ]
    const days = tipDays(events)
    expect([...days]).toEqual([['2026-12-01', -2000]])
    expect(pendingTipDays(days)).toEqual([])
    expect(tipPoolBalance(events)).toBe(-2000)
  })

  it('a voided payout gives back what it took from each day', () => {
    const m = id()
    const events = [
      base('PaymentRecorded', '2026-12-01', 1, { payment_id: id(), tip: 4000 }),
      base('PaymentRecorded', '2026-12-02', 2, { payment_id: id(), tip: 6000 }),
      base('CashMovementRecorded', '2026-12-02', 3, {
        movement_id: m,
        type: 'tip_payout',
        amount: 5000,
        days: ['2026-12-01', '2026-12-02'],
      }),
      base('CashMovementVoided', '2026-12-02', 4, { movement_id: m }),
      base('CashMovementVoided', '2026-12-02', 5, { movement_id: m }),
    ]
    expect([...tipDays(events)].sort()).toEqual([
      ['2026-12-01', 4000],
      ['2026-12-02', 6000],
    ])
  })

  it('what the hub did not apply does not count', () => {
    const events = [
      {
        ...base('PaymentRecorded', '2026-12-01', 1, { payment_id: id(), tip: 4000 }),
        unapplied: true as const,
      },
    ]
    expect(tipDays(events).size).toBe(0)
  })

  it('the days always add up to the pool (property)', () => {
    fc.assert(
      fc.property(fc.array(op, { maxLength: 80 }), (ops) => {
        const events = history(ops)
        expect(sum(tipDays(events))).toBe(tipPoolBalance(events))
      }),
      { numRuns: 300 },
    )
  })

  it('the days carried from the cloud plus the rest give the whole history (property)', () => {
    fc.assert(
      fc.property(fc.array(op, { maxLength: 80 }), fc.nat(12), (ops, cut) => {
        const events = history(ops)
        // As the cloud's download does, the days go back until every shift they touch is whole:
        // a payout voided from `since` on is never left before it (a void is of the same shift).
        let since = dayOf(cut)
        for (let moved = true; moved; ) {
          moved = false
          for (const v of events) {
            if (v.type !== 'CashMovementVoided' || (v.business_day ?? '') < since) continue
            const payout = events.find(
              (e) => e.type === 'CashMovementRecorded' && e.data.movement_id === v.data.movement_id,
            )
            if (payout?.business_day && payout.business_day < since) {
              since = payout.business_day
              moved = true
            }
          }
        }
        const before = events.filter((e) => (e.business_day ?? '') < since)
        const carried = { since, days: Object.fromEntries(tipDays(before)) }
        // Folding only the days before (with every event to look up) gives the same.
        expect([...tipDays(events, { before: since })].sort()).toEqual([...tipDays(before)].sort())
        // The new PC also has older payments of the orders it brought: they must not count twice.
        const after = tipDays(events, { carried })
        expect([...after].sort()).toEqual([...tipDays(events)].sort())
        // And the pool's balance (the cash flow) is the carried days plus what moved from `since`.
        const moved = tipPoolMovements(
          events,
          (e) => e.business_day !== undefined && e.business_day >= since,
        )
        expect(sum(tipDays(before)) + moved.tips - moved.paidOut).toBe(tipPoolBalance(events))
      }),
      { numRuns: 300 },
    )
  })

  it('a payout within what its days have pending takes exactly that from them (property)', () => {
    fc.assert(
      fc.property(
        fc.array(op, { maxLength: 60 }),
        fc.nat(5),
        fc.integer({ min: 1, max: 4 }),
        fc.integer({ min: 1, max: 100 }),
        (ops, back, span, percent) => {
          const events = history([...ops, { kind: 'next_day' }])
          const days = tipDays(events)
          const today = dayOf(ops.filter((o) => o.kind === 'next_day').length + 1)
          const keys = [...days.keys()].sort()
          const named = keys.slice(Math.max(0, keys.length - back - span), keys.length - back)
          const pending = pendingOfDays(days, named)
          const amount = Math.floor((pending * percent) / 100)
          if (amount <= 0) return
          const after = tipDays([
            ...events,
            base('CashMovementRecorded', today, 10_000, {
              movement_id: id(),
              type: 'tip_payout',
              amount,
              days: named,
            }),
          ])
          expect(pendingOfDays(after, named)).toBe(pending - amount)
          for (const d of keys) if (!named.includes(d)) expect(after.get(d)).toBe(days.get(d))
        },
      ),
      { numRuns: 300 },
    )
  })
})
