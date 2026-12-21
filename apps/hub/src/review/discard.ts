import type { SqliteDatabase } from '@pos/db'
import { eventFingerprint } from '@pos/sync'

/** The reason a resend of a discarded event gets: discarding is final (it is never applied). */
export const DISCARDED_REASON = 'discarded'
/**
 * The reason a resend of a held payment gets once the register close recorded it again (under
 * another id): answered before the order rules, it is never saved as a second, unapplied copy.
 */
export const RECORDED_REASON = 'recorded_at_close'
/** Rejections the hub writes for a copy settled by hand: they are not held money nor «not taken». */
export const SETTLED_REASONS = [DISCARDED_REASON, RECORDED_REASON] as const

/**
 * Makes the discard of an event in quarantine final: a rejection with its fingerprint, so if the
 * device sends it again (it lost the answer, or its session or permission is valid again) the
 * hub's first check (idempotency) finds it and never applies it. Used by «Para revisar» and by the
 * register close (a held payment discarded). Content that is not an event object has no
 * fingerprint the hub would match: nothing to save.
 */
export function rejectDiscarded(
  db: SqliteDatabase,
  restaurantId: string,
  eventId: string,
  content: unknown,
  at: string,
): void {
  rejectSettled(db, restaurantId, eventId, content, at, DISCARDED_REASON)
}

/** `rejectDiscarded` with the reason of how it was settled (`SETTLED_REASONS`). */
export function rejectSettled(
  db: SqliteDatabase,
  restaurantId: string,
  eventId: string,
  content: unknown,
  at: string,
  reason: (typeof SETTLED_REASONS)[number],
): void {
  let raw: unknown
  try {
    raw = JSON.parse(String(content))
  } catch {
    return
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return
  const hash = eventFingerprint(raw)
  db.prepare(
    `INSERT INTO rejected_events (restaurant_id, event_id, device_id, reason, content, content_hash, received_at)
     SELECT ?, ?, device_id, ?, content, ?, ? FROM quarantined_events
     WHERE restaurant_id = ? AND event_id = ?
       AND NOT EXISTS (SELECT 1 FROM rejected_events
         WHERE restaurant_id = ? AND event_id = ? AND content_hash = ?)
       -- Already taken (sent again with a valid session): its confirmation stays the answer.
       AND NOT EXISTS (SELECT 1 FROM events WHERE restaurant_id = ? AND id = ?)`,
  ).run(
    restaurantId,
    eventId,
    reason,
    hash,
    at,
    restaurantId,
    eventId,
    restaurantId,
    eventId,
    hash,
    restaurantId,
    eventId,
  )
}
