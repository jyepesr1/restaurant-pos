import { newId, type OrderEvent, report, summaryReport } from '@pos/core'
import { closingJson, MemoryStore, ordersOf, type PeriodSummary, reportData } from '@pos/sync'
import { beforeEach, describe, expect, it } from 'vitest'
import { cashPaymentData, event, itemCopy } from '../../../packages/core/src/testing/factory'
import { inRestaurant } from './cloud'
import { type ReportConfig, saveDays, summarizePeriod } from './report-days'
import { locationScopes } from './reports'
import { panelRequest } from './testing/panel'
import { person, publish, signInAs } from './testing/session'
import { ADMIN, createWorld, type TestHub, type World } from './testing/world'

// The business days' report summaries in the cloud (task 1.11c-3): what makes a stored day old,
// that a day computed while an event arrives is not kept, the «preparing» answer of a long period,
// the lists left out past 31 days, rebuilding what is stored and the register PC's route.

const CONFIG: ReportConfig = { sales_by_waiter: 'added_by', rounding_mode: 'half_up' }
const CASHIER = newId()
const REGISTER = newId()

let m: World
let hub: TestHub
let sequence = 0

beforeEach(async () => {
  m = await createWorld()
  hub = await m.newHub()
  sequence = 0
})

const at = (day: string, minute = 0) =>
  new Date(Date.parse(`${day}T17:00:00.000Z`) + minute * 60_000).toISOString()

/** Numbered in the hub's order, with its business day. */
const stamp = (e: OrderEvent, day: string, minute = 0): OrderEvent => {
  sequence += 1
  return { ...e, sequence, business_day: day, received_at: at(day, minute) }
}

const shiftEvent = (shift: string, type: string, data: unknown, day: string) =>
  ({
    id: newId(),
    type,
    schema_version: 1,
    aggregate_type: 'register_shift',
    aggregate_id: shift,
    related: [],
    data,
    session_id: null,
    user_id: CASHIER,
    device_id: REGISTER,
    authorization_id: null,
    reason: null,
    device_time: at(day),
    hub_estimated_time: at(day),
    base_sequence: 0,
    assignments: {},
    affects: [],
    authorized_by_id: null,
  }) as unknown as OrderEvent

/** A table paid in cash in that shift and closed, all on `day`. */
function paidTable(day: string, shift: string, price = 40_900): OrderEvent[] {
  const order = newId()
  const item = itemCopy({ unit_price: price })
  return [
    event(order, 'OrderOpened', { channel: 'dine_in', table_id: newId(), guests: 2 }),
    event(order, 'ItemAdded', item),
    event(order, 'PaymentRecorded', cashPaymentData(price, { register_shift_id: shift })),
    event(order, 'OrderClosed', {}),
  ].map((e) => stamp(e, day))
}

function openShift(day: string, shift: string) {
  return stamp(shiftEvent(shift, 'ShiftOpened', { register_id: REGISTER, base: 100_000 }, day), day)
}

function closeShift(day: string, shift: string, counted: number) {
  const count = newId()
  return [
    stamp(
      shiftEvent(
        shift,
        'CashCountRecorded',
        { cash_count_id: count, tally: [{ value: counted, quantity: 1 }], counted_cash: counted },
        day,
      ),
      day,
    ),
    stamp(
      shiftEvent(
        shift,
        'ShiftClosed',
        {
          cash_count_id: count,
          expected_cash: counted,
          counted_cash: counted,
          variance: 0,
          justification: null,
          other_methods: [],
        },
        day,
      ),
      day,
    ),
  ]
}

const uploaded: OrderEvent[] = []
async function upload(events: OrderEvent[]) {
  const r = await m.cloud.receiveEvents(hub.hub, events)
  expect(r.every((x) => x.status === 'saved')).toBe(true)
  uploaded.push(...events)
}

/** One read as the panel does it (read-only snapshot), then saving what was computed. */
async function read(from: string, until: string, budget = { days: 62, ms: 60_000 }) {
  const answer = await inRestaurant(
    m.sql,
    hub.restaurantId,
    async (tx) => {
      const { all } = await locationScopes(tx, hub.restaurantId, hub.hub.locationId)
      return summarizePeriod(tx, all, hub.hub.locationId, from, until, CONFIG, { budget })
    },
    { readOnly: true },
  )
  await inRestaurant(m.sql, hub.restaurantId, (tx) =>
    saveDays(tx, hub.restaurantId, hub.hub.locationId, answer.computed, m.clock.now),
  )
  return answer
}

function hubReport(from: string, until: string) {
  const store = new MemoryStore()
  for (const e of uploaded) store.saveEvent(e, e.id, ordersOf(e))
  const data = reportData(store, from, until)
  return {
    report: report({ ...data, config: CONFIG }),
    closings: JSON.parse(JSON.stringify(data.registerClosings.map(closingJson))),
  }
}

const asReport = (s: PeriodSummary, from: string, until: string) => ({
  report: summaryReport(s.report, from, until),
  closings: s.closings.map((c) => c.closing),
})

const rows = async () =>
  (
    await m.db.query<{ day: string; version: string; computed_version: string | null }>(
      `SELECT business_day::text AS day, version::text, computed_version::text FROM report_days
       WHERE restaurant_id = $1 ORDER BY 1`,
      [hub.restaurantId],
    )
  ).rows

beforeEach(() => {
  uploaded.length = 0
})

describe('what makes a stored day old', () => {
  it('a late charge of a shift closed on another day computes that close again', async () => {
    const shift = newId()
    await upload([openShift('2026-11-02', shift), ...paidTable('2026-11-02', shift)])
    await upload([...paidTable('2026-11-03', shift), ...closeShift('2026-11-03', shift, 181_800)])
    const before = await read('2026-11-02', '2026-11-03')
    if (before.status !== 'ready') throw new Error('not ready')
    expect(asReport(before.summary, '2026-11-02', '2026-11-03')).toEqual(
      hubReport('2026-11-02', '2026-11-03'),
    )
    // A phone that was offline: its payment in that shift, of the 2nd, arrives after the close.
    const late = paidTable('2026-11-02', shift, 12_900)
    await upload(late)
    // Both days are old: the 2nd (its own) and the 3rd (the close that reads the shift's charges).
    const old = (await rows()).filter((r) => r.version !== r.computed_version).map((r) => r.day)
    expect(old).toEqual(['2026-11-02', '2026-11-03'])
    const after = await read('2026-11-02', '2026-11-03')
    if (after.status !== 'ready') throw new Error('not ready')
    expect(after.computed.map((c) => c.day)).toEqual(['2026-11-02', '2026-11-03'])
    expect(asReport(after.summary, '2026-11-02', '2026-11-03')).toEqual(
      hubReport('2026-11-02', '2026-11-03'),
    )
    // Only the 3rd on its own: its close now expects the late cash too.
    const third = await read('2026-11-03', '2026-11-03')
    if (third.status !== 'ready') throw new Error('not ready')
    expect(third.computed).toEqual([])
    expect(asReport(third.summary, '2026-11-03', '2026-11-03')).toEqual(
      hubReport('2026-11-03', '2026-11-03'),
    )
  })

  it("a payment that arrives after its void computes again the close of the void's shift", async () => {
    // Shift A takes the payment on the 2nd; shift B voids it on the 3rd and closes on the 4th.
    const a = newId()
    const b = newId()
    const order = newId()
    const price = 40_900
    const payment = event(
      order,
      'PaymentRecorded',
      cashPaymentData(price, { register_shift_id: a }),
    )
    const paid = (payment.data as { payment_id: string }).payment_id
    const first = [
      openShift('2026-11-02', a),
      stamp(
        event(order, 'OrderOpened', { channel: 'dine_in', table_id: newId(), guests: 2 }),
        '2026-11-02',
      ),
      stamp(event(order, 'ItemAdded', itemCopy({ unit_price: price })), '2026-11-02'),
    ]
    const late = stamp(payment, '2026-11-02')
    const rest = [
      openShift('2026-11-03', b),
      stamp(
        event(
          order,
          'PaymentVoided',
          { payment_id: paid, register_shift_id: b },
          { reason: 'Cobro duplicado' },
        ),
        '2026-11-03',
      ),
      ...closeShift('2026-11-04', b, 100_000),
    ]
    // Uploaded out of order: the payment (an earlier sequence) arrives last.
    await upload(first)
    await upload(rest)
    expect((await read('2026-11-02', '2026-11-04')).status).toBe('ready')
    await upload([late])
    const old = (await rows()).filter((r) => r.version !== r.computed_version).map((r) => r.day)
    expect(old).toContain('2026-11-04')
    const fourth = await read('2026-11-04', '2026-11-04')
    if (fourth.status !== 'ready') throw new Error('not ready')
    expect(asReport(fourth.summary, '2026-11-04', '2026-11-04')).toEqual(
      hubReport('2026-11-04', '2026-11-04'),
    )
    const all = await read('2026-11-02', '2026-11-04')
    if (all.status !== 'ready') throw new Error('not ready')
    expect(asReport(all.summary, '2026-11-02', '2026-11-04')).toEqual(
      hubReport('2026-11-02', '2026-11-04'),
    )
  })

  it('a day computed while an event of it arrives is not kept: the next read computes it again', async () => {
    const shift = newId()
    await upload([openShift('2026-11-02', shift), ...paidTable('2026-11-02', shift)])
    const answer = await inRestaurant(
      m.sql,
      hub.restaurantId,
      async (tx) => {
        const { all } = await locationScopes(tx, hub.restaurantId, hub.hub.locationId)
        return summarizePeriod(tx, all, hub.hub.locationId, '2026-11-02', '2026-11-02', CONFIG)
      },
      { readOnly: true },
    )
    // In between, another table of the same day.
    await upload(paidTable('2026-11-02', shift, 9_900))
    await inRestaurant(m.sql, hub.restaurantId, (tx) =>
      saveDays(tx, hub.restaurantId, hub.hub.locationId, answer.computed, m.clock.now),
    )
    expect(await rows()).toEqual([{ day: '2026-11-02', version: '2', computed_version: null }])
    const next = await read('2026-11-02', '2026-11-02')
    if (next.status !== 'ready') throw new Error('not ready')
    expect(next.computed).toHaveLength(1)
    expect(next.summary.report.sales.net).toBe(40_900 + 9_900)
    expect(await rows()).toEqual([{ day: '2026-11-02', version: '2', computed_version: '2' }])
  })

  it('another configuration (or summary format) computes the stored days again', async () => {
    const shift = newId()
    await upload([openShift('2026-11-02', shift), ...paidTable('2026-11-02', shift)])
    expect((await read('2026-11-02', '2026-11-02')).computed).toHaveLength(1)
    expect((await read('2026-11-02', '2026-11-02')).computed).toHaveLength(0)
    const other = await inRestaurant(
      m.sql,
      hub.restaurantId,
      async (tx) => {
        const { all } = await locationScopes(tx, hub.restaurantId, hub.hub.locationId)
        return summarizePeriod(tx, all, hub.hub.locationId, '2026-11-02', '2026-11-02', {
          ...CONFIG,
          rounding_mode: 'half_even',
        })
      },
      { readOnly: true },
    )
    expect(other.computed).toHaveLength(1)
    // A summary of an older format is not trusted either.
    await m.owner.query('UPDATE report_days SET summary_format = 0 WHERE restaurant_id = $1', [
      hub.restaurantId,
    ])
    expect((await read('2026-11-02', '2026-11-02')).computed).toHaveLength(1)
  })
})

describe('a long period', () => {
  async function sixWeeks() {
    const shift = newId()
    await upload([openShift('2026-09-01', shift)])
    for (let d = 0; d < 42; d++) {
      const day = new Date(Date.UTC(2026, 8, 1 + d)).toISOString().slice(0, 10)
      await upload(paidTable(day, shift, 10_000 + d * 100))
    }
  }

  it('past the budget it is «preparing», and each request computes a part', async () => {
    await sixWeeks()
    const budget = { days: 10, ms: 60_000 }
    const progress: number[] = []
    for (;;) {
      const a = await read('2026-09-01', '2026-10-12', budget)
      if (a.status === 'ready') {
        expect(asReport(a.summary, '2026-09-01', '2026-10-12')).toEqual(
          hubReport('2026-09-01', '2026-10-12'),
        )
        break
      }
      expect(a.total).toBe(42)
      progress.push(a.ready)
    }
    expect(progress).toEqual([10, 20, 30, 40])
  })

  it('through the panel: 202 while preparing, then the report; past 31 days, only the totals of the lists', async () => {
    await sixWeeks()
    const owner = person(['remote_access', 'view_reports'], 'Dueña')
    await publish(m, hub, [owner])
    const cookie = await signInAs(m, hub, owner)
    const environment = { reportBudget: { days: 25, ms: 60_000 } }
    const get = (q: string) =>
      panelRequest(m, 'GET', `/v1/panel/reports${q}`, { cookie }, environment)
    const first = await get('?from=2026-09-01&until=2026-10-12')
    expect(first.status).toBe(202)
    expect(await first.json()).toEqual({ preparing: { ready: 25, total: 42 } })
    const second = await get('?from=2026-09-01&until=2026-10-12')
    expect(second.status).toBe(200)
    const body = (await second.json()) as {
      report: { sales: { net: number }; voids: unknown[]; discounts: unknown[] }
      detail_totals: unknown
      by_day: { day: string; net: number }[]
    }
    expect(body.report.sales.net).toBe(hubReport('2026-09-01', '2026-10-12').report.sales.net)
    expect(body.detail_totals).toEqual({
      voids: { count: 0, units: 0, value: 0 },
      cancellations: { count: 0, value: 0 },
      discounts: { count: 0, amount: 0 },
    })
    expect(body.by_day).toHaveLength(42)
    expect(body.by_day[0]).toEqual({
      day: '2026-09-01',
      net: 10_000,
      checks: 1,
      guests: 2,
      tips: 0,
    })
    // 31 days: the lists are there.
    const month = (await (await get('?from=2026-09-01&until=2026-10-01')).json()) as {
      detail_totals: unknown
    }
    expect(month.detail_totals).toBeNull()
  })
})

describe('rebuilding what is stored (admin rebuild-reports)', () => {
  it('marks every day old, gives a row to a day without one and computes them in parts', async () => {
    const shift = newId()
    await upload([openShift('2026-11-02', shift), ...paidTable('2026-11-02', shift)])
    await upload(paidTable('2026-11-03', shift))
    await read('2026-11-02', '2026-11-03')
    // A day uploaded by the code from before migration 9 has no row.
    await m.owner.query(
      `DELETE FROM report_days WHERE restaurant_id = $1 AND business_day = '2026-11-03'`,
      [hub.restaurantId],
    )
    const rebuild = await m.request(
      'POST',
      '/v1/admin/reports/rebuild',
      { restaurant_id: hub.restaurantId },
      ADMIN,
    )
    expect(rebuild.status).toBe(200)
    expect(await rebuild.json()).toEqual({ days: 2 })
    expect(await rows()).toEqual([
      { day: '2026-11-02', version: '2', computed_version: '1' },
      { day: '2026-11-03', version: '1', computed_version: null },
    ])
    const prepare = await m.request(
      'POST',
      '/v1/admin/reports/prepare',
      { restaurant_id: hub.restaurantId },
      ADMIN,
    )
    expect(await prepare.json()).toEqual({ computed: 2, remaining: 0 })
    expect(await rows()).toEqual([
      { day: '2026-11-02', version: '2', computed_version: '2' },
      { day: '2026-11-03', version: '1', computed_version: '1' },
    ])
    const again = await read('2026-11-02', '2026-11-03')
    expect(again.computed).toEqual([])
    if (again.status !== 'ready') throw new Error('not ready')
    expect(asReport(again.summary, '2026-11-02', '2026-11-03')).toEqual(
      hubReport('2026-11-02', '2026-11-03'),
    )
    // Without the admin token, nothing.
    expect(
      (await m.request('POST', '/v1/admin/reports/rebuild', { restaurant_id: hub.restaurantId }))
        .status,
    ).toBe(401)
  })
})

describe('the register PC asks for the days before it was installed (GET /v1/hubs/report-summary)', () => {
  it('gives the sum of the days with the cloud’s configuration; refuses what is not valid', async () => {
    const shift = newId()
    await upload([openShift('2026-11-02', shift), ...paidTable('2026-11-02', shift)])
    await upload(paidTable('2026-11-03', shift, 7_000))
    const get = (q: string, credential = hub.credential) =>
      m.request('GET', `/v1/hubs/report-summary${q}`, undefined, credential)
    const r = await get('?from=2026-11-01&until=2026-11-03')
    expect(r.status).toBe(200)
    const body = (await r.json()) as { config: ReportConfig; summary: PeriodSummary }
    expect(body.config).toEqual(CONFIG)
    expect(asReport(body.summary, '2026-11-01', '2026-11-03')).toEqual(
      hubReport('2026-11-01', '2026-11-03'),
    )
    for (const q of ['', '?from=2026-11-03&until=2026-11-01', '?from=2026-02-30&until=2026-03-01'])
      expect((await get(q)).status, q).toBe(400)
    expect((await get('?from=2026-01-01&until=2026-03-31')).status).toBe(400)
    expect((await get('?from=2026-11-01&until=2026-11-03', 'otra')).status).toBe(401)
  })
})
