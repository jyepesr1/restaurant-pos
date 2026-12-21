import { type ApplicableEvent, type OrderState, type Permission, rebuild } from '@pos/core'
import { CHARGE_TYPES } from '@pos/sync'
import { SqliteStore } from '@pos/sync/sqlite'
import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { auditedAction, recordAudit } from '../audit'
import { rescueIdOf, rescueTarget } from '../printing/register-status'
import { deviceGuards, type PrintingOptions } from '../printing/routes'
import { rejectDiscarded, SETTLED_REASONS } from './discard'

export { DISCARDED_REASON, RECORDED_REASON } from './discard'

// «Revisar lo apartado» (closing of phase 1, docs/SYNC.md#rechazos-cuarentena-y-conflictos): what
// the register PC did not take as it came. The register screen lists it with what to do:
// - conflicts (`conflicts`): saved, maybe without applying (`unapplied`); they can be marked as
//   reviewed;
// - quarantine (`quarantined_events`): from a withdrawn device or a session the PC no longer knows;
//   never applied. One that does not move money can be discarded; money waits for the close;
// - rejected (`rejected_events`, the last days): never applied; the device already said so.
// Nothing here changes an order or its money.

const Session = z.strictObject({
  session_id: z.string().length(26),
  secret: z.string().min(1).max(100),
})
const Id = z.string().length(26)

/**
 * The event as the review screen shows it, without what belongs to its device alone: the session
 * (as `forDevice` hides it from the others) and the signature.
 */
function shown(content: Record<string, unknown> | null): Record<string, unknown> | null {
  if (!content) return null
  const { session_id: _session, signature: _signature, ...rest } = content
  return rest
}

/** Who reviews: whoever closes the register or reads the reports (as the failed sign-ins). */
export const REVIEW_PERMISSIONS: Permission[] = ['close_register_shift', 'view_reports']
/** Who discards what is in quarantine: it is work lost, so whoever manages the devices. */
export const DISCARD_PERMISSIONS: Permission[] = ['manage_devices']

/** How far back the list goes for what is already settled (reviewed, discarded, rejected). */
export const SETTLED_DAYS = 7
const LIMIT = 200

export interface ReviewEntry {
  /** The event (as stored; a rejected one may not even be a valid event). */
  event_id: string
  type: string | null
  order_id: string | null
  /** The order now, as the register PC has it (to name the table and the products). */
  order: OrderState | null
  /**
   * Without an order the PC took (the whole order came from a withdrawn device or an unknown
   * session), where its opening, also put aside, said it was: to tell those orders apart.
   */
  opened: { table_id: string | null; channel: string | null } | null
  event: unknown
  user_name: string | null
  device_name: string | null
  at: string
}

export interface ReviewConflict extends ReviewEntry {
  id: string
  conflict: string
  description: string
  /** Saved without applying (its money counts nowhere). */
  unapplied: boolean
  reviewed: { at: string; by: string | null } | null
}

export interface ReviewQuarantine extends ReviewEntry {
  reason: string
  /** A payment, payment void or refund: reviewed at the register close, not discarded here. */
  money: boolean
  resolved: { at: string; by: string | null; resolution: string } | null
}

export interface ReviewRejection extends ReviewEntry {
  reason: string
  /**
   * A payment, void or refund the register close already settled (recorded again on the shift, or
   * discarded): it needs nothing more, and its advice is not «do it again».
   */
  resolved: { at: string; by: string | null; resolution: 'accepted' | 'discarded' } | null
}

export interface Review {
  conflicts: ReviewConflict[]
  quarantined: ReviewQuarantine[]
  rejected: ReviewRejection[]
  /** Pending (conflicts not reviewed, quarantine not resolved): what the screen counts. */
  pending: number
  can_discard: boolean
}

const parse = (text: unknown): Record<string, unknown> | null => {
  try {
    const v = JSON.parse(String(text))
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null
  } catch {
    return null
  }
}
const str = (v: unknown) => (typeof v === 'string' ? v : null)

export async function reviewRoutes(app: FastifyInstance, o: PrintingOptions) {
  const { db, restaurantId, access, audit } = o
  const clock = o.clock ?? (() => new Date().toISOString())
  const { connectionOf, withDevice, invalidData, who } = deviceGuards(access)

  const userName = (id: unknown) =>
    typeof id === 'string'
      ? str(
          db
            .prepare('SELECT name FROM users WHERE restaurant_id = ? AND id = ?')
            .get(restaurantId, id)?.name,
        )
      : null
  const deviceName = (id: unknown) =>
    typeof id === 'string'
      ? str(
          db
            .prepare('SELECT name FROM devices WHERE restaurant_id = ? AND id = ?')
            .get(restaurantId, id)?.name,
        )
      : null

  /**
   * Who reviewed that conflict, from its `ActionAudited`: an event can carry several conflicts (one
   * per type, migration 0011), and the audit's detail names which one.
   */
  const reviewer = (eventId: string, conflictType: string) =>
    userName(
      db
        .prepare(
          `SELECT user_id FROM events WHERE restaurant_id = ? AND type = 'ActionAudited'
             AND json_extract(data, '$.action') = 'conflict_reviewed'
             AND json_extract(data, '$.target_id') = ? AND json_extract(data, '$.detail') = ?
           ORDER BY sequence DESC LIMIT 1`,
        )
        .get(restaurantId, eventId, conflictType)?.user_id,
    )

  /**
   * How the register close settled each held payment, by the target its audit names
   * (`rescueTarget`): read once per list, the latest audit of each one.
   */
  const settlements = () => {
    const byTarget = new Map<string, { at: string; userId: unknown; accepted: boolean }>()
    for (const a of db
      .prepare(
        `SELECT user_id, received_at, json_extract(data, '$.action') AS action,
           json_extract(data, '$.target_id') AS target
         FROM events WHERE restaurant_id = ? AND type = 'ActionAudited'
           AND json_extract(data, '$.action') IN ('held_payment_recorded', 'held_payment_discarded')
         ORDER BY sequence`,
      )
      .all(restaurantId))
      byTarget.set(String(a.target), {
        at: String(a.received_at),
        userId: a.user_id,
        accepted: a.action === 'held_payment_recorded',
      })
    return byTarget
  }

  const build = (): Omit<Review, 'can_discard'> => {
    const store = new SqliteStore(db, restaurantId)
    const orders = new Map<string, OrderState | null>()
    const orderOf = (id: string | null): OrderState | null => {
      if (!id) return null
      if (!orders.has(id)) {
        let state: OrderState | null = null
        try {
          state = rebuild(store.aggregateEvents(id) as ApplicableEvent[], id)
        } catch {
          state = null
        }
        orders.set(id, state)
      }
      return orders.get(id) ?? null
    }
    const since = new Date(Date.parse(clock()) - SETTLED_DAYS * 86_400_000).toISOString()
    /** The opening of an order put aside, when the PC has no order with that id. */
    const openedOf = (id: string | null): ReviewEntry['opened'] => {
      if (!id || orderOf(id)) return null
      const row = db
        .prepare(
          `SELECT content FROM quarantined_events
           WHERE restaurant_id = ? AND json_valid(content)
             AND json_extract(content, '$.type') = 'OrderOpened'
             AND json_extract(content, '$.aggregate_id') = ?
           LIMIT 1`,
        )
        .get(restaurantId, id)
      const d = parse(row?.content)?.data
      if (!d || typeof d !== 'object') return null
      const data = d as Record<string, unknown>
      return { table_id: str(data.table_id), channel: str(data.channel) }
    }
    /** What every entry has, from the event's content. */
    const entry = (eventId: string, content: Record<string, unknown> | null, at: string) => {
      const orderId =
        content?.aggregate_type === 'order' || content?.aggregate_type === undefined
          ? str(content?.aggregate_id)
          : null
      return {
        event_id: eventId,
        type: str(content?.type),
        order_id: orderId,
        order: orderOf(orderId),
        opened: openedOf(orderId),
        event: shown(content),
        user_name: userName(content?.user_id),
        device_name: deviceName(content?.device_id),
        at,
      }
    }

    const conflicts: ReviewConflict[] = db
      .prepare(
        `SELECT id, type, event_id, aggregate_id, description, detected_at, resolved_at
         FROM conflicts WHERE restaurant_id = ? AND (resolved_at IS NULL OR resolved_at >= ?)
         ORDER BY resolved_at IS NOT NULL, detected_at DESC, event_id LIMIT ?`,
      )
      .all(restaurantId, since, LIMIT)
      .map((r) => {
        const eventId = String(r.event_id)
        const stored = store.byId(eventId)?.event
        const content = stored ? (stored as unknown as Record<string, unknown>) : null
        const base = entry(eventId, content, String(r.detected_at))
        return {
          ...base,
          order_id: String(r.aggregate_id),
          order: orderOf(String(r.aggregate_id)),
          id: String(r.id),
          conflict: String(r.type),
          description: String(r.description),
          unapplied: stored?.unapplied === true,
          reviewed:
            r.resolved_at === null
              ? null
              : { at: String(r.resolved_at), by: reviewer(eventId, String(r.type)) },
        }
      })

    const settled = settlements()
    const resolutionOf = (target: string): ReviewRejection['resolved'] => {
      const a = settled.get(target)
      return a
        ? { at: a.at, by: userName(a.userId), resolution: a.accepted ? 'accepted' : 'discarded' }
        : null
    }
    // Settled at the register close and cut short before marking it here: marked now from its
    // audit, before the list's window and limit are applied.
    for (const q of db
      .prepare(
        `SELECT event_id, content FROM quarantined_events
         WHERE restaurant_id = ? AND resolved_at IS NULL AND json_valid(content)
           AND json_extract(content, '$.type') IN ('PaymentRecorded', 'PaymentVoided', 'RefundRecorded')`,
      )
      .all(restaurantId)) {
      const a = settled.get(rescueTarget(String(q.event_id), String(q.content)))
      if (a)
        db.prepare(
          `UPDATE quarantined_events SET resolved_at = ?, resolved_by = ?, resolution = ?
           WHERE restaurant_id = ? AND event_id = ? AND resolved_at IS NULL`,
        ).run(
          a.at,
          typeof a.userId === 'string' ? a.userId : null,
          a.accepted ? 'accepted' : 'discarded',
          restaurantId,
          String(q.event_id),
        )
    }

    const quarantined: ReviewQuarantine[] = db
      .prepare(
        `SELECT event_id, device_id, reason, content, received_at, resolved_at, resolved_by, resolution
         FROM quarantined_events
         WHERE restaurant_id = ? AND (resolved_at IS NULL OR resolved_at >= ?)
         ORDER BY resolved_at IS NOT NULL, received_at DESC, event_id LIMIT ?`,
      )
      .all(restaurantId, since, LIMIT)
      .map((r) => {
        const content = parse(r.content)
        const base = entry(String(r.event_id), content, String(r.received_at))
        const money = CHARGE_TYPES.includes(String(content?.type))
        return {
          ...base,
          device_name: deviceName(r.device_id) ?? base.device_name,
          reason: String(r.reason),
          money,
          resolved:
            r.resolved_at === null
              ? null
              : {
                  at: String(r.resolved_at),
                  by: userName(r.resolved_by),
                  resolution: String(r.resolution),
                },
        }
      })

    // The same event rejected again (resent with other content): the latest is enough. One that
    // the PC took later (a resend that was valid) is not listed.
    const rows = db
      .prepare(
        `SELECT r.event_id, r.device_id, r.reason, r.content, r.received_at
         FROM rejected_events r
         WHERE r.restaurant_id = ? AND r.received_at >= ?
           AND r.reason NOT IN (${SETTLED_REASONS.map((x) => `'${x}'`).join(', ')})
           AND NOT EXISTS (SELECT 1 FROM events e WHERE e.restaurant_id = r.restaurant_id AND e.id = r.event_id)
         ORDER BY r.received_at DESC, r.event_id LIMIT ?`,
      )
      .all(restaurantId, since, LIMIT)
    // Money held at the register close: a rescue the hub refused is rejected with the rescue's id
    // (`rescueEventId` of the held one); it is the same money as its held event, settled with it.
    // Every held copy counts, also one older than the list's window.
    const heldOf = new Map<string, string>()
    for (const h of db
      .prepare(
        `SELECT event_id, content FROM quarantined_events WHERE restaurant_id = ? AND json_valid(content)
           AND json_extract(content, '$.type') IN ('PaymentRecorded', 'PaymentVoided', 'RefundRecorded')
         UNION
         SELECT event_id, content FROM rejected_events WHERE restaurant_id = ? AND json_valid(content)
           AND json_extract(content, '$.type') IN ('PaymentRecorded', 'PaymentVoided', 'RefundRecorded')`,
      )
      .all(restaurantId, restaurantId)) {
      const id = String(h.event_id)
      const content = String(h.content)
      heldOf.set(rescueIdOf(id, content), rescueTarget(id, content))
    }
    const seen = new Set<string>()
    const rejected: ReviewRejection[] = []
    for (const r of rows) {
      const id = String(r.event_id)
      if (seen.has(id)) continue
      seen.add(id)
      const content = parse(r.content)
      const base = entry(id, content, String(r.received_at))
      const money = CHARGE_TYPES.includes(String(content?.type))
      rejected.push({
        ...base,
        device_name: deviceName(r.device_id) ?? base.device_name,
        reason: String(r.reason),
        resolved: money
          ? resolutionOf(heldOf.get(id) ?? rescueTarget(id, String(r.content)))
          : null,
      })
    }

    const pending =
      conflicts.filter((c) => c.reviewed === null).length +
      quarantined.filter((q) => q.resolved === null).length
    return { conflicts, quarantined, rejected, pending }
  }

  /** Whether that session also has one of those permissions (without answering an error). */
  const has = (
    req: Parameters<typeof connectionOf>[0],
    session: { session_id: string; secret: string },
    permissions: Permission[],
  ) => {
    const connection = connectionOf(req)
    return (
      connection !== null &&
      permissions.some(
        (p) =>
          access.userWithPermission(
            connection,
            { sessionId: session.session_id, secret: session.secret },
            p,
          ).ok,
      )
    )
  }

  app.post('/api/review', withDevice, async (req, reply) => {
    const body = Session.safeParse(req.body)
    if (!body.success) return invalidData(reply)
    if (!who(req, reply, body.data, REVIEW_PERMISSIONS)) return reply
    return { ...build(), can_discard: has(req, body.data, DISCARD_PERMISSIONS) }
  })

  // A conflict marked as reviewed: it leaves the pending list (and what it did stays as it was).
  app.post('/api/review/conflicts/reviewed', withDevice, async (req, reply) => {
    const body = Session.extend({ conflict_id: Id }).safeParse(req.body)
    if (!body.success) return invalidData(reply)
    const author = who(req, reply, body.data, REVIEW_PERMISSIONS)
    if (!author) return reply
    const row = db
      .prepare('SELECT event_id, type FROM conflicts WHERE restaurant_id = ? AND id = ?')
      .get(restaurantId, body.data.conflict_id)
    if (!row) return reply.code(404).send({ error: 'not_found', message: 'Ese aviso ya no está' })
    const r = db
      .prepare(
        `UPDATE conflicts SET resolved_at = ?, resolution = 'reviewed'
         WHERE restaurant_id = ? AND id = ? AND resolved_at IS NULL`,
      )
      .run(clock(), restaurantId, body.data.conflict_id)
    if (Number(r.changes) === 0)
      return reply
        .code(409)
        .send({ error: 'already_reviewed', message: 'Alguien ya lo marcó como revisado' })
    recordAudit(audit, () =>
      auditedAction(
        'conflict_reviewed',
        { ...author, sessionId: body.data.session_id, secret: body.data.secret },
        { id: String(row.event_id), detail: String(row.type) },
        clock(),
      ),
    )
    return reply.code(204).send()
  })

  // An event in quarantine discarded: it was never applied and now it is not reviewed again. A money
  // event is not discarded here: the register close shows it and asks to explain it (docs/DINERO.md).
  app.post('/api/review/quarantine/discard', withDevice, async (req, reply) => {
    const body = Session.extend({ event_id: Id }).safeParse(req.body)
    if (!body.success) return invalidData(reply)
    const author = who(req, reply, body.data, DISCARD_PERMISSIONS)
    if (!author) return reply
    const row = db
      .prepare(
        'SELECT content, resolved_at FROM quarantined_events WHERE restaurant_id = ? AND event_id = ?',
      )
      .get(restaurantId, body.data.event_id)
    if (!row) return reply.code(404).send({ error: 'not_found', message: 'Ese cambio ya no está' })
    const type = str(parse(row.content)?.type)
    if (type !== null && CHARGE_TYPES.includes(type))
      return reply.code(409).send({
        error: 'money_event',
        message: 'Un cobro apartado se revisa al cerrar la caja: no se descarta aquí',
      })
    const r = db
      .prepare(
        `UPDATE quarantined_events SET resolved_at = ?, resolved_by = ?, resolution = 'discarded'
         WHERE restaurant_id = ? AND event_id = ? AND resolved_at IS NULL`,
      )
      .run(clock(), author.userId, restaurantId, body.data.event_id)
    if (Number(r.changes) === 0)
      return reply.code(409).send({ error: 'already_resolved', message: 'Alguien ya lo revisó' })
    // Final: if the device sends it again (it lost the answer, or its session is valid again), the
    // hub's first check finds this rejection and never applies it.
    rejectDiscarded(db, restaurantId, body.data.event_id, row.content, clock())
    recordAudit(audit, () =>
      auditedAction(
        'quarantine_discarded',
        { ...author, sessionId: body.data.session_id, secret: body.data.secret },
        { id: body.data.event_id, detail: type },
        clock(),
      ),
    )
    return reply.code(204).send()
  })
}
