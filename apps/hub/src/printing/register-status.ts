import { createHash } from 'node:crypto'
import {
  businessDay,
  isValidId,
  type NewEvent,
  ORDER_TOTAL_LIMIT,
  type OrderEvent,
  type Permission,
  pendingTipDays,
  signEvent,
} from '@pos/core'
import { type Connection, tipPoolDays } from '@pos/sync'
import { SqliteStore } from '@pos/sync/sqlite'
import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { auditedAction } from '../audit'
import { configOf } from '../reports/z-report'
import {
  DISCARDED_REASON,
  RECORDED_REASON,
  rejectSettled,
  SETTLED_REASONS,
} from '../review/discard'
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

/** Who sees the failed sign-ins: whoever closes the register or reads the reports. */
const FAILURE_PERMISSIONS: Permission[] = ['close_register_shift', 'view_reports']

const MONEY_TYPES = ['PaymentRecorded', 'PaymentVoided', 'RefundRecorded'] as const
type MoneyType = (typeof MONEY_TYPES)[number]

/**
 * The id of the event that rescues a held one: always the same for the same held event, so a
 * rescue cut short after the event was saved (and before its audit) is finished on retry instead
 * of being recorded twice or refused as `payment_already_exists`. A canonical ULID (first
 * character 0-7, Crockford alphabet) built from a hash.
 */
export function rescueEventId(heldId: string): string {
  const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'
  const bytes = createHash('sha256').update(`faro-rescue:${heldId}`).digest()
  let id = CROCKFORD[(bytes[0] as number) % 8] as string
  for (let i = 1; i < 26; i++) id += CROCKFORD[(bytes[i] as number) % 32]
  return id
}

/** A short fingerprint of the exact copy shown, so a rescue confirms that one and no other. */
const contentHash = (content: string) =>
  createHash('sha256').update(content).digest('hex').slice(0, 16)

/**
 * What identifies a held copy for its rescue: its id when it is a ULID; otherwise (a rejected
 * event with a malformed id, such as «1», that a device may use again for other money on another
 * shift) the id with the fingerprint of the copy, so settling one never settles the other.
 */
export const heldKey = (heldId: string, content: string) =>
  isValidId(heldId) ? heldId : `${heldId}#${contentHash(content)}`

/** The id of the event that rescues that held copy (`rescueEventId` of its `heldKey`). */
export const rescueIdOf = (heldId: string, content: string) =>
  rescueEventId(heldKey(heldId, content))

/**
 * Who the audit of a rescue names: the held event's id, or (an id that is not a ULID, as a
 * rejected event can have) the rescue's, which always is one.
 */
export const rescueTarget = (heldId: string, content: string) =>
  isValidId(heldId) ? heldId : rescueIdOf(heldId, content)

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
})

/** Why the hub did not take the rescued event, in words for the cashier. */
const RESCUE_REFUSED: Record<string, string> = {
  order_closed: 'La cuenta ya está cerrada: reábrela y vuelve a intentarlo, o descártalo.',
  no_permission: 'Tu usuario no puede registrar ese movimiento de dinero.',
  no_shift: 'Ese turno ya no está abierto: descártalo y cóbralo de nuevo si hace falta.',
  other_register_shift: 'Ese turno es de otra caja: regístralo desde esa caja.',
  register_only: 'Esto solo se hace desde un equipo de caja.',
  payment_already_exists: 'Ese pago ya está registrado: descártalo.',
  payment_not_found: 'El pago que anula o devuelve no está en la cuenta: descártalo.',
  payment_already_voided: 'Ese pago ya está anulado: descártalo.',
  payment_exceeds_balance: 'Es más de lo que falta por cobrar en la cuenta: descártalo.',
}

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
  /** Fingerprint of the exact copy shown (sent back when rescuing it). */
  content_hash: string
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

  /** The tip pool's days now: from the hub in memory, or (without it) from the stored events. */
  const tipPool = () => o.tipPoolDays?.() ?? tipPoolDays(store())

  /** The stored payment a void reverses (to say its method and amount). */
  const paymentOf = (orderId: string, paymentId: string) =>
    store()
      .aggregateEvents(orderId)
      .find((e) => e.type === 'PaymentRecorded' && e.data.payment_id === paymentId) as
      | OrderEvent<'PaymentRecorded'>
      | undefined

  /** Money events of that shift that sit in quarantine (unresolved) or were rejected. */
  const heldPayments = (shiftId: string): (HeldPayment & { content: string })[] => {
    const rows = db
      .prepare(
        `SELECT 'quarantined' AS kind, q.event_id, q.reason, q.content, q.received_at,
           (q.resolved_at IS NOT NULL) AS rescued
         FROM quarantined_events q
         WHERE q.restaurant_id = ? AND json_valid(q.content)
           AND json_extract(q.content, '$.type') IN ('PaymentRecorded', 'PaymentVoided', 'RefundRecorded')
           AND json_extract(q.content, '$.data.register_shift_id') = ?
           -- Sent again once its session or permission was valid, and taken: it is not held.
           AND NOT EXISTS (SELECT 1 FROM events e WHERE e.restaurant_id = q.restaurant_id AND e.id = q.event_id)
         UNION ALL
         SELECT 'rejected' AS kind, r.event_id, r.reason, r.content, r.received_at, 0 AS rescued
         FROM rejected_events r
         WHERE r.restaurant_id = ? AND json_valid(r.content)
           AND r.reason NOT IN (${SETTLED_REASONS.map((x) => `'${x}'`).join(', ')})
           AND json_extract(r.content, '$.type') IN ('PaymentRecorded', 'PaymentVoided', 'RefundRecorded')
           AND json_extract(r.content, '$.data.register_shift_id') = ?
             AND NOT EXISTS (SELECT 1 FROM events e WHERE e.restaurant_id = r.restaurant_id AND e.id = r.event_id)
         ORDER BY received_at DESC, kind DESC, event_id DESC`,
      )
      .all(restaurantId, shiftId, restaurantId, shiftId)
    // The held event was already rescued (recorded again or discarded): an `ActionAudited` of the
    // hub names it. The events are what says so, so the cloud and a rebuilt PC know it too.
    const audited = new Set(
      db
        .prepare(
          `SELECT json_extract(data, '$.target_id') AS target FROM events
           WHERE restaurant_id = ? AND type = 'ActionAudited'
             AND json_extract(data, '$.action') IN ('held_payment_recorded', 'held_payment_discarded')`,
        )
        .all(restaurantId)
        .map((a) => String(a.target)),
    )
    // A rescue the hub refused is rejected with the rescue's id: the same money as its held one.
    // Of an id held more than once, its newest copy is the one listed (below) and rescued.
    const rescueOf = new Map<string, string>()
    for (const r of rows) {
      const key = heldKey(String(r.event_id), String(r.content))
      const rescue = rescueEventId(key)
      if (!rescueOf.has(rescue)) rescueOf.set(rescue, key)
    }
    const seen = new Set<string>()
    // The same payment, void or refund held more than once (a rescue the hub refused is rejected
    // again with a new id): one money action, shown once (its first copy) and rescued once.
    const groups = new Map<string, { rescued: boolean; held: HeldPayment & { content: string } }>()
    for (const r of rows) {
      const id = String(r.event_id)
      // The same event rejected twice (resent with other content): the latest one is enough. A
      // malformed id says nothing of which money it is: each copy counts on its own.
      const own = heldKey(id, String(r.content))
      if (seen.has(isValidId(id) ? id : own)) continue
      seen.add(isValidId(id) ? id : own)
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
      const key = rescueOf.get(id) ?? own
      const group = groups.get(key)
      // Rows come newest first (a quarantined copy after the rejected ones): the last one seen of a
      // group is its first copy.
      groups.set(key, {
        rescued:
          Boolean(r.rescued) ||
          audited.has(rescueTarget(id, String(r.content))) ||
          (group?.rescued ?? false),
        held: {
          event_id: id,
          kind: r.kind === 'quarantined' ? 'quarantined' : 'rejected',
          type: e.type,
          order_id: order,
          method,
          amount,
          tip,
          reason: String(r.reason),
          received_at: String(r.received_at),
          content_hash: contentHash(String(r.content)),
          // The exact copy shown is the one replayed if it is rescued.
          content: String(r.content),
        },
      })
    }
    return [...groups.values()]
      .filter((g) => !g.rescued)
      .map((g) => g.held)
      .sort((a, b) => (a.received_at < b.received_at ? 1 : a.received_at > b.received_at ? -1 : 0))
  }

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
    const candidates = heldPayments(d.shift_id).filter((h) => h.event_id === d.event_id)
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
    // register cannot take the warning away).
    const shift = store().aggregateEvents(d.shift_id)
    const opened = shift.find((e) => e.type === 'ShiftOpened')
    const registerOf =
      shift.findLast((e) => e.type === 'ShiftRegisterChanged')?.data.register_id ??
      (opened?.type === 'ShiftOpened' ? opened.data.register_id : null)
    if (!opened || shift.some((e) => e.type === 'ShiftClosed' && !e.unapplied))
      return reply.code(409).send({ error: 'no_shift', message: RESCUE_REFUSED.no_shift })
    if (registerOf !== connection.deviceId)
      return reply
        .code(409)
        .send({ error: 'other_register_shift', message: RESCUE_REFUSED.other_register_shift })
    // A rescue cut short after its payment was saved: it can only be finished, not discarded.
    const saved = store().byId(rescueIdOf(held.event_id, held.content))
    if (saved && d.action === 'discard')
      return reply.code(409).send({
        error: 'already_recorded',
        message: 'Ese pago ya quedó registrado en la caja: tócalo en «Registrar» para terminar.',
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
      held_payments: shiftId ? heldPayments(shiftId).map(({ content: _c, ...held }) => held) : [],
      sign_in_failures: seesFailures ? access.signInFailures(today, 50) : [],
      earlier_closes_today: earlierCloses(today, shiftId),
    }
  })
}
