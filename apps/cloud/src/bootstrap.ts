import type { OrderEvent } from '@pos/core'
import { type AuthenticatedHub, inRestaurant } from './cloud'
import { candidates } from './live'
import { openShiftIds } from './register'
import { locationScopes, type Scope, scopeFilter } from './reports'
import type { Sql } from './sql'

// What a new register PC downloads to operate without internet (task 1.12, ADR-018; owner's
// decision of 13-dec-2026): the history is consulted online (the panel), so only what would stop the
// floor if the internet dropped comes down. That is every event of
//   - the open orders (and of the orders their events touch: moved dishes, merged tables);
//   - the open register shifts, from the business day each one was opened (charges and the Z);
//   - the business days from `from_day` on (the day's numbering and today's reports);
//   - what still stands from before the window: a table's reservation or dirty mark, and a product
//     sold out, made days ago with nothing since that took it off (`standingEvents`);
// closed over what those need: a shift touched in the window brings its days from its opening (a
// close at 6:30 of a shift opened the day before), and an order touched in the window brings all
// its events (a payment voided today that was charged last week, a reopened check's first close).
// Then the reports and the register give the same as on the old PC from `history_from` on.
// In the hub's order, from the location's chain of hubs (the live scope: the active hub and the
// revoked ones up to where the new one goes on).

/** The earliest business day anything counts from (also «all of them» for open orders). */
const BEGINNING = '2000-01-01'
/** Events per page. */
export const BOOTSTRAP_PAGE = 1000

export interface BootstrapPage {
  events: OrderEvent[]
  /** From this business day on, the new hub has every event: its reports are whole from here. */
  history_from: string
  /** The sequence to ask after for the next page; null if this was the last one. */
  next_after: number | null
}

/** An id as the hub writes them (the cloud does not validate the content of what it keeps). */
const ULID = '^[0-9A-HJKMNP-TV-Z]{26}$'

/** An event the hub saved without applying it (task 1.7b): it marked nothing. */
const APPLIED = (alias: string) => `(${alias}.content ->> 'unapplied') IS DISTINCT FROM 'true'`

/**
 * The events from any day that still decide something on the floor, as the devices fold them
 * (`tableMarks` and `soldOutIds` of @pos/sync and the app): the last reservation or dirty mark of
 * each table that nothing after took off (someone sat at it, it was cleaned, the reservation was
 * canceled), and the last «agotado» of each product or variant if it is still sold out. A
 * reservation made days before used not to reach a register PC reinstalled from the cloud
 * (pending from «Salón y cocina»), nor a product sold out last week.
 */
export async function standingEvents(
  tx: Sql,
  restaurantId: string,
  live: Scope,
): Promise<string[]> {
  const f = scopeFilter(live, 3)
  const c = scopeFilter(live, 3, 'c')
  const marks = await tx.query<{ id: string }>(
    `SELECT s.id FROM (
       SELECT DISTINCT ON (e.content #>> '{data,table_id}')
              e.id, e.type, e.hub_sequence, e.content #>> '{data,table_id}' AS table_id
       FROM events e
       WHERE e.restaurant_id = $1 AND e.hub_id = ANY($2::text[])
         AND e.type IN ('TableReserved', 'TableMarkedDirty') AND ${APPLIED('e')}${f.sql}
       ORDER BY e.content #>> '{data,table_id}', e.hub_sequence DESC
     ) s
     WHERE NOT EXISTS (
       SELECT 1 FROM events c
       WHERE c.restaurant_id = $1 AND c.hub_id = ANY($2::text[]) AND c.hub_sequence > s.hub_sequence
         AND ${APPLIED('c')}${c.sql}
         AND ((c.type = 'OrderOpened' AND c.content #>> '{data,table_id}' = s.table_id)
           OR (c.type = 'OrderMovedTable' AND c.content #>> '{data,target_table_id}' = s.table_id)
           OR (c.type = 'TablesMerged' AND jsonb_typeof(c.content #> '{data,table_ids}') = 'array'
               AND (c.content #> '{data,table_ids}') ? s.table_id)
           OR (c.type = 'TableCleaned' AND s.type = 'TableMarkedDirty'
               AND c.content #>> '{data,table_id}' = s.table_id)
           OR (c.type = 'TableReservationCanceled' AND s.type = 'TableReserved'
               AND c.content #>> '{data,table_id}' = s.table_id)))`,
    [restaurantId, live.hubIds, ...f.params],
  )
  const soldOut = await tx.query<{ id: string; type: string }>(
    `SELECT DISTINCT ON (e.aggregate_id, coalesce(e.content #>> '{data,variant_id}', ''))
            e.id, e.type
     FROM events e
     WHERE e.restaurant_id = $1 AND e.hub_id = ANY($2::text[])
       AND e.type IN ('ProductSoldOut', 'ProductAvailable')${f.sql}
     ORDER BY e.aggregate_id, coalesce(e.content #>> '{data,variant_id}', ''), e.hub_sequence DESC`,
    [restaurantId, live.hubIds, ...f.params],
  )
  return [
    ...marks.map((r) => r.id),
    ...soldOut.filter((r) => r.type === 'ProductSoldOut').map((r) => r.id),
  ]
}

/**
 * A page of the events a new hub needs, after the hub sequence `after`. What is in the set is
 * decided in SQL (the window's first day, and the orders reachable from the open ones and from the
 * window's), and only the page's events are read whole (pending item of 1.12): a page costs the
 * same at the start or at the end of a long download. The set is the same while the new hub
 * uploads nothing, so it is cheap to resume after a cut.
 */
export async function bootstrapEvents(
  sql: Sql,
  hub: AuthenticatedHub,
  fromDay: string,
  after: number,
  limit = BOOTSTRAP_PAGE,
): Promise<BootstrapPage> {
  return inRestaurant(
    sql,
    hub.restaurantId,
    async (tx) => {
      const { live } = await locationScopes(tx, hub.restaurantId, hub.locationId)
      if (live.hubIds.length === 0) return { events: [], history_from: fromDay, next_after: null }
      const base = [hub.restaurantId, live.hubIds] as const
      // The open shifts take the day back to when each one was opened.
      const shifts = await openShiftIds(tx, live, BEGINNING)
      const openingDay = async (ids: readonly string[]) => {
        if (ids.length === 0) return null
        const [row] = await tx.query<{ day: unknown }>(
          `SELECT min(business_day)::text AS day FROM events
           WHERE restaurant_id = $1 AND type = 'ShiftOpened' AND aggregate_id = ANY($2::text[])`,
          [hub.restaurantId, ids],
        )
        return typeof row?.day === 'string' ? row.day : null
      }
      /** The shifts the window's events touch: their own, and those their charges name. */
      const touchedShifts = async (day: string) => {
        const f = scopeFilter(live, 4)
        const rows = await tx.query<{ id: string }>(
          `SELECT DISTINCT CASE WHEN e.aggregate_type = 'register_shift' THEN e.aggregate_id
                                ELSE e.content #>> '{data,register_shift_id}' END AS id
           FROM events e
           WHERE e.restaurant_id = $1 AND e.hub_id = ANY($2::text[]) AND e.business_day >= $3::date
             AND (e.aggregate_type = 'register_shift'
                  OR jsonb_typeof(e.content #> '{data,register_shift_id}') = 'string')${f.sql}`,
          [...base, day, ...f.params],
        )
        return rows.map((r) => r.id)
      }
      // The window goes back until every shift it touches is whole (a few rounds at most).
      let from = fromDay
      const opened = await openingDay(shifts)
      if (opened && opened < from) from = opened
      for (let round = 0; round < 10; round++) {
        const earliest = await openingDay(await touchedShifts(from))
        if (!earliest || earliest >= from) break
        from = earliest
      }
      // The orders: the open ones and those the window's events touch, then every order their
      // events reach (moved dishes, merged tables), as `orderClosure` follows them.
      const open = await candidates(tx, live, BEGINNING)
      const standing = await standingEvents(tx, hub.restaurantId, live)
      const f = scopeFilter(live, 7)
      const page = await tx.query<{ content: unknown }>(
        `WITH RECURSIVE start(id) AS (
           SELECT unnest($4::text[])
           UNION
           SELECT a.aggregate_id FROM events e
           JOIN event_aggregates a ON a.restaurant_id = e.restaurant_id AND a.event_id = e.id
           WHERE e.restaurant_id = $1 AND e.hub_id = ANY($2::text[]) AND e.business_day >= $3::date
             AND e.aggregate_type = 'order'${f.sql}
         ),
         reach(id) AS (
           SELECT id FROM start
           UNION
           SELECT x.id FROM reach r
           JOIN event_aggregates a
             ON a.restaurant_id = $1 AND a.aggregate_id = r.id AND a.hub_id = ANY($2::text[])
           JOIN events e ON e.restaurant_id = $1 AND e.id = a.event_id AND e.aggregate_type = 'order'
           CROSS JOIN LATERAL (
             SELECT e.aggregate_id
             UNION SELECT v #>> '{}' FROM jsonb_array_elements(
               CASE WHEN jsonb_typeof(e.content -> 'related') = 'array'
                    THEN e.content -> 'related' ELSE '[]' END) v
             UNION SELECT v #>> '{}' FROM jsonb_array_elements(
               CASE WHEN jsonb_typeof(e.content -> 'affects') = 'array'
                    THEN e.content -> 'affects' ELSE '[]' END) v
           ) x (id)
           WHERE x.id ~ '${ULID}'${f.sql}
         )
         SELECT e.content FROM events e
         WHERE e.restaurant_id = $1 AND e.hub_id = ANY($2::text[]) AND e.hub_sequence > $5::bigint
           AND (e.business_day >= $3::date
                OR e.id = ANY($6::text[])
                OR (e.aggregate_type = 'order' AND e.id IN (
                      SELECT a.event_id FROM event_aggregates a
                      WHERE a.restaurant_id = $1 AND a.hub_id = ANY($2::text[])
                        AND a.aggregate_id IN (SELECT id FROM reach))))${f.sql}
         ORDER BY e.hub_sequence
         LIMIT ${Math.max(1, Math.trunc(limit)) + 1}`,
        [...base, from, open, after, standing, ...f.params],
      )
      const all = page.map((r) => r.content as OrderEvent)
      // Pages go on from the last sequence: two events with the same one at the edge would leave
      // one out. As when computing a report (`CloudStore.add`), that location's history is not
      // downloaded (the lookahead row counts too).
      for (let i = 1; i < all.length; i++)
        if (all[i]?.sequence === all[i - 1]?.sequence)
          throw new Error(
            `Dos eventos distintos (${all[i - 1]?.id} y ${all[i]?.id}) tienen la misma secuencia ${all[i]?.sequence} en la sede: no se baja la historia`,
          )
      const events = all.slice(0, limit)
      const last = events.at(-1)
      return {
        events,
        history_from: from,
        next_after: all.length > limit && last ? last.sequence : null,
      }
    },
    { readOnly: true },
  )
}
