import { newId, type OrderEvent, report, summaryReport } from '@pos/core'
import { MemoryStore, ordersOf, type PeriodSummary, reportData } from '@pos/sync'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cashPaymentData, event, itemCopy } from '../../../packages/core/src/testing/factory'
import { inRestaurant } from './cloud'
import {
  type Computed,
  computeDays,
  prepareRestaurant,
  type ReportConfig,
  SUMMARY_FORMAT,
  saveDays,
  staleAllDays,
  summarizePeriod,
} from './report-days'
import { locationScopes } from './reports'
import { panelRequest } from './testing/panel'
import { person, publish, signInAs } from './testing/session'
import { ADMIN, createWorld, secondActiveHub, type TestHub, type World } from './testing/world'

// Edges of the business days' report summaries (task 1.11c-3): late events, duplicates, two hubs of
// a location uploading at once, empty days, a configuration or format that changes, the budget,
// the version that changes between reading and saving, isolation between restaurants and
// locations, and the routes' refusals.

const CONFIG: ReportConfig = { sales_by_waiter: 'added_by', rounding_mode: 'half_up' }
const CASHIER = newId()
const REGISTER = newId()

let m: World
let hub: TestHub
let sequence = 0
const uploaded: OrderEvent[] = []

beforeEach(async () => {
  m = await createWorld()
  hub = await m.newHub()
  sequence = 0
  uploaded.length = 0
})

afterEach(() => {
  vi.restoreAllMocks()
})

const at = (day: string, minute = 0) =>
  new Date(Date.parse(`${day}T17:00:00.000Z`) + minute * 60_000).toISOString()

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

function paidTable(day: string, shift: string, price = 40_900, tip = 0): OrderEvent[] {
  const order = newId()
  const item = itemCopy({ unit_price: price })
  return [
    event(order, 'OrderOpened', { channel: 'dine_in', table_id: newId(), guests: 2 }),
    event(order, 'ItemAdded', item),
    event(order, 'PaymentRecorded', cashPaymentData(price, { register_shift_id: shift, tip })),
    event(order, 'OrderClosed', {}),
  ].map((e) => stamp(e, day))
}

const openShift = (day: string, shift: string) =>
  stamp(shiftEvent(shift, 'ShiftOpened', { register_id: REGISTER, base: 100_000 }, day), day)

const dayPlus = (from: string, n: number) =>
  new Date(Date.parse(`${from}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10)

async function upload(events: OrderEvent[], to: TestHub = hub) {
  const r = await m.cloud.receiveEvents(to.hub, events)
  expect(r.every((x) => x.status === 'saved')).toBe(true)
  uploaded.push(...events)
}

async function readAs(
  restaurantHub: TestHub,
  from: string,
  until: string,
  options: { budget?: { days: number; ms: number }; config?: ReportConfig; detail?: boolean } = {},
) {
  const answer = await inRestaurant(
    m.sql,
    restaurantHub.restaurantId,
    async (tx) => {
      const { all } = await locationScopes(
        tx,
        restaurantHub.restaurantId,
        restaurantHub.hub.locationId,
      )
      return summarizePeriod(
        tx,
        all,
        restaurantHub.hub.locationId,
        from,
        until,
        options.config ?? CONFIG,
        { budget: options.budget ?? { days: 62, ms: 60_000 }, detail: options.detail },
      )
    },
    { readOnly: true },
  )
  await inRestaurant(m.sql, restaurantHub.restaurantId, (tx) =>
    saveDays(
      tx,
      restaurantHub.restaurantId,
      restaurantHub.hub.locationId,
      answer.computed,
      m.clock.now,
    ),
  )
  return answer
}
const read = (from: string, until: string, options = {}) => readAs(hub, from, until, options)

function hubReport(from: string, until: string, config = CONFIG) {
  const store = new MemoryStore()
  for (const e of uploaded) store.saveEvent(e, e.id, ordersOf(e))
  return report({ ...reportData(store, from, until), config })
}
const asReport = (s: PeriodSummary, from: string, until: string) =>
  summaryReport(s.report, from, until)

const rows = async (h: TestHub = hub) =>
  (
    await m.db.query<{ day: string; version: string; computed_version: string | null }>(
      `SELECT business_day::text AS day, version::text, computed_version::text FROM report_days
       WHERE restaurant_id = $1 AND location_id = $2 ORDER BY 1`,
      [h.restaurantId, h.hub.locationId],
    )
  ).rows

async function ready(from: string, until: string, options = {}) {
  const a = await read(from, until, options)
  if (a.status !== 'ready') throw new Error('not ready')
  return a
}

describe('late, repeated and rejected events', () => {
  it('an event that arrives days late marks only the days it can change', async () => {
    const shift = newId()
    await upload([openShift('2026-11-02', shift), ...paidTable('2026-11-02', shift)])
    await upload(paidTable('2026-11-05', shift, 7_000))
    await upload(paidTable('2026-11-06', shift, 8_000))
    await ready('2026-11-02', '2026-11-06')
    expect((await rows()).every((r) => r.version === r.computed_version)).toBe(true)
    // A phone that was offline: a table of the 2nd, paid in cash, arrives on the 6th.
    await upload(paidTable('2026-11-02', shift, 5_000))
    const old = (await rows()).filter((r) => r.version !== r.computed_version).map((r) => r.day)
    expect(old).toEqual(['2026-11-02'])
    const after = await ready('2026-11-02', '2026-11-06')
    expect(after.computed.map((c) => c.day)).toEqual(['2026-11-02'])
    expect(asReport(after.summary, '2026-11-02', '2026-11-06')).toEqual(
      hubReport('2026-11-02', '2026-11-06'),
    )
  })

  it('an item added to an order closed on an earlier day (a phone that was offline) marks the day that closed it', async () => {
    const shift = newId()
    const order = newId()
    const first = itemCopy({ unit_price: 10_000 })
    await upload([
      openShift('2026-11-02', shift),
      ...[
        event(order, 'OrderOpened', { channel: 'dine_in', table_id: newId(), guests: 2 }),
        event(order, 'ItemAdded', first),
        event(order, 'PaymentRecorded', cashPaymentData(10_000, { register_shift_id: shift })),
        event(order, 'OrderClosed', {}),
      ].map((e) => stamp(e, '2026-11-02')),
    ])
    await upload(paidTable('2026-11-04', shift, 5_000))
    await ready('2026-11-02', '2026-11-04')
    const late = itemCopy({ unit_price: 3_000 })
    await upload([stamp(event(order, 'ItemAdded', late), '2026-11-04', 5)])
    const old = (await rows()).filter((r) => r.version !== r.computed_version).map((r) => r.day)
    expect(old).toEqual(['2026-11-02', '2026-11-04'])
    const after = await ready('2026-11-02', '2026-11-04')
    expect(asReport(after.summary, '2026-11-02', '2026-11-04')).toEqual(
      hubReport('2026-11-02', '2026-11-04'),
    )
  })

  it('an event already stored, resent, changes no version', async () => {
    const shift = newId()
    const events = [openShift('2026-11-02', shift), ...paidTable('2026-11-02', shift)]
    await upload(events)
    await ready('2026-11-02', '2026-11-02')
    const before = await rows()
    const again = await m.cloud.receiveEvents(hub.hub, events)
    expect(again.map((r) => r.status)).toEqual(events.map(() => 'already_stored'))
    expect(await rows()).toEqual(before)
    expect((await ready('2026-11-02', '2026-11-02')).computed).toEqual([])
  })

  it('a divergent event (same id, other content) marks nothing and the stored day stays good', async () => {
    const shift = newId()
    const events = [openShift('2026-11-02', shift), ...paidTable('2026-11-02', shift)]
    await upload(events)
    await ready('2026-11-02', '2026-11-02')
    const before = await rows()
    const tampered = {
      ...(events[2] as OrderEvent),
      data: cashPaymentData(1, { register_shift_id: shift }),
    } as OrderEvent
    const r = await m.cloud.receiveEvents(hub.hub, [tampered])
    expect(r.map((x) => x.status)).toEqual(['divergent'])
    expect(await rows()).toEqual(before)
    const next = await ready('2026-11-02', '2026-11-02')
    expect(next.computed).toEqual([])
    expect(next.summary.report.sales.net).toBe(40_900)
  })

  it('an invalid event in the batch marks nothing for it, the valid ones do', async () => {
    const shift = newId()
    await upload([openShift('2026-11-02', shift)])
    await ready('2026-11-02', '2026-11-02')
    const good = paidTable('2026-11-02', shift)
    const bad = { ...(good[0] as OrderEvent), id: 'no-es-ulid' } as OrderEvent
    const r = await m.cloud.receiveEvents(hub.hub, [bad, ...good.slice(1)])
    expect(r[0]?.status).toBe('invalid')
    expect((await rows())[0]).toMatchObject({ version: '2', computed_version: '1' })
  })
})

// PGlite has one connection: these batches go one after the other, so this checks the versions of
// overlapping days, not the order of the locks (that needs two real Postgres connections).
describe('two hubs of the location uploading overlapping days', () => {
  it('overlapping days in opposite order: every event counts and each batch raises each day', async () => {
    const second = await secondActiveHub(m, hub)
    const shift = newId()
    const a: OrderEvent[] = []
    const b: OrderEvent[] = []
    for (const d of ['2026-11-02', '2026-11-03', '2026-11-04'])
      a.push(...paidTable(d, shift, 10_000))
    for (const d of ['2026-11-04', '2026-11-03', '2026-11-02'])
      b.push(...paidTable(d, shift, 5_000))
    // Each hub numbers its own events from 1.
    const renumber = (list: OrderEvent[]) => list.map((e, i) => ({ ...e, sequence: i + 1 }))
    const [ra, rb] = await Promise.all([
      m.cloud.receiveEvents(hub.hub, renumber(a)),
      m.cloud.receiveEvents(second.hub, renumber(b)),
    ])
    expect([...ra, ...rb].every((x) => x.status === 'saved')).toBe(true)
    const days = await rows()
    expect(days.map((d) => d.day)).toEqual(['2026-11-02', '2026-11-03', '2026-11-04'])
    // Both batches raised each day's version (1 for the first row, +1 for the second batch).
    expect(days.map((d) => d.version)).toEqual(['2', '2', '2'])
  })
})

describe('days without events and the shape of the period', () => {
  it('a day without events in the middle adds nothing, and the days list skips it', async () => {
    const shift = newId()
    await upload([openShift('2026-11-02', shift), ...paidTable('2026-11-02', shift)])
    await upload(paidTable('2026-11-05', shift, 7_000))
    const a = await ready('2026-11-02', '2026-11-05')
    expect(a.byDay.map((d) => d.day)).toEqual(['2026-11-02', '2026-11-05'])
    expect(asReport(a.summary, '2026-11-02', '2026-11-05')).toEqual(
      hubReport('2026-11-02', '2026-11-05'),
    )
  })

  it('a period without any event is an empty report, nothing computed', async () => {
    const a = await ready('2026-11-02', '2026-11-09')
    expect(a.computed).toEqual([])
    expect(a.byDay).toEqual([])
    expect(a.summary.report.sales.net).toBe(0)
    expect(asReport(a.summary, '2026-11-02', '2026-11-09')).toEqual(
      hubReport('2026-11-02', '2026-11-09'),
    )
  })

  it('a period ending before the days with events does not read them', async () => {
    const shift = newId()
    await upload([openShift('2026-11-10', shift), ...paidTable('2026-11-10', shift)])
    const a = await ready('2026-11-01', '2026-11-09')
    expect(a.summary.report.sales.net).toBe(0)
    expect(a.computed).toEqual([])
  })

  it('without detail the lists become totals, and the sum of both ways agrees', async () => {
    const shift = newId()
    await upload([openShift('2026-11-02', shift), ...paidTable('2026-11-02', shift)])
    const order = newId()
    const item = itemCopy({ unit_price: 12_000 })
    await upload(
      [
        event(order, 'OrderOpened', { channel: 'dine_in', table_id: newId(), guests: 1 }),
        event(order, 'ItemAdded', item),
        event(
          order,
          'ItemVoided',
          { item_id: item.item_id, quantity: 1, already_prepared: false, ticket_id: null },
          { reason: 'Cliente cambió de idea' },
        ),
        event(order, 'OrderCanceled', {}, { reason: 'Mesa se fue' }),
      ].map((e) => stamp(e, '2026-11-03')),
    )
    const full = await ready('2026-11-02', '2026-11-03', { detail: true })
    const lean = await ready('2026-11-02', '2026-11-03', { detail: false })
    expect(lean.status === 'ready' && lean.detailTotals).not.toBeNull()
    if (lean.status !== 'ready' || full.status !== 'ready') throw new Error('not ready')
    expect(full.summary.report.voids.length).toBeGreaterThan(0)
    expect(full.summary.report.cancellations.length).toBeGreaterThan(0)
    expect(lean.summary.report.voids).toEqual([])
    expect(lean.summary.report.cancellations).toEqual([])
    expect(lean.detailTotals?.voids.count).toBe(full.summary.report.voids.length)
    expect(lean.detailTotals?.cancellations.count).toBe(full.summary.report.cancellations.length)
    expect(lean.summary.report.sales).toEqual(full.summary.report.sales)
  })
})

describe('configuration and format change', () => {
  it('a configuration changed halfway computes only what does not match, never mixes', async () => {
    const shift = newId()
    await upload([openShift('2026-11-02', shift), ...paidTable('2026-11-02', shift)])
    await upload(paidTable('2026-11-03', shift, 7_000))
    await ready('2026-11-02', '2026-11-02')
    const other: ReportConfig = { ...CONFIG, sales_by_waiter: 'assigned_waiter' }
    const a = await ready('2026-11-02', '2026-11-03', { config: other })
    // Both days are computed with the new configuration (the stored one is for the old one)...
    expect(a.computed.map((c) => c.day)).toEqual(['2026-11-02', '2026-11-03'])
    expect(a.summary.report.config).toEqual(other)
    expect(asReport(a.summary, '2026-11-02', '2026-11-03')).toEqual(
      hubReport('2026-11-02', '2026-11-03', other),
    )
    // ...and asking with the first one again computes them again: one configuration is kept.
    const back = await ready('2026-11-02', '2026-11-03')
    expect(back.computed).toHaveLength(2)
    expect(back.summary.report.config).toEqual(CONFIG)
  })

  it('a stored day with another SUMMARY_FORMAT (or none) is computed again', async () => {
    const shift = newId()
    await upload([openShift('2026-11-02', shift), ...paidTable('2026-11-02', shift)])
    await ready('2026-11-02', '2026-11-02')
    for (const value of [SUMMARY_FORMAT + 1, null]) {
      await m.owner.query('UPDATE report_days SET summary_format = $2 WHERE restaurant_id = $1', [
        hub.restaurantId,
        value,
      ])
      expect((await ready('2026-11-02', '2026-11-02')).computed).toHaveLength(1)
    }
    expect((await ready('2026-11-02', '2026-11-02')).computed).toHaveLength(0)
  })

  it('a stored summary with no content (null) is computed again, not summed as zero', async () => {
    const shift = newId()
    await upload([openShift('2026-11-02', shift), ...paidTable('2026-11-02', shift)])
    await ready('2026-11-02', '2026-11-02')
    await m.owner.query('UPDATE report_days SET summary = NULL WHERE restaurant_id = $1', [
      hub.restaurantId,
    ])
    const a = await ready('2026-11-02', '2026-11-02')
    expect(a.computed).toHaveLength(1)
    expect(a.summary.report.sales.net).toBe(40_900)
  })
})

describe('the budget', () => {
  async function weeks(n: number) {
    const shift = newId()
    await upload([openShift('2026-09-01', shift)])
    for (let d = 0; d < n; d++) await upload(paidTable(dayPlus('2026-09-01', d), shift, 10_000))
  }

  it('the time runs out after the first run of days: each answer advances, none stalls', async () => {
    await weeks(20)
    let now = 1_000
    vi.spyOn(Date, 'now').mockImplementation(() => {
      now += 10_000
      return now
    })
    const progress: number[] = []
    for (let i = 0; i < 10; i++) {
      const a = await read('2026-09-01', '2026-09-20', { budget: { days: 62, ms: 1_000 } })
      if (a.status === 'ready') break
      progress.push(a.ready)
    }
    // A run of seven consecutive days at a time.
    expect(progress).toEqual([7, 14])
    vi.restoreAllMocks()
    const done = await ready('2026-09-01', '2026-09-20')
    expect(asReport(done.summary, '2026-09-01', '2026-09-20')).toEqual(
      hubReport('2026-09-01', '2026-09-20'),
    )
  })

  it('a zero budget in time still computes the first run (progress is guaranteed)', async () => {
    await weeks(10)
    const a = await read('2026-09-01', '2026-09-10', { budget: { days: 62, ms: 0 } })
    expect(a.computed.length).toBeGreaterThanOrEqual(1)
  })

  it('a budget of days smaller than a run cuts the run, in day order', async () => {
    await weeks(10)
    const stale = Array.from({ length: 10 }, (_, d) => ({
      day: dayPlus('2026-09-01', 9 - d),
      seen: 1,
    }))
    const computed = await inRestaurant(
      m.sql,
      hub.restaurantId,
      async (tx) => {
        const { all } = await locationScopes(tx, hub.restaurantId, hub.hub.locationId)
        return computeDays(tx, all, stale, CONFIG, { days: 3, ms: 60_000 })
      },
      { readOnly: true },
    )
    expect(computed.map((c) => c.day)).toEqual(['2026-09-01', '2026-09-02', '2026-09-03'])
  })

  it('days far apart are separate runs, each one loaded on its own', async () => {
    const shift = newId()
    await upload([openShift('2026-01-01', shift), ...paidTable('2026-01-01', shift)])
    await upload(paidTable('2026-06-01', shift, 3_000))
    const a = await ready('2026-01-01', '2026-06-30')
    expect(a.computed.map((c) => c.day)).toEqual(['2026-01-01', '2026-06-01'])
    expect(asReport(a.summary, '2026-01-01', '2026-06-30')).toEqual(
      hubReport('2026-01-01', '2026-06-30'),
    )
  })
})

describe('saving what was computed', () => {
  const computedOf = (day: string, seen: number, net = 1): Computed => ({
    day,
    seen,
    summary: { report: { sales: { net } }, closings: [] } as unknown as PeriodSummary,
  })

  it('a day with no row gets one; one that has a row in the meantime is left alone', async () => {
    const save = (list: Computed[]) =>
      inRestaurant(m.sql, hub.restaurantId, (tx) =>
        saveDays(tx, hub.restaurantId, hub.hub.locationId, list, m.clock.now),
      )
    await save([computedOf('2026-11-02', 0)])
    expect(await rows()).toEqual([{ day: '2026-11-02', version: '1', computed_version: '1' }])
    // An event raises the day to version 2 before a computation from «no row» is saved.
    await upload(paidTable('2026-11-02', newId()))
    expect(await rows()).toEqual([{ day: '2026-11-02', version: '2', computed_version: '1' }])
    await m.owner.query('UPDATE report_days SET computed_version = NULL WHERE restaurant_id = $1', [
      hub.restaurantId,
    ])
    await save([computedOf('2026-11-02', 0, 999)])
    expect(await rows()).toEqual([{ day: '2026-11-02', version: '2', computed_version: null }])
  })

  it('saves nothing for an old version, and saving twice the same result is harmless', async () => {
    await upload(paidTable('2026-11-02', newId()))
    await upload(paidTable('2026-11-02', newId()))
    const save = (list: Computed[]) =>
      inRestaurant(m.sql, hub.restaurantId, (tx) =>
        saveDays(tx, hub.restaurantId, hub.hub.locationId, list, m.clock.now),
      )
    await save([computedOf('2026-11-02', 1)])
    expect(await rows()).toEqual([{ day: '2026-11-02', version: '2', computed_version: null }])
    await save([computedOf('2026-11-02', 2)])
    await save([computedOf('2026-11-02', 2)])
    expect(await rows()).toEqual([{ day: '2026-11-02', version: '2', computed_version: '2' }])
    await save([])
  })

  it('two requests saving the same days at once end with one consistent row each', async () => {
    const shift = newId()
    await upload([openShift('2026-11-02', shift), ...paidTable('2026-11-02', shift)])
    await upload(paidTable('2026-11-03', shift))
    const [a, b] = await Promise.all([
      read('2026-11-02', '2026-11-03'),
      read('2026-11-02', '2026-11-03'),
    ])
    expect(a.status).toBe('ready')
    expect(b.status).toBe('ready')
    expect((await rows()).every((r) => r.version === r.computed_version)).toBe(true)
    expect((await ready('2026-11-02', '2026-11-03')).computed).toEqual([])
  })
})

describe('isolation by restaurant and by location', () => {
  it('another restaurant never sees, changes or recomputes these days', async () => {
    const other = await m.newHub()
    const shift = newId()
    await upload([openShift('2026-11-02', shift), ...paidTable('2026-11-02', shift)])
    await upload(paidTable('2026-11-02', shift, 1_000), other)
    await ready('2026-11-02', '2026-11-02')
    const theirs = await readAs(other, '2026-11-02', '2026-11-02')
    if (theirs.status !== 'ready') throw new Error('not ready')
    expect(theirs.summary.report.sales.net).toBe(1_000)
    // As the other restaurant (row-level security), this one's rows are not there.
    const seen = await inRestaurant(
      m.sql,
      other.restaurantId,
      (tx) => tx.query('SELECT 1 FROM report_days WHERE restaurant_id = $1', [hub.restaurantId]),
      { readOnly: true },
    )
    expect(seen).toEqual([])
    // Writing this restaurant's rows from the other's session is refused or changes nothing.
    await expect(
      inRestaurant(m.sql, other.restaurantId, (tx) =>
        tx.query(
          `INSERT INTO report_days (restaurant_id, location_id, business_day) VALUES ($1, $2, '2026-12-01')`,
          [hub.restaurantId, hub.hub.locationId],
        ),
      ),
    ).rejects.toThrow()
    const changed = await inRestaurant(m.sql, other.restaurantId, (tx) =>
      tx.query(
        `UPDATE report_days SET version = version + 5 WHERE restaurant_id = $1 RETURNING 1`,
        [hub.restaurantId],
      ),
    )
    expect(changed).toEqual([])
    // Saving with this restaurant's id from the other session does nothing either.
    await inRestaurant(m.sql, other.restaurantId, (tx) =>
      saveDays(
        tx,
        hub.restaurantId,
        hub.hub.locationId,
        [{ day: '2026-11-02', seen: 1, summary: {} as PeriodSummary }],
        m.clock.now,
      ),
    )
    expect((await ready('2026-11-02', '2026-11-02')).summary.report.sales.net).toBe(40_900)
  })

  it('the admin routes touch only the restaurant they name', async () => {
    const other = await m.newHub()
    const shift = newId()
    await upload([openShift('2026-11-02', shift), ...paidTable('2026-11-02', shift)])
    await upload(paidTable('2026-11-02', shift), other)
    await ready('2026-11-02', '2026-11-02')
    await readAs(other, '2026-11-02', '2026-11-02')
    const r = await m.request(
      'POST',
      '/v1/admin/reports/rebuild',
      { restaurant_id: hub.restaurantId },
      ADMIN,
    )
    expect(await r.json()).toEqual({ days: 1 })
    expect(await rows(other)).toEqual([{ day: '2026-11-02', version: '1', computed_version: '1' }])
    const p = await m.request(
      'POST',
      '/v1/admin/reports/prepare',
      { restaurant_id: other.restaurantId },
      ADMIN,
    )
    expect(await p.json()).toEqual({ computed: 0, remaining: 0 })
    expect(await rows()).toEqual([{ day: '2026-11-02', version: '2', computed_version: '1' }])
  })

  it('another location of the same restaurant has its own days', async () => {
    const code = await m.cloud.createCode(hub.restaurantId)
    const registered = await m.cloud.registerHub({
      code: code?.code as string,
      restaurant_id: hub.restaurantId,
      hub_id: newId(),
      location_id: newId(),
      name: 'Caja 2',
      instance: 'i',
    })
    if (!registered.ok) throw new Error(registered.reason)
    const two: TestHub = {
      hub: (await m.cloud.authenticate(registered.credential)) as TestHub['hub'],
      credential: registered.credential,
      restaurantId: hub.restaurantId,
    }
    const shift = newId()
    await upload([openShift('2026-11-02', shift), ...paidTable('2026-11-02', shift)])
    const theirs = paidTable('2026-11-02', shift, 2_000).map((e, i) => ({ ...e, sequence: i + 1 }))
    expect((await m.cloud.receiveEvents(two.hub, theirs)).every((x) => x.status === 'saved')).toBe(
      true,
    )
    const a = await ready('2026-11-02', '2026-11-02')
    expect(a.summary.report.sales.net).toBe(40_900)
    const b = await readAs(two, '2026-11-02', '2026-11-02')
    if (b.status !== 'ready') throw new Error('not ready')
    expect(b.summary.report.sales.net).toBe(2_000)
    // The hub's route: each one's own sum.
    const viaRoute = async (h: TestHub) =>
      (
        (await (
          await m.request(
            'GET',
            '/v1/hubs/report-summary?from=2026-11-02&until=2026-11-02',
            undefined,
            h.credential,
          )
        ).json()) as { summary: PeriodSummary }
      ).summary.report.sales.net
    expect(await viaRoute(hub)).toBe(40_900)
    expect(await viaRoute(two)).toBe(2_000)
  })
})

describe('rebuilding and preparing', () => {
  it('rebuild on a restaurant without events, or an unknown one, is zero days', async () => {
    expect(await staleAllDays(m.sql, hub.restaurantId)).toBe(0)
    expect(await staleAllDays(m.sql, newId())).toBe(0)
    expect(await prepareRestaurant(m.sql, hub.restaurantId, m.clock.now)).toEqual({
      computed: 0,
      remaining: 0,
    })
  })

  it('prepare in parts reaches zero left and a second prepare computes nothing', async () => {
    const shift = newId()
    await upload([openShift('2026-09-01', shift)])
    for (let d = 0; d < 20; d++) await upload(paidTable(dayPlus('2026-09-01', d), shift, 10_000))
    await staleAllDays(m.sql, hub.restaurantId)
    const budget = { days: 8, ms: 60_000 }
    const left: number[] = []
    for (let i = 0; i < 10; i++) {
      const r = await prepareRestaurant(m.sql, hub.restaurantId, m.clock.now, budget)
      left.push(r.remaining)
      if (r.remaining === 0) break
    }
    expect(left).toEqual([12, 4, 0])
    expect(await prepareRestaurant(m.sql, hub.restaurantId, m.clock.now, budget)).toEqual({
      computed: 0,
      remaining: 0,
    })
  })

  it('rebuild and prepare refuse a bad body, an extra field and a missing token', async () => {
    for (const path of ['/v1/admin/reports/rebuild', '/v1/admin/reports/prepare']) {
      expect((await m.request('POST', path, {}, ADMIN)).status, path).toBe(400)
      expect((await m.request('POST', path, { restaurant_id: 'corto' }, ADMIN)).status).toBe(400)
      expect(
        (await m.request('POST', path, { restaurant_id: newId(), extra: 1 }, ADMIN)).status,
      ).toBe(400)
      expect((await m.request('POST', path, { restaurant_id: newId() })).status).toBe(401)
      expect(
        (await m.request('POST', path, { restaurant_id: newId() }, hub.credential)).status,
      ).toBe(401)
      expect((await m.request('POST', path, { restaurant_id: newId() }, ADMIN)).status).toBe(200)
    }
  })
})

describe('the register PC route (GET /v1/hubs/report-summary), its edges', () => {
  const get = (q: string, credential = hub.credential) =>
    m.request('GET', `/v1/hubs/report-summary${q}`, undefined, credential)

  it('62 days is the longest; 63 is refused; a single day and the same day twice are fine', async () => {
    expect((await get('?from=2026-01-01&until=2026-03-03')).status).toBe(200)
    expect((await get('?from=2026-01-01&until=2026-03-04')).status).toBe(400)
    expect((await get('?from=2026-11-02&until=2026-11-02')).status).toBe(200)
    // Across a year and a leap day.
    expect((await get('?from=2028-02-01&until=2028-04-02')).status).toBe(200)
    expect((await get('?from=2028-02-01&until=2028-04-03')).status).toBe(400)
  })

  it('refuses malformed, impossible and inverted dates', async () => {
    for (const q of [
      '?from=2026-11-02',
      '?until=2026-11-02',
      '?from=hoy&until=2026-11-02',
      '?from=2026-13-01&until=2026-13-02',
      '?from=2026-11-02&until=2026-11-01',
      '?from=2026-11-02T00:00:00Z&until=2026-11-03',
      '?from=%20&until=%20',
      '?from=2026-11-02&until=2026-11-03%27',
    ])
      expect((await get(q)).status, q).toBe(400)
  })

  it('answers 401 for a missing, revoked or unknown credential, and 202 while preparing', async () => {
    expect((await get('?from=2026-11-02&until=2026-11-02', '')).status).toBe(401)
    const shift = newId()
    await upload([openShift('2026-11-02', shift)])
    for (let d = 0; d < 10; d++) await upload(paidTable(dayPlus('2026-11-02', d), shift))
    const environment = { sql: m.sql, adminToken: ADMIN, clock: () => m.clock.now }
    const { handle } = await import('./api')
    const small = await handle(
      new Request(
        'https://cloud.faro.test/v1/hubs/report-summary?from=2026-11-02&until=2026-11-11',
        {
          headers: { authorization: `Bearer ${hub.credential}` },
        },
      ),
      { ...environment, reportBudget: { days: 4, ms: 60_000 } },
    )
    expect(small.status).toBe(202)
    expect(await small.json()).toEqual({ preparing: { ready: 4, total: 10 } })
    expect(await m.cloud.revokeHub(hub.hub.id)).toBe(true)
    expect((await get('?from=2026-11-02&until=2026-11-02')).status).toBe(401)
  })

  it('says the tip pool before the period, with every day the cloud has (a new PC lacks them)', async () => {
    const shift = newId()
    await upload([openShift('2026-11-02', shift)])
    await upload(paidTable('2026-11-02', shift, 10_000, 3_000))
    await upload(paidTable('2026-11-03', shift, 10_000, 1_000))
    const opening = async (from: string) =>
      ((await (await get(`?from=${from}&until=2026-11-04`)).json()) as { tip_pool_opening: number })
        .tip_pool_opening
    expect(await opening('2026-11-02')).toBe(0)
    expect(await opening('2026-11-03')).toBe(3_000)
    expect(await opening('2026-11-04')).toBe(4_000)
  })

  it('a POST or another method is not this route', async () => {
    const r = await m.request(
      'POST',
      '/v1/hubs/report-summary?from=2026-11-02&until=2026-11-02',
      {},
      hub.credential,
    )
    expect([404, 405]).toContain(r.status)
  })
})

describe('the panel route (GET /v1/panel/reports), its edges', () => {
  async function owner(permissions = ['remote_access', 'view_reports']) {
    const user = person(permissions, 'Dueña')
    await publish(m, hub, [user])
    return signInAs(m, hub, user)
  }
  const get = (cookie: string | undefined, q: string, environment = {}) =>
    panelRequest(m, 'GET', `/v1/panel/reports${q}`, cookie ? { cookie } : {}, environment)

  it('refuses invalid dates and an inverted period, with a message', async () => {
    const cookie = await owner()
    for (const q of [
      '?from=2026-02-30&until=2026-03-01',
      '?from=ayer&until=2026-03-01',
      '?from=2026-03-01&until=2026-3-2',
      '?from=2026-03-05&until=2026-03-01',
    ]) {
      const r = await get(cookie, q)
      expect(r.status, q).toBe(400)
    }
    const r = await get(cookie, '?from=2026-03-05&until=2026-03-01')
    expect(((await r.json()) as { message?: string }).message ?? '').toContain('fecha inicial')
  })

  it('no cookie is 401, and a person without view_reports is refused', async () => {
    expect((await get(undefined, '?from=2026-03-01&until=2026-03-01')).status).toBe(401)
    const cookie = await owner(['remote_access'])
    expect([401, 403]).toContain((await get(cookie, '?from=2026-03-01&until=2026-03-01')).status)
  })

  it('a whole year has no cap: 202 until it is ready, and the days of other restaurants stay out', async () => {
    const other = await m.newHub()
    const shift = newId()
    await upload([openShift('2026-01-05', shift)])
    for (const d of [0, 100, 200, 300])
      await upload(paidTable(dayPlus('2026-01-05', d), shift, 10_000))
    await upload(paidTable('2026-02-01', shift, 999), other)
    const cookie = await owner()
    const environment = { reportBudget: { days: 2, ms: 60_000 } }
    const first = await get(cookie, '?from=2026-01-01&until=2026-12-31', environment)
    expect(first.status).toBe(202)
    expect(await first.json()).toEqual({ preparing: { ready: 2, total: 4 } })
    let last = first
    for (let i = 0; i < 5 && last.status === 202; i++)
      last = await get(cookie, '?from=2026-01-01&until=2026-12-31', environment)
    expect(last.status).toBe(200)
    const body = (await last.json()) as {
      report: { sales: { net: number } }
      detail_totals: unknown
      by_day: unknown[]
    }
    expect(body.report.sales.net).toBe(40_000)
    expect(body.detail_totals).not.toBeNull()
    expect(body.by_day).toHaveLength(4)
  })

  it('31 days has the lists, 32 only the totals', async () => {
    const cookie = await owner()
    const a = (await (await get(cookie, '?from=2026-03-01&until=2026-03-31')).json()) as {
      detail_totals: unknown
    }
    const b = (await (await get(cookie, '?from=2026-03-01&until=2026-04-01')).json()) as {
      detail_totals: unknown
    }
    expect(a.detail_totals).toBeNull()
    expect(b.detail_totals).not.toBeNull()
  })

  it('a period that changes between two requests is a different report, not the old progress', async () => {
    const shift = newId()
    await upload([openShift('2026-09-01', shift)])
    for (let d = 0; d < 12; d++) await upload(paidTable(dayPlus('2026-09-01', d), shift, 1_000))
    const cookie = await owner()
    const environment = { reportBudget: { days: 5, ms: 60_000 } }
    const first = await get(cookie, '?from=2026-09-01&until=2026-09-12', environment)
    expect(await first.json()).toEqual({ preparing: { ready: 5, total: 12 } })
    // Another period: the days already stored count, the rest are its own.
    const second = await get(cookie, '?from=2026-09-01&until=2026-09-05', environment)
    expect(second.status).toBe(200)
    expect(((await second.json()) as { report: { sales: { net: number } } }).report.sales.net).toBe(
      5_000,
    )
  })
})
