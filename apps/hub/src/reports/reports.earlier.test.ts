import { newId, tipDays } from '@pos/core'
import {
  type PeriodSummary,
  periodSummary,
  reportData,
  TIP_POOL_EVENT_TYPES,
  tipPoolBefore,
} from '@pos/sync'
import { SqliteStore } from '@pos/sync/sqlite'
import { describe, expect, it } from 'vitest'
import { item } from '../access/hub-setup'
import type { EarlierReport } from '../cloud/connection'
import { setHistoryFrom } from '../cloud/copy'
import { type Device, setupPrinting } from '../printing/printing-setup'
import { configOf } from './z-report'

// A register PC installed from the cloud (task 1.12) has the events from `history_from` on. Its
// Reportes ask the cloud for the days before (task 1.11c-3): the cloud's summaries of those days
// plus this PC's own summary of the rest give the same report as a PC that always had everything.

const DAY_MS = 24 * 60 * 60_000

const dayBefore = (day: string) =>
  new Date(Date.parse(`${day}T12:00:00Z`) - DAY_MS).toISOString().slice(0, 10)

function world() {
  let answer: (from: string, until: string) => Promise<EarlierReport> = async () => null
  const asked: [string, string][] = []
  const t = setupPrinting({
    earlierReport: (from, until) => {
      asked.push([from, until])
      return answer(from, until)
    },
  })
  const ana = t.device('waiter')
  const admin = t.device('admin', 'register')
  const config = () => {
    const cfg = configOf({ db: t.db, restaurantId: t.restaurantId })
    return { sales_by_waiter: cfg.sales_by_waiter, rounding_mode: cfg.rounding_mode }
  }
  /** What the cloud would answer: the same code over the same events, through JSON. */
  const cloudSummary = (from: string, until: string): PeriodSummary =>
    JSON.parse(
      JSON.stringify(
        periodSummary(reportData(new SqliteStore(t.db, t.restaurantId), from, until), config()),
      ),
    )
  const sell = (register: Device, shift: string, price: number, tip: number) => {
    const order = t.open(ana)
    ana.submit(order, 'ItemAdded', { ...item(), unit_price: price })
    expect(
      register.submit(order, 'PaymentRecorded', {
        payment_id: newId(),
        check_id: null,
        register_shift_id: shift,
        method: 'cash',
        amount: price,
        tip,
        tendered: price + tip,
        change: 0,
        rounding_adjustment: 0,
        rounding: { multiple: 100, mode: 'nearest_half_down' },
        cardTerminal: null,
        charge_reference: null,
      }).status,
    ).toBe('confirmed')
    expect(register.submit(order, 'OrderClosed', {}).status).toBe('confirmed')
    return order
  }
  const openShift = (register: Device) => {
    const shift = newId()
    register.submit(
      shift,
      'ShiftOpened',
      { register_id: register.connection.deviceId, base: 100_000 },
      { aggregate_type: 'register_shift' },
    )
    return shift
  }
  const closeShift = (register: Device, shift: string, counted: number) => {
    const cashCount = newId()
    register.submit(
      shift,
      'CashCountRecorded',
      {
        cash_count_id: cashCount,
        tally: [{ value: 1_000, quantity: counted / 1_000 }],
        counted_cash: counted,
      },
      { aggregate_type: 'register_shift' },
    )
    expect(
      register.submit(
        shift,
        'ShiftClosed',
        {
          cash_count_id: cashCount,
          expected_cash: counted,
          counted_cash: counted,
          variance: 0,
          justification: null,
          other_methods: [],
        },
        { aggregate_type: 'register_shift' },
      ).status,
    ).toBe('confirmed')
  }
  const reports = async (from: string, until: string) => {
    const r = await t.post('/api/reports', { ...admin.sessionBody, from, until }, admin.token)
    expect(r.statusCode).toBe(200)
    return r.json()
  }
  return {
    t,
    admin,
    config,
    cloudSummary,
    sell,
    openShift,
    closeShift,
    reports,
    asked,
    setAnswer: (f: typeof answer) => {
      answer = f
    },
  }
}

/** Three business days of sales; a shift opened on the second closes on the third. */
async function threeDays() {
  const w = world()
  const days: string[] = []
  const today = async () => (await w.reports('2000-01-01', '2000-01-01')).today as string
  // First day: a whole shift.
  const first = w.openShift(w.admin)
  w.sell(w.admin, first, 40_000, 4_000)
  w.closeShift(w.admin, first, 144_000)
  days.push(await today())
  w.t.advance(DAY_MS)
  // Second day: a sale in a shift that stays open overnight.
  const second = w.openShift(w.admin)
  w.sell(w.admin, second, 25_000, 0)
  days.push(await today())
  w.t.advance(DAY_MS)
  // Third day: another sale in the same shift, which closes today.
  w.sell(w.admin, second, 30_000, 3_000)
  w.closeShift(w.admin, second, 158_000)
  days.push(await today())
  return { ...w, days: days as [string, string, string] }
}

/** The report without the fields that say where it came from. */
/**
 * A PC installed from the cloud with history from `since` (task 1.12): what the cloud gives it at
 * installation, the tip pool's days before it (here from the same events, as the cloud does).
 */
function installedFrom(w: Awaited<ReturnType<typeof threeDays>>, since: string) {
  setHistoryFrom(w.t.db, w.t.restaurantId, since)
  const store = new SqliteStore(w.t.db, w.t.restaurantId)
  const days = tipDays(store.periodEvents(TIP_POOL_EVENT_TYPES, '0000-01-01', '9999-12-31'), {
    before: since,
  })
  const insert = w.t.db.prepare(
    'INSERT OR IGNORE INTO tip_pool_carried (restaurant_id, business_day, pending) VALUES (?, ?, ?)',
  )
  for (const [day, pending] of days) insert.run(w.t.restaurantId, day, pending)
  w.t.db
    .prepare(
      "INSERT OR REPLACE INTO hub_settings (restaurant_id, name, value) VALUES (?, 'tip_pool_carried', ?)",
    )
    .run(w.t.restaurantId, since)
}

const figures = ({
  history_from: _h,
  earlier: _e,
  cloud_closings: _c,
  ...rest
}: Record<string, unknown>) => rest

describe('the days before what the PC has, from the cloud', () => {
  it('cloud summary + local summary is the same report as having every event', async () => {
    const w = await threeDays()
    const [d0, d1, d2] = w.days
    expect(new Set(w.days).size).toBe(3)
    const periods = [
      [d0, d2],
      [d0, d1],
      [d0, d0],
      [d1, d2],
    ] as const
    const expected = new Map<string, Record<string, unknown>>()
    for (const [from, until] of periods)
      expected.set(`${from}${until}`, await w.reports(from, until))
    const full = expected.get(`${d0}${d2}`) as { report: { sales: unknown }; closings: unknown[] }
    expect(full).toMatchObject({ history_from: null, earlier: null })
    expect(full.report.sales).toMatchObject({ net: 95_000, checks: 3, tips: 7_000 })
    expect(full.closings).toHaveLength(2)
    // The cloud has every event: its opening is the whole history's.
    const whole = new SqliteStore(w.t.db, w.t.restaurantId)
    const openings = new Map(periods.map(([from]) => [from, tipPoolBefore(whole, from)]))
    w.setAnswer(async (from, until) => ({
      status: 'ready',
      config: w.config(),
      summary: w.cloudSummary(from, until),
      tipPoolOpening: openings.get(from) ?? null,
    }))
    for (const since of [d1, d2]) {
      installedFrom(w, since)
      w.asked.length = 0
      for (const [from, until] of periods) {
        const answer = (await w.reports(from, until)) as Record<string, unknown>
        expect(figures(answer), `${since}: ${from} → ${until}`).toEqual(
          figures(expected.get(`${from}${until}`) as Record<string, unknown>),
        )
        expect(answer.earlier).toBe(from < since ? 'cloud' : null)
        expect(answer.history_from).toBe(since)
        // The closes of the cloud's days are not reprinted here: this PC lacks their events.
        const closings = answer.closings as { shiftId: string; businessDay: string }[]
        expect(answer.cloud_closings).toEqual(
          from < since ? closings.filter((c) => c.businessDay < since).map((c) => c.shiftId) : [],
        )
      }
      // It asks only for the days before `since`, and never past the period.
      expect(w.asked.length).toBeGreaterThan(0)
      for (const [from, until] of w.asked) {
        expect(from < since).toBe(true)
        expect(until).toBe(
          periods.some(([, u]) => u < since && u === until) ? until : dayBefore(since),
        )
      }
    }
  })

  it('still adding up, no internet, or another configuration: only what this PC has, and it says so', async () => {
    const w = await threeDays()
    const [d0, d1, d2] = w.days
    const fromSince = (await w.reports(d1, d2)) as { report: Record<string, unknown> }
    installedFrom(w, d1)
    const local = (await w.reports(d0, d2)) as Record<string, unknown>
    expect(local.earlier).toBe('missing')
    // From `history_from` on, as the notice says: not the pieces of the days before it.
    expect(local.report).toEqual({ ...fromSince.report, from: d0 })
    w.setAnswer(async () => ({ status: 'preparing', ready: 0, total: 1 }))
    const preparing = (await w.reports(d0, d2)) as Record<string, unknown>
    expect(preparing.earlier).toBe('preparing')
    expect(figures(preparing)).toEqual(figures(local))
    w.setAnswer(async (from, until) => ({
      status: 'ready',
      config: { ...w.config(), rounding_mode: 'half_even' },
      summary: w.cloudSummary(from, until),
    }))
    expect(((await w.reports(d0, d2)) as Record<string, unknown>).earlier).toBe('missing')
    w.setAnswer(async () => {
      throw new Error('boom')
    })
    const failed = (await w.reports(d0, d2)) as Record<string, unknown>
    expect(failed.earlier).toBe('missing')
    expect(figures(failed)).toEqual(figures(local))
  })
})
