import {
  businessDay,
  ORDER_TOTAL_LIMIT,
  type OrderEvent,
  type Permission,
  tipPoolBalance,
} from '@pos/core'
import { TIP_POOL_EVENT_TYPES } from '@pos/sync'
import { SqliteStore } from '@pos/sync/sqlite'
import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { configOf } from '../reports/z-report'
import { deviceGuards, type PrintingOptions } from './routes'

// What the register screen asks the hub for besides its own events (task «Caja y dinero»):
// - the tip pool's balance now, carried from day to day (a tip payout cannot exceed it);
// - the money of the shift the hub did not take (in quarantine or rejected), warned at the close;
// - the failed sign-ins of the day on this PC;
// - the closes of earlier shifts of the same business day, to split the day's card terminal close
//   (Bold gives one close per day) between the shifts.

const Session = z.strictObject({
  session_id: z.string().length(26),
  secret: z.string().min(1).max(100),
})

/** Who can see it: whoever charges, closes the register or records cash movements. */
const STATUS_PERMISSIONS: Permission[] = ['record_payment', 'close_register_shift', 'cash_movement']

/** Who sees the failed sign-ins: whoever closes the register or reads the reports. */
const FAILURE_PERMISSIONS: Permission[] = ['close_register_shift', 'view_reports']

const MONEY_TYPES = ['PaymentRecorded', 'PaymentVoided', 'RefundRecorded'] as const
type MoneyType = (typeof MONEY_TYPES)[number]

export interface HeldPayment {
  event_id: string
  kind: 'quarantined' | 'rejected'
  type: MoneyType
  order_id: string
  method: string | null
  amount: number
  tip: number
  reason: string
  received_at: string
}

export interface EarlierClose {
  shift_id: string
  register_id: string
  closed_at: string
  others: {
    method: string
    custom_method_id: string | null
    reported: number
    providers?: { provider: string; reported: number }[]
  }[]
}

export async function registerStatusRoutes(app: FastifyInstance, o: PrintingOptions) {
  const { db, restaurantId, access, timeZone } = o
  const clock = o.clock ?? (() => new Date().toISOString())
  const { connectionOf, withDevice, invalidData, who } = deviceGuards(access)
  const store = () => new SqliteStore(db, restaurantId)

  /** The tip pool now: from the hub in memory, or (without it) from every stored money event. */
  const tipPool = () =>
    o.tipPool?.() ??
    tipPoolBalance(store().periodEvents(TIP_POOL_EVENT_TYPES, '0000-01-01', '9999-12-31'))

  /** The stored payment a void reverses (to say its method and amount). */
  const paymentOf = (orderId: string, paymentId: string) =>
    store()
      .aggregateEvents(orderId)
      .find((e) => e.type === 'PaymentRecorded' && e.data.payment_id === paymentId) as
      | OrderEvent<'PaymentRecorded'>
      | undefined

  /** Money events of that shift that sit in quarantine (unresolved) or were rejected. */
  const heldPayments = (shiftId: string): HeldPayment[] => {
    const rows = db
      .prepare(
        `SELECT 'quarantined' AS kind, q.event_id, q.reason, q.content, q.received_at
         FROM quarantined_events q
         WHERE q.restaurant_id = ? AND q.resolved_at IS NULL AND json_valid(q.content)
           AND json_extract(q.content, '$.type') IN ('PaymentRecorded', 'PaymentVoided', 'RefundRecorded')
           AND json_extract(q.content, '$.data.register_shift_id') = ?
         UNION ALL
         SELECT 'rejected' AS kind, r.event_id, r.reason, r.content, r.received_at
         FROM rejected_events r
         WHERE r.restaurant_id = ? AND json_valid(r.content)
           AND json_extract(r.content, '$.type') IN ('PaymentRecorded', 'PaymentVoided', 'RefundRecorded')
           AND json_extract(r.content, '$.data.register_shift_id') = ?
           AND NOT EXISTS (SELECT 1 FROM events e WHERE e.restaurant_id = r.restaurant_id AND e.id = r.event_id)
         ORDER BY received_at DESC`,
      )
      .all(restaurantId, shiftId, restaurantId, shiftId)
    const seen = new Set<string>()
    const held: HeldPayment[] = []
    for (const r of rows) {
      const id = String(r.event_id)
      // The same event rejected twice (resent with other content): the latest one is enough.
      if (seen.has(id)) continue
      seen.add(id)
      const e = JSON.parse(String(r.content)) as {
        type: MoneyType
        aggregate_id?: unknown
        data: Record<string, unknown>
      }
      const d = e.data
      const order = typeof e.aggregate_id === 'string' ? e.aggregate_id : ''
      // Rejected content did not pass the schema: only whole pesos within the order limit count.
      const num = (v: unknown) =>
        typeof v === 'number' && Number.isSafeInteger(v) && Math.abs(v) <= ORDER_TOTAL_LIMIT ? v : 0
      let method: string | null = typeof d.method === 'string' ? d.method : null
      let amount = 0
      let tip = 0
      if (e.type === 'PaymentRecorded') {
        amount = num(d.amount) + num(d.rounding_adjustment)
        tip = num(d.tip)
      } else if (e.type === 'RefundRecorded') {
        amount = num(d.sale_amount)
        tip = num(d.tip_amount)
      } else {
        const payment =
          typeof d.payment_id === 'string' ? paymentOf(order, d.payment_id) : undefined
        method = payment?.data.method ?? null
        amount = payment ? payment.data.amount + payment.data.rounding_adjustment : 0
        tip = payment?.data.tip ?? 0
      }
      held.push({
        event_id: id,
        kind: r.kind === 'quarantined' ? 'quarantined' : 'rejected',
        type: e.type,
        order_id: order,
        method,
        amount,
        tip,
        reason: String(r.reason),
        received_at: String(r.received_at),
      })
    }
    return held
  }

  /** The closes of the business day before this shift's, on any register, oldest first. */
  const earlierCloses = (day: string, shiftId: string | null): EarlierClose[] => {
    const s = store()
    return s
      .periodEvents(['ShiftClosed'], day, day)
      .filter((e) => e.aggregate_id !== shiftId && !e.unapplied)
      .map((closed) => {
        const events = s.aggregateEvents(closed.aggregate_id)
        const opening = events.find((e) => e.type === 'ShiftOpened')
        const registerId =
          events.findLast((e) => e.type === 'ShiftRegisterChanged')?.data.register_id ??
          (opening?.type === 'ShiftOpened' ? opening.data.register_id : '')
        const data = (closed as OrderEvent<'ShiftClosed'>).data
        const count = events.find(
          (e) => e.type === 'CashCountRecorded' && e.data.cash_count_id === data.cash_count_id,
        ) as OrderEvent<'CashCountRecorded'> | undefined
        const fromCount = count?.data.others ?? []
        return {
          shift_id: closed.aggregate_id,
          register_id: registerId,
          closed_at: closed.received_at,
          others: (data.other_methods ?? fromCount).map((m) => {
            const counted = fromCount.find(
              (c) => c.method === m.method && c.custom_method_id === m.custom_method_id,
            )
            return {
              method: m.method,
              custom_method_id: m.custom_method_id,
              reported: m.reported,
              ...(counted?.providers ? { providers: counted.providers } : {}),
            }
          }),
        }
      })
  }

  app.post('/api/register/status', withDevice, async (req, reply) => {
    const body = Session.extend({ shift_id: z.string().length(26).optional() }).safeParse(req.body)
    if (!body.success) return invalidData(reply)
    if (!who(req, reply, body.data, STATUS_PERMISSIONS)) return reply
    const today = businessDay(clock(), timeZone, configOf(o).business_day_start)
    const shiftId = body.data.shift_id ?? null
    // Who failed to sign in (names, emails, devices) only for whoever closes or reads reports.
    const connection = connectionOf(req)
    const seesFailures =
      connection !== null &&
      FAILURE_PERMISSIONS.some(
        (p) =>
          access.userWithPermission(
            connection,
            { sessionId: body.data.session_id, secret: body.data.secret },
            p,
          ).ok,
      )
    return {
      tip_pool: tipPool(),
      held_payments: shiftId ? heldPayments(shiftId) : [],
      sign_in_failures: seesFailures ? access.signInFailures(today, 50) : [],
      earlier_closes_today: earlierCloses(today, shiftId),
    }
  })
}
