import { type OrderEventType, STOCK_EVENTS } from '@pos/core'
import type { Sql } from './sql'

// The note of which orders may have moved the stock (`stock_queue`, task 2.3): all that receiving
// events does about the inventory. `consumption.ts` reads it afterwards.

/** A location of a restaurant. */
export interface Place {
  restaurantId: string
  locationId: string
}

/** The note of an order left out for its time, though it arrived later: only the panel reads it. */
export const EARLIER = 'before_activation'

interface StoredRow {
  row: Record<string, unknown>
  aggregates: readonly string[]
}

/**
 * They only change the stock of a line that was charged without being sent, once its order is open
 * again (`orderMovements`): on an order being taken they come one after another, for nothing.
 */
const EDITS: readonly OrderEventType[] = ['ItemChanged', 'ItemRemoved']
/** What puts an order in the case above; with a dish that came from another, it may be that one. */
const CHARGED: readonly OrderEventType[] = ['OrderClosed', 'ItemsMoved', 'OrdersMerged']
/** They say which line is which one's share, or whose: without them a void finds nothing. */
const CONNECTING: readonly OrderEventType[] = ['ItemSplit', 'ItemsMoved', 'OrdersMerged']
const ALWAYS: readonly OrderEventType[] = [
  ...STOCK_EVENTS.filter((t) => !EDITS.includes(t)),
  ...CONNECTING,
]

/**
 * Notes the orders whose stock the events just stored can change: the ones that send, charge,
 * change, void or cancel, the ones that divide or move dishes, and any other that arrives after
 * one of those although it happened before (it may be what was missing: also the reopening that
 * lets a dish be removed, which came first). One statement, only adding rows: it waits for nobody.
 * Returns whether it noted any.
 *
 * With `shared` (two register PCs in use at the location) it notes every one: what the other PC is
 * storing at this very moment cannot be seen, so nothing says that this event is not the one
 * its order was missing.
 */
export async function noteOrders(
  tx: Sql,
  place: Place,
  stored: readonly StoredRow[],
  now: string,
  shared: boolean,
): Promise<boolean> {
  const orders = stored
    .filter((v) => v.row.aggregate_type === 'order')
    .flatMap((v) =>
      v.aggregates.map((order_id) => {
        const type = v.row.type as OrderEventType
        return {
          order_id,
          sequence: v.row.hub_sequence,
          always: shared || ALWAYS.includes(type),
          edits: EDITS.includes(type),
        }
      }),
    )
  if (orders.length === 0) return false
  const rows = await tx.query(
    `INSERT INTO stock_queue (restaurant_id, location_id, order_id, added_at, retry_at)
     SELECT DISTINCT $1, $2, x.order_id, $4::timestamptz, $4::timestamptz
     FROM jsonb_to_recordset($3::jsonb)
       AS x (order_id text, sequence bigint, always boolean, edits boolean)
     WHERE x.always OR EXISTS (
       SELECT 1 FROM event_aggregates a
       JOIN events e ON e.restaurant_id = a.restaurant_id AND e.id = a.event_id
       WHERE a.restaurant_id = $1 AND a.aggregate_id = x.order_id
         AND ((a.hub_sequence >= x.sequence AND e.type = ANY($5::text[]))
           OR (e.type = ANY($6::text[]) AND (x.edits OR EXISTS (
             SELECT 1 FROM event_aggregates b
             JOIN events l ON l.restaurant_id = b.restaurant_id AND l.id = b.event_id
             WHERE b.restaurant_id = $1 AND b.aggregate_id = x.order_id
               AND b.hub_sequence >= x.sequence AND l.type = ANY($7::text[]))))))
     RETURNING id`,
    [place.restaurantId, place.locationId, JSON.stringify(orders), now, ALWAYS, CHARGED, EDITS],
  )
  return rows.length > 0
}

/**
 * The events are stored but their orders could not be noted: it leaves from which of the hub's
 * numbers on, in the same transaction. `noteMissed` looks at all of those orders later.
 */
export async function missOrders(tx: Sql, hubId: string, stored: readonly StoredRow[]) {
  await tx.query(
    'UPDATE hubs SET stock_missed_from = least(stock_missed_from, $2::bigint) WHERE id = $1',
    [hubId, Math.min(...stored.map((v) => Number(v.row.hub_sequence)))],
  )
}

/** Whether some orders of the location were left without a note (`missOrders`). */
export async function hasMissed(tx: Sql, place: Place): Promise<boolean> {
  const rows = await tx.query(
    `SELECT 1 FROM hubs WHERE restaurant_id = $1 AND location_id = $2
       AND stock_missed_from IS NOT NULL LIMIT 1`,
    [place.restaurantId, place.locationId],
  )
  return rows.length > 0
}

/**
 * Notes every order with an event from the first one that was missed on: some were noted since,
 * and looking at an order again changes nothing. The hub's row is locked first, as storing events
 * does: a batch being stored now is seen here whole, or leaves its own mark after this one.
 */
export async function noteMissed(tx: Sql, place: Place, now: string): Promise<void> {
  const hubs = await tx.query<{ id: string; stock_missed_from: string }>(
    `SELECT id, stock_missed_from::text FROM hubs
     WHERE restaurant_id = $1 AND location_id = $2 AND stock_missed_from IS NOT NULL
     ORDER BY id FOR UPDATE`,
    [place.restaurantId, place.locationId],
  )
  for (const hub of hubs) {
    await tx.query(
      `INSERT INTO stock_queue (restaurant_id, location_id, order_id, added_at, retry_at)
       SELECT DISTINCT $1, $2, a.aggregate_id, $5::timestamptz, $5::timestamptz
       FROM events e
       JOIN event_aggregates a ON a.restaurant_id = e.restaurant_id AND a.event_id = e.id
       WHERE e.restaurant_id = $1 AND e.hub_id = $3 AND e.hub_sequence >= $4::bigint
         AND e.aggregate_type = 'order'`,
      [place.restaurantId, place.locationId, hub.id, hub.stock_missed_from, now],
    )
    await tx.query('UPDATE hubs SET stock_missed_from = NULL WHERE id = $1', [hub.id])
  }
}
