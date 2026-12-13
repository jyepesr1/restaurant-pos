import type { OrderEvent } from '@pos/core'
import { type AuthenticatedHub, aggregatesOf, inRestaurant } from './cloud'
import { openOrderEvents, orderClosure } from './live'
import { openShiftIds } from './register'
import { bySequence, locationScopes, scopeFilter } from './reports'
import type { Sql } from './sql'

// What a new register PC downloads to operate without internet (task 1.12, ADR-018; owner's
// decision of 13-dec-2026): the history is consulted online (the panel), so only what would stop the
// floor if the internet dropped comes down. That is every event of
//   - the open orders (and of the orders their events touch: moved dishes, merged tables);
//   - the open register shifts, from the business day each one was opened (charges and the Z);
//   - the business days from `from_day` on (the day's numbering and today's reports);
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

/**
 * A page of the events a new hub needs, after the hub sequence `after`. Each page computes the set
 * again (the same while the new hub uploads nothing), so it is cheap to resume after a cut.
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
      const found = new Map<string, OrderEvent>()
      for (const e of (await openOrderEvents(tx, live, BEGINNING)).events) found.set(e.id, e)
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
      const f = scopeFilter(live, 4)
      const windowFrom = async (day: string) =>
        (
          await tx.query<{ content: unknown }>(
            `SELECT e.content FROM events e
             WHERE e.restaurant_id = $1 AND e.hub_id = ANY($2::text[]) AND e.business_day >= $3::date${f.sql}`,
            [hub.restaurantId, live.hubIds, day, ...f.params],
          )
        ).map((r) => r.content as OrderEvent)
      // The window goes back until every shift it touches is whole (a few rounds at most).
      let from = fromDay
      const opened = await openingDay(shifts)
      if (opened && opened < from) from = opened
      let window = await windowFrom(from)
      for (let round = 0; round < 10; round++) {
        const touched = new Set<string>()
        for (const e of window) {
          if (e.aggregate_type === 'register_shift') touched.add(e.aggregate_id)
          const shift = (e.data as { register_shift_id?: unknown }).register_shift_id
          if (typeof shift === 'string') touched.add(shift)
        }
        const earliest = await openingDay([...touched])
        if (!earliest || earliest >= from) break
        from = earliest
        window = await windowFrom(from)
      }
      for (const e of window) found.set(e.id, e)
      // Every order the window touches, whole.
      const orders = new Set<string>()
      for (const e of window)
        if (e.aggregate_type === 'order') for (const id of aggregatesOf(e)) orders.add(id)
      for (const e of (await orderClosure(tx, live, [...orders])).events) found.set(e.id, e)
      const all = [...found.values()].filter((e) => e.sequence > after).sort(bySequence)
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
