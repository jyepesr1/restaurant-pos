import { createHash } from 'node:crypto'
import { isValidId, type NewEvent, ORDER_TOTAL_LIMIT, type OrderEvent, rebuild } from '@pos/core'
import type { SqliteDatabase } from '@pos/db'
import { ordersOf } from '@pos/sync'
import { SqliteStore } from '@pos/sync/sqlite'
import { SETTLED_REASONS } from '../review/discard'

// The money the hub did not take (in quarantine or rejected): what the register close and the
// check show, and what stops the same order's money from moving until it is resolved.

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

export interface HeldPayment {
  event_id: string
  kind: 'quarantined' | 'rejected'
  type: MoneyType
  order_id: string
  /** The register shift it belongs to: only its register resolves it. */
  shift_id: string
  method: string | null
  amount: number
  tip: number
  reason: string
  received_at: string
  /** Fingerprint of the exact copy shown (sent back when rescuing it). */
  content_hash: string
}

/**
 * What waits while an order has money set aside: other money (it could count twice), what an order
 * with payments refuses too, and taking its products to another check, where they would be charged
 * again. Nothing that is done offline with the order still going on, such as a discount: refusing it
 * would take with it the products added after it.
 */
const STOPPED: ReadonlySet<string> = new Set([
  ...MONEY_TYPES,
  'OrdersMerged',
  'OrderCanceled',
  'ItemsMoved',
])

export function heldMoney(db: SqliteDatabase, restaurantId: string) {
  const store = () => new SqliteStore(db, restaurantId)

  /** The stored payment a void reverses (to say its method and amount). */
  const paymentOf = (orderId: string, paymentId: string) =>
    store()
      .aggregateEvents(orderId)
      .find((e) => e.type === 'PaymentRecorded' && e.data.payment_id === paymentId) as
      | OrderEvent<'PaymentRecorded'>
      | undefined

  /** Whether a shift is open, and the register that has it now. */
  const shiftOf = (shiftId: string): { open: boolean; register: string | null } => {
    const events = store().aggregateEvents(shiftId)
    const opened = events.find((e) => e.type === 'ShiftOpened')
    return {
      open: !!opened && !events.some((e) => e.type === 'ShiftClosed' && !e.unapplied),
      register:
        events.findLast((e) => e.type === 'ShiftRegisterChanged')?.data.register_id ??
        (opened?.type === 'ShiftOpened' ? opened.data.register_id : null),
    }
  }

  /** The rule of `registerInUse` in `startup.ts`: withdrawn, or of another PC, it is not. */
  const registerInUse = (deviceId: string | null) =>
    db
      .prepare(
        'SELECT 1 FROM devices WHERE restaurant_id = ? AND id = ? AND active = 1 AND revoked_at IS NULL',
      )
      .get(restaurantId, deviceId) !== undefined

  /** Money events of that shift, or of that order, in quarantine (unresolved) or rejected. */
  const heldPayments = (
    by: { shiftId: string } | { orderId: string },
  ): (HeldPayment & { content: string })[] => {
    const [path, id] =
      'shiftId' in by ? ['$.data.register_shift_id', by.shiftId] : ['$.aggregate_id', by.orderId]
    const rows = db
      .prepare(
        `SELECT 'quarantined' AS kind, q.event_id, q.reason, q.content, q.received_at,
           (q.resolved_at IS NOT NULL) AS rescued
         FROM quarantined_events q
         WHERE q.restaurant_id = ? AND json_valid(q.content)
           AND json_extract(q.content, '$.type') IN ('PaymentRecorded', 'PaymentVoided', 'RefundRecorded')
           AND json_extract(q.content, '${path}') = ?
           -- Sent again once its session or permission was valid, and taken: it is not held.
           AND NOT EXISTS (SELECT 1 FROM events e WHERE e.restaurant_id = q.restaurant_id AND e.id = q.event_id)
         UNION ALL
         SELECT 'rejected' AS kind, r.event_id, r.reason, r.content, r.received_at, 0 AS rescued
         FROM rejected_events r
         WHERE r.restaurant_id = ? AND json_valid(r.content)
           AND r.reason NOT IN (${SETTLED_REASONS.map((x) => `'${x}'`).join(', ')})
           AND json_extract(r.content, '$.type') IN ('PaymentRecorded', 'PaymentVoided', 'RefundRecorded')
           AND json_extract(r.content, '${path}') = ?
             AND NOT EXISTS (SELECT 1 FROM events e WHERE e.restaurant_id = r.restaurant_id AND e.id = r.event_id)
         ORDER BY received_at DESC, kind DESC, event_id DESC`,
      )
      .all(restaurantId, id, restaurantId, id)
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
    // Sent again and then refused for something else, it is still in quarantine: that is what counts.
    const unresolved = new Set(
      rows.filter((r) => r.kind === 'quarantined' && !r.rescued).map((r) => String(r.event_id)),
    )
    for (const r of rows) {
      const id = String(r.event_id)
      if (r.kind === 'rejected' && isValidId(id) && unresolved.has(id)) continue
      // The same event rejected twice (resent with other content): the latest one is enough. A
      // malformed id says nothing of which money it is: each copy counts on its own.
      const own = heldKey(id, String(r.content))
      if (seen.has(isValidId(id) ? id : own)) continue
      seen.add(isValidId(id) ? id : own)
      const e = JSON.parse(String(r.content)) as {
        type: MoneyType
        aggregate_id?: unknown
        data?: Record<string, unknown> | null
      }
      // Rejected content may have no data at all (it did not pass the schema).
      const d: Record<string, unknown> = e.data && typeof e.data === 'object' ? e.data : {}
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
          shift_id: typeof d.register_shift_id === 'string' ? d.register_shift_id : '',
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

  /** What an order has in quarantine that may still be recorded: its shift is open. */
  const blocking = (orderId: string) =>
    heldPayments({ orderId }).filter((h) => h.kind === 'quarantined' && shiftOf(h.shift_id).open)

  /**
   * Whether the event has to wait because its order has money in quarantine on an open shift: that
   * money may still be recorded, and then it would count twice. The held event itself passes (sent
   * again once its session is valid), and so do its rescue and what a restored hub receives
   * again (`resent`): the hub it was made on had already taken it.
   */
  const isStopped = (event: NewEvent, resent = false): boolean => {
    if (resent || !STOPPED.has(event.type)) return false
    const some = db
      .prepare(
        'SELECT 1 FROM quarantined_events WHERE restaurant_id = ? AND resolved_at IS NULL LIMIT 1',
      )
      .get(restaurantId)
    if (!some) return false
    const held = ordersOf(event).flatMap(blocking)
    return (
      held.length > 0 &&
      !held.some((h) => h.event_id === event.id || rescueIdOf(h.event_id, h.content) === event.id)
    )
  }

  /**
   * A later payment the check still has for the same sale money as the held one, whatever its tip:
   * the same as charged (with the rounding of each) or for the same part of the check. Most likely it was charged again, and recording this
   * one too would leave it twice.
   */
  const chargedAgain = (
    h: HeldPayment & { content: string },
  ): { amount: number; tip: number } | null => {
    if (h.type !== 'PaymentRecorded') return null
    const { data } = JSON.parse(h.content) as {
      data?: { payment_id?: unknown; amount?: unknown }
    }
    const events = store().aggregateEvents(h.order_id)
    const order = rebuild(events, h.order_id)
    for (const e of events) {
      if (e.type !== 'PaymentRecorded' || e.received_at < h.received_at) continue
      const now = order?.payments[e.data.payment_id]
      if (!now || now.voided || now.id === data?.payment_id) continue
      const charged = now.amount + now.roundingAdjustment
      if (charged === h.amount || now.amount === data?.amount)
        return { amount: charged, tip: now.tip }
    }
    return null
  }

  return { heldPayments, blocking, chargedAgain, shiftOf, registerInUse, isStopped }
}
