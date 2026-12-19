import { rebuild } from '@pos/core'
import { type LocalEvent, ordersOf } from '@pos/sync'
import { isCurrent } from '@pos/sync/views'

// Joining another waiter's table needs nothing from them (owner's decision, closing of phase 1):
// they get a notice instead, «Tu mesa 5 se juntó con la 7 de Ana». Computed from the confirmed
// joins this device has.

export interface JoinNotice {
  eventId: string
  /** Who joined it. */
  byUserId: string
  /** The waiter of the order that was joined (the one who gets the notice). */
  sourceWaiterId: string
  sourceTableId: string | null
  targetOrderId: string
  targetTableId: string | null
}

export function joinNotices(locals: readonly LocalEvent[]): JoinNotice[] {
  const joins = locals.filter(
    (l) => l.status === 'confirmed' && l.event.type === 'OrdersMerged' && !l.event.unapplied,
  )
  if (joins.length === 0) return []
  // Only the orders the joins name, indexed once (review: not the whole history per join).
  const wanted = new Set(
    joins.flatMap(({ event: e }) =>
      e.type === 'OrdersMerged' ? [e.aggregate_id, e.data.source_order_id] : [],
    ),
  )
  const byOrder = new Map<string, LocalEvent[]>()
  for (const l of locals) {
    if (!isCurrent(l)) continue
    for (const id of ordersOf(l.event)) {
      if (!wanted.has(id)) continue
      const list = byOrder.get(id)
      if (list) list.push(l)
      else byOrder.set(id, [l])
    }
  }
  /** The order as it was right before the join (its table and waiter). */
  const before = (orderId: string, sequence: number) =>
    rebuild(
      (byOrder.get(orderId) ?? [])
        .filter((l) => (l.event.sequence ?? Infinity) < sequence)
        .map((l) => l.event),
      orderId,
    )
  return joins.flatMap(({ event: e }) => {
    if (e.type !== 'OrdersMerged') return []
    const sequence = e.sequence ?? 0
    const source = before(e.data.source_order_id, sequence)
    const target = before(e.aggregate_id, sequence)
    if (!source) return []
    return [
      {
        eventId: e.id,
        byUserId: e.user_id,
        sourceWaiterId: source.assignedWaiterId,
        sourceTableId: source.tableId,
        targetOrderId: e.aggregate_id,
        targetTableId: target?.tableId ?? null,
      },
    ]
  })
}
