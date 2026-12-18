import { Button } from '../ui/Button'
import { useNotify } from '../ui/toasts'
import { rulesOf } from './checks'
import { floor, useFloor } from './context'
import { FloorFrame } from './FloorFrame'
import { MAX_DAYS, type Period } from './periods'
import { downloadCsv, ReportsBody, useReports } from './ReportsView'

// Basic reports (task 1.9, docs/KPIS.md): sales, payment methods, waiters, products,
// voids and register closes for a day or a period. Only for whoever has «Ver todos los
// reportes». Everything comes from the hub, calculated with @pos/core; here it is only shown
// (the content is in ReportsView.tsx, shared with the owner's cloud panel).

/** «12 de diciembre de 2026». */
const dayName = (day: string) =>
  new Date(`${day}T12:00:00Z`).toLocaleDateString('es-CO', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  })

const fromHub = (p: Period | null) => floor.report(p)
const reprintClose = (shiftId: string) => floor.reprintClose(shiftId)

export function Reports() {
  const notify = useNotify()
  const { catalog, session } = useFloor()
  const rules = rulesOf(catalog)
  const state = useReports(fromHub)
  const { shown } = state
  // A PC installed from the cloud (task 1.12) only brought the recent days: the hub asks the cloud
  // for the days before (task 1.11c-3); without internet, the totals start on its first day.
  const historyFrom = shown?.report.history_from ?? null
  const before = historyFrom !== null && shown !== null && shown.period.from < historyFrom
  const earlier = shown?.report.earlier ?? null

  const download = () => {
    if (!shown) return
    notify(`Descargaste ${downloadCsv(shown, rules, catalog?.restaurant.name ?? '')}`)
  }

  return (
    <FloorFrame
      title="Reportes"
      actions={
        shown && (
          <Button icon="receipt" onClick={download}>
            Descargar CSV
          </Button>
        )
      }
    >
      <div className="mx-auto flex max-w-6xl flex-col gap-4 p-4 md:p-6">
        {/* Always there, so a screen reader announces the notice when a period shows it. */}
        <div role="status">
          {before && earlier === 'cloud' && (
            <p className="text-sm text-muted">
              Los días antes del {dayName(historyFrom)} vienen de la nube: este PC de caja no los
              tiene guardados.
            </p>
          )}
          {before && earlier !== 'cloud' && (
            <div
              className={`flex flex-wrap items-center gap-3 rounded-2xl border p-4 ${
                earlier === 'preparing'
                  ? 'border-progress-strong bg-progress-soft'
                  : 'border-alert-strong bg-surface-2/60'
              }`}
            >
              <p className="flex-1">
                <strong>Estos totales solo cuentan desde el {dayName(historyFrom)}</strong>:{' '}
                {earlier === 'preparing'
                  ? 'los días anteriores todavía se están sumando en la nube. Espera un momento y toca «Intentar de nuevo».'
                  : 'este PC de caja no tiene los días anteriores y no pudo pedirlos a la nube. Revisa el internet e intenta de nuevo. Si sigue igual, el dueño los ve en el panel de Faro.'}
              </p>
              <Button onClick={() => state.load(state.requested)} disabled={state.loading}>
                Intentar de nuevo
              </Button>
            </div>
          )}
        </div>
        <ReportsBody
          state={state}
          rules={rules}
          maxDays={MAX_DAYS}
          reprint={{
            onReprint: reprintClose,
            canSelectPrinter: !!session?.permissions.includes('manage_devices'),
          }}
        />
      </div>
    </FloorFrame>
  )
}
