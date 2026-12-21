import { newId } from '@pos/core'
import { type PeriodSummary, periodSummary, reportData } from '@pos/sync'
import { SqliteStore } from '@pos/sync/sqlite'
import { describe, expect, it } from 'vitest'
import { item } from '../access/hub-setup'
import type { EarlierReport } from '../cloud/connection'
import { setHistoryFrom } from '../cloud/copy'
import { setupPrinting } from '../printing/printing-setup'
import { configOf } from './z-report'

// The frontier of `history_from` in the register PC's reports (task 1.11c-3): the period that
// starts the day before, ends the day before, or starts that very day; no `history_from` at all;
// and what the cloud may answer that the PC cannot use.

interface Body {
  earlier: string | null
  history_from: string | null
  today: string
  report: { sales: { net: number }; tipPool: { opening: number; tips: number; balance: number } }
  closings: unknown[]
}

const DAY_MS = 24 * 60 * 60_000
const dayPlus = (day: string, n: number) =>
  new Date(Date.parse(`${day}T12:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10)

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
  const summaryOf = (from: string, until: string): PeriodSummary =>
    JSON.parse(
      JSON.stringify(
        periodSummary(reportData(new SqliteStore(t.db, t.restaurantId), from, until), config()),
      ),
    )
  const shift = newId()
  expect(
    admin.submit(
      shift,
      'ShiftOpened',
      { register_id: admin.connection.deviceId, base: 0 },
      { aggregate_type: 'register_shift' },
    ).status,
  ).toBe('confirmed')
  const sell = (price: number) => {
    const order = t.open(ana)
    expect(ana.submit(order, 'ItemAdded', { ...item(), unit_price: price }).status).toBe(
      'confirmed',
    )
    const paid = admin.submit(order, 'PaymentRecorded', {
      payment_id: newId(),
      check_id: null,
      register_shift_id: shift,
      method: 'cash',
      amount: price,
      tip: 0,
      tendered: price,
      change: 0,
      rounding_adjustment: 0,
      rounding: { multiple: 100, mode: 'nearest_half_down' },
      cardTerminal: null,
      charge_reference: null,
    })
    expect(paid.status).toBe('confirmed')
    expect(admin.submit(order, 'OrderClosed', {}).status).toBe('confirmed')
  }
  const reports = async (from: string, until: string) => {
    const r = await t.post('/api/reports', { ...admin.sessionBody, from, until }, admin.token)
    return { status: r.statusCode, body: r.json() as Body }
  }
  return {
    t,
    config,
    summaryOf,
    sell,
    reports,
    asked,
    setAnswer: (f: typeof answer) => {
      answer = f
    },
  }
}

/** Sales of 10.000, 20.000 and 30.000 on three consecutive business days. */
async function threeDays() {
  const w = world()
  const days: string[] = []
  for (const price of [10_000, 20_000, 30_000]) {
    w.sell(price)
    days.push(((await w.reports('2000-01-01', '2000-01-01')).body.today as string) ?? '')
    w.t.advance(DAY_MS)
  }
  return { ...w, days: days as [string, string, string] }
}

/** A cloud that has, for the days before this PC, a sale of 7.000 per day (not what the PC has). */
const cloudWithSevenThousand = (w: Awaited<ReturnType<typeof threeDays>>) => async () =>
  ({
    status: 'ready',
    config: w.config(),
    summary: w.summaryOf(w.days[0], w.days[2]),
  }) as EarlierReport

describe('the frontier of history_from', () => {
  it('asks exactly for the days before it, whatever side of the frontier the period sits on', async () => {
    const w = await threeDays()
    const [d0, d1, d2] = w.days
    expect(new Set(w.days).size).toBe(3)
    w.setAnswer(async (from, until) => ({
      status: 'ready',
      config: w.config(),
      summary: w.summaryOf(from, until),
    }))
    setHistoryFrom(w.t.db, w.t.restaurantId, d1)
    const cases: [string, string, [string, string] | null, string | null][] = [
      // from, until, what it asks, `earlier`
      [d0, d0, [d0, d0], 'cloud'], // ends the day before the frontier
      [d0, d1, [d0, d0], 'cloud'], // ends on the frontier day
      [d0, d2, [d0, d0], 'cloud'], // crosses it
      [d1, d1, null, null], // starts on the frontier day
      [d1, d2, null, null],
      [d2, d2, null, null],
    ]
    for (const [from, until, asks, earlier] of cases) {
      w.asked.length = 0
      const r = await w.reports(from, until)
      expect(r.status).toBe(200)
      expect(w.asked, `${from} → ${until}`).toEqual(asks ? [asks] : [])
      expect(r.body.earlier, `${from} → ${until}`).toBe(earlier)
    }
  })

  it('the sum across the frontier counts each day once: cloud before it, this PC from it', async () => {
    const w = await threeDays()
    const [d0, d1, d2] = w.days
    w.setAnswer(async (from, until) => ({
      status: 'ready',
      config: w.config(),
      summary: w.summaryOf(from, until),
    }))
    const nets: Record<string, number> = {}
    for (const [from, until] of [
      [d0, d2],
      [d0, d1],
      [d0, d0],
      [d1, d2],
    ] as const)
      nets[`${from}/${until}`] = (await w.reports(from, until)).body.report.sales.net
    expect(Object.values(nets)).toEqual([60_000, 30_000, 10_000, 50_000])
    for (const since of [d1, d2]) {
      setHistoryFrom(w.t.db, w.t.restaurantId, since)
      for (const [key, net] of Object.entries(nets)) {
        const [from, until] = key.split('/') as [string, string]
        expect((await w.reports(from, until)).body.report.sales.net, `${since} ${key}`).toBe(net)
      }
    }
  })

  it('a frontier on the first day never asks, and neither does a PC without a frontier', async () => {
    const w = await threeDays()
    const [d0, , d2] = w.days
    w.setAnswer(cloudWithSevenThousand(w))
    // Without history_from (a PC that always had everything): nothing is asked.
    const none = await w.reports(d0, d2)
    expect(none.body.history_from).toBeNull()
    expect(none.body.earlier).toBeNull()
    expect(w.asked).toEqual([])
    // A frontier on the very first day: no day before it in the period.
    setHistoryFrom(w.t.db, w.t.restaurantId, d0)
    const first = await w.reports(d0, d2)
    expect(first.body.earlier).toBeNull()
    expect(w.asked).toEqual([])
    // A period that starts before it does ask, for the days before.
    const before = await w.reports(dayPlus(d0, -3), d2)
    expect(before.body.earlier).toBe('cloud')
    expect(w.asked).toEqual([[dayPlus(d0, -3), dayPlus(d0, -1)]])
  })

  it('the tip pool before a period that starts before the frontier is the cloud’s', async () => {
    const w = await threeDays()
    const [d0, d1, d2] = w.days
    setHistoryFrom(w.t.db, w.t.restaurantId, d1)
    w.setAnswer(async (from, until) => ({
      status: 'ready',
      config: w.config(),
      summary: w.summaryOf(from, until),
      tipPoolOpening: 12_345,
    }))
    const r = await w.reports(d0, d2)
    expect(r.body.earlier).toBe('cloud')
    expect(r.body.report.tipPool.opening).toBe(12_345)
    expect(r.body.report.tipPool.balance).toBe(12_345 + r.body.report.tipPool.tips)
    // A cloud that does not say it (an older Worker): what this PC knows, the days it carried.
    w.setAnswer(async (from, until) => ({
      status: 'ready',
      config: w.config(),
      summary: w.summaryOf(from, until),
    }))
    expect((await w.reports(d0, d2)).body.report.tipPool.opening).toBe(0)
    // A PC that carried the pool from the cloud knows its balance only from the frontier on:
    // without the cloud's opening it does not guess one (it would count those days twice).
    w.t.db
      .prepare(
        "INSERT INTO hub_settings (restaurant_id, name, value) VALUES (?, 'tip_pool_carried', ?)",
      )
      .run(w.t.restaurantId, d1)
    w.t.db
      .prepare(
        'INSERT INTO tip_pool_carried (restaurant_id, business_day, pending) VALUES (?, ?, ?)',
      )
      .run(w.t.restaurantId, d0, 5_000)
    expect((await w.reports(d0, d2)).body.earlier).toBe('missing')
  })

  it('a period that is only before the frontier is exactly the cloud’s sum, nothing local', async () => {
    const w = await threeDays()
    const [d0, d1] = w.days
    const cloud = w.summaryOf(d0, d0)
    w.setAnswer(async () => ({ status: 'ready', config: w.config(), summary: cloud }))
    setHistoryFrom(w.t.db, w.t.restaurantId, d1)
    const r = await w.reports(d0, d0)
    expect(r.body.earlier).toBe('cloud')
    expect(r.body.report.sales.net).toBe(10_000)
    // Even the period «before the frontier» with a lie from the cloud counts what the cloud says.
    const lie = JSON.parse(JSON.stringify(cloud)) as PeriodSummary
    lie.report.sales.net = 123
    w.setAnswer(async () => ({ status: 'ready', config: w.config(), summary: lie }))
    expect((await w.reports(d0, d0)).body.report.sales.net).toBe(123)
  })

  it('a period starting long before the PC existed is asked as the days before the frontier only', async () => {
    const w = await threeDays()
    const [, d1] = w.days
    w.setAnswer(async (from, until) => ({
      status: 'ready',
      config: w.config(),
      summary: w.summaryOf(from, until),
    }))
    setHistoryFrom(w.t.db, w.t.restaurantId, d1)
    const from = dayPlus(d1, -40)
    const r = await w.reports(from, d1)
    expect(r.status).toBe(200)
    expect(w.asked).toEqual([[from, dayPlus(d1, -1)]])
  })
})

describe('answers from the cloud the PC cannot use', () => {
  it('a summary of another configuration inside, or a lie in its shape, falls back to the PC’s own days', async () => {
    const w = await threeDays()
    const [d0, d1, d2] = w.days
    setHistoryFrom(w.t.db, w.t.restaurantId, d1)
    const local = (await w.reports(d0, d2)).body
    expect(local.earlier).toBe('missing')
    const mixed = w.summaryOf(d0, d0)
    mixed.report.config = { ...mixed.report.config, rounding_mode: 'half_even' }
    w.setAnswer(async () => ({ status: 'ready', config: w.config(), summary: mixed }))
    const r = await w.reports(d0, d2)
    expect(r.status).toBe(200)
    expect(r.body.earlier).toBe('missing')
    expect(r.body.report).toEqual(local.report)
    expect(r.body.closings).toEqual(local.closings)
  })

  it('a cloud that never answers (a promise that fails late) or answers «preparing» changes nothing but the notice', async () => {
    const w = await threeDays()
    const [d0, d1, d2] = w.days
    setHistoryFrom(w.t.db, w.t.restaurantId, d1)
    const local = (await w.reports(d0, d2)).body
    w.setAnswer(() => Promise.reject(new Error('timeout')))
    const failed = await w.reports(d0, d2)
    expect(failed.status).toBe(200)
    expect(failed.body.earlier).toBe('missing')
    expect(failed.body.report).toEqual(local.report)
    w.setAnswer(async () => ({ status: 'preparing', ready: 3, total: 40 }))
    const waiting = await w.reports(d0, d2)
    expect(waiting.body.earlier).toBe('preparing')
    expect(waiting.body.report).toEqual(local.report)
  })

  it('a ready answer with a summary of the wrong shape never breaks the report (200, not 500)', async () => {
    const w = await threeDays()
    const [d0, d1, d2] = w.days
    setHistoryFrom(w.t.db, w.t.restaurantId, d1)
    const garbage = [
      { report: {}, closings: [] },
      { report: { config: w.config() }, closings: [] },
      { report: { config: w.config(), sales: 'x' }, closings: [] },
      { report: null, closings: null },
    ]
    for (const summary of garbage) {
      w.setAnswer(async () => ({
        status: 'ready',
        config: w.config(),
        summary: summary as unknown as PeriodSummary,
      }))
      const r = await w.reports(d0, d2)
      expect(r.status, JSON.stringify(summary)).toBe(200)
    }
  })

  it('the app’s own range rules stay: more than 62 days and an inverted period are refused, with nothing asked', async () => {
    const w = await threeDays()
    setHistoryFrom(w.t.db, w.t.restaurantId, w.days[1])
    w.setAnswer(cloudWithSevenThousand(w))
    expect((await w.reports('2026-01-01', '2026-03-04')).status).toBe(400)
    expect((await w.reports('2026-03-05', '2026-03-01')).status).toBe(400)
    expect((await w.reports('2026-02-30', '2026-03-01')).status).toBe(400)
    expect(w.asked).toEqual([])
  })
})
