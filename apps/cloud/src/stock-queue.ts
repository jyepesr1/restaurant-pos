import { type OrderEventType, STOCK_EVENTS } from '@pos/core'
import type { Sql } from './sql'

// The note of which orders may have moved the stock (`stock_queue`, task 2.3): all that receiving
// events does about the inventory. `consumption.ts` reads it afterwards.

/** A location of a restaurant. */
export interface Place {
  restaurantId: string
  locationId: string
}

/**
 * Notes the orders whose stock the events just stored can change, if the restaurant has its
 * inventory on: the ones that send, change, void or cancel, and any other that arrives after one
 * of those although it happened before (it may be what was missing). One statement, only adding
 * rows: it waits for nobody. Returns whether it noted any.
 */
export async function noteOrders(
  tx: Sql,
  place: Place,
  stored: readonly { row: Record<string, unknown>; aggregates: readonly string[] }[],
  now: string,
): Promise<boolean> {
  const orders = stored
    .filter((v) => v.row.aggregate_type === 'order')
    .flatMap((v) =>
      v.aggregates.map((order_id) => ({
        order_id,
        sequence: v.row.hub_sequence,
        moves: STOCK_EVENTS.includes(v.row.type as OrderEventType),
      })),
    )
  if (orders.length === 0) return false
  const rows = await tx.query(
    `INSERT INTO stock_queue (restaurant_id, location_id, order_id, added_at, retry_at)
     SELECT DISTINCT $1, $2, x.order_id, $4::timestamptz, $4::timestamptz
     FROM jsonb_to_recordset($3::jsonb) AS x (order_id text, sequence bigint, moves boolean)
     WHERE EXISTS (SELECT 1 FROM records s WHERE s.restaurant_id = $1
         AND s.entity = 'inventory_settings' AND s.content->>'enabled' = '1')
       AND (x.moves OR EXISTS (
         SELECT 1 FROM event_aggregates a
         JOIN events e ON e.restaurant_id = a.restaurant_id AND e.id = a.event_id
         WHERE a.restaurant_id = $1 AND a.aggregate_id = x.order_id
           AND a.hub_sequence >= x.sequence AND e.type = ANY($5::text[])))
     RETURNING id`,
    [place.restaurantId, place.locationId, JSON.stringify(orders), now, STOCK_EVENTS],
  )
  return rows.length > 0
}
