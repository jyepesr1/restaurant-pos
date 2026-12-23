import {
  type ConsumptionContext,
  moveStock,
  NoWarehouseError,
  type OrderEvent,
  type OrderMovement,
  orderMovements,
  RecipeBook,
  type RecordEntity,
  type RecordRow,
  recipeOf,
  STOCK_EVENTS,
  StockLimitError,
  type StoredEvent,
  stockTime,
  type TakenLine,
  warehouseOfStation,
} from '@pos/core'
import { inRestaurant } from './cloud'
import { type NewMovement, ORDER_SOURCE, saveMovements } from './inventory'
import { lockCounter, readRecords, type StoredRecord } from './records'
import type { Sql } from './sql'
import { EARLIER, hasMissed, noteMissed, type Place } from './stock-queue'

// What the orders take from the stock (task 2.3, ADR-022). Receiving events only leaves a note of
// which orders to look at (`stock_queue`), in the same transaction that stores them; this reads
// the notes afterwards, in its own transactions, and records the movements. So a mistake here
// never refuses nor delays an event, and what fails stays noted until it goes through.
//
// It never adds «what this event does»: it works out every movement the order should have from all
// its events (`orderMovements` of @pos/core) and records the difference with the ones it has. That
// is why doing it again, or with an event that arrives late or out of order, loses and repeats
// nothing.

// ── Settling ───────────────────────────────────────────────────────────────────────────────────

/** How much one go does: the rest stays noted for the next one. */
export interface SettleBudget {
  /** Orders per transaction: few enough to hold the restaurant's lock for a moment. */
  orders: number
  /** No new transaction after this long. `waitUntil` gives the Worker 30 s after its answer. */
  ms: number
}
export const SETTLE_BUDGET: SettleBudget = { orders: 100, ms: 20_000 }

/** The wait after the n-th failure: 1, 2, 4… minutes, up to six hours. */
export const retryDelayMs = (attempts: number) =>
  Math.min(2 ** Math.min(attempts - 1, 20), 6 * 60) * 60_000

/**
 * After failing this many times in a row (about a quarter of an hour), an order does not hold back
 * the counts of its location any more: whoever counts is told that it may be taken later.
 */
export const STUCK_ATTEMPTS = 5

interface Note {
  id: string
  order_id: string
}

const ordersOf = (notes: readonly Note[]) => new Set(notes.map((n) => n.order_id)).size

function byOrder(notes: readonly Note[]): Map<string, Note[]> {
  const out = new Map<string, Note[]>()
  for (const n of notes) out.set(n.order_id, [...(out.get(n.order_id) ?? []), n])
  return out
}

/** What went wrong, for the note: never a value of a row. */
function codeOf(e: unknown): string {
  if (e instanceof NoWarehouseError) return 'no_warehouse'
  if (e instanceof StockLimitError) return 'stock_limit'
  const { code, name } = (e ?? {}) as { code?: unknown; name?: unknown }
  return (typeof code === 'string' ? code : typeof name === 'string' ? name : 'unknown').slice(
    0,
    100,
  )
}

/**
 * Records what the noted orders of a location take. Several can run at once (two uploads in a
 * row, the panel): each transaction takes the restaurant's lock, so they go one after another and
 * each finds only what the others left. Returns how many orders it settled and how many failed.
 */
export async function settleStock(
  sql: Sql,
  place: Place,
  clock: () => Date = () => new Date(),
  budget: SettleBudget = SETTLE_BUDGET,
): Promise<{ settled: number; failed: number }> {
  const start = Date.now()
  const out = { settled: 0, failed: 0 }
  /** The orders to settle in this transaction: whole, with all their notes. */
  const settleSome = (tx: Sql, notes: readonly Note[]) => settleNotes(tx, place, notes, clock())
  /** Known in the first transaction: almost never is there any. */
  let missed: boolean | null = null
  while (Date.now() - start < budget.ms) {
    let notes: Note[] = []
    if (missed) {
      // If they still cannot be noted, the ones that are noted go on.
      await inRestaurant(sql, place.restaurantId, (tx) =>
        noteMissed(tx, place, clock().toISOString()),
      ).catch((e) => console.error('Could not note the missed orders yet:', { code: codeOf(e) }))
      missed = false
    }
    try {
      let settled = 0
      await inRestaurant(sql, place.restaurantId, async (tx) => {
        missed ??= await hasMissed(tx, place)
        if (missed) return
        // Usually there is nothing: it is known without waiting for anybody.
        notes = await dueNotes(tx, place, clock(), budget.orders)
        if (notes.length === 0) return
        await lockCounter(tx, place.restaurantId)
        const mine = await stillNoted(tx, place, notes)
        await settleSome(tx, mine)
        settled = ordersOf(mine)
      })
      if (missed) continue
      out.settled += settled
      if (ordersOf(notes) < budget.orders) return out
      continue
    } catch (e) {
      // Without the notes there is nothing to try one by one: the database is not answering.
      if (notes.length === 0) throw e
    }
    // One of them cannot be: each one on its own, so it does not hold the others back.
    for (const own of byOrder(notes).values()) {
      if (Date.now() - start >= budget.ms) return out
      try {
        await inRestaurant(sql, place.restaurantId, async (tx) => {
          await lockCounter(tx, place.restaurantId)
          await settleSome(tx, await stillNoted(tx, place, own))
        })
        out.settled++
      } catch (e) {
        await inRestaurant(sql, place.restaurantId, (tx) =>
          postpone(tx, place, own, clock(), codeOf(e)),
        )
        out.failed++
      }
    }
  }
  return out
}

/**
 * Every note of the first orders with one due: an order with news does not wait for its retry. By
 * the column itself: just `id` would be the text that is read, where 10 goes before 9.
 */
function dueNotes(tx: Sql, place: Place, now: Date, orders: number): Promise<Note[]> {
  return tx.query<{ id: string; order_id: string }>(
    `SELECT id::text, order_id FROM stock_queue
     WHERE restaurant_id = $1 AND location_id = $2 AND order_id IN (
       SELECT order_id FROM stock_queue
       WHERE restaurant_id = $1 AND location_id = $2 AND retry_at <= $3
       GROUP BY order_id ORDER BY min(id) LIMIT $4)
     ORDER BY stock_queue.id`,
    [place.restaurantId, place.locationId, now.toISOString(), orders],
  )
}

/** The notes nobody settled since they were read. */
function stillNoted(tx: Sql, place: Place, notes: readonly Note[]): Promise<Note[]> {
  return tx.query<{ id: string; order_id: string }>(
    `SELECT id::text, order_id FROM stock_queue
     WHERE restaurant_id = $1 AND id = ANY($2::bigint[])
     ORDER BY stock_queue.id`,
    [place.restaurantId, notes.map((n) => n.id)],
  )
}

async function postpone(tx: Sql, place: Place, notes: readonly Note[], now: Date, error: string) {
  const [row] = await tx.query<{ attempts: number }>(
    `SELECT max(attempts)::int AS attempts FROM stock_queue
     WHERE restaurant_id = $1 AND id = ANY($2::bigint[])`,
    [place.restaurantId, notes.map((n) => n.id)],
  )
  const attempts = (row?.attempts ?? 0) + 1
  await tx.query(
    `UPDATE stock_queue SET attempts = $3, retry_at = $4, error = $5
     WHERE restaurant_id = $1 AND id = ANY($2::bigint[])`,
    [
      place.restaurantId,
      notes.map((n) => n.id),
      attempts,
      new Date(now.getTime() + retryDelayMs(attempts)).toISOString(),
      error,
    ],
  )
}

/**
 * Records what those orders are missing and forgets their notes: both or neither. The note of an
 * order that may have been left out by a wrong clock stays, only to be shown (`EARLIER`).
 */
async function settleNotes(tx: Sql, place: Place, notes: readonly Note[], now: Date) {
  if (notes.length === 0) return
  const at = now.toISOString()
  const { movements, earlier } = await missingMovements(tx, place, [
    ...new Set(notes.map((n) => n.order_id)),
  ])
  if (movements.length > 0) await saveMovements(tx, { ...place, userId: null }, movements, at)
  // The first one of each order: the days it is shown count from then, whatever happens to it later.
  const kept = new Map<string, string>()
  for (const n of notes)
    if (earlier.has(n.order_id) && !kept.has(n.order_id)) kept.set(n.order_id, n.id)
  const keep = [...kept.values()]
  if (keep.length > 0)
    await tx.query(
      `UPDATE stock_queue SET attempts = 0, retry_at = 'infinity', error = $3
       WHERE restaurant_id = $1 AND id = ANY($2::bigint[])`,
      [place.restaurantId, keep, EARLIER],
    )
  // Only the notes that were read: one that arrived meanwhile brings something not seen here.
  await tx.query('DELETE FROM stock_queue WHERE restaurant_id = $1 AND id = ANY($2::bigint[])', [
    place.restaurantId,
    notes.map((n) => n.id).filter((id) => !keep.includes(id)),
  ])
}

/** How long counting waits for the sales that are still to be taken. */
const COUNT_WAIT_MS = 5_000

/**
 * Takes every noted order of a location in the caller's transaction, which has the restaurant's
 * lock: whoever counts has to see what the sales the cloud already has left. The ones that cannot
 * be taken do not hold the others back. Returns how many orders are left, those that failed too many
 * times apart (`STUCK_ATTEMPTS`), or `missed` if there are some whose note is still to be written
 * (`noteMissed`).
 */
export async function settleAllNoted(
  tx: Sql,
  place: Place,
  now: Date,
): Promise<{ waiting: number; stuck: number } | 'missed'> {
  const notes = await tx.query<{
    id: string
    order_id: string
    attempts: number
    missed: boolean
  }>(
    `SELECT id::text, order_id, attempts, false AS missed FROM stock_queue
     WHERE restaurant_id = $1 AND location_id = $2 AND order_id IN (
       SELECT order_id FROM stock_queue WHERE restaurant_id = $1 AND location_id = $2
         AND error IS DISTINCT FROM $3)
     UNION ALL
     SELECT '0', '', 0, true WHERE EXISTS (
       SELECT 1 FROM hubs WHERE restaurant_id = $1 AND location_id = $2
         AND stock_missed_from IS NOT NULL)`,
    [place.restaurantId, place.locationId, EARLIER],
  )
  if (notes.some((n) => n.missed)) return 'missed'
  notes.sort((a, b) => Number(a.id) - Number(b.id))
  const stuck = new Set(notes.filter((n) => n.attempts >= STUCK_ATTEMPTS).map((n) => n.order_id))
  // The stuck ones go last, each on its own: they do not make the others go one by one.
  const orders = [...byOrder(notes)]
  const batches: (readonly [orderId: string, own: Note[]])[][] = []
  const others = orders.filter(([id]) => !stuck.has(id))
  for (let i = 0; i < others.length; i += SETTLE_BUDGET.orders)
    batches.push(others.slice(i, i + SETTLE_BUDGET.orders))
  for (const one of orders) if (stuck.has(one[0])) batches.push([one])
  const start = Date.now()
  const left = new Set(orders.map(([id]) => id))
  const settled = async (own: readonly Note[]) => {
    await tx.query('SAVEPOINT noted')
    try {
      await settleNotes(tx, place, own, now)
      return true
    } catch {
      // Its note stays as it was: `settleStock` tries it again and says why it fails.
      await tx.query('ROLLBACK TO SAVEPOINT noted')
      return false
    }
  }
  const late = () => Date.now() - start >= COUNT_WAIT_MS
  for (const some of batches) {
    if (late()) break
    if (await settled(some.flatMap(([, own]) => own))) for (const [id] of some) left.delete(id)
    else if (some.length > 1)
      for (const [id, own] of some) {
        if (late()) break
        if (await settled(own)) left.delete(id)
      }
  }
  const cannot = [...left].filter((id) => stuck.has(id)).length
  return { waiting: left.size - cannot, stuck: cannot }
}

// ── What is missing ────────────────────────────────────────────────────────────────────────────

const CONTEXT: readonly RecordEntity[] = [
  'inventory_settings',
  'recipes',
  'warehouses',
  'station_warehouses',
]

/** What says the station of a dish that was charged without being sent to any. */
const MENU: readonly RecordEntity[] = ['stations', 'categories', 'products']

interface Missing {
  movements: NewMovement[]
  /** Orders that took nothing for their time, although they arrived with the inventory on. */
  earlier: ReadonlySet<string>
}

/** The movements those orders should have and do not, in the order they happened. */
async function missingMovements(
  tx: Sql,
  place: Place,
  orders: readonly string[],
): Promise<Missing> {
  const records = await readRecords(tx, place.restaurantId, place.locationId, CONTEXT)
  const settings = records.find((r) => r.entity === 'inventory_settings')?.content
  // Turned off since: what was sold meanwhile is not taken, not even when it is on again.
  if (settings?.enabled !== 1 || typeof settings.enabled_at !== 'string')
    return { movements: [], earlier: new Set() }
  const enabledAt = settings.enabled_at
  const events = await eventsOf(tx, place, orders)
  const recorded = await recordedMovements(tx, place, events)
  const taken = events
    .filter((e) => e.event.type === 'ItemsSent' || e.event.type === 'OrderClosed')
    .map((e) => stockTime(e.event, e.savedAt))
    .filter((t) => Date.parse(t) >= Date.parse(enabledAt))
    .sort()[0]
  /** What an earlier time with the inventory on took, in units: it is not taken again. */
  const before = new Map<string, Recorded>()
  for (const r of recorded) {
    if (r.type !== 'consumption' || r.quantity === 0 || savedSince(r, enabledAt)) continue
    const key = lineOf(r.eventId, r.itemId)
    if (r.last > (before.get(key)?.last ?? 0)) before.set(key, r)
  }
  const attempt = async (entities: readonly RecordEntity[]) => {
    const extra = entities === CONTEXT ? [] : await readRecords(tx, place.restaurantId, null, MENU)
    const past = new PastRecords(
      [...records, ...extra],
      taken === undefined ? [] : await changesSince(tx, place, taken, entities),
    )
    const earlier = new Set<string>()
    const wanted = orderMovements(events, {
      ...contextOf(past, enabledAt, recorded),
      takenEarlier: (eventId, itemId) => before.get(lineOf(eventId, itemId))?.units ?? 0,
      // Sent before it was turned on, by the register PC's clock, but it arrived after: it was
      // offline, or its clock is behind. Nothing tells them apart, so the panel says it.
      onEarlier: ({ event, savedAt }) => {
        if (Date.parse(savedAt) >= Date.parse(enabledAt)) earlier.add(event.aggregate_id)
      },
    })
    const movements = difference(wanted, recorded, enabledAt, past, events)
    return { past, missing: { movements, earlier } }
  }
  const { past, missing } = await attempt(CONTEXT)
  // Almost never: the menu is only read if some dish has no station of its own.
  return past.needsMenu ? (await attempt([...CONTEXT, ...MENU])).missing : missing
}

/**
 * Every event of those orders and of the ones they reach (dishes moved, tables joined), in the
 * order they happened, in one trip; only the ones of the location's register PCs, as in the
 * reports: another location's cannot move its stock. By the hub's count; at the same number, which only happens
 * with two register PCs, the one the cloud stored first.
 */
async function eventsOf(tx: Sql, place: Place, orders: readonly string[]): Promise<StoredEvent[]> {
  const rows = await tx.query<{ content: OrderEvent; saved_at: unknown }>(
    `WITH RECURSIVE reached (id) AS (
       SELECT unnest($2::text[])
       UNION
       SELECT o.id FROM reached r
       JOIN event_aggregates a ON a.restaurant_id = $1 AND a.aggregate_id = r.id
         AND a.hub_id IN (SELECT id FROM own)
       JOIN events e ON e.restaurant_id = $1 AND e.id = a.event_id AND e.aggregate_type = 'order'
       CROSS JOIN LATERAL (
         SELECT e.aggregate_id UNION ALL
         SELECT jsonb_array_elements_text(CASE WHEN jsonb_typeof(e.content->'related') = 'array'
           THEN e.content->'related' ELSE '[]' END) UNION ALL
         SELECT jsonb_array_elements_text(CASE WHEN jsonb_typeof(e.content->'affects') = 'array'
           THEN e.content->'affects' ELSE '[]' END)
       ) o (id)
     ), own (id) AS MATERIALIZED (
       SELECT id FROM hubs WHERE restaurant_id = $1 AND location_id = $3
     )
     SELECT e.content, e.saved_at FROM events e
     WHERE e.restaurant_id = $1 AND e.aggregate_type = 'order' AND e.id IN (
       SELECT a.event_id FROM event_aggregates a
       WHERE a.restaurant_id = $1 AND a.aggregate_id IN (SELECT id FROM reached)
         AND a.hub_id IN (SELECT id FROM own))
     ORDER BY e.hub_sequence, e.sequence`,
    [place.restaurantId, orders, place.locationId],
  )
  return rows.map((r) => ({
    event: { ...r.content, related: r.content.related ?? [] },
    savedAt: new Date(r.saved_at as string).toISOString(),
  }))
}

/** What is already recorded of a line for an event, over all its parts and warehouses. */
type Recorded = Pick<
  OrderMovement,
  | 'type'
  | 'eventId'
  | 'orderId'
  | 'itemId'
  | 'warehouseId'
  | 'ingredientId'
  | 'quantity'
  | 'at'
  | 'userId'
  | 'dish'
  | 'units'
  | 'tableId'
  | 'channel'
  | 'orderNumber'
> & {
  parts: number
  savedAt: string
  /** The newest of its movements: its `units` are the ones the line had in the end. */
  last: number
  /** The same quantity by warehouse: more than one only if it was corrected. */
  byWarehouse: Map<string, number>
}

async function recordedMovements(
  tx: Sql,
  place: Place,
  events: readonly StoredEvent[],
): Promise<Recorded[]> {
  const ids = events.filter((e) => STOCK_EVENTS.includes(e.event.type)).map((e) => e.event.id)
  if (ids.length === 0) return []
  const rows = await tx.query<Record<string, unknown>>(
    `SELECT source_id, item_id, type, ingredient_id, warehouse_id, sum(quantity)::text AS quantity,
            (max(part) + 1)::int AS parts, min(at) AS at, min(saved_at) AS saved_at,
            min(order_id) AS order_id,
            min(user_id) AS user_id, min(dish) AS dish,
            (array_agg(units ORDER BY sequence DESC))[1] AS units, max(sequence)::text AS last,
            min(table_id) AS table_id, min(channel) AS channel, min(order_number) AS order_number
     FROM stock_movements WHERE restaurant_id = $1 AND source = $2 AND source_id = ANY($3::text[])
     GROUP BY source_id, item_id, type, ingredient_id, warehouse_id
     ORDER BY min(sequence)`,
    [place.restaurantId, ORDER_SOURCE, ids],
  )
  const each = rows.map((r) => ({
    type: r.type as Recorded['type'],
    eventId: r.source_id as string,
    orderId: r.order_id as string,
    itemId: r.item_id as string,
    warehouseId: r.warehouse_id as string,
    ingredientId: r.ingredient_id as string,
    quantity: Number(r.quantity),
    at: new Date(r.at as string).toISOString(),
    userId: r.user_id as string,
    dish: r.dish as string,
    units: r.units as number,
    tableId: r.table_id as string | null,
    channel: r.channel as Recorded['channel'],
    orderNumber: r.order_number as number | null,
    parts: r.parts as number,
    savedAt: new Date(r.saved_at as string).toISOString(),
    last: Number(r.last),
  }))
  const out = new Map<string, Recorded>()
  for (const r of each) {
    const same = out.get(keyOf(r))
    if (same) {
      same.quantity += r.quantity
      same.parts = Math.max(same.parts, r.parts)
      if (r.last > same.last) Object.assign(same, { last: r.last, units: r.units })
      same.byWarehouse.set(r.warehouseId, r.quantity)
    } else out.set(keyOf(r), { ...r, byWarehouse: new Map([[r.warehouseId, r.quantity]]) })
  }
  return [...out.values()]
}

/**
 * Whether it was recorded with the inventory on as it is now, and not in an earlier time. By when
 * the cloud did it: what it records may say it happened before, by the clock of a device.
 */
const savedSince = (r: Recorded, enabledAt: string) =>
  Date.parse(r.savedAt) >= Date.parse(enabledAt)

const lineOf = (eventId: string, itemId: string) => `${eventId}:${itemId}`
const keyOf = (m: Pick<Recorded, 'eventId' | 'itemId' | 'type' | 'ingredientId'>) =>
  [m.eventId, m.itemId, m.type, m.ingredientId].join(':')

/**
 * What to record so that each line ends with what it should. Usually all of it is new; something
 * recorded with other quantities (an event from before arrived late) gets the difference as one
 * more part. What an earlier period of the inventory recorded is left as it is: the lines sent
 * before it was turned on again are not looked at any more.
 *
 * A line can turn out to be taken by another event, from another warehouse (charged, it seemed, and
 * that it had been sent came late): what had come back or been wasted meanwhile goes there too, also
 * of the lines it was divided into, which have another id.
 *
 * An archived warehouse does not move: what should come back to it goes to the one its station
 * takes from today, and what it had recorded stays there. So what is left to do is worked out by
 * where it would go: looking again, with nothing new, finds nothing, wherever that is by then.
 */
function difference(
  wanted: readonly OrderMovement[],
  recorded: readonly Recorded[],
  enabledAt: string,
  past: PastRecords,
  events: readonly StoredEvent[],
): NewMovement[] {
  const lines = new Map(wanted.map((m) => [m.itemId, m.taken]))
  // Everything there is, or it would be recorded twice: only what is left over depends on when.
  const known = new Map(recorded.map((r) => [keyOf(r), r]))
  const keys = new Set(wanted.map(keyOf))
  const left = recorded.filter((r) => !keys.has(keyOf(r)) && savedSince(r, enabledAt))
  /** The events that take a line for the first time, and the line each one was divided from. */
  const takings = new Set<string>()
  const origins = new Map<string, string>()
  for (const { event } of events)
    if (event.type === 'ItemsSent' || event.type === 'OrderClosed') takings.add(event.id)
    else if (event.type === 'ItemSplit') origins.set(event.data.new_item_id, event.data.item_id)
  /** Whether what is recorded as taking each line still is what does. */
  const takenBy = new Map<string, boolean>()
  for (const r of recorded)
    if (r.type === 'consumption' && r.quantity !== 0 && takings.has(r.eventId)) {
      const still = keys.has(keyOf(r)) || r.eventId === lines.get(r.itemId)?.eventId
      if (still || savedSince(r, enabledAt))
        takenBy.set(r.itemId, still && (takenBy.get(r.itemId) ?? true))
    }
  /** What took a line is recorded for it, or else for the one it was divided from. */
  const retaken = (itemId: string) => {
    let id: string | undefined = itemId
    // Each one once: a register PC could send two that say they come from each other.
    const seen = new Set<string>()
    while (id !== undefined && !takenBy.has(id) && !seen.has(id)) {
      seen.add(id)
      id = origins.get(id)
    }
    return id !== undefined && takenBy.get(id) === false
  }
  const out: NewMovement[] = []
  /** Records those changes, each where it goes now; two that go to the same place are one. */
  const add = (
    m: Omit<OrderMovement, 'reason' | 'taken' | 'warehouseId'>,
    changes: readonly (readonly [warehouseId: string, quantity: number])[],
    parts: number,
    reason: string | null,
  ) => {
    const byPlace = new Map<string, number>()
    for (const [warehouseId, quantity] of changes) {
      if (quantity === 0) continue
      const place = past.inUse(warehouseId, lines.get(m.itemId))
      byPlace.set(place, (byPlace.get(place) ?? 0) + quantity)
    }
    let part = parts
    for (const [warehouseId, quantity] of byPlace) {
      if (quantity === 0) continue
      out.push({
        type: m.type,
        warehouseId,
        ingredientId: m.ingredientId,
        source: ORDER_SOURCE,
        sourceId: m.eventId,
        reason: reason?.trim().slice(0, 500) || null,
        cost: null,
        at: m.at,
        change: (before) => moveStock(before, quantity),
        order: { ...m, part: part++ },
      })
    }
  }
  for (const m of wanted) {
    const before = known.get(keyOf(m))
    const elsewhere =
      before && retaken(m.itemId)
        ? [...before.byWarehouse].filter(([id]) => id !== m.warehouseId)
        : []
    const kept = (before?.quantity ?? 0) - elsewhere.reduce((n, [, quantity]) => n + quantity, 0)
    add(
      m,
      [
        ...elsewhere.map(([id, quantity]) => [id, -quantity] as const),
        [m.warehouseId, m.quantity - kept],
      ],
      before?.parts ?? 0,
      m.reason,
    )
  }
  for (const r of left)
    if (r.quantity !== 0)
      add(
        r,
        [...r.byWarehouse].map(([id, quantity]) => [id, -quantity] as const),
        r.parts,
        null,
      )
  return out
}

// ── As it was then ─────────────────────────────────────────────────────────────────────────────

interface PastChange {
  entity: RecordEntity
  id: string
  before: RecordRow | null
  /** Milliseconds; never before the previous change's: they were made one after another. */
  at: number
}

/** What changed in the recipes and warehouses (and the menu) after a moment, oldest first. */
async function changesSince(
  tx: Sql,
  place: Place,
  since: string,
  entities: readonly RecordEntity[],
): Promise<PastChange[]> {
  const rows = await tx.query<{
    entity: RecordEntity
    id: string
    before: RecordRow | null
    done_at: unknown
  }>(
    `SELECT entity, id, before, done_at FROM record_changes
     WHERE restaurant_id = $1 AND done_at > $2 AND entity = ANY($3::text[])
       AND (location_id IS NULL OR location_id = $4)
     ORDER BY version`,
    [place.restaurantId, since, entities, place.locationId],
  )
  let last = 0
  return rows.map(({ entity, id, before, done_at }) => {
    last = Math.max(last, new Date(done_at as string).getTime())
    return { entity, id, before, at: last }
  })
}

type Rows = Readonly<RecordRow>[]

/** The order of a text in SQLite, which is the register PC's: byte by byte, not by the language. */
function compareBytes(a: string, b: string): number {
  const [x, y] = [a, b].map((text) => new TextEncoder().encode(text)) as [Uint8Array, Uint8Array]
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    const difference = (x[i] as number) - (y[i] as number)
    if (difference !== 0) return difference
  }
  return x.length - y.length
}

/** The recipes and warehouses at any moment: how they are now, minus every change since. */
class PastRecords {
  /** Some dish's station had to be known by the menu, and it was not here. */
  needsMenu = false
  private readonly now: Map<string, { entity: RecordEntity; row: RecordRow }>
  private readonly changes: readonly PastChange[]
  private readonly books = new Map<number, RecipeBook>()
  private readonly places = new Map<number, { warehouses: Rows; links: Rows }>()

  constructor(records: readonly StoredRecord[], changes: readonly PastChange[]) {
    this.now = new Map(
      records.map((r) => [
        `${r.entity}:${r.id}`,
        { entity: r.entity, row: { ...r.content, id: r.id } },
      ]),
    )
    this.changes = changes
  }

  /** How many changes had been made by then: the same number, the same records. */
  private made(at: string): number {
    const t = Date.parse(at)
    const later = this.changes.findIndex((c) => c.at > t)
    return later === -1 ? this.changes.length : later
  }

  private rows(made: number, entity: RecordEntity): Rows {
    const then = new Map(this.now)
    // Newest first: what stays is how each one was before its first change after that moment.
    for (let i = this.changes.length - 1; i >= made; i--) {
      const c = this.changes[i] as PastChange
      const key = `${c.entity}:${c.id}`
      if (c.before) then.set(key, { entity: c.entity, row: { ...c.before, id: c.id } })
      else then.delete(key)
    }
    return [...then.values()].filter((r) => r.entity === entity).map((r) => r.row)
  }

  recipes(at: string): RecipeBook {
    const made = this.made(at)
    let book = this.books.get(made)
    if (!book) {
      book = new RecipeBook(
        this.rows(made, 'recipes')
          .filter((r) => r.active === 1)
          .map(recipeOf),
      )
      this.books.set(made, book)
    }
    return book
  }

  private place(made: number) {
    let place = this.places.get(made)
    if (!place) {
      place = {
        warehouses: this.rows(made, 'warehouses'),
        links: this.rows(made, 'station_warehouses'),
      }
      this.places.set(made, place)
    }
    return place
  }

  /**
   * The station that makes a dish charged without sending it: its category's or else the first one,
   * as when it is sent (`ticketsByStation` of the app).
   */
  private stationOf(productId: string, made: number): string | null {
    const products = this.rows(made, 'products')
    if (products.length === 0) this.needsMenu = true
    const category = products.find((p) => p.id === productId)?.category_id
    const station = this.rows(made, 'categories').find((c) => c.id === category)?.station_id
    if (typeof station === 'string') return station
    const [first] = this.rows(made, 'stations')
      .filter((s) => s.active === 1)
      .sort(
        (a, b) =>
          Number(a.position ?? 0) - Number(b.position ?? 0) ||
          compareBytes(String(a.name), String(b.name)),
      )
    return first ? String(first.id) : null
  }

  private warehouse(line: TakenLine, made: number): string | null {
    const { warehouses, links } = this.place(made)
    return warehouseOfStation(
      line.stationId ?? this.stationOf(line.productId, made),
      warehouses,
      links,
    )
  }

  /** The warehouse a line was taken from, or the one of now if the location had none yet. */
  warehouseThen(line: TakenLine): string | null {
    return this.warehouse(line, this.made(line.at)) ?? this.warehouse(line, this.changes.length)
  }

  /** That warehouse, or if it is archived the one its line's station has now. */
  inUse(warehouseId: string, line: TakenLine | undefined): string {
    const { warehouses, links } = this.place(this.changes.length)
    if (warehouses.some((w) => w.id === warehouseId && w.active === 1)) return warehouseId
    const now = line
      ? this.warehouse(line, this.changes.length)
      : warehouseOfStation(null, warehouses, links)
    if (now === null) throw new NoWarehouseError()
    return now
  }
}

function contextOf(
  past: PastRecords,
  enabledAt: string,
  recorded: readonly Recorded[],
): ConsumptionContext {
  // A line already recorded stays in its warehouse: what comes back goes where it was taken from.
  // Unless it was taken by another event: charged, it seemed, and that it had been sent came late.
  const known = new Map<string, string>()
  for (const r of recorded) {
    const key = lineOf(r.eventId, r.itemId)
    if (r.type === 'consumption' && !known.has(key)) known.set(key, r.warehouseId)
  }
  return {
    enabledAt,
    recipesAt: (at) => past.recipes(at),
    warehouseFor: (taken) =>
      known.get(lineOf(taken.eventId, taken.itemId)) ?? past.warehouseThen(taken),
  }
}
