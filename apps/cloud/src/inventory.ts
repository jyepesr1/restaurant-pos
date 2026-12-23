import {
  correctCost,
  EditConflict,
  EMPTY_STOCK,
  INVENTORY_ENTITIES,
  initialStock,
  lenientConfig,
  moveStock,
  type OrderMovement,
  type RecordEntity,
  type RoundingMode,
  type Stock,
  type StockChange,
  StockLimitError,
  type StockMovementData,
  unitCost,
} from '@pos/core'
import { inRestaurant } from './cloud'
import { STUCK_ATTEMPTS, settleAllNoted } from './consumption'
import { type LocalState, localState } from './panel'
import {
  counterOf,
  lockCounter,
  managesInventory,
  panelRecord,
  readRecords,
  type StoredRecord,
} from './records'
import type { Sql } from './sql'
import { EARLIER, noteMissed } from './stock-queue'

// The inventory in the cloud (tasks 2.1 and 2.2, ADR-022): what each warehouse has, from its
// movements. A movement is only added; next to it, in the same transaction, `stock_balances` keeps
// how the stock ended up, so reading what there is never walks the history. The ingredients,
// warehouses and recipes are records (`records.ts`); no hub knows any of this.

/** The menu as the recipes need it: what a dish is called, what it costs and its tax. */
const MENU: readonly RecordEntity[] = [
  'taxes',
  'stations',
  'categories',
  'products',
  'variants',
  'modifier_groups',
  'product_modifier_groups',
  'modifiers',
]

/** What a warehouse has of an ingredient, as the panel gets it. Fractions travel as text. */
export interface StockBalance {
  warehouse_id: string
  ingredient_id: string
  quantity: number
  value: number
  average: { n: string; d: string } | null
  /** Its last movement, in the restaurant's count: what the screen sends as `after`. */
  sequence: number
  /** The last movement that said what it costs, or null. */
  cost_sequence: number | null
}

/** The orders whose dishes are still to be taken from the stock (`stock_queue`). */
export interface PendingOrders {
  orders: number
  /** How many of them failed and are waiting for their next try, not being tried now. */
  failing: number
  /** Orders that failed so many times that counting does not wait for them: it is told first. */
  stuck: number
  /** When the first of those is tried again, or null: none is waiting. */
  retry_at: string | null
  /**
   * Orders that arrived with the inventory on but whose time was from before, and took nothing:
   * the register PC was offline, or its clock is behind (docs/DINERO.md, «Qué hora manda»).
   */
  before_activation: number
  /** The notes of some orders could not be written: how many they are is not known yet. */
  missed: boolean
}

/** How long the panel says so: by then someone has counted. */
export const EARLIER_SHOWN_MS = 7 * 24 * 60 * 60_000

export interface InventoryView {
  /** Off, nothing else is edited; `records` has what there was. */
  enabled: boolean
  version: number
  location_id: string
  rounding_mode: RoundingMode
  records: StoredRecord[]
  /** `by_hand`: its last movement that is not a sale's, or null: nobody has said what there is. */
  balances: (StockBalance & { by_hand: number | null })[]
  pending: PendingOrders
  server_now: string
  /** Since when the register PC says nothing: what it sells meanwhile is not taken yet. */
  local: LocalState
}

export interface MovementView {
  sequence: number
  /** The id the panel gave it, or null: it did not come from the panel. */
  id: string | null
  warehouse_id: string
  type: string
  quantity: number
  value: number
  quantity_after: number
  value_after: number
  average: { n: string; d: string } | null
  reason: string | null
  /** Who did it, or null: the system. */
  user: string | null
  at: string
  /** What an order's movement is of; null in the rest. */
  order: {
    dish: string
    units: number
    /** The table's name on the floor plan, or null: without a table, or one that is gone. */
    table: string | null
    channel: string
    number: number | null
    /** The event that did it, or null: it is not in the cloud any more. */
    event: string | null
  } | null
  /** It fixes one recorded before something that arrived late. */
  correction: boolean
  /**
   * Half of a waste: the dish had been made, so it stops counting as sold and the waste takes it.
   * Only among the sales (`sales`), so they add up; with everything together, the waste says it.
   */
  to_waste: boolean
}

/** Movements per page of an ingredient's history. */
export const HISTORY_PAGE = 50

/** What part of an ingredient's history is asked for. Written out so their indexes apply. */
const HISTORY_KINDS = {
  all: '',
  by_hand: `AND m.source <> 'order'`,
  sales: `AND m.type = 'consumption'`,
  returns: `AND m.type IN ('return', 'waste')`,
} as const
export type HistoryKind = keyof typeof HISTORY_KINDS
export const isHistoryKind = (value: string): value is HistoryKind =>
  Object.hasOwn(HISTORY_KINDS, value)

export type MovementAnswer =
  | { ok: true; balance: StockBalance; repeated: boolean }
  | {
      ok: false
      status: 400 | 403 | 409
      code: string
      message: string
      /** With `stock_moved`: what there is now, for the person to see before saving. */
      balance?: StockBalance
    }

interface Scope {
  restaurantId: string
  locationId: string
  userId: string
}

/** A movement to write: which stock, where it comes from and what it does to it. */
export interface NewMovement {
  type: StockMovementData['type'] | OrderMovement['type']
  warehouseId: string
  ingredientId: string
  source: string
  sourceId: string
  reason: string | null
  /** Hundredths of a peso a purchase really cost, if it is not its value; null in the rest. */
  cost: number | null
  at: string
  change: (before: Stock) => StockChange
  /** An order's movement: which line it is of, who did it and what dish it was. */
  order?: Pick<
    OrderMovement,
    'orderId' | 'itemId' | 'userId' | 'dish' | 'units' | 'tableId' | 'channel' | 'orderNumber'
  > & { part: number }
}

type BalanceRow = {
  warehouse_id: string
  ingredient_id: string
  quantity: string
  value: string
  average_n: string | null
  average_d: string | null
  sequence: string
  cost_sequence: string | null
}

const BALANCE_COLUMNS = `warehouse_id, ingredient_id, quantity::text, value::text, average_n::text,
  average_d::text, sequence::text, cost_sequence::text`

const averageOf = (r: { average_n: string | null; average_d: string | null }) =>
  r.average_n === null || r.average_d === null ? null : { n: r.average_n, d: r.average_d }

const balanceOf = (r: BalanceRow): StockBalance => ({
  warehouse_id: r.warehouse_id,
  ingredient_id: r.ingredient_id,
  quantity: Number(r.quantity),
  value: Number(r.value),
  average: averageOf(r),
  sequence: Number(r.sequence),
  cost_sequence: r.cost_sequence === null ? null : Number(r.cost_sequence),
})

const stockOf = (r: StockBalance): Stock => ({
  quantity: r.quantity,
  value: r.value,
  average: r.average && { n: BigInt(r.average.n), d: BigInt(r.average.d) },
})

const keyOf = (r: { warehouse_id: string; ingredient_id: string }) =>
  `${r.warehouse_id}:${r.ingredient_id}`

/** Those stocks, locked until the transaction ends: always in the same order, so two never wait
 * for each other. */
async function lockBalances(
  tx: Sql,
  restaurantId: string,
  stocks: readonly { warehouseId: string; ingredientId: string }[],
): Promise<Map<string, StockBalance>> {
  const rows = await tx.query<BalanceRow>(
    `SELECT ${BALANCE_COLUMNS} FROM stock_balances
     WHERE restaurant_id = $1 AND (warehouse_id, ingredient_id) IN (
       SELECT * FROM unnest($2::text[], $3::text[]))
     ORDER BY warehouse_id, ingredient_id FOR UPDATE`,
    [restaurantId, stocks.map((s) => s.warehouseId), stocks.map((s) => s.ingredientId)],
  )
  return new Map(rows.map((r) => [keyOf(r), balanceOf(r)]))
}

/** The movements that say what something costs; the others go at the average there is. */
const WITH_COST: ReadonlySet<string> = new Set(['initial', 'cost_adjustment', 'purchase'])

/**
 * Writes movements in order, each one over what the previous left, and how each stock ended up:
 * three trips to the database, however many there are. The caller has the restaurant's lock
 * (`lockCounter`) and has checked that none is repeated.
 */
export async function saveMovements(
  tx: Sql,
  scope: { restaurantId: string; locationId: string; userId: string | null },
  movements: readonly NewMovement[],
  now: string,
): Promise<Map<string, StockBalance>> {
  const balances = await lockBalances(tx, scope.restaurantId, movements)
  if (movements.length === 0) return balances
  /** The last movement of each stock, and the last one that said its cost, by their line. */
  const lines = new Map<string, { last: number; cost: number | null }>()
  const rows = movements.map((m, i) => {
    const stock = { warehouse_id: m.warehouseId, ingredient_id: m.ingredientId }
    const before = balances.get(keyOf(stock))
    const { after, quantity, value } = m.change(before ? stockOf(before) : EMPTY_STOCK)
    const average = after.average && { n: String(after.average.n), d: String(after.average.d) }
    const cost = average && WITH_COST.has(m.type) ? i : (lines.get(keyOf(stock))?.cost ?? null)
    lines.set(keyOf(stock), { last: i, cost })
    balances.set(keyOf(stock), {
      ...stock,
      quantity: after.quantity,
      value: after.value,
      average,
      // The restaurant's count goes on from its last one, below.
      sequence: before?.sequence ?? 0,
      cost_sequence: before?.cost_sequence ?? null,
    })
    return {
      ...stock,
      line: i,
      type: m.type,
      quantity,
      value,
      cost: m.cost,
      quantity_after: after.quantity,
      value_after: after.value,
      average_n: average?.n ?? null,
      average_d: average?.d ?? null,
      reason: m.reason,
      source: m.source,
      source_id: m.sourceId,
      at: m.at,
      user_id: m.order?.userId ?? scope.userId,
      order_id: m.order?.orderId ?? null,
      item_id: m.order?.itemId ?? null,
      part: m.order?.part ?? 0,
      dish: m.order?.dish ?? null,
      units: m.order?.units ?? null,
      table_id: m.order?.tableId ?? null,
      channel: m.order?.channel ?? null,
      order_number: m.order?.orderNumber ?? null,
    }
  })
  const [first] = await tx.query<{ sequence: string }>(
    `WITH last AS (
       SELECT coalesce(max(sequence), 0) AS sequence FROM stock_movements WHERE restaurant_id = $1
     )
     INSERT INTO stock_movements (restaurant_id, sequence, location_id, warehouse_id, ingredient_id, type,
       quantity, value, cost, quantity_after, value_after, average_n, average_d, reason, source,
       source_id, user_id, at, saved_at, order_id, item_id, part, dish, units, table_id, channel,
       order_number)
     SELECT $1, last.sequence + 1 + m.line, $2, m.warehouse_id, m.ingredient_id, m.type, m.quantity, m.value, m.cost,
       m.quantity_after, m.value_after, m.average_n, m.average_d, m.reason, m.source, m.source_id,
       m.user_id, m.at, $3, m.order_id, m.item_id, m.part, m.dish, m.units, m.table_id, m.channel,
       m.order_number
     FROM last, jsonb_to_recordset($4::jsonb) AS m (line integer, warehouse_id text, ingredient_id text,
       type text, quantity bigint, value bigint, cost bigint, quantity_after bigint,
       value_after bigint, average_n bigint, average_d bigint, reason text, source text,
       source_id text, at timestamptz, user_id text, order_id text, item_id text, part smallint,
       dish text, units integer, table_id text, channel text, order_number integer)
     RETURNING (SELECT sequence + 1 FROM last)::text AS sequence`,
    [scope.restaurantId, scope.locationId, now, JSON.stringify(rows)],
  )
  for (const [key, { last, cost }] of lines) {
    const b = balances.get(key) as StockBalance
    b.sequence = Number(first?.sequence) + last
    if (cost !== null) b.cost_sequence = Number(first?.sequence) + cost
  }
  const touched = [...new Set(rows.map(keyOf))].map((k) => {
    const b = balances.get(k) as StockBalance
    return { ...b, average_n: b.average?.n ?? null, average_d: b.average?.d ?? null }
  })
  await tx.query(
    `INSERT INTO stock_balances (restaurant_id, location_id, warehouse_id, ingredient_id, quantity,
       value, average_n, average_d, sequence, cost_sequence, updated_at)
     SELECT $1, $2, b.warehouse_id, b.ingredient_id, b.quantity, b.value, b.average_n, b.average_d,
       b.sequence, b.cost_sequence, $3
     FROM jsonb_to_recordset($4::jsonb) AS b (warehouse_id text, ingredient_id text,
       quantity bigint, value bigint, average_n bigint, average_d bigint, sequence bigint,
       cost_sequence bigint)
     ON CONFLICT (restaurant_id, warehouse_id, ingredient_id) DO UPDATE
       SET quantity = EXCLUDED.quantity, value = EXCLUDED.value, average_n = EXCLUDED.average_n,
           average_d = EXCLUDED.average_d, sequence = EXCLUDED.sequence,
           cost_sequence = EXCLUDED.cost_sequence, updated_at = EXCLUDED.updated_at`,
    [scope.restaurantId, scope.locationId, now, JSON.stringify(touched)],
  )
  return balances
}

/** Movements someone makes on the panel, among all the sources. */
const PANEL_SOURCE = 'panel'
/** What the orders took or put back (task 2.3): nobody was counting anything. */
export const ORDER_SOURCE = 'order'

const refused = (
  status: 400 | 403 | 409,
  code: string,
  message: string,
): Extract<MovementAnswer, { ok: false }> => ({ ok: false, status, code, message })

/** A count that has to wait for sales the cloud has and could not take yet; null: not known how many. */
const stillToTake = (orders: number | null) =>
  refused(
    409,
    'stock_pending',
    `${orders === null ? 'Faltan pedidos' : orders === 1 ? 'Falta 1 pedido' : `Faltan ${orders} pedidos`} por descontar, y tu conteo quedaría mal. Faro lo intenta solo: espera unos minutos y guarda otra vez.`,
  )

/** The same with orders that failed too many times: it can be saved, once the person knows. */
const toldFirst = (orders: number) =>
  refused(
    409,
    'stock_stuck',
    `Hay ${orders === 1 ? '1 pedido' : `${orders} pedidos`} sin descontar. Si se ${orders === 1 ? 'descuenta' : 'descuentan'} después, se ${orders === 1 ? 'restará' : 'restarán'} de lo que contaste. Si estás de acuerdo, guarda otra vez.`,
  )

/** What a movement by hand does to its stock (docs/DINERO.md, «Existencia, valor y promedio»). */
function changeOf(d: StockMovementData): (before: Stock) => StockChange {
  if (d.type === 'adjustment') return (before) => moveStock(before, d.quantity)
  if (d.type === 'count') return (before) => moveStock(before, d.quantity - before.quantity)
  const cost = d.cost && unitCost(d.cost.pesos, d.cost.factor)
  if (d.type === 'cost_adjustment')
    return (before) => correctCost(before, cost as NonNullable<typeof cost>)
  return (before) => initialStock(d.quantity, cost, before)
}

const reasonOf = (d: StockMovementData) => ('reason' in d ? d.reason : null)

export class Inventory {
  private readonly sql: Sql
  private readonly clock: () => Date

  constructor(sql: Sql, clock: () => Date = () => new Date()) {
    this.sql = sql
    this.clock = clock
  }

  /** Everything the panel's «Inventario» shows of a location, or null without the permission. */
  read(scope: Scope): Promise<InventoryView | null> {
    return inRestaurant(
      this.sql,
      scope.restaurantId,
      async (tx) => {
        if (!(await managesInventory(tx, scope.restaurantId, scope.userId))) return null
        const all = await readRecords(tx, scope.restaurantId, scope.locationId, [
          'restaurants',
          ...MENU,
          ...INVENTORY_ENTITIES,
        ])
        const balances = await tx.query<BalanceRow & { by_hand: string | null }>(
          `SELECT ${BALANCE_COLUMNS}, (
             SELECT max(m.sequence)::text FROM stock_movements m
             WHERE m.restaurant_id = b.restaurant_id AND m.location_id = b.location_id
               AND m.warehouse_id = b.warehouse_id AND m.ingredient_id = b.ingredient_id
               AND m.source <> 'order') AS by_hand
           FROM stock_balances b WHERE restaurant_id = $1 AND location_id = $2`,
          [scope.restaurantId, scope.locationId],
        )
        const now = this.clock()
        // An order with a note that is due is about to be tried, although another try failed.
        const [pending] = await tx.query<Omit<PendingOrders, 'retry_at'> & { retry_at: unknown }>(
          `WITH noted AS (
             SELECT order_id, min(retry_at) AS retry_at, max(attempts) AS attempts
             FROM stock_queue
             WHERE restaurant_id = $1 AND location_id = $2 AND error IS DISTINCT FROM $4
             GROUP BY order_id)
           SELECT count(*)::int AS orders,
                  (count(*) FILTER (WHERE attempts > 0 AND retry_at > $3))::int AS failing,
                  (count(*) FILTER (WHERE attempts >= $6))::int AS stuck,
                  min(retry_at) FILTER (WHERE attempts > 0 AND retry_at > $3) AS retry_at,
                  (SELECT count(DISTINCT order_id)::int FROM stock_queue
                   WHERE restaurant_id = $1 AND location_id = $2 AND error = $4
                     AND added_at > $5) AS before_activation,
                  EXISTS (SELECT 1 FROM hubs WHERE restaurant_id = $1 AND location_id = $2
                    AND stock_missed_from IS NOT NULL) AS missed
           FROM noted`,
          [
            scope.restaurantId,
            scope.locationId,
            now.toISOString(),
            EARLIER,
            new Date(now.getTime() - EARLIER_SHOWN_MS).toISOString(),
            STUCK_ATTEMPTS,
          ],
        )
        const restaurant = all.find((r) => r.entity === 'restaurants')
        return {
          enabled: all.some((r) => r.entity === 'inventory_settings' && r.content.enabled === 1),
          version: await counterOf(tx, scope.restaurantId),
          location_id: scope.locationId,
          rounding_mode: roundingModeOf(restaurant),
          records: all.filter((r) => r !== restaurant).map(panelRecord),
          balances: balances.map((b) => ({
            ...balanceOf(b),
            by_hand: b.by_hand === null ? null : Number(b.by_hand),
          })),
          pending: {
            orders: pending?.orders ?? 0,
            failing: pending?.failing ?? 0,
            stuck: pending?.stuck ?? 0,
            retry_at: pending?.retry_at ? new Date(pending.retry_at as string).toISOString() : null,
            before_activation: pending?.before_activation ?? 0,
            missed: pending?.missed ?? false,
          },
          server_now: now.toISOString(),
          local: await localState(tx, scope.restaurantId, scope.locationId),
        }
      },
      { readOnly: true },
    )
  }

  /**
   * Records an initial stock, an adjustment or a cost correction. The screen makes its id: sent
   * twice, it counts once. `after` is the last movement the screen had of that stock (null: none);
   * if someone moved it by hand since, it is a conflict: both may be fixing the same thing. So is
   * an ingredient that is no longer measured in the unit the screen had.
   *
   * A count says what there is: the sales the cloud already has are taken before it, or it would
   * take them again when they are. If some cannot be, it is refused saying how many. Those that have
   * failed too many times do not stop it if the screen said so: `stuck` is how many it told about.
   */
  async move(
    scope: Scope,
    d: StockMovementData,
    after: number | null,
    stuck = 0,
  ): Promise<MovementAnswer> {
    const first = await this.tryMove(scope, d, after, stuck)
    if (first !== 'missed') return first
    // On its own: it locks the register PC's row, which storing events locks too.
    const noted = await inRestaurant(this.sql, scope.restaurantId, (tx) =>
      noteMissed(tx, scope, this.clock().toISOString()),
    ).then(
      () => true,
      (e) => {
        const { code } = (e ?? {}) as { code?: unknown }
        console.error('Could not note the missed orders yet:', { code })
        return false
      },
    )
    const second = noted ? await this.tryMove(scope, d, after, stuck) : 'missed'
    return second === 'missed' ? stillToTake(null) : second
  }

  private async tryMove(
    scope: Scope,
    d: StockMovementData,
    after: number | null,
    stuck: number,
  ): Promise<MovementAnswer | 'missed'> {
    const now = this.clock().toISOString()
    try {
      return await inRestaurant(this.sql, scope.restaurantId, async (tx) => {
        await lockCounter(tx, scope.restaurantId)
        if (!(await managesInventory(tx, scope.restaurantId, scope.userId)))
          return refused(403, 'no_permission', 'Tu rol no puede administrar el inventario')
        const repeated = await this.repeated(tx, scope, d)
        if (repeated) return repeated
        const problem = await this.problem(tx, scope, d)
        if (problem) return problem
        if (d.type === 'count' || d.type === 'initial') {
          const left = await settleAllNoted(tx, scope, new Date(now))
          if (left === 'missed') return left
          if (left.waiting > 0) return stillToTake(left.waiting)
          if (left.stuck > stuck) return toldFirst(left.stuck)
        }
        const changed =
          d.type === 'count'
            ? await this.changedSince(tx, scope, d)
            : await this.movedByOther(tx, scope, d, after)
        if (changed) return changed
        const balances = await saveMovements(
          tx,
          scope,
          [
            {
              type: d.type,
              warehouseId: d.warehouse_id,
              ingredientId: d.ingredient_id,
              source: PANEL_SOURCE,
              sourceId: d.id,
              reason: reasonOf(d),
              cost: null,
              at: now,
              change: changeOf(d),
            },
          ],
          now,
        )
        return { ok: true, balance: balances.get(keyOf(d)) as StockBalance, repeated: false }
      })
    } catch (e) {
      if (e instanceof StockLimitError) return refused(400, 'invalid_data', e.message)
      throw e
    }
  }

  /**
   * Whether someone moved it by hand since the screen read it. An initial stock is only the first
   * movement, whatever made the others; what the sales took meanwhile is not someone fixing the
   * same thing.
   */
  private async movedByOther(
    tx: Sql,
    scope: Scope,
    d: StockMovementData,
    after: number | null,
  ): Promise<MovementAnswer | null> {
    const initial = d.type === 'initial'
    const [moved] = await tx.query(
      `SELECT 1 FROM stock_movements
       WHERE restaurant_id = $1 AND location_id = $2 AND ingredient_id = $3 AND warehouse_id = $4
         AND source <> 'order' AND sequence > $5 AND (source = $6 OR $7) LIMIT 1`,
      [
        scope.restaurantId,
        scope.locationId,
        d.ingredient_id,
        d.warehouse_id,
        initial ? 0 : (after ?? 0),
        PANEL_SOURCE,
        initial,
      ],
    )
    return moved ? refused(409, 'conflict', new EditConflict().message) : null
  }

  /**
   * Whether there is another quantity than the one the person saw while counting: with it, for
   * the screen to show it before anything is recorded.
   */
  private async changedSince(
    tx: Sql,
    scope: Scope,
    d: Extract<StockMovementData, { type: 'count' }>,
  ): Promise<MovementAnswer | null> {
    const stock = { warehouseId: d.warehouse_id, ingredientId: d.ingredient_id }
    const balance = (await lockBalances(tx, scope.restaurantId, [stock])).get(keyOf(d))
    if ((balance?.quantity ?? 0) === d.seen) return null
    return {
      ...refused(409, 'stock_moved', 'La existencia cambió mientras contabas: revísala y guarda'),
      ...(balance ? { balance } : {}),
    }
  }

  /** The answer to a movement that was already recorded (the same in everything), or null if new. */
  private async repeated(
    tx: Sql,
    scope: Scope,
    d: StockMovementData,
  ): Promise<MovementAnswer | null> {
    const cost = 'cost' in d ? d.cost && unitCost(d.cost.pesos, d.cost.factor) : null
    const [row] = await tx.query<{ same: boolean }>(
      `SELECT warehouse_id = $4 AND ingredient_id = $5 AND type = $6
              -- An initial stock or a count says what there is, not the difference with before.
              AND CASE WHEN type IN ('initial', 'count') THEN quantity_after ELSE quantity END = $7
              AND location_id = $10 AND reason IS NOT DISTINCT FROM $11
              -- The unit it was recorded in: it cannot change once there is a movement.
              AND EXISTS (SELECT 1 FROM records i WHERE i.restaurant_id = $1
                AND i.entity = 'ingredients' AND i.id = $5 AND i.content->>'unit' = $12)
              AND (type IN ('adjustment', 'count') OR (average_n IS NOT DISTINCT FROM $8::bigint
                                           AND average_d IS NOT DISTINCT FROM $9::bigint)) AS same
       FROM stock_movements WHERE restaurant_id = $1 AND source = $2 AND source_id = $3`,
      [
        scope.restaurantId,
        PANEL_SOURCE,
        d.id,
        d.warehouse_id,
        d.ingredient_id,
        d.type,
        d.type === 'cost_adjustment' ? 0 : d.quantity,
        cost ? String(cost.n) : null,
        cost ? String(cost.d) : null,
        scope.locationId,
        reasonOf(d),
        d.unit,
      ],
    )
    if (!row) return null
    if (!row.same) return refused(409, 'conflict', new EditConflict().message)
    const balance = (
      await lockBalances(tx, scope.restaurantId, [
        { warehouseId: d.warehouse_id, ingredientId: d.ingredient_id },
      ])
    ).get(keyOf(d))
    return { ok: true, balance: balance as StockBalance, repeated: true }
  }

  /** Why the movement cannot be recorded, in the person's words. */
  private async problem(
    tx: Sql,
    scope: Scope,
    d: StockMovementData,
  ): Promise<MovementAnswer | null> {
    const invalid = (message: string) => refused(400, 'invalid_data', message)
    const rows = await tx.query<{
      entity: string
      active: string | null
      enabled: string | null
      unit: string | null
    }>(
      `SELECT entity, content->>'active' AS active, content->>'enabled' AS enabled,
              content->>'unit' AS unit
       FROM records
       WHERE restaurant_id = $1 AND (entity = 'inventory_settings'
         OR (entity = 'ingredients' AND id = $2)
         OR (entity = 'warehouses' AND id = $3 AND location_id = $4))`,
      [scope.restaurantId, d.ingredient_id, d.warehouse_id, scope.locationId],
    )
    if (!rows.some((r) => r.entity === 'inventory_settings' && r.enabled === '1'))
      return invalid('El inventario está apagado: actívalo antes de editarlo')
    const ingredient = rows.find((r) => r.entity === 'ingredients' && r.active === '1')
    if (!ingredient) return invalid('Ese insumo no existe o está archivado')
    if (!rows.some((r) => r.entity === 'warehouses' && r.active === '1'))
      return invalid('Esa bodega no existe o está archivada')
    if (ingredient.unit !== d.unit) return refused(409, 'conflict', new EditConflict().message)
    return null
  }

  /** The latest movements of an ingredient in the location, newest first; null without permission. */
  history(
    scope: Scope,
    ingredientId: string,
    before: number | null,
    /** Only the one the panel sent with this id. */
    id: string | null = null,
    kind: HistoryKind = 'all',
  ): Promise<{ movements: MovementView[]; more: boolean } | null> {
    return inRestaurant(
      this.sql,
      scope.restaurantId,
      async (tx) => {
        if (!(await managesInventory(tx, scope.restaurantId, scope.userId))) return null
        const rows = await tx.query<
          BalanceRow & {
            type: string
            panel_id: string | null
            quantity_after: string
            value_after: string
            reason: string | null
            user_name: string | null
            at: unknown
            order_id: string | null
            dish: string | null
            units: number | null
            table_name: string | null
            channel: string | null
            order_number: number | null
            event_type: string | null
            part: number
            to_waste: boolean
          }
        >(
          `SELECT m.sequence::text, m.warehouse_id, m.ingredient_id, m.type, m.quantity::text,
                  m.value::text, m.quantity_after::text, m.value_after::text, m.average_n::text,
                  m.average_d::text, m.reason, m.at, u.content->>'name' AS user_name,
                  CASE WHEN m.source = $6 THEN m.source_id END AS panel_id,
                  m.order_id, m.dish, m.units, t.content->>'name' AS table_name, m.channel,
                  m.order_number, m.part, e.type AS event_type, w.found AS to_waste
           FROM stock_movements m
           -- A dish voided after being made stops being a sale and becomes waste: two movements one
           -- after the other that change nothing. The person reads the second one, except among
           -- the sales, that have to add up. The other way around it is a correction (it was not
           -- made, it is known now), and it is told as such.
           CROSS JOIN LATERAL (SELECT m.type = 'consumption' AND m.quantity > 0 AND EXISTS (
             SELECT 1 FROM stock_movements w
             WHERE w.restaurant_id = m.restaurant_id AND w.sequence = m.sequence + 1
               AND w.type = 'waste' AND w.quantity < 0 AND w.source = m.source AND w.source_id = m.source_id
               AND w.item_id = m.item_id AND w.ingredient_id = m.ingredient_id) AS found) w
           LEFT JOIN records u ON u.restaurant_id = m.restaurant_id AND u.entity = 'users'
             AND u.id = m.user_id
           LEFT JOIN records t ON t.restaurant_id = m.restaurant_id AND t.entity = 'dining_tables'
             AND t.id = m.table_id
           LEFT JOIN events e ON m.source = 'order' AND e.restaurant_id = m.restaurant_id
             AND e.id = m.source_id
           WHERE m.restaurant_id = $1 AND m.location_id = $2 AND m.ingredient_id = $3
             AND ($4::bigint IS NULL OR m.sequence < $4)
             AND ($7::text IS NULL OR (m.source = $6 AND m.source_id = $7))
             ${HISTORY_KINDS[kind]}
             ${kind === 'sales' ? '' : 'AND NOT w.found'}
           ORDER BY m.sequence DESC LIMIT $5`,
          [
            scope.restaurantId,
            scope.locationId,
            ingredientId,
            before,
            HISTORY_PAGE + 1,
            PANEL_SOURCE,
            id,
          ],
        )
        return {
          movements: rows.slice(0, HISTORY_PAGE).map((r) => ({
            sequence: Number(r.sequence),
            id: r.panel_id,
            warehouse_id: r.warehouse_id,
            type: r.type,
            quantity: Number(r.quantity),
            value: Number(r.value),
            quantity_after: Number(r.quantity_after),
            value_after: Number(r.value_after),
            average: averageOf(r),
            reason: r.reason,
            user: r.user_name,
            at: new Date(r.at as string).toISOString(),
            order:
              r.order_id === null
                ? null
                : {
                    dish: r.dish ?? '',
                    units: r.units ?? 0,
                    table: r.table_name,
                    channel: r.channel ?? 'dine_in',
                    number: r.order_number,
                    event: r.event_type,
                  },
            correction: r.part > 0,
            to_waste: r.to_waste,
          })),
          more: rows.length > HISTORY_PAGE,
        }
      },
      { readOnly: true },
    )
  }
}

/** How the restaurant rounds its prices without tax (`config.rounding_mode`). */
function roundingModeOf(restaurant: StoredRecord | undefined): RoundingMode {
  let config: unknown
  try {
    config = JSON.parse(String(restaurant?.content.config ?? '{}'))
  } catch {
    config = {}
  }
  return lenientConfig(config).config.rounding_mode
}
