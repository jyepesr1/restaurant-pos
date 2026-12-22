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
  warehouseOfStation,
} from '@pos/core'
import { inRestaurant } from './cloud'
import { type NewMovement, ORDER_SOURCE, saveMovements } from './inventory'
import { lockCounter, readRecords, type StoredRecord } from './records'
import type { Sql } from './sql'
import type { Place } from './stock-queue'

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

interface Note {
  id: string
  order_id: string
}

const ordersOf = (notes: readonly Note[]) => new Set(notes.map((n) => n.order_id)).size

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
  while (Date.now() - start < budget.ms) {
    let notes: Note[] = []
    try {
      let settled = 0
      await inRestaurant(sql, place.restaurantId, async (tx) => {
        // Usually there is nothing: it is known without waiting for anybody.
        notes = await dueNotes(tx, place, clock(), budget.orders)
        if (notes.length === 0) return
        await lockCounter(tx, place.restaurantId)
        const mine = await stillNoted(tx, place, notes)
        await settleSome(tx, mine)
        settled = ordersOf(mine)
      })
      out.settled += settled
      if (ordersOf(notes) < budget.orders) return out
      continue
    } catch (e) {
      // Without the notes there is nothing to try one by one: the database is not answering.
      if (notes.length === 0) throw e
    }
    // One of them cannot be: each one on its own, so it does not hold the others back.
    const byOrder = new Map<string, Note[]>()
    for (const n of notes) byOrder.set(n.order_id, [...(byOrder.get(n.order_id) ?? []), n])
    for (const own of byOrder.values()) {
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

/** Every note of the first orders with one due: an order with news does not wait for its retry. */
function dueNotes(tx: Sql, place: Place, now: Date, orders: number): Promise<Note[]> {
  return tx.query<{ id: string; order_id: string }>(
    `SELECT id::text, order_id FROM stock_queue
     WHERE restaurant_id = $1 AND location_id = $2 AND order_id IN (
       SELECT order_id FROM stock_queue
       WHERE restaurant_id = $1 AND location_id = $2 AND retry_at <= $3
       GROUP BY order_id ORDER BY min(id) LIMIT $4)
     ORDER BY id`,
    [place.restaurantId, place.locationId, now.toISOString(), orders],
  )
}

/** The notes nobody settled since they were read. */
function stillNoted(tx: Sql, place: Place, notes: readonly Note[]): Promise<Note[]> {
  return tx.query<{ id: string; order_id: string }>(
    `SELECT id::text, order_id FROM stock_queue
     WHERE restaurant_id = $1 AND id = ANY($2::bigint[]) ORDER BY id`,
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

/** Records what those orders are missing and forgets their notes: both or neither. */
async function settleNotes(tx: Sql, place: Place, notes: readonly Note[], now: Date) {
  if (notes.length === 0) return
  const at = now.toISOString()
  const movements = await missingMovements(tx, place, [...new Set(notes.map((n) => n.order_id))])
  if (movements.length > 0) await saveMovements(tx, { ...place, userId: null }, movements, at)
  // Only the notes that were read: one that arrived meanwhile brings something not seen here.
  await tx.query('DELETE FROM stock_queue WHERE restaurant_id = $1 AND id = ANY($2::bigint[])', [
    place.restaurantId,
    notes.map((n) => n.id),
  ])
}

// ── What is missing ────────────────────────────────────────────────────────────────────────────

const CONTEXT: readonly RecordEntity[] = [
  'inventory_settings',
  'recipes',
  'warehouses',
  'station_warehouses',
]

/** The movements those orders should have and do not, in the order they happened. */
async function missingMovements(
  tx: Sql,
  place: Place,
  orders: readonly string[],
): Promise<NewMovement[]> {
  const records = await readRecords(tx, place.restaurantId, place.locationId, CONTEXT)
  const settings = records.find((r) => r.entity === 'inventory_settings')?.content
  // Turned off since: what was sold meanwhile is not taken, not even when it is on again.
  if (settings?.enabled !== 1 || typeof settings.enabled_at !== 'string') return []
  const enabledAt = settings.enabled_at
  const events = await eventsOf(tx, place, orders)
  const recorded = await recordedMovements(tx, place, events)
  const sends = events
    .filter((e) => e.event.type === 'ItemsSent')
    .map((e) => stockTime(e.event, e.savedAt))
    .filter((t) => Date.parse(t) >= Date.parse(enabledAt))
  const past = new PastRecords(
    records,
    sends.length === 0 ? [] : await changesSince(tx, place, sends.sort()[0] as string),
  )
  const wanted = orderMovements(events, contextOf(past, enabledAt, recorded))
  return difference(wanted, recorded, enabledAt)
}

/**
 * Every event of those orders and of the ones they reach (dishes moved, tables joined), in the
 * order they happened, in one trip. By the hub's count; at the same number, which only happens
 * with two register PCs, the one the cloud stored first.
 */
async function eventsOf(tx: Sql, place: Place, orders: readonly string[]): Promise<StoredEvent[]> {
  const rows = await tx.query<{ content: OrderEvent; saved_at: unknown }>(
    `WITH RECURSIVE reached (id) AS (
       SELECT unnest($2::text[])
       UNION
       SELECT o.id FROM reached r
       JOIN event_aggregates a ON a.restaurant_id = $1 AND a.aggregate_id = r.id
       JOIN events e ON e.restaurant_id = $1 AND e.id = a.event_id AND e.aggregate_type = 'order'
       CROSS JOIN LATERAL (
         SELECT e.aggregate_id UNION ALL
         SELECT jsonb_array_elements_text(CASE WHEN jsonb_typeof(e.content->'related') = 'array'
           THEN e.content->'related' ELSE '[]' END) UNION ALL
         SELECT jsonb_array_elements_text(CASE WHEN jsonb_typeof(e.content->'affects') = 'array'
           THEN e.content->'affects' ELSE '[]' END)
       ) o (id)
     )
     SELECT e.content, e.saved_at FROM events e
     WHERE e.restaurant_id = $1 AND e.aggregate_type = 'order' AND e.id IN (
       SELECT a.event_id FROM event_aggregates a
       WHERE a.restaurant_id = $1 AND a.aggregate_id IN (SELECT id FROM reached))
     ORDER BY e.hub_sequence, e.sequence`,
    [place.restaurantId, orders],
  )
  return rows.map((r) => ({
    event: { ...r.content, related: r.content.related ?? [] },
    savedAt: new Date(r.saved_at as string).toISOString(),
  }))
}

/** What is already recorded of a line for an event, over all its parts. */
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
> & { parts: number }

async function recordedMovements(
  tx: Sql,
  place: Place,
  events: readonly StoredEvent[],
): Promise<Recorded[]> {
  const ids = events.filter((e) => STOCK_EVENTS.includes(e.event.type)).map((e) => e.event.id)
  if (ids.length === 0) return []
  const rows = await tx.query<Record<string, unknown>>(
    `SELECT source_id, item_id, type, warehouse_id, ingredient_id, sum(quantity)::text AS quantity,
            count(*)::int AS parts, min(at) AS at, min(order_id) AS order_id,
            min(user_id) AS user_id, min(dish) AS dish, min(units) AS units,
            min(table_id) AS table_id, min(channel) AS channel, min(order_number) AS order_number
     FROM stock_movements WHERE restaurant_id = $1 AND source = $2 AND source_id = ANY($3::text[])
     GROUP BY source_id, item_id, type, warehouse_id, ingredient_id
     ORDER BY min(sequence)`,
    [place.restaurantId, ORDER_SOURCE, ids],
  )
  return rows.map((r) => ({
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
  }))
}

const keyOf = (m: Pick<Recorded, 'eventId' | 'itemId' | 'type' | 'warehouseId' | 'ingredientId'>) =>
  [m.eventId, m.itemId, m.type, m.warehouseId, m.ingredientId].join(':')

/**
 * What to record so that each line ends with what it should. Usually all of it is new; something
 * recorded with other quantities (an event from before arrived late) gets the difference as one
 * more part. What an earlier period of the inventory recorded is left as it is: the lines sent
 * before it was turned on again are not looked at any more.
 */
function difference(
  wanted: readonly OrderMovement[],
  recorded: readonly Recorded[],
  enabledAt: string,
): NewMovement[] {
  const left = new Map(recorded.map((r) => [keyOf(r), r]))
  const out: NewMovement[] = []
  const add = (
    m: Omit<OrderMovement, 'reason'>,
    quantity: number,
    part: number,
    reason: string | null,
  ) => {
    if (quantity === 0) return
    out.push({
      type: m.type,
      warehouseId: m.warehouseId,
      ingredientId: m.ingredientId,
      source: ORDER_SOURCE,
      sourceId: m.eventId,
      reason: reason?.trim().slice(0, 500) || null,
      cost: null,
      at: m.at,
      change: (before) => moveStock(before, quantity),
      order: { ...m, part },
    })
  }
  for (const m of wanted) {
    const before = left.get(keyOf(m))
    left.delete(keyOf(m))
    add(m, m.quantity - (before?.quantity ?? 0), before?.parts ?? 0, m.reason)
  }
  for (const r of left.values())
    if (Date.parse(r.at) >= Date.parse(enabledAt)) add(r, -r.quantity, r.parts, null)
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

/** What changed in the recipes and warehouses after a moment, oldest first. */
async function changesSince(tx: Sql, place: Place, since: string): Promise<PastChange[]> {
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
    [place.restaurantId, since, CONTEXT, place.locationId],
  )
  let last = 0
  return rows.map(({ entity, id, before, done_at }) => {
    last = Math.max(last, new Date(done_at as string).getTime())
    return { entity, id, before, at: last }
  })
}

type Rows = Readonly<RecordRow>[]

/** The recipes and warehouses at any moment: how they are now, minus every change since. */
class PastRecords {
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
   * The warehouse a station took from. One archived since cannot take movements: then, the one the
   * station has now.
   */
  warehouse(stationId: string, at: string): string | null {
    const then = this.place(this.made(at))
    const now = this.place(this.changes.length)
    const id = warehouseOfStation(stationId, then.warehouses, then.links)
    return now.warehouses.some((w) => w.id === id && w.active === 1)
      ? id
      : warehouseOfStation(stationId, now.warehouses, now.links)
  }
}

function contextOf(
  past: PastRecords,
  enabledAt: string,
  recorded: readonly Recorded[],
): ConsumptionContext {
  // A line already recorded stays in its warehouse: what comes back goes where it was taken from.
  const known = new Map(recorded.map((r) => [r.itemId, r.warehouseId]))
  return {
    enabledAt,
    recipesAt: (at) => past.recipes(at),
    warehouseFor: ({ itemId, stationId, at }) => known.get(itemId) ?? past.warehouse(stationId, at),
  }
}
