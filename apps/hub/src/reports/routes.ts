import { businessDay, report, summaryReport } from '@pos/core'
import {
  closingJson,
  type PeriodSummary,
  periodSummary,
  reportData,
  sumPeriodSummaries,
  tipPoolBefore,
} from '@pos/sync'
import { SqliteStore } from '@pos/sync/sqlite'
import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { auditedAction, recordAudit } from '../audit'
import { historyFrom } from '../cloud/copy'
import { deviceGuards, type PrintingOptions } from '../printing/routes'
import { configOf, enqueueZReport, userNames, zReportPrinter } from './z-report'

// Basic reports (task 1.9, docs/KPIS.md): the report for a period of business days and the
// Z report reprint. Only with the «Ver todos los reportes» permission.

/**
 * A period is at most two months: the report is built in the same process that serves the
 * devices and must not slow them down. Anything longer is work for the cloud (Phase 3).
 */
export const MAX_REPORT_DAYS = 62

/** A real YYYY-MM-DD date (without `toISOString`, which throws on impossible dates). */
const isDay = (d: string) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return false
  const t = Date.parse(`${d}T00:00:00Z`)
  return !Number.isNaN(t) && new Date(t).toISOString().startsWith(d)
}
const Day = z.string().refine(isDay, 'Fecha inválida')

const Session = z.strictObject({
  session_id: z.string().length(26),
  secret: z.string().min(1).max(100),
})

/** The business day before (YYYY-MM-DD). */
const dayBefore = (day: string) => {
  const date = new Date(`${day}T12:00:00Z`)
  date.setUTCDate(date.getUTCDate() - 1)
  return date.toISOString().slice(0, 10)
}

const daysBetween = (from: string, until: string) =>
  Math.round((Date.parse(`${until}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000) + 1

export async function reportRoutes(app: FastifyInstance, o: PrintingOptions) {
  const { db, restaurantId, access, queue, timeZone } = o
  const clock = o.clock ?? (() => new Date().toISOString())
  const { withDevice, invalidData, who } = deviceGuards(access)
  const options = { db, restaurantId, timeZone }

  // The report for a period. Without dates, today's business day.
  app.post('/api/reports', withDevice, async (req, reply) => {
    const body = Session.extend({ from: Day.optional(), until: Day.optional() }).safeParse(req.body)
    if (!body.success) return invalidData(reply)
    if (!who(req, reply, body.data, ['view_reports'])) return reply
    const cfg = configOf(options)
    const today = businessDay(clock(), timeZone, cfg.business_day_start)
    const from = body.data.from ?? today
    const until = body.data.until ?? from
    if (from > until) return invalidData(reply, 'La fecha inicial va antes de la final')
    if (daysBetween(from, until) > MAX_REPORT_DAYS)
      return invalidData(reply, `Elige un período de ${MAX_REPORT_DAYS} días o menos`)

    const config = { sales_by_waiter: cfg.sales_by_waiter, rounding_mode: cfg.rounding_mode }
    const store = new SqliteStore(db, restaurantId)
    // A PC installed from the cloud (task 1.12) has the events from this day on. The days before
    // it come from the cloud's summaries, if it answers (task 1.11c-3, docs/KPIS.md#sumar-períodos).
    const since = historyFrom(db, restaurantId)
    let earlier: 'cloud' | 'preparing' | 'missing' | null = null
    let joined: PeriodSummary | null = null
    let fromCloud: string[] = []
    // The tip pool before the period: this PC knows it from `since` on (with the days the cloud
    // gave at installation); before, the cloud says it.
    let cloudOpening: number | null = null
    if (since !== null && from < since) {
      const answer = o.earlierReport
        ? await o.earlierReport(from, until < since ? until : dayBefore(since)).catch(() => null)
        : null
      const same =
        answer?.status === 'ready' &&
        answer.config.sales_by_waiter === config.sales_by_waiter &&
        answer.config.rounding_mode === config.rounding_mode
      // A PC that carried the tip pool from the cloud only knows its balance from `since` on: a
      // cloud that does not say the opening of `from` (an older Worker) cannot be joined.
      const opens =
        (answer?.status === 'ready' && typeof answer.tipPoolOpening === 'number') ||
        !store.tipPoolCarried()
      if (answer?.status === 'ready' && same && opens) {
        const parts = [answer.summary]
        if (until >= since) parts.push(periodSummary(reportData(store, since, until), config))
        try {
          joined = sumPeriodSummaries(parts, config)
          earlier = 'cloud'
          if (typeof answer.tipPoolOpening === 'number') cloudOpening = answer.tipPoolOpening
          fromCloud = answer.summary.closings.map((c) => c.closing.shiftId)
        } catch {
          // A summary that does not add up with this one (another configuration): only what is here.
          earlier = 'missing'
        }
      } else earlier = answer?.status === 'preparing' ? 'preparing' : 'missing'
    }
    let result: ReturnType<typeof report>
    let closings: ReturnType<typeof closingJson>[]
    if (joined) {
      result = summaryReport(joined.report, from, until, cloudOpening ?? tipPoolBefore(store, from))
      closings = joined.closings.map((c) => c.closing)
    } else {
      // Without the cloud's days, only from `history_from` on, as the notice says: before it this
      // PC has just pieces (the history of the orders it downloaded open), not those days.
      const start = earlier !== null && since !== null ? since : from
      const data = reportData(store, start, until)
      // Computed from `start` (the payments before it are only there to resolve their voids);
      // the dates asked for go on the finished report.
      result = { ...report({ ...data, config }), from, until }
      closings = data.registerClosings.map(closingJson)
    }
    const users = userNames(options, [
      ...result.byWaiter.map((m) => m.userId),
      ...result.voids.flatMap((a) => [a.userId, a.authorizedById ?? a.userId]),
      ...result.cancellations.flatMap((c) => [c.userId, c.authorizedById ?? c.userId]),
      ...closings.flatMap((c) => [c.openedBy, c.closedBy]),
    ])
    return {
      today,
      report: result,
      closings,
      users,
      printer: zReportPrinter(options) !== null,
      history_from: since,
      earlier,
      cloud_closings: fromCloud,
    }
  })

  // Reprint the Z report of a closed shift.
  app.post('/api/reports/z-report', withDevice, async (req, reply) => {
    const body = Session.extend({ shift_id: z.string().length(26) }).safeParse(req.body)
    if (!body.success) return invalidData(reply)
    const author = who(req, reply, body.data, ['view_reports'])
    if (!author) return reply
    const r = enqueueZReport(options, body.data.shift_id, { reprintedAt: clock() })
    if (r === 'no_printer')
      return reply.code(409).send({
        error: 'no_printer',
        message: 'Elige la impresora de precuentas en «Caja y pagos» para imprimir el cierre',
      })
    if (r === 'no_closeout')
      return reply
        .code(404)
        .send({ error: 'no_closeout', message: 'Ese turno no existe o sigue abierto' })
    recordAudit(o.audit, () =>
      auditedAction(
        'z_report_reprinted',
        { ...author, sessionId: body.data.session_id, secret: body.data.secret },
        { id: body.data.shift_id },
        clock(),
      ),
    )
    queue.wake()
    return reply.code(204).send()
  })
}
