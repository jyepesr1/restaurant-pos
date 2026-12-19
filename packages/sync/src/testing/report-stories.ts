import { newId, type OrderEvent } from '@pos/core'
import fc from 'fast-check'
import { SHIFT } from '../../../core/src/testing/factory'
import { actionArb } from '../../../core/src/testing/simulator'
import { buildHistory, type HistoryPlan } from './histories'

// Random stories of one location for the reports' summaries (task 1.11c-3): several histories of
// the reducer simulator interleaved as the hub would receive them, with closed tables on several
// days, reopenings, voids and refunds on another day, register shifts, events the hub saved
// without applying them (1.7b) and three waiters. Used by @pos/sync and by the cloud.

const side = fc.constantFrom<0 | 1>(0, 1)
/**
 * The simulator's actions with more paying in full, closing and reopening, so that most histories
 * have closed tables on several days (the simulator alone rarely closes one).
 */
const richAction = fc.oneof(
  { arbitrary: actionArb, weight: 6 },
  // A payment of the whole balance, cash or card (c % 5 = 0: all that is left).
  {
    arbitrary: fc.record({
      type: fc.constant(13),
      p: side,
      a: fc.constantFrom(0, 3, 4, 5),
      b: fc.nat(999),
      c: fc.constantFrom(0, 5, 10),
    }),
    weight: 3,
  },
  // Send everything pending, and void a unit of something sent.
  {
    arbitrary: fc.record({
      type: fc.constant(1),
      p: side,
      a: fc.nat(9),
      b: fc.constant(0),
      c: fc.nat(9),
    }),
    weight: 2,
  },
  {
    arbitrary: fc.record({
      type: fc.constant(4),
      p: side,
      a: fc.nat(9),
      b: fc.nat(9),
      c: fc.nat(9),
    }),
    weight: 2,
  },
  {
    arbitrary: fc.record({
      type: fc.constant(16),
      p: side,
      a: fc.nat(9),
      b: fc.nat(9),
      c: fc.nat(9),
    }),
    weight: 2,
  },
  {
    arbitrary: fc.record({
      type: fc.constant(17),
      p: side,
      a: fc.nat(9),
      b: fc.nat(9),
      c: fc.nat(9),
    }),
    weight: 1,
  },
)
const plan = fc.record<HistoryPlan>(
  {
    actions: fc.array(richAction, { minLength: 10, maxLength: 80, size: 'max' }),
    days: fc.array(fc.nat(2), { minLength: 1, maxLength: 150 }),
    closes: fc.tuple(fc.boolean(), fc.boolean()),
    tips: fc.tuple(fc.constantFrom(0, 1_000), fc.constantFrom(0, 2_500)),
    cuts: fc.tuple(fc.nat(60), fc.nat(60)).map(([a, b]) => [Math.min(a, b), Math.max(a, b)]),
  },
  { requiredKeys: ['actions', 'days', 'closes', 'tips'] },
)
export const reportStory = fc.record({
  /** Several independent histories in one location, their events interleaved. */
  plans: fc.array(plan, { minLength: 3, maxLength: 6 }),
  /** Which history goes next when interleaving (by position). */
  interleave: fc.array(fc.nat(5), { minLength: 1, maxLength: 80 }),
  /** Which events the hub saved without applying (by position; only the kinds it marks). */
  unapplied: fc.array(fc.nat(200), { maxLength: 6 }),
  /** Who added each item (by position): three waiters, so the attribution matters. */
  waiters: fc.array(fc.nat(2), { minLength: 1, maxLength: 50 }),
  mode: fc.constantFrom('half_up' as const, 'half_even' as const),
  byWaiter: fc.constantFrom('added_by' as const, 'assigned_waiter' as const),
  from: fc.nat(2),
  length: fc.nat(2),
  /** The order in which the days are summed: any. */
  shuffle: fc.array(fc.nat(10), { minLength: 3, maxLength: 3 }),
})

const MARKABLE = [
  'PaymentRecorded',
  'PaymentVoided',
  'RefundRecorded',
  'ItemVoided',
  'OrderCanceled',
  'OrderClosed',
]
const WAITERS = [newId(), newId(), newId()]

export function storyEvents(s: {
  plans: HistoryPlan[]
  interleave: number[]
  unapplied: number[]
  waiters: number[]
}): OrderEvent[] {
  // The simulator's first shift has the same id in every history: each one gets its own.
  const lists = s.plans.map(
    (p) =>
      JSON.parse(JSON.stringify(buildHistory(p).events).replaceAll(SHIFT, newId())) as OrderEvent[],
  )
  // Interleaved as the hub would receive them, each history in its own order; then numbered.
  const all: OrderEvent[] = []
  for (let i = 0; lists.some((l) => l.length > 0); i++) {
    const open = lists.filter((l) => l.length > 0)
    const next = open[(s.interleave[i % s.interleave.length] ?? 0) % open.length] as OrderEvent[]
    all.push(next.shift() as OrderEvent)
  }
  const events = all.map((e, i) => ({ ...e, sequence: i + 1 }))
  const markable = events.filter((e) => MARKABLE.includes(e.type))
  const marked = new Set(s.unapplied.map((n) => markable[n % Math.max(1, markable.length)]?.id))
  return events.map((e, i) => {
    let x = e
    if (marked.has(e.id)) x = { ...x, unapplied: true } as OrderEvent
    if (x.type === 'ItemAdded')
      x = {
        ...x,
        user_id: WAITERS[s.waiters[i % s.waiters.length] ?? 0] as string,
      } as OrderEvent
    return x
  })
}
