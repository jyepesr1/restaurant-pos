import {
  businessDay,
  type NewEvent,
  type OrderEvent,
  type Permission,
  pendingTipDays,
  rebuild,
  signEvent,
} from '@pos/core'
import { type Connection, tipPoolDays } from '@pos/sync'
import { SqliteStore } from '@pos/sync/sqlite'
import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { auditedAction } from '../audit'
import { configOf } from '../reports/z-report'
import { DISCARDED_REASON, RECORDED_REASON, rejectSettled } from '../review/discard'
import { heldMoney, rescueIdOf, rescueTarget } from './held-money'
import { deviceGuards, type PrintingOptions } from './routes'

// What the register screen asks the hub for besides its own events (task «Caja y dinero»):
// - the tip pool's balance now, carried from day to day, and what each day has pending (a tip
//   payout names its days and cannot exceed them);
// - the money of the shift the hub did not take (in quarantine or rejected), warned at the close
//   and rescued there (`/api/register/held-payments/resolve`);
// - the failed sign-ins of the day on this PC;
// - the closes of earlier shifts of the same business day, to split the day's card terminal close
//   (Bold gives one close per day) between the shifts.

const Session = z.strictObject({
  session_id: z.string().length(26),
  secret: z.string().min(1).max(100),
})

/** Who can see it: whoever charges, closes the register or records cash movements. */
const STATUS_PERMISSIONS: Permission[] = ['record_payment', 'close_register_shift', 'cash_movement']

/** Who asks what an order has set aside: whoever charges it, voids or refunds, or resolves it. */
const ORDER_MONEY_PERMISSIONS: Permission[] = [
  'record_payment',
  'void_payment',
  'close_register_shift',
]

/** Who can change a check in some other way (also with a supervisor's PIN): only a yes or no. */
const CHECK_PERMISSIONS: Permission[] = [
  ...ORDER_MONEY_PERMISSIONS,
  'take_order',
  'apply_discount',
  'comp',
  'split_check',
  'void_sent_item',
  'cancel_order',
]

/** Who sees the failed sign-ins: whoever closes the register or reads the reports. */
const FAILURE_PERMISSIONS: Permission[] = ['close_register_shift', 'view_reports']

/** What the rescue of a held payment asks for: record it again on this shift, or discard it. */
const Rescue = z.strictObject({
  session_id: z.string().length(26),
  secret: z.string().min(1).max(100),
  shift_id: z.string().length(26),
  /**
   * The held row's id as the store keeps it: a rejected event may have an id that is not a ULID
   * (up to 100 characters, as `HubSync` keeps it) or none (`no-id-<fingerprint>`).
   */
  event_id: z.string().min(1).max(100),
  action: z.enum(['record', 'discard']),
  reason: z.string().trim().min(3).max(200),
  /** The `content_hash` of the row shown: if the held copy changed since, it is refused. */
  content_hash: z.string().max(64).optional(),
  /** Said by a person: the check has a later payment for the same, and they are two. */
  distinct: z.boolean().optional(),
})

const pesos = (n: number) => `$${n.toLocaleString('es-CO')}`
const withTip = (tip: number) => (tip > 0 ? `con propina de ${pesos(tip)}` : 'sin propina')

/** What was charged no longer fits the check: the money is already in, only its record changes. */
const CHECK_CHANGED =
  'La cuenta cambió desde ese cobro: descártalo y regístralo como abono por ese monto, sin pedir el dinero otra vez.'

/** Why the hub did not take the rescued event, in words for the cashier. */
const RESCUE_REFUSED: Record<string, string> = {
  order_closed: 'La cuenta ya está cerrada: reábrela y vuelve a intentarlo, o descártalo.',
  no_permission: 'Tu usuario no puede registrar ese movimiento de dinero.',
  no_shift: 'Ese turno ya no está abierto: descártalo y cóbralo de nuevo si hace falta.',
  other_register_shift: 'Ese turno es de otra caja: regístralo desde esa caja.',
  register_only: 'Esto solo se hace desde un equipo de caja.',
  money_held: 'Esta cuenta tiene otro pago apartado: resuélvelo primero.',
  payment_already_exists: 'Ese pago ya está registrado: descártalo.',
  payment_not_found: 'El pago que anula o devuelve no está en la cuenta: descártalo.',
  payment_already_voided: 'Ese pago ya está anulado: descártalo.',
  invalid_adjustment: CHECK_CHANGED,
  rounding_mismatch: CHECK_CHANGED,
  // It was one part of a split that was undone.
  check_not_found: CHECK_CHANGED,
  payment_exceeds_balance: 'Es más de lo que falta por cobrar en la cuenta: descártalo.',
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
  const { heldPayments, blocking, chargedAgain, shiftOf, registerInUse } = heldMoney(
    db,
    restaurantId,
  )

  /** The tip pool's days now: from the hub in memory, or (without it) from the stored events. */
  const tipPool = () => o.tipPoolDays?.() ?? tipPoolDays(store())

  /**
   * Rescues a held payment at the close (closing of the Phase 1 money items): «record» makes it
   * again as an event of whoever closes (new id, same data, signed with their session) and it goes
   * through every check a phone's event goes through; «discard» leaves it out for good. Either way
   * an `ActionAudited` with the reason says who did it; nothing is erased (the held copy stays).
   */
  app.post('/api/register/held-payments/resolve', withDevice, async (req, reply) => {
    const body = Rescue.safeParse(req.body)
    if (!body.success) return invalidData(reply, 'Falta el motivo (al menos 3 letras)')
    const author = who(req, reply, body.data, ['close_register_shift'])
    if (!author) return reply
    const connection = connectionOf(req) as Connection
    const d = body.data
    // A malformed id may name more than one held copy: the one shown, by its fingerprint.
    const candidates = heldPayments({ shiftId: d.shift_id }).filter(
      (h) => h.event_id === d.event_id,
    )
    const held = candidates.find((h) => h.content_hash === d.content_hash) ?? candidates[0]
    if (!held)
      return reply.code(404).send({
        error: 'not_held',
        message: 'Ese pago ya no está retenido: recarga la caja.',
      })
    if (d.content_hash !== undefined && d.content_hash !== held.content_hash)
      return reply.code(409).send({
        error: 'held_changed',
        message: 'Ese pago cambió desde que lo viste: recarga la caja y revísalo otra vez.',
      })
    // Only from the register whose shift it is, while it is open (a stale close or another
    // register cannot take the warning away). Of a register no longer in use, any other one may
    // discard it: nobody could resolve it there, and its order would stay blocked.
    const shift = shiftOf(d.shift_id)
    if (!shift.open)
      return reply.code(409).send({ error: 'no_shift', message: RESCUE_REFUSED.no_shift })
    if (shift.register !== connection.deviceId) {
      if (d.action !== 'discard' || registerInUse(shift.register))
        return reply
          .code(409)
          .send({ error: 'other_register_shift', message: RESCUE_REFUSED.other_register_shift })
      if (connection.type !== 'register')
        return reply
          .code(403)
          .send({ error: 'register_only', message: RESCUE_REFUSED.register_only })
    }
    // A rescue cut short after its payment was saved: it can only be finished, not discarded.
    const saved = store().byId(rescueIdOf(held.event_id, held.content))
    if (saved && d.action === 'discard')
      return reply.code(409).send({
        error: 'already_recorded',
        message: 'Ese pago ya quedó registrado en la caja: tócalo en «Registrar» para terminar.',
      })
    const again = d.action === 'record' && !saved && !d.distinct ? chargedAgain(held) : null
    if (again)
      return reply.code(409).send({
        error: 'same_payment',
        message: `Esta cuenta ya tiene otro pago de ${pesos(again.amount)}, registrado después, ${withTip(again.tip)}. Este es de ${pesos(held.amount)}, ${withTip(held.tip)}. Si es el mismo dinero, descártalo.`,
      })
    if (!o.audit || (d.action === 'record' && !o.submit))
      return reply
        .code(503)
        .send({ error: 'unavailable', message: 'El PC de caja no puede hacerlo ahora.' })
    const now = clock()
    const session = { ...author, sessionId: d.session_id, secret: d.secret }
    let recorded: string | null = null
    let conflict: string | null = null
    if (d.action === 'record') {
      const content = JSON.parse(held.content) as {
        related?: unknown
        reason?: unknown
        data?: unknown
      }
      const id = rescueIdOf(held.event_id, held.content)
      const event = {
        id,
        schema_version: 1,
        type: held.type,
        aggregate_type: 'order',
        aggregate_id: held.order_id,
        related: Array.isArray(content.related) ? content.related : [],
        session_id: d.session_id,
        user_id: author.userId,
        device_id: connection.deviceId,
        authorization_id: null,
        // A void or refund keeps its own reason; without one, the rescue's.
        reason:
          typeof content.reason === 'string' && content.reason.trim()
            ? content.reason
            : held.type === 'PaymentRecorded'
              ? null
              : d.reason,
        device_time: now,
        hub_estimated_time: now,
        base_sequence: store().maxSequence(),
        data: content.data,
      } as NewEvent
      // Already saved by a rescue cut short before its audit: finish that one.
      const [result] = saved
        ? [{ status: 'confirmed' as const, conflict: null }]
        : (o.submit as NonNullable<typeof o.submit>)(connection, [
            { ...event, signature: signEvent(event, d.secret) },
          ])
      if (result?.status !== 'confirmed') {
        const reason = result?.status === 'rejected' ? result.reason : 'quarantine'
        return reply.code(409).send({
          error: reason,
          message:
            RESCUE_REFUSED[reason] ??
            `El PC de caja no lo aceptó (${reason}): revísalo o descártalo.`,
        })
      }
      recorded = event.id
      conflict = result.conflict
    }
    // Final before it is audited (a crash in between leaves it held, to be finished again): if the
    // device sends the held copy again (it lost the answer, or its permission came back), the hub
    // answers with this rejection first. Discarded, it is never applied; recorded, it is not saved
    // a second time as an unapplied copy (a closed check) that would ask to give the money back.
    // A rejected copy needs nothing: its own rejection already answers a resend.
    if (held.kind === 'quarantined')
      rejectSettled(
        db,
        restaurantId,
        held.event_id,
        held.content,
        now,
        d.action === 'record' ? RECORDED_REASON : DISCARDED_REASON,
      )
    o.audit(
      auditedAction(
        d.action === 'record' ? 'held_payment_recorded' : 'held_payment_discarded',
        session,
        {
          id: rescueTarget(held.event_id, held.content),
          detail: `${held.type} · ${held.amount + held.tip} · ${d.reason}`,
        },
        now,
      ),
    )
    // Cut short before this, «Para revisar» still knows it from the audit.
    if (held.kind === 'quarantined')
      db.prepare(
        `UPDATE quarantined_events SET resolved_at = ?, resolved_by = ?, resolution = ?
         WHERE restaurant_id = ? AND event_id = ? AND resolved_at IS NULL`,
      ).run(
        now,
        author.userId,
        d.action === 'record' ? 'accepted' : 'discarded',
        restaurantId,
        held.event_id,
      )
    return {
      status: d.action === 'record' ? 'recorded' : 'discarded',
      event_id: recorded,
      conflict,
    }
  })

  /**
   * What an order's check needs to know before its money moves: what is in quarantine, from any
   * shift (another register may have charged it), and the money the hub already has for it, so a
   * device that is behind does not charge again what is about to arrive. The payment itself is told
   * only at a register to whoever moves its money or resolves it; to the rest, only whether the
   * check has to wait (`stopped`).
   */
  app.post('/api/register/order-money', withDevice, async (req, reply) => {
    const body = Session.extend({ order_id: z.string().length(26) }).safeParse(req.body)
    if (!body.success) return invalidData(reply)
    if (!who(req, reply, body.data, CHECK_PERMISSIONS)) return reply
    const orderId = body.data.order_id
    const stopped = blocking(orderId).length > 0
    const connection = connectionOf(req) as Connection
    const session = { sessionId: body.data.session_id, secret: body.data.secret }
    if (
      connection.type !== 'register' ||
      !ORDER_MONEY_PERMISSIONS.some((p) => access.userWithPermission(connection, session, p).ok)
    )
      return { stopped }
    // As the devices see it: what an order did not apply never shows there either.
    const payments = Object.values(
      rebuild(store().aggregateEvents(orderId), orderId)?.payments ?? {},
    )
    return {
      stopped,
      held: heldPayments({ orderId })
        .filter((h) => h.kind === 'quarantined')
        // Of a closed shift it can no longer be recorded: it was explained at that close.
        .map(({ content: _c, ...h }) => {
          const shift = shiftOf(h.shift_id)
          return {
            ...h,
            shift_open: shift.open,
            register_retired: shift.open && !registerInUse(shift.register),
          }
        }),
      taken: {
        recorded: payments.map((p) => p.id),
        voided: payments.filter((p) => p.voided).map((p) => p.id),
        refunded: payments.flatMap((p) => p.refundIds),
      },
    }
  })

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
    const days = tipPool()
    let pool = 0
    for (const n of days.values()) pool += n
    return {
      tip_pool: pool,
      // The days a payout can choose from, oldest first (the 62 oldest with something: payouts go oldest first).
      tip_days: pendingTipDays(days).slice(0, 62),
      held_payments: shiftId
        ? heldPayments({ shiftId }).map(({ content: _c, ...held }) => held)
        : [],
      sign_in_failures: seesFailures ? access.signInFailures(today, 50) : [],
      earlier_closes_today: earlierCloses(today, shiftId),
    }
  })
}
