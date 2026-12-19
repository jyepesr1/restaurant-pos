import { methodKeyOf } from '@pos/core'
import { useCallback } from 'react'
import { type CheckoutRules, methodName } from '../floor/checks'
import { periodInWords } from '../floor/periods'
import { pesos } from '../ui/format'
import { Icon } from '../ui/icons'
import { SOFT_TONES } from '../ui/Label'
import { navigate } from '../ui/route'
import type { PanelApi, Summary } from './api'
import { DataStatus, FirstAnswer } from './DataStatus'
import { usePolling } from './poller'
import {
  type Comparison,
  compare,
  dataState,
  EVERY_MS,
  type Polled,
  timeOf,
  weekdayOf,
} from './summary'

// Today's dashboard (task 1.11c-1): today's sales up to now against the same weekday last week
// up to the same time, and from when the data is. It asks every 15 s while it is in view.

/** What the dashboard needs to know about the restaurant. */
export interface Place {
  timeZone: string
  /** To name the restaurant's own payment methods. */
  rules: CheckoutRules | null
}

export function Dashboard({ api, place }: { api: Pick<PanelApi, 'summary'>; place: Place }) {
  const fetchSummary = useCallback(() => api.summary(), [api])
  const polled = usePolling(fetchSummary, EVERY_MS)
  return <DashboardView polled={polled} place={place} />
}

export function DashboardView({ polled, place }: { polled: Polled<Summary>; place: Place }) {
  const summary = polled.data
  const state = dataState(
    summary?.local ?? null,
    {
      failed: polled.failed,
      // Only a network failure is «sin conexión»; a closed session or a server error is not.
      cause: polled.errorKind && polled.errorKind !== 'offline' ? 'other' : 'offline',
      // «Cifras de las…»: the cloud's time in its last answer, not the phone's.
      receivedAt: summary?.server_now ?? polled.receivedAt,
      now: summary?.server_now ?? null,
    },
    place.timeZone,
  )

  return (
    <div className="flex flex-col gap-4">
      <DataStatus state={state} shown={Boolean(summary)} onRetry={polled.retry} />

      {!summary && (
        <FirstAnswer
          polled={polled}
          reading="Leyendo las ventas…"
          failure="No se pudieron leer las ventas."
        />
      )}

      {summary && (
        <Today
          summary={summary}
          rules={place.rules}
          timeZone={place.timeZone}
          figuresAt={state.figuresAt}
        />
      )}
    </div>
  )
}

/** «El jueves pasado, a esta hora». */
export const lastWeek = (weekday: string) => `El ${weekday} pasado, a esta hora`

/** The arrow and the percentage; never color alone. */
function Change({ change }: { change: Comparison }) {
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-sm font-semibold ${SOFT_TONES[change.tone]}`}
    >
      {change.direction === 'up' && <Icon name="arrowUp" />}
      {change.direction === 'down' && <Icon name="arrowDown" />}
      {change.direction === 'same' && <Icon name="minus" />}
      {change.percent}
    </span>
  )
}

function Today({
  summary,
  rules,
  timeZone,
  figuresAt,
}: {
  summary: Summary
  rules: CheckoutRules | null
  timeZone: string
  /** The time the figures are from, when they are not current. */
  figuresAt: string | null
}) {
  const v = summary.report.sales
  const before = summary.last_week.report_until_now.sales
  const full = summary.last_week.report_full.sales
  const weekday = weekdayOf(summary.last_week.day)
  const sales = compare(v.net, before.net)
  const noSales = v.net === 0 && v.checks === 0 && summary.report.byMethod.length === 0
  const until = figuresAt ? `hasta las ${figuresAt}` : 'hasta ahora'

  return (
    <>
      <p className="text-lg font-semibold first-letter:uppercase">
        {periodInWords({ from: summary.today, until: summary.today })}
      </p>

      <section
        aria-label="Ventas de hoy"
        className="flex flex-col gap-2 rounded-2xl border border-action-strong bg-action-soft p-4 md:p-5"
      >
        <h2 className="text-sm text-action-text">{`Ventas ${until}`}</h2>
        <p className="figures text-3xl font-bold tracking-tight break-words min-[400px]:text-4xl">
          {pesos(v.net)}
        </p>
        {sales.direction === 'new' ? (
          <p className="text-sm">{`Ese ${weekday} a esta hora no había ventas`}</p>
        ) : (
          <p className="flex flex-wrap items-center gap-2">
            <Change change={sales} />
            <span className="text-sm">{`frente al ${weekday} pasado a esta hora`}</span>
          </p>
        )}
        <p className="figures text-sm text-muted">
          {`${lastWeek(weekday)}: ${pesos(before.net)} · ese día cerró en ${pesos(full.net)}`}
        </p>
      </section>

      {summary.open && <OpenTables open={summary.open} figuresAt={figuresAt} />}

      {summary.registers && (
        <OpenRegisters
          registers={summary.registers}
          users={summary.users}
          timeZone={timeZone}
          figuresAt={figuresAt}
        />
      )}

      {summary.alerts !== undefined && <TodayAlerts count={summary.alerts} />}

      {noSales && (
        <p className="rounded-2xl border border-divider bg-surface p-4 text-muted">
          Todavía no hay cuentas cerradas hoy.
        </p>
      )}

      <dl className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Figure
          name="Ticket promedio"
          value={pesos(v.averageTicket)}
          before={pesos(before.averageTicket)}
          change={compare(v.averageTicket, before.averageTicket)}
          weekday={weekday}
        />
        <Figure
          name="Comensales"
          value={String(v.guests)}
          before={String(before.guests)}
          change={compare(v.guests, before.guests)}
          weekday={weekday}
        />
        <Figure
          name="Propinas"
          value={pesos(v.tips)}
          before={pesos(before.tips)}
          change={compare(v.tips, before.tips)}
          weekday={weekday}
        />
        <Figure
          name="Cuentas cerradas"
          value={String(v.checks)}
          before={String(before.checks)}
          change={compare(v.checks, before.checks)}
          weekday={weekday}
        />
      </dl>

      <section
        aria-label="Por medio de pago"
        className="flex flex-col rounded-2xl border border-divider bg-surface p-4"
      >
        <h2 className="mb-3 text-lg font-semibold">Por medio de pago</h2>
        {summary.report.byMethod.length === 0 ? (
          <p className="text-muted">Sin pagos todavía.</p>
        ) : (
          <dl className="figures grid grid-cols-[1fr_auto] gap-x-4 gap-y-2">
            {summary.report.byMethod.map((m) => (
              <div key={methodKeyOf(m)} className="contents">
                <dt>
                  {methodName(m.method, m.customMethodId, rules)}
                  <span className="block text-sm text-muted">
                    {`${m.payments} ${m.payments === 1 ? 'pago' : 'pagos'}`}
                  </span>
                </dt>
                <dd className="text-right font-semibold">
                  {pesos(m.sale)}
                  {m.tip !== 0 && (
                    <span className="block text-sm font-normal text-muted">
                      {`+ propina ${pesos(m.tip)}`}
                    </span>
                  )}
                </dd>
              </div>
            ))}
          </dl>
        )}
      </section>
    </>
  )
}

function Figure({
  name,
  value,
  before,
  change,
  weekday,
}: {
  name: string
  value: string
  before: string
  change: Comparison
  weekday: string
}) {
  return (
    <div className="flex min-w-0 flex-col gap-1 rounded-2xl border border-divider bg-surface p-4">
      <dt className="text-sm text-muted">{name}</dt>
      {/* Millions fit in half of a 360 px phone. */}
      <dd className="figures text-xl font-bold tracking-tight break-words min-[400px]:text-2xl sm:text-3xl">
        {value}
      </dd>
      <dd className="figures text-sm text-muted">{`${lastWeek(weekday)}: ${before}`}</dd>
      {change.direction !== 'new' && (
        <dd>
          <Change change={change} />
        </dd>
      )}
    </div>
  )
}

/**
 * «Mesas abiertas»: what is being served right now; a tap goes to «Salón» (task 1.11c-2). The total
 * is what is not in «Ventas» yet: of a reopened account, only what changed since it closed
 * (docs/KPIS.md). If a reopened account went down (a void, a discount), that total can be
 * negative: it shows $0 and says what happened, never a confusing minus.
 */
export function OpenTables({
  open,
  figuresAt,
}: {
  open: NonNullable<Summary['open']>
  figuresAt: string | null
}) {
  const what =
    open.orders === 0
      ? 'Ninguna mesa abierta'
      : [
          `${open.tables} ${open.tables === 1 ? 'mesa' : 'mesas'}`,
          open.orders !== open.tables
            ? `${open.orders} ${open.orders === 1 ? 'pedido' : 'pedidos'}`
            : null,
          `${open.guests} ${open.guests === 1 ? 'comensal' : 'comensales'}`,
        ]
          .filter(Boolean)
          .join(' · ')
  return (
    <button
      type="button"
      onClick={() => navigate('/floor')}
      className="flex min-h-18 items-center gap-3 rounded-2xl border border-divider bg-surface p-4 text-left transition-colors hover:border-action-strong focus-visible:outline-3 focus-visible:outline-focus"
    >
      <Icon name="floorPlan" className="size-6 shrink-0 text-action-text" />
      {/* On the phone the total goes under the text; from 640 px, at the right. */}
      <span className="flex min-w-0 flex-1 flex-col gap-1 sm:flex-row sm:items-center sm:gap-3">
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="text-sm text-muted">
            {figuresAt ? `Mesas abiertas a las ${figuresAt}` : 'Mesas abiertas ahora'}
          </span>
          <span className="figures text-lg font-semibold">{what}</span>
        </span>
        {open.orders > 0 && (
          <span className="figures flex flex-col sm:text-right">
            <span className="text-lg font-bold">{pesos(Math.max(0, open.total))}</span>
            <span className="text-sm text-muted">en cuentas abiertas</span>
            {open.total < 0 && (
              <span className="text-sm text-muted">
                {`Las cuentas reabiertas bajaron ${pesos(-open.total)} de lo que ya está en ventas: se descuenta al cerrarlas.`}
              </span>
            )}
          </span>
        )}
      </span>
      <span className="sr-only">Ver el salón</span>
      <Icon name="back" className="size-5 shrink-0 rotate-180 text-muted" />
    </button>
  )
}

/**
 * «Cajas abiertas»: who opened each register and when, and the cash all of them should have now;
 * a tap goes to «Caja» (task 1.11c-3). Up to two names; more, only how many.
 */
export function OpenRegisters({
  registers,
  users,
  timeZone,
  figuresAt,
}: {
  registers: NonNullable<Summary['registers']>
  users: Record<string, string>
  timeZone: string
  figuresAt: string | null
}) {
  const n = registers.open.length
  const who =
    n === 0
      ? 'Ninguna caja abierta'
      : n <= 2
        ? registers.open
            .map(
              (o) =>
                `${users[o.opened_by] ?? 'Alguien'} desde las ${timeOf(o.opened_at, timeZone)}`,
            )
            .join(' · ')
        : `${n} cajas abiertas`
  return (
    <button
      type="button"
      onClick={() => navigate('/register')}
      className="flex min-h-18 items-center gap-3 rounded-2xl border border-divider bg-surface p-4 text-left transition-colors hover:border-action-strong focus-visible:outline-3 focus-visible:outline-focus"
    >
      <Icon name="bill" className="size-6 shrink-0 text-action-text" />
      <span className="flex min-w-0 flex-1 flex-col gap-1 sm:flex-row sm:items-center sm:gap-3">
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="text-sm text-muted">
            {figuresAt ? `Cajas abiertas a las ${figuresAt}` : 'Cajas abiertas ahora'}
          </span>
          <span className="text-lg font-semibold">{who}</span>
        </span>
        {n > 0 && (
          <span className="figures flex flex-col sm:text-right">
            <span className="text-lg font-bold">{pesos(registers.expected_cash)}</span>
            <span className="text-sm text-muted">en efectivo que debe haber en las cajas</span>
          </span>
        )}
      </span>
      <span className="sr-only">Ver la caja</span>
      <Icon name="back" className="size-5 shrink-0 rotate-180 text-muted" />
    </button>
  )
}

/** «Alertas de hoy: 3»; a tap goes to «Alertas» (task 1.11c-2). */
function TodayAlerts({ count }: { count: number }) {
  return (
    <button
      type="button"
      onClick={() => navigate('/alerts')}
      className="flex min-h-18 items-center gap-3 rounded-2xl border border-divider bg-surface p-4 text-left transition-colors hover:border-action-strong focus-visible:outline-3 focus-visible:outline-focus"
    >
      <Icon
        name={count > 0 ? 'warning' : 'check'}
        className={`size-6 shrink-0 ${count > 0 ? 'text-alert-text' : 'text-free-text'}`}
      />
      <span className="flex flex-1 flex-col">
        <span className="text-sm text-muted">
          Anulaciones, descuentos, devoluciones y descuadres
        </span>
        <span className="figures text-lg font-semibold">
          {count === 0 ? 'Sin alertas hoy' : `Alertas de hoy: ${count}`}
        </span>
      </span>
      <span className="sr-only">Ver las alertas</span>
      <Icon name="back" className="size-5 shrink-0 rotate-180 text-muted" />
    </button>
  )
}
