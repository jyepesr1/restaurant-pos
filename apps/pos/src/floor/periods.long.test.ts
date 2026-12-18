import { describe, expect, it } from 'vitest'
import { periodReportOf, reportOf } from '../panel/testing'
import { DETAIL_NOTE, daysIn, MAX_DAYS, periodOf, reportCsv } from './periods'

// The CSV and the shortcuts of long periods (task 1.11c-3), the edges: a cloud without the new
// fields, a single day with totals, the first day of the year, a leap year and a business day that
// is not the calendar's today.

const TOTALS = {
  voids: { count: 1, units: 2, value: 3_000 },
  cancellations: { count: 0, value: 0 },
  discounts: { count: 0, amount: 0 },
}
const DAY = (day: string, net: number) => ({ day, net, checks: 1, guests: 2, tips: 0 })
const long = { from: '2026-01-01', until: '2026-03-31' }
const csv = (over: Parameters<typeof periodReportOf>[0], period = long) =>
  reportCsv(
    periodReportOf({ report: reportOf({}, period.from), ...over }),
    period,
    null,
    'Restaurante',
  )

describe('the CSV of a long period', () => {
  it('a cloud that does not send the new fields gives the lists and no «Día» section', () => {
    const text = csv({})
    expect(text).toContain('Anulación;Pedido')
    expect(text).not.toContain('Día;Ventas')
    expect(text).not.toContain(DETAIL_NOTE)
  })

  it('«Ventas por día» with no days is only its header, and never breaks the rest', () => {
    const text = csv({ by_day: [] })
    expect(text).toContain('Día;Ventas;Cuentas;Comensales;Propinas\r\n\r\n')
    expect(text).toContain('Fondo de propinas;Pesos')
  })

  it('totals on a single day (an owner’s report of one day with a long list never happens, but it must not break)', () => {
    const text = csv(
      { detail_totals: TOTALS, by_day: [DAY('2026-10-24', 1)] },
      {
        from: '2026-10-24',
        until: '2026-10-24',
      },
    )
    expect(text).toContain('Anulaciones;1;2;3000')
    expect(text).not.toContain('Día;Ventas')
  })

  it('the days come in the order the cloud gave them and each is one line of whole pesos', () => {
    const text = csv({
      detail_totals: TOTALS,
      by_day: [DAY('2026-01-01', 10_000), DAY('2026-01-02', 0), DAY('2026-03-31', 7_500)],
    })
    const at = text.indexOf('Día;Ventas')
    const lines = text.slice(at).split('\r\n').slice(0, 4)
    expect(lines).toEqual([
      'Día;Ventas;Cuentas;Comensales;Propinas',
      '2026-01-01;10000;1;2;0',
      '2026-01-02;0;1;2;0',
      '2026-03-31;7500;1;2;0',
    ])
  })

  it('the sections stay in the same order with or without totals', () => {
    const order = (text: string) =>
      ['Fondo de propinas', 'Cierre de caja', 'Día;Ventas'].map((s) => text.indexOf(s))
    const [tips, close, byDay] = order(
      csv({ detail_totals: TOTALS, by_day: [DAY('2026-01-01', 1)] }),
    )
    expect(byDay).toBeGreaterThan(-1)
    expect(byDay).toBeLessThan(close as number)
    expect(close).toBeLessThan(tips as number)
  })
})

describe('«Este año» and the register’s limit', () => {
  it('the first day of the year is one day; the last is the whole year; a leap year has 366', () => {
    expect(periodOf('year', '2027-01-01')).toEqual({ from: '2027-01-01', until: '2027-01-01' })
    expect(daysIn(periodOf('year', '2027-12-31'))).toBe(365)
    expect(daysIn(periodOf('year', '2028-12-31'))).toBe(366)
    expect(daysIn(periodOf('year', '2028-02-29'))).toBe(60)
  })

  it('the register’s 62 days never fit a whole year after the second month; the panel has no limit', () => {
    expect(MAX_DAYS).toBe(62)
    expect(daysIn(periodOf('year', '2026-03-03'))).toBe(62)
    expect(daysIn(periodOf('year', '2026-03-04'))).toBe(63)
  })

  it('goes by the business day the cloud says (after midnight it is still yesterday’s year)', () => {
    // Business day of 31 December while the calendar already says 1 January.
    expect(periodOf('year', '2026-12-31')).toEqual({ from: '2026-01-01', until: '2026-12-31' })
  })
})
