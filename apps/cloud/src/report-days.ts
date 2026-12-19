import type { Cancellation, ReportDiscount, ReportInput, VoidEntry } from '@pos/core'
import { type PeriodSummary, periodSummary, sumPeriodSummaries } from '@pos/sync'
import { inRestaurant } from './cloud'
import {
  CloudStore,
  cloudReportData,
  loadAggregates,
  loadPeriod,
  locationScopes,
  PERIOD_TYPES,
  type Scope,
} from './reports'
import { readConfig } from './snapshots'
import type { Sql } from './sql'

// Each business day's report summary per location, kept in `report_days` (task 1.11c-3,
// docs/KPIS.md#sumar-períodos): any period is the sum of its days. A day's summary is computed with
// the hub's own code (`reportData` and `summarize` over the location's events) the first time it is
// asked for, and again when an event arrives that can change it (`receiveEvents` raises the day's
// `version`). A request computes at most a budget of days: a long period with many days to compute
// is «being prepared» and the panel asks again.

/**
 * The summary's shape (`PeriodSummary`): with another number, what is stored is computed again. Goes
 * up whenever `summarize`, `reportData` or the summary's fields change. 2: the payment voids without
 * their payment (`orphanVoids`) and the tip payouts net of their voids («Caja y dinero»).
 */
export const SUMMARY_FORMAT = 2

/** The lists of each table (voids, cancellations, discounts) only up to this many days. */
export const MAX_DETAIL_DAYS = 31

/** What the reports are computed with. */
export type ReportConfig = ReportInput['config']

/** At most this many days to compute in one request, and for at most this long (ms). */
export interface Budget {
  days: number
  ms: number
}
export const DEFAULT_BUDGET: Budget = { days: 62, ms: 5_000 }

/** Consecutive days loaded together: one read of a week's events serves its seven days. */
const CHUNK_DAYS = 7
/** How many stored summaries are read (and summed) at once. */
const PAGE_DAYS = 31

const DAY_MS = 86_400_000
const dayNumber = (day: string) => Date.parse(`${day}T00:00:00Z`) / DAY_MS

/** A day whose summary is computed again, with the version it was computed from (0: no row). */
export interface Computed {
  day: string
  seen: number
  summary: PeriodSummary
}

/** A day's stored summary: whether it is good, and its version. */
interface DayState {
  day: string
  version: number
  fresh: boolean
}

/** The location's days with events in the period (rows of `report_days`), oldest first. */
async function daysOf(
  tx: Sql,
  restaurantId: string,
  locationId: string,
  from: string,
  until: string,
  config: ReportConfig,
): Promise<DayState[]> {
  const rows = await tx.query<{ day: string; version: string | number; fresh: boolean | null }>(
    `SELECT business_day::text AS day, version,
            (computed_version = version AND summary_format = $5
             AND summary -> 'report' -> 'config' = $6::jsonb) AS fresh
     FROM report_days
     WHERE restaurant_id = $1 AND location_id = $2 AND business_day BETWEEN $3::date AND $4::date
     ORDER BY business_day`,
    [restaurantId, locationId, from, until, SUMMARY_FORMAT, JSON.stringify(config)],
  )
  return rows.map((r) => ({ day: r.day, version: Number(r.version), fresh: r.fresh === true }))
}

/**
 * Computes those days' summaries (oldest first) within the budget: the events of each run of up to
 * seven consecutive days are loaded once, and each day is computed as the hub computes it.
 */
export async function computeDays(
  tx: Sql,
  scope: Scope,
  days: readonly { day: string; seen: number }[],
  config: ReportConfig,
  budget: Budget = DEFAULT_BUDGET,
): Promise<Computed[]> {
  const started = Date.now()
  const out: Computed[] = []
  const pending = [...days].sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0))
  while (pending.length > 0 && out.length < budget.days) {
    if (out.length > 0 && Date.now() - started > budget.ms) break
    const first = pending[0] as { day: string; seen: number }
    const chunk: { day: string; seen: number }[] = []
    while (
      pending.length > 0 &&
      chunk.length + out.length < budget.days &&
      dayNumber((pending[0] as { day: string }).day) - dayNumber(first.day) < CHUNK_DAYS
    )
      chunk.push(pending.shift() as { day: string; seen: number })
    const last = (chunk.at(-1) as { day: string }).day
    const store = new CloudStore()
    if (scope.hubIds.length === 0) store.markPeriod(PERIOD_TYPES, first.day, last)
    else {
      await loadPeriod(tx, scope, store, PERIOD_TYPES, first.day, last)
      await loadAggregates(tx, scope, store, store.allAggregates())
    }
    for (const { day, seen } of chunk) {
      // A day's summary does not carry the tip pool's opening balance (it is not summed).
      const { data } = await cloudReportData(tx, scope, day, day, { store, tipPoolOpening: 0 })
      out.push({ day, seen, summary: periodSummary(data, config) })
    }
  }
  return out
}

/** The lists of each table when the period is too long to list them: only how many and how much. */
export interface DetailTotals {
  voids: { count: number; units: number; value: number }
  cancellations: { count: number; value: number }
  discounts: { count: number; amount: number }
}

/** One line per business day (the CSV's «Ventas por día»). */
export interface DaySales {
  day: string
  net: number
  checks: number
  guests: number
  tips: number
}

export type PeriodAnswer =
  | {
      status: 'ready'
      summary: PeriodSummary
      /** Null when the lists are included (up to `MAX_DETAIL_DAYS`). */
      detailTotals: DetailTotals | null
      byDay: DaySales[]
      computed: Computed[]
    }
  | { status: 'preparing'; ready: number; total: number; computed: Computed[] }

const emptyTotals = (): DetailTotals => ({
  voids: { count: 0, units: 0, value: 0 },
  cancellations: { count: 0, value: 0 },
  discounts: { count: 0, amount: 0 },
})

/** Moves a summary's lists into the totals (exact: the sum of lists is their concatenation). */
function intoTotals(s: PeriodSummary, totals: DetailTotals): PeriodSummary {
  const r = s.report
  const add = <T>(list: readonly T[], f: (x: T) => void) => {
    for (const x of list) f(x)
  }
  add(r.voids as readonly VoidEntry[], (a) => {
    totals.voids.count += 1
    totals.voids.units += a.units
    totals.voids.value += a.value
  })
  add(r.cancellations as readonly Cancellation[], (c) => {
    totals.cancellations.count += 1
    totals.cancellations.value += c.value
  })
  // Each entry of the list, as the list counts them: a discount taken off when reopening is an
  // entry of its own with the amount negative (docs/KPIS.md#el-detalle-hasta-31-días).
  add(r.discounts as readonly ReportDiscount[], (d) => {
    totals.discounts.count += 1
    totals.discounts.amount += d.amount
  })
  return { ...s, report: { ...r, voids: [], cancellations: [], discounts: [] } }
}

const daySales = (day: string, s: PeriodSummary): DaySales => ({
  day,
  net: s.report.sales.net,
  checks: s.report.sales.checks,
  guests: s.report.sales.guests,
  tips: s.report.sales.tips,
})

/**
 * The period's summary: the sum of its days' summaries. The days whose summary is missing or old
 * are computed in this same snapshot (within the budget; past it, the answer is «preparing»).
 * What was computed comes back in `computed`, to save it after the read (`saveDays`).
 */
export async function summarizePeriod(
  tx: Sql,
  scope: Scope,
  locationId: string,
  from: string,
  until: string,
  config: ReportConfig,
  options: { budget?: Budget; detail?: boolean } = {},
): Promise<PeriodAnswer> {
  const days = await daysOf(tx, scope.restaurantId, locationId, from, until, config)
  const stale = days.filter((d) => !d.fresh).map((d) => ({ day: d.day, seen: d.version }))
  const budget = options.budget ?? DEFAULT_BUDGET
  const computed = await computeDays(tx, scope, stale, config, budget)
  if (computed.length < stale.length)
    return {
      status: 'preparing',
      ready: days.length - stale.length + computed.length,
      total: days.length,
      computed,
    }
  const detail = options.detail ?? true
  const totals = emptyTotals()
  const byComputed = new Map(computed.map((c) => [c.day, c.summary]))
  const byDay: DaySales[] = []
  let sum: PeriodSummary = sumPeriodSummaries([], config)
  const fold = (list: { day: string; summary: PeriodSummary }[]) => {
    for (const x of list) byDay.push(daySales(x.day, x.summary))
    const parts = list.map((x) => (detail ? x.summary : intoTotals(x.summary, totals)))
    sum = sumPeriodSummaries([sum, ...parts], config)
  }
  // The stored ones in pages of a month: the memory is a month's summaries and the running sum,
  // however long the period.
  const stored = days.filter((d) => d.fresh).map((d) => d.day)
  for (let i = 0; i < stored.length; i += PAGE_DAYS) {
    const page = stored.slice(i, i + PAGE_DAYS)
    const rows = await tx.query<{ day: string; summary: PeriodSummary }>(
      `SELECT business_day::text AS day, summary FROM report_days
       WHERE restaurant_id = $1 AND location_id = $2 AND business_day = ANY($3::date[])`,
      [scope.restaurantId, locationId, page],
    )
    fold(rows)
  }
  fold([...byComputed].map(([day, summary]) => ({ day, summary })))
  byDay.sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0))
  return { status: 'ready', summary: sum, detailTotals: detail ? null : totals, byDay, computed }
}

/**
 * Saves what was computed, each day only if it did not change meanwhile (its version is still the
 * one it was computed from): an event that arrived in between leaves it old, and the next read
 * computes it again. A day without a row (events from before migration 9's code) gets one.
 */
export async function saveDays(
  tx: Sql,
  restaurantId: string,
  locationId: string,
  computed: readonly Computed[],
  now: Date,
): Promise<void> {
  if (computed.length === 0) return
  const rows = (seen: boolean) =>
    JSON.stringify(
      computed
        .filter((c) => c.seen > 0 === seen)
        .sort((a, b) => (a.day < b.day ? -1 : 1))
        .map((c) => ({ day: c.day, seen: c.seen, summary: c.summary })),
    )
  await tx.query(
    `UPDATE report_days r SET computed_version = x.seen, summary_format = $3, summary = x.summary,
                              computed_at = $4
     FROM jsonb_to_recordset($5::jsonb) AS x(day date, seen bigint, summary jsonb)
     WHERE r.restaurant_id = $1 AND r.location_id = $2 AND r.business_day = x.day
       AND r.version = x.seen`,
    [restaurantId, locationId, SUMMARY_FORMAT, now.toISOString(), rows(true)],
  )
  await tx.query(
    `INSERT INTO report_days (restaurant_id, location_id, business_day, version, computed_version,
                             summary_format, summary, computed_at)
     SELECT $1, $2, x.day, 1, 1, $3, x.summary, $4
     FROM jsonb_to_recordset($5::jsonb) AS x(day date, seen bigint, summary jsonb)
     ORDER BY x.day
     ON CONFLICT (restaurant_id, location_id, business_day) DO NOTHING`,
    [restaurantId, locationId, SUMMARY_FORMAT, now.toISOString(), rows(false)],
  )
}

/**
 * Every day of the restaurant with events gets its row, and every row's summary is marked old: the
 * next read computes it again (`admin rebuild-reports`: a day uploaded while migration 9 was
 * applied and the Worker was still the previous one, or a change in how reports are computed
 * that did not raise SUMMARY_FORMAT). Returns how many days.
 */
export async function staleAllDays(sql: Sql, restaurantId: string): Promise<number> {
  return inRestaurant(sql, restaurantId, async (tx) => {
    const rows = await tx.query<{ n: string | number }>(
      `WITH touched AS (
         INSERT INTO report_days (restaurant_id, location_id, business_day)
         SELECT DISTINCT e.restaurant_id, h.location_id, e.business_day
         FROM events e JOIN hubs h ON h.restaurant_id = e.restaurant_id AND h.id = e.hub_id
         WHERE e.restaurant_id = $1
         ORDER BY 1, 2, 3
         ON CONFLICT (restaurant_id, location_id, business_day)
           DO UPDATE SET version = report_days.version + 1
         RETURNING 1
       )
       SELECT count(*) AS n FROM touched`,
      [restaurantId],
    )
    return Number(rows[0]?.n ?? 0)
  })
}

/** The oldest and newest day `daysOf` can be asked for: every day. */
const ALL_DAYS = ['1900-01-01', '9999-12-31'] as const

/**
 * Computes the location's days whose summary is missing or old, within the budget (`admin
 * rebuild-reports`, so the owner's first long report does not wait). Returns what was computed and
 * how many are left.
 */
export async function prepareLocation(
  tx: Sql,
  scope: Scope,
  locationId: string,
  config: ReportConfig,
  budget: Budget = DEFAULT_BUDGET,
): Promise<{ computed: Computed[]; remaining: number }> {
  const days = await daysOf(tx, scope.restaurantId, locationId, ...ALL_DAYS, config)
  const stale = days.filter((d) => !d.fresh).map((d) => ({ day: d.day, seen: d.version }))
  const computed = await computeDays(tx, scope, stale, config, budget)
  return { computed, remaining: stale.length - computed.length }
}

/**
 * `prepareLocation` for each of the restaurant's locations with something to compute, one
 * transaction to read and one to save each. Returns how many days are left (the admin command asks
 * again until none).
 */
export async function prepareRestaurant(
  sql: Sql,
  restaurantId: string,
  now: Date,
  budget: Budget = DEFAULT_BUDGET,
): Promise<{ computed: number; remaining: number }> {
  const locations = await inRestaurant(
    sql,
    restaurantId,
    (tx) =>
      tx.query<{ location_id: string }>(
        'SELECT DISTINCT location_id FROM report_days WHERE restaurant_id = $1 ORDER BY 1',
        [restaurantId],
      ),
    { readOnly: true },
  )
  let computed = 0
  let remaining = 0
  for (const { location_id: locationId } of locations) {
    const r = await inRestaurant(
      sql,
      restaurantId,
      async (tx) => {
        const { config: full } = await readConfig(tx, restaurantId, locationId)
        const config = { sales_by_waiter: full.sales_by_waiter, rounding_mode: full.rounding_mode }
        const { all } = await locationScopes(tx, restaurantId, locationId)
        return prepareLocation(tx, all, locationId, config, budget)
      },
      { readOnly: true },
    )
    if (r.computed.length > 0)
      await inRestaurant(sql, restaurantId, (tx) =>
        saveDays(tx, restaurantId, locationId, r.computed, now),
      )
    computed += r.computed.length
    remaining += r.remaining
  }
  return { computed, remaining }
}
