import { type AuditedAction, type NewEvent, newId, signEvent } from '@pos/core'

// Sensitive actions without an event of their own (task «Caja y dinero»): reprinting a Z report,
// opening the drawer from «Probar el cajón», discarding a ticket that did not print. The hub route
// that does the action records `ActionAudited` with whoever asked (their session signs it), and
// it travels like any event: to the devices and to the cloud.

/** Who asked for the action: what the route's session check gives, plus the session. */
export interface AuditAuthor {
  userId: string
  deviceId: string
  sessionId: string
  secret: string
}

/** Records the event (the floor saves it and tells the devices). */
export type Audit = (event: NewEvent) => void

/** The `ActionAudited` event of that action, signed with the session of whoever asked. */
export function auditedAction(
  action: AuditedAction,
  author: AuditAuthor,
  target: { id: string | null; detail?: string | null },
  now: string,
): NewEvent {
  const event = {
    id: newId(),
    type: 'ActionAudited',
    schema_version: 1,
    aggregate_type: 'system',
    aggregate_id: newId(),
    related: [],
    data: { action, target_id: target.id, detail: target.detail?.slice(0, 200) ?? null },
    session_id: author.sessionId,
    user_id: author.userId,
    device_id: author.deviceId,
    authorization_id: null,
    reason: null,
    device_time: now,
    hub_estimated_time: now,
    base_sequence: 0,
  } as NewEvent
  return { ...event, signature: signEvent(event, author.secret) } as NewEvent
}

/**
 * Records the audited action without holding up the one that was done: if saving it fails, it is
 * reported to `onFailure` (the log) and the route answers as usual.
 */
export function recordAudit(
  audit: Audit | undefined,
  event: () => NewEvent,
  onFailure: (error: unknown) => void = (error) =>
    console.error('Could not record an audited action:', error),
) {
  if (!audit) return
  try {
    audit(event())
  } catch (error) {
    onFailure(error)
  }
}
