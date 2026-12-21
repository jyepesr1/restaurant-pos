import {
  businessDay,
  type CardProvider,
  DEFAULT_VARIANCE_THRESHOLD,
  DENOMINATIONS,
  isLargeVariance,
  type MethodReconciliation,
  methodKeyOf,
  newId,
  orderTotals,
  otherMethodsReconciliation,
  type PaymentMethod,
  type Permission,
  type ShiftMovement,
  type ShiftReconciliation,
  type UnappliedMovement,
} from '@pos/core'
import type { Catalog } from '@pos/sync'
import { useEffect, useId, useRef, useState } from 'react'
import { Button } from '../ui/Button'
import { digitsOnly, pesos, withDots } from '../ui/format'
import { Group, Option } from '../ui/Options'
import { navigate } from '../ui/route'
import { SidePanel } from '../ui/SidePanel'
import { SupportLink } from '../ui/support'
import { useNotify } from '../ui/toasts'
import {
  type CheckoutRules,
  methodName,
  registerReconciliation,
  rulesOf,
  type VisibleShift,
} from './checks'
import { pendingOnClose } from './cloud'
import { floor, useFloor, useLocalView } from './context'
import type { EarlierClose, HeldPayment, RegisterStatus, SignInFailure } from './engine'
import { FloorFrame } from './FloorFrame'
import {
  type ClosedCheck,
  cardEntered,
  cardProviders,
  cardReport,
  clearCountDraft,
  closedChecksOfShift,
  earlierOfToday,
  heldPaymentText,
  heldSigned,
  loadCountDraft,
  PROVIDER_NAME,
  providerKey,
  saveCountDraft,
} from './register-cash'
import { fieldClass } from './SignIn'
import { Variance } from './Variance'

// This device's register (tasks 1.6 and 1.7): open it with the float, see what was charged in the
// shift, record cash in, cash out, partial withdrawals and tip payouts (and void one recorded by
// mistake), open the drawer without a sale, and close it with a blind cash count: first the bills
// and coins are counted (the count is saved, and its draft survives a reload), then the expected
// amount and the variance are shown, and from the restaurant's threshold up it must be justified.
// Everything needs the hub.

type Movement = 'cash_in' | 'cash_out' | 'tip_payout' | 'withdrawal'

const MOVEMENT_NAME: Record<Movement, string> = {
  cash_in: 'Entrada',
  cash_out: 'Salida',
  withdrawal: 'Retiro parcial',
  tip_payout: 'Pago de propinas',
}

const REASONS: Record<Exclude<Movement, 'tip_payout'>, string[]> = {
  cash_in: ['Cambio para la caja'],
  cash_out: ['Compra', 'Pago a proveedor'],
  withdrawal: ['A la caja fuerte', 'Se lo llevó el dueño'],
}

/** Who reads the register status from the hub (the same permissions the hub asks). */
const STATUS_PERMISSIONS: Permission[] = ['record_payment', 'close_register_shift', 'cash_movement']

/** Why a movement is voided. */
const VOID_REASONS = ['Se registró por error', 'El valor estaba mal']

/** Why the drawer is opened without a sale. */
const DRAWER_REASONS = ['Cambiar un billete', 'Revisar el cajón']

/** What the schema accepts per denomination. */
const MAX_QUANTITY = 100_000

/** Why nothing of the register can be done now, and what to check. */
export const NO_NETWORK =
  'Sin conexión con el PC de caja: no se pueden registrar movimientos ni cerrar la caja hasta que vuelva. Revisa el cable o el Wi-Fi, o que el PC de caja esté encendido.'

const message = (e: unknown) => (e instanceof Error ? e.message : 'Algo falló. Intenta de nuevo.')

/** «las 6:30 p. m.» today; «ayer a las…» or the date if earlier. */
function when(iso: string): string {
  const date = new Date(iso)
  const time = new Intl.DateTimeFormat('es-CO', { hour: 'numeric', minute: '2-digit' }).format(date)
  const today = new Date()
  const days = Math.round(
    (new Date(today.toDateString()).getTime() - new Date(date.toDateString()).getTime()) /
      86_400_000,
  )
  if (days === 0) return `las ${time}`
  if (days === 1) return `ayer a las ${time}`
  return `el ${new Intl.DateTimeFormat('es-CO', { day: 'numeric', month: 'long' }).format(date)} a las ${time}`
}

/** «llegó a las 3:05 p. m.», «llegó ayer a las …», «llegó el 3 de octubre a las …». */
const arrived = (iso: string) => {
  const at = when(iso)
  return `llegó ${at.startsWith('las ') ? `a ${at}` : at}`
}

/** The business day of an instant, with the restaurant's time zone and day start. */
const dayOf = (iso: string, rules: CheckoutRules | null) =>
  businessDay(iso, rules?.timeZone ?? 'America/Bogota', rules?.businessDayStart ?? '06:00')

/**
 * A value that can be negative (a method with only refunds): «-5.000» → -5000. What goes after a
 * decimal comma («125.000,00» copied from the terminal) is not pesos.
 */
export const withSign = (text: string) =>
  (text.trim().startsWith('-') ? -1 : 1) * digitsOnly(text.split(',')[0] ?? '') || 0

/** «Mesa 4», «Mesa 5 + 6», «Para llevar». */
function orderLabel(catalog: Catalog | null, tableId: string | null, merged: string[]) {
  if (!tableId) return 'Sin mesa'
  const names = [tableId, ...merged].map(
    (id) => catalog?.tables.find((m) => m.id === id)?.name ?? '?',
  )
  return `Mesa ${names.join(' + ')}`
}

/** A non-cash method, reconciled at close against what its own closing report says. */
export interface ShiftCloseMethod {
  key: string
  method: Exclude<PaymentMethod, 'cash'>
  customMethodId: string | null
  /** «Cierre de Bold», «Llegó por Nequi». */
  label: string
  /** Its name in the result. */
  name: string
  /**
   * The providers of the card terminals: with several, one field per provider (each delivers its
   * own close), which add up to the card; with one, it says whether its close is of the day.
   */
  providers?: CardProvider[]
}

const PROVIDER: Record<string, string> = {
  bold: 'Bold',
  redeban: 'Redeban',
  credibanco: 'Credibanco',
}

const methodKey = methodKeyOf

/**
 * The methods to reconcile at close (task 1.8): the ones the restaurant accepts and the ones that
 * had payments in the shift (even if already turned off). Card goes on a single line: card
 * terminals from the same provider deliver a single closing report.
 */
/** How each kind of denomination reads on screen. */
const DENOMINATION_NAMES = { bill: 'billete', coin: 'moneda' } as const

export function shiftCloseMethods(
  rules: CheckoutRules | null,
  reconciliation: ShiftReconciliation,
  catalog: Catalog | null,
): ShiftCloseMethod[] {
  const providers = cardProviders(catalog)
  const card =
    providers.length === 1 && providers[0] && PROVIDER[providers[0]]
      ? `Cierre de ${PROVIDER[providers[0]]} (total con propinas)`
      : providers.length > 1
        ? 'Cierre de los datáfonos (con propinas)'
        : 'Cierre de los datáfonos (la suma, con propinas)'
  const list: ShiftCloseMethod[] = []
  const add = (method: PaymentMethod, customMethodId: string | null) => {
    // An unnamed custom method (a refund without its payment here) has no report to ask for.
    if (method === 'cash' || (method === 'other' && !customMethodId)) return
    const key = methodKey({ method, customMethodId })
    if (list.some((m) => m.key === key)) return
    const name = methodName(method, customMethodId, rules)
    list.push({
      key,
      method,
      customMethodId,
      name,
      label: method === 'card' ? card : `Llegó por ${name}`,
      ...(method === 'card' && providers.length > 0 ? { providers } : {}),
    })
  }
  for (const m of rules?.paymentMethods ?? []) add(m, null)
  for (const m of rules?.customMethods ?? []) add('other', m.id)
  for (const m of reconciliation.byMethod) add(m.method, m.customMethodId)
  return list
}

export function Register() {
  const { device, connection, session, catalog, changes } = useFloor()
  const view = useLocalView()
  const notify = useNotify()
  const [base, setBase] = useState(0)
  const [taken, setTaken] = useState(false)
  const [moving, setMoving] = useState<Movement | null>(null)
  // A movement given again after voiding the wrong one: the panel opens with what it had.
  const [prefill, setPrefill] = useState<MovementPrefill | null>(null)
  const [voiding, setVoiding] = useState<ShiftMovement | null>(null)
  const [openingDrawer, setOpeningDrawer] = useState(false)
  const [closing, setClosing] = useState(false)
  // The count lives here: leaving the close and coming back does not erase it. It is also kept on
  // the device (`register-cash.ts`): a reload or another screen does not erase it either.
  const [quantities, setQuantities] = useState<Record<string, number>>({})
  // What the closing reports of the other methods (Bold, Nequi…) say, with the count.
  const [reports, setReports] = useState<Record<string, string>>({})
  // This device's last close, to show how it ended.
  const [closed, setClosed] = useState<ShiftReconciliation | null>(null)
  // The tip pool, held payments, failed sign-ins and earlier closes of today, from the hub.
  // Keyed by shift: another shift's status is never used. `failed` when the hub did not answer.
  const [statusOf, setStatusOf] = useState<{
    shiftId: string | null
    status: RegisterStatus | null
    failed: boolean
  } | null>(null)
  const [statusTry, setStatusTry] = useState(0)
  const [closedChecks, setClosedChecks] = useState<ClosedCheck[]>([])
  // Which shift's draft is loaded: until then nothing is saved over it.
  const [draftOf, setDraftOf] = useState<string | null>(null)

  const shiftId = view?.shift?.id ?? null
  const online = connection === 'connected'
  const permissions = session?.permissions ?? []
  const asksStatus = STATUS_PERMISSIONS.some((p) => permissions.includes(p))
  const movementCount = view?.reconciliation?.movements.length ?? 0
  // A void changes the pool (a voided tip payout goes back to it): it also rereads the status.
  const voidedCount = view?.reconciliation?.movements.filter((m) => m.voided).length ?? 0
  const status = statusOf?.shiftId === shiftId ? statusOf.status : null
  // The close needs the status read for this shift (held payments, the day's earlier card closes).
  const statusReady = !asksStatus || (statusOf?.shiftId === shiftId && !statusOf.failed)
  const statusFailed = asksStatus && statusOf?.shiftId === shiftId && statusOf.failed

  // The count draft of this shift, once the shift is known.
  useEffect(() => {
    if (!shiftId || draftOf === shiftId) return
    const draft = loadCountDraft(shiftId)
    setQuantities(draft?.quantities ?? {})
    setReports(draft?.reports ?? {})
    setDraftOf(shiftId)
  }, [shiftId, draftOf])
  useEffect(() => {
    if (shiftId && draftOf === shiftId) saveCountDraft(shiftId, { quantities, reports })
  }, [shiftId, draftOf, quantities, reports])

  // Opening a tip payout reads the pool and its days again: another register may have collected
  // or paid tips since.
  const payingTips = moving === 'tip_payout'
  // biome-ignore lint/correctness/useExhaustiveDependencies: reread after a movement, a void, on closing, on opening a tip payout and on «Reintentar»
  useEffect(() => {
    if (!online || !asksStatus) return
    let current = true
    floor
      .registerStatus(shiftId)
      .then((s) => current && setStatusOf({ shiftId, status: s, failed: false }))
      .catch(() => current && setStatusOf({ shiftId, status: null, failed: true }))
    return () => {
      current = false
    }
  }, [online, asksStatus, shiftId, movementCount, voidedCount, closing, payingTips, statusTry])

  // biome-ignore lint/correctness/useExhaustiveDependencies: `changes` signals a reread is needed
  useEffect(() => {
    if (!shiftId) {
      setClosedChecks([])
      return
    }
    let current = true
    floor.sync
      ?.locals()
      .then((locals) => current && setClosedChecks(closedChecksOfShift(locals, shiftId)))
      .catch(() => {})
    return () => {
      current = false
    }
  }, [shiftId, changes])

  if (!view) return null
  const rules = rulesOf(catalog)
  const isRegister = device?.type === 'register'
  const canOpen = permissions.includes('open_register_shift')
  const canMove = permissions.includes('cash_movement')
  const canClose = permissions.includes('close_register_shift')
  const canOpenDrawer = permissions.includes('open_drawer_no_sale')
  const seesFailures = canClose || permissions.includes('view_reports')
  const shift = view.shift
  const reconciliation = view.reconciliation
  // A shift from an earlier business day: it must be closed to reconcile that day.
  const fromOtherDay =
    shift !== null && dayOf(shift.openedAt, rules) !== dayOf(new Date().toISOString(), rules)

  const act = async (job: () => Promise<void>) => {
    if (taken) return
    setTaken(true)
    try {
      await job()
    } catch (e) {
      notify(message(e))
    } finally {
      setTaken(false)
    }
  }

  const open = () =>
    act(async () => {
      await floor.openShift(base)
      setClosed(null)
      notify(`Caja abierta con ${pesos(base)} de base`)
      // If it came from charging a check, go back to it.
      const back = new URLSearchParams(location.search).get('back')
      if (back?.startsWith('/check?')) navigate(back)
    })

  // Another register's shift goes on here (task 1.12): the hub only accepts it if that register is
  // no longer in use (the register PC was replaced, or the device was withdrawn).
  const take = (other: VisibleShift) =>
    act(async () => {
      await floor.takeShift(other.id, other.registerId)
      setClosed(null)
      notify('Seguiste el turno en esta caja')
    })

  const noNetwork = !online && (
    <p className="rounded-xl bg-alert-soft p-3 text-alert-text">{NO_NETWORK}</p>
  )

  const failures = seesFailures && status && status.sign_in_failures.length > 0 && (
    <SignInFailures list={status.sign_in_failures} />
  )

  return (
    <FloorFrame title="Caja">
      <div className="mx-auto flex max-w-xl flex-col gap-4 p-3 md:p-5">
        {!isRegister ? (
          <p className="rounded-2xl bg-progress-soft p-4 text-progress-text">
            Este equipo no es de caja. Para cobrar, entra con el usuario y la contraseña de caja en
            el computador de la caja.
          </p>
        ) : shift && reconciliation && closing ? (
          <Closeout
            reconciliation={reconciliation}
            rules={rules}
            quantities={quantities}
            onQuantitiesChange={setQuantities}
            methods={shiftCloseMethods(rules, reconciliation, catalog)}
            reports={reports}
            onReportsChange={setReports}
            openTables={view.orders
              .map((p) => ({
                id: p.status.id,
                name: orderLabel(catalog, p.status.tableId, p.status.mergedTables),
                balance: orderTotals(p.status).balance,
              }))
              .filter((m) => m.balance > 0)}
            noNetwork={noNetwork}
            online={online}
            pendingMoney={view.pendingMoney}
            statusReady={statusReady}
            statusFailed={statusFailed}
            onRetryStatus={() => setStatusTry((n) => n + 1)}
            held={status?.held_payments ?? []}
            heldNames={Object.fromEntries([
              ...closedChecks.map((c) => [
                c.orderId,
                `${orderLabel(catalog, c.tableId, c.mergedTables)}${c.dayNumber !== null ? ` · #${c.dayNumber}` : ''}`,
              ]),
              ...view.orders.map((p) => [
                p.status.id,
                orderLabel(catalog, p.status.tableId, p.status.mergedTables),
              ]),
            ])}
            onResolveHeld={async (h, action, reason) => {
              const r = await floor.resolveHeldPayment(
                reconciliation.shiftId,
                h.event_id,
                action,
                reason,
                h.content_hash,
              )
              setStatusTry((n) => n + 1)
              notify(
                r.status === 'discarded'
                  ? 'Quedó descartado, con el motivo.'
                  : r.conflict
                    ? 'Quedó registrado, pero como conflicto: sale en lo no aplicado.'
                    : `Quedó registrado en la caja: ${pesos(heldSigned(h))}`,
              )
            }}
            earlier={earlierOfToday(status?.earlier_closes_today ?? [], new Date().toISOString())}
            onBack={() => setClosing(false)}
            onClose={(c) => {
              setClosing(false)
              clearCountDraft(c.shiftId)
              setDraftOf(null)
              setQuantities({})
              setReports({})
              setClosed(c)
            }}
          />
        ) : shift && reconciliation ? (
          <>
            <section className="rounded-2xl border border-divider bg-surface p-4 shadow-float">
              <p className="text-lg font-semibold">
                {`Caja abierta desde ${when(shift.openedAt)}`}
                {shift.pendingConfirmation && (
                  <span className="ml-2 text-sm font-normal text-muted">(sin confirmar)</span>
                )}
              </p>
              <p className="figures text-muted">{`Base: ${pesos(shift.base)}`}</p>
            </section>
            {fromOtherDay && (
              <p className="rounded-xl bg-alert-soft p-3 text-alert-text">
                Esta caja sigue abierta de un día anterior. Ciérrala para cuadrar ese día y ábrela
                de nuevo con la base de hoy.
              </p>
            )}
            {failures}
            <Charged
              reconciliation={reconciliation}
              rules={rules}
              withAmounts={permissions.includes('view_reports')}
            />
            <Movements
              reconciliation={reconciliation}
              canVoid={canMove && online && !taken}
              onVoid={setVoiding}
            />
            {noNetwork}
            {canMove && (
              <div className="grid grid-cols-2 gap-2">
                {(['cash_in', 'cash_out', 'withdrawal', 'tip_payout'] as const).map((t) => (
                  <Button
                    key={t}
                    disabled={!online || taken}
                    onClick={() => {
                      setPrefill(null)
                      setMoving(t)
                    }}
                  >
                    {MOVEMENT_NAME[t]}
                  </Button>
                ))}
              </div>
            )}
            {canOpenDrawer && (
              <Button disabled={!online || taken} onClick={() => setOpeningDrawer(true)}>
                Abrir el cajón
              </Button>
            )}
            {canClose && (
              <Button
                variant="main"
                large
                icon="check"
                disabled={!online || shift.pendingConfirmation}
                onClick={() => setClosing(true)}
              >
                Cerrar la caja
              </Button>
            )}
            <ClosedChecks list={closedChecks} catalog={catalog} />
            <MovementPanel
              key={`${moving ?? 'closed'}${prefill?.description ?? ''}`}
              type={moving}
              prefill={prefill}
              reconciliation={reconciliation}
              tipPool={status?.tip_pool ?? null}
              tipDays={status?.tip_days ?? null}
              today={dayOf(new Date().toISOString(), rules)}
              taken={taken}
              onClose={() => {
                setMoving(null)
                setPrefill(null)
              }}
              onSave={(data) =>
                act(async () => {
                  await floor.recordConfirmed('CashMovementRecorded', shift.id, data)
                  setMoving(null)
                  setPrefill(null)
                  notify(`Quedó registrado: ${MOVEMENT_NAME[data.type]} de ${pesos(data.amount)}`)
                })
              }
            />
            <VoidMovementPanel
              key={voiding?.id ?? 'none'}
              movement={voiding}
              taken={taken}
              onClose={() => setVoiding(null)}
              onVoid={(m, reason, again) =>
                act(async () => {
                  await floor.recordConfirmed(
                    'CashMovementVoided',
                    shift.id,
                    { movement_id: m.id },
                    { reason },
                  )
                  setVoiding(null)
                  notify(`Anulaste: ${MOVEMENT_NAME[m.type]} de ${pesos(m.amount)}`)
                  if (again) {
                    setPrefill({
                      amount: m.amount,
                      description: m.description,
                      toWhom: m.toWhom,
                    })
                    setMoving(m.type)
                  }
                })
              }
            />
            <DrawerPanel
              opened={openingDrawer}
              taken={taken}
              onClose={() => setOpeningDrawer(false)}
              onOpen={(reason) =>
                act(async () => {
                  await floor.recordConfirmed('CashDrawerOpened', shift.id, {}, { reason })
                  setOpeningDrawer(false)
                  // Saved; the drawer opens through the printer, which may not answer.
                  notify('Se mandó a abrir el cajón. Si no abre, revisa la impresora.')
                })
              }
            />
          </>
        ) : (
          <>
            {closed && <Result reconciliation={closed} rules={rules} />}
            {failures}
            {canClose &&
              view.otherShifts.map((other) => (
                <section
                  key={other.id}
                  className="flex flex-col gap-3 rounded-2xl border border-divider bg-surface p-4 shadow-float"
                >
                  <h2 className="text-lg font-semibold">{`Hay un turno abierto desde ${when(other.openedAt)}`}</h2>
                  <p className="figures text-muted">{`Base: ${pesos(other.base)}`}</p>
                  <p>
                    Se abrió en otra caja. Si esa caja era del PC de caja anterior o ya no se usa,
                    sigue el turno aquí: cobras y cierras con lo que ya tiene, sin abrir uno nuevo.
                  </p>
                  {noNetwork}
                  <Button
                    variant="main"
                    large
                    icon="bill"
                    disabled={taken || !online}
                    onClick={() => take(other)}
                  >
                    Seguir este turno aquí
                  </Button>
                </section>
              ))}
            {!canOpen ? (
              <p className="rounded-2xl bg-progress-soft p-4 text-progress-text">
                La caja está cerrada. Pídele a quien tenga el permiso que la abra.
              </p>
            ) : (
              <section className="flex flex-col gap-3 rounded-2xl border border-divider bg-surface p-4 shadow-float">
                <h2 className="text-lg font-semibold">Abrir la caja</h2>
                <label>
                  <span className="font-semibold">Base en efectivo</span>
                  <span className="block text-sm text-muted">
                    El efectivo con que empieza la caja, para dar cambio.
                  </span>
                  <input
                    inputMode="numeric"
                    className={`${fieldClass} figures mt-2 min-h-14 text-2xl`}
                    value={withDots(base)}
                    placeholder="0"
                    onChange={(e) => setBase(digitsOnly(e.target.value))}
                  />
                </label>
                {noNetwork}
                <Button variant="main" large icon="bill" disabled={taken || !online} onClick={open}>
                  {taken ? 'Abriendo…' : base === 0 ? 'Abrir sin base' : `Abrir con ${pesos(base)}`}
                </Button>
              </section>
            )}
          </>
        )}
      </div>
    </FloorFrame>
  )
}

/** The failed sign-ins of today (PIN or password): how many, and the detail on demand. */
export function SignInFailures({ list }: { list: readonly SignInFailure[] }) {
  const time = (iso: string) =>
    new Intl.DateTimeFormat('es-CO', { hour: 'numeric', minute: '2-digit' }).format(new Date(iso))
  return (
    <details className="rounded-xl bg-alert-soft p-3 text-alert-text">
      <summary className="flex min-h-12 cursor-pointer items-center font-semibold">
        {`Intentos fallidos de entrar hoy: ${list.length}`}
      </summary>
      <ul className="mt-2 flex flex-col gap-1 text-sm">
        {list.map((f) => (
          <li key={`${f.at}${f.label}${f.device_name ?? ''}`}>
            {[
              time(f.at),
              f.kind === 'pin' ? 'con PIN' : 'con contraseña',
              f.user_name ?? (f.kind === 'password' && f.label ? f.label : 'no se sabe quién'),
              f.device_name ? `en ${f.device_name}` : null,
              f.locked ? 'quedó en espera' : null,
            ]
              .filter(Boolean)
              .join(' · ')}
          </li>
        ))}
      </ul>
    </details>
  )
}

/** The checks closed with payments of this shift: to reopen one and correct it or refund. */
export function ClosedChecks({
  list,
  catalog,
}: {
  list: readonly ClosedCheck[]
  catalog: Catalog | null
}) {
  if (list.length === 0) return null
  return (
    <section
      className="rounded-2xl border border-divider bg-surface p-4"
      aria-label="Cuentas cerradas de este turno"
    >
      <h2 className="mb-1 font-semibold">Cuentas cerradas de este turno</h2>
      <p className="mb-2 text-sm text-muted">
        Para corregir una, tócala y luego «Reabrir la cuenta».
      </p>
      <ul className="flex flex-col gap-2">
        {list.map((c) => (
          <li key={c.orderId}>
            <a
              href={`/check?order=${c.orderId}`}
              onClick={(e) => {
                e.preventDefault()
                navigate(`/check?order=${c.orderId}`)
              }}
              className="figures flex min-h-12 items-center justify-between gap-3 rounded-xl border border-divider px-3 hover:border-border focus-visible:outline-3 focus-visible:outline-focus"
            >
              <span>
                {orderLabel(catalog, c.tableId, c.mergedTables)}
                {c.dayNumber !== null && <span className="text-muted">{` · #${c.dayNumber}`}</span>}
              </span>
              <span className="text-right">
                {pesos(c.total)}
                <span className="block text-sm text-muted">{`cerrada a ${when(c.closedAt)}`}</span>
              </span>
            </a>
          </li>
        ))}
      </ul>
    </section>
  )
}

/** «3 pagos»; nothing if it ended at 0 or less (a void from another shift). */
const howMany = (n: number) => (n > 0 ? ` · ${n === 1 ? '1 pago' : `${n} pagos`}` : '')

/**
 * What was charged in the shift per method, with the total. The cashier only sees how many
 * payments there are: with the amounts they could know the expected amount before counting and
 * the cash count would no longer be blind. Whoever sees the reports (the admin) sees the amounts.
 */
function Charged({
  reconciliation,
  rules,
  withAmounts,
}: {
  reconciliation: ShiftReconciliation
  rules: CheckoutRules | null
  withAmounts: boolean
}) {
  const sale = reconciliation.byMethod.reduce((a, m) => a + m.sale, 0)
  const tips = reconciliation.byMethod.reduce((a, m) => a + m.tip, 0)
  if (!withAmounts)
    return (
      <section
        className="rounded-2xl border border-divider bg-surface p-4"
        aria-label="Cobrado en este turno"
      >
        <h2 className="mb-2 font-semibold">Cobrado en este turno</h2>
        {reconciliation.byMethod.length === 0 ? (
          <p className="text-muted">Todavía no hay pagos.</p>
        ) : (
          <>
            <ul className="flex flex-col gap-1">
              {reconciliation.byMethod.map((m) => (
                <li key={methodKeyOf(m)}>
                  {`${methodName(m.method, m.customMethodId, rules)}${howMany(m.payments)}`}
                </li>
              ))}
            </ul>
            <p className="mt-2 text-sm text-muted">
              Los totales se ven al cerrar la caja, después de contar.
            </p>
          </>
        )}
      </section>
    )
  return (
    <section
      className="rounded-2xl border border-divider bg-surface p-4"
      aria-label="Cobrado en este turno"
    >
      <h2 className="mb-2 font-semibold">Cobrado en este turno</h2>
      {reconciliation.byMethod.length === 0 ? (
        <p className="text-muted">Todavía no hay pagos.</p>
      ) : (
        <dl className="figures grid grid-cols-[1fr_auto] gap-x-4 gap-y-1">
          <dt className="font-semibold">Total</dt>
          <dd className="text-right font-semibold">
            {pesos(sale)}
            <span className="block text-sm font-normal text-muted">{`+ propinas ${pesos(tips)}`}</span>
          </dd>
          {reconciliation.byMethod.map((m) => (
            <div key={`${m.method}${m.customMethodId ?? ''}`} className="contents">
              <dt>{`${methodName(m.method, m.customMethodId, rules)}${howMany(m.payments)}`}</dt>
              <dd className="text-right">
                {pesos(m.sale)}
                {m.tip !== 0 && (
                  <span className="block text-sm text-muted">{`+ propina ${pesos(m.tip)}`}</span>
                )}
              </dd>
            </div>
          ))}
        </dl>
      )}
    </section>
  )
}

/** «8:10 p. m.». */
const clock = (iso: string) =>
  new Intl.DateTimeFormat('es-CO', { hour: 'numeric', minute: '2-digit' }).format(new Date(iso))

/**
 * The shift's cash movements and the drawer opened without a sale. A voided movement stays
 * listed, struck through and saying «Anulado» with its reason: it no longer moves the cash.
 */
export function Movements({
  reconciliation,
  canVoid = false,
  onVoid = () => {},
}: {
  reconciliation: ShiftReconciliation
  canVoid?: boolean
  onVoid?: (m: ShiftMovement) => void
}) {
  const openings = reconciliation.drawerOpenings ?? []
  if (reconciliation.movements.length === 0 && openings.length === 0) return null
  return (
    <section
      className="rounded-2xl border border-divider bg-surface p-4"
      aria-label="Movimientos de efectivo"
    >
      <h2 className="mb-2 font-semibold">Movimientos de efectivo</h2>
      <ul className="figures flex flex-col gap-2">
        {reconciliation.movements.map((m) => (
          <li key={m.id} className="flex items-center justify-between gap-2">
            <span className="min-w-0 flex-1">
              <span className={m.voided ? 'text-muted line-through' : undefined}>
                {MOVEMENT_NAME[m.type]}
                <span className="text-muted">{` · ${m.toWhom ?? m.description}`}</span>
              </span>
              {m.voided && (
                <span className="block text-sm font-semibold">
                  {`Anulado${m.voided.reason ? ` · ${m.voided.reason}` : ''}`}
                </span>
              )}
            </span>
            <span className={m.voided ? 'text-muted line-through' : undefined}>
              {`${m.type === 'cash_in' ? '+' : '-'}${pesos(m.amount)}`}
            </span>
            {canVoid && !m.voided && (
              <Button
                variant="ghost"
                aria-label={`Anular: ${MOVEMENT_NAME[m.type]} de ${pesos(m.amount)}`}
                onClick={() => onVoid(m)}
              >
                Anular
              </Button>
            )}
          </li>
        ))}
        {openings.map((o) => (
          <li key={o.eventId} className="flex justify-between gap-2">
            <span>
              Cajón abierto sin venta
              <span className="text-muted">{` · ${o.reason ?? 'sin motivo'}`}</span>
            </span>
            <span className="text-muted">{clock(o.time)}</span>
          </li>
        ))}
      </ul>
    </section>
  )
}

interface MovementData {
  movement_id: string
  type: Movement
  amount: number
  description: string
  to_whom: string | null
  /** For a tip payout, the business days it pays (DINERO.md#fondo-de-propinas); else none. */
  days: string[]
}

/** At most this many days in one tip payout (the event's limit). */
const MAX_PAYOUT_DAYS = 31

/** «lun 24 oct» for a business day (YYYY-MM-DD), whatever the device's time zone. */
const shortDay = (day: string) =>
  new Intl.DateTimeFormat('es-CO', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC',
  }).format(new Date(`${day}T12:00:00Z`))

/** What a movement given again starts with (the one voided because it was wrong). */
export interface MovementPrefill {
  amount: number
  description: string
  toWhom: string | null
}

/** Record cash in, cash out, a partial withdrawal or a tip payout, with its reason. */
export function MovementPanel({
  type,
  prefill = null,
  reconciliation,
  tipPool = null,
  tipDays = null,
  today,
  taken,
  onClose,
  onSave,
}: {
  type: Movement | null
  prefill?: MovementPrefill | null
  reconciliation: ShiftReconciliation
  /** The tip pool carried from day to day (from the hub); null: not known. */
  tipPool?: number | null
  /** The days with tips to pay out, oldest first (from the hub); null: not known (older hub). */
  tipDays?: { day: string; pending: number }[] | null
  /** Today's business day: what a payout pays when the hub does not say the days. */
  today: string
  taken: boolean
  onClose: () => void
  onSave: (data: MovementData) => void
}) {
  const known = type && type !== 'tip_payout' ? REASONS[type] : []
  const fromPrefill = prefill && type !== 'tip_payout' ? prefill.description : null
  // The same id on every attempt: retrying does not record the movement twice.
  const [movementId] = useState(newId)
  const [amount, setAmount] = useState(prefill?.amount ?? 0)
  const [reason, setReason] = useState<string | null>(
    fromPrefill ? (known.includes(fromPrefill) ? fromPrefill : 'other') : null,
  )
  const [other, setOther] = useState(fromPrefill && !known.includes(fromPrefill) ? fromPrefill : '')
  const [toWhom, setToWhom] = useState(prefill?.toWhom ?? '')
  const [confirming, setConfirming] = useState(false)
  // The days the payout comes from: all of them to start (the oldest, up to the event's limit),
  // also when the status arrives after the panel opened; then what the cashier picked.
  const [picked, setPicked] = useState<string[] | null>(null)
  const chosenDays = picked ?? (tipDays ?? []).slice(0, MAX_PAYOUT_DAYS).map((d) => d.day)
  const tips = reconciliation.byMethod.reduce((a, m) => a + m.tip, 0)
  const isCashOut = type === 'cash_out' || type === 'tip_payout' || type === 'withdrawal'
  const overPool = type === 'tip_payout' && tipPool !== null && amount > tipPool
  const knowsDays = type === 'tip_payout' && tipDays !== null
  const ofChosen = (tipDays ?? [])
    .filter((d) => chosenDays.includes(d.day))
    .reduce((a, d) => a + d.pending, 0)
  // What can be paid: what the chosen days have, and never more than the pool.
  const payable = Math.max(0, Math.min(ofChosen, tipPool ?? ofChosen))
  const overDays = knowsDays && !overPool && amount > ofChosen
  const toggleDay = (day: string) => {
    setPicked(
      chosenDays.includes(day)
        ? chosenDays.filter((d) => d !== day)
        : chosenDays.length < MAX_PAYOUT_DAYS
          ? [...chosenDays, day]
          : chosenDays,
    )
    setConfirming(false)
  }
  const description =
    type === 'tip_payout' ? 'Pago de propinas' : reason === 'other' ? other.trim() : (reason ?? '')
  const ready =
    type !== null &&
    amount > 0 &&
    !overPool &&
    !overDays &&
    (type !== 'tip_payout' || !knowsDays || chosenDays.length > 0) &&
    (type === 'tip_payout' ? toWhom.trim().length > 0 : description.length > 0)
  const save = () =>
    type &&
    onSave({
      movement_id: movementId,
      type,
      amount,
      description,
      to_whom: type === 'tip_payout' ? toWhom.trim() : null,
      days:
        type !== 'tip_payout'
          ? []
          : knowsDays
            ? [...chosenDays].sort()
            : // An older hub: the payout is today's, as before.
              [today],
    })
  return (
    <SidePanel
      opened={type !== null}
      title={type ? MOVEMENT_NAME[type] : 'Movimiento'}
      onClose={onClose}
      footer={
        confirming ? (
          <div
            className="flex flex-col gap-2"
            role="alertdialog"
            aria-labelledby="confirm-movement"
          >
            <p id="confirm-movement" className="text-lg font-semibold">
              {isCashOut
                ? `¿Sacar ${pesos(amount)} del cajón?`
                : `¿Poner ${pesos(amount)} en el cajón?`}
            </p>
            <div className="grid grid-cols-[2fr_3fr] gap-2">
              <Button onClick={() => setConfirming(false)}>Volver</Button>
              <Button variant="main" disabled={taken} onClick={save}>
                {taken ? 'Registrando…' : `Sí, registrar ${pesos(amount)}`}
              </Button>
            </div>
          </div>
        ) : (
          <Button
            variant="main"
            large
            className="w-full"
            disabled={!ready}
            onClick={() => setConfirming(true)}
          >
            {`Registrar ${pesos(amount)}`}
          </Button>
        )
      }
    >
      <div className="flex flex-col gap-4">
        <label>
          <span className="font-semibold">
            {isCashOut ? '¿Cuánto sale del cajón?' : '¿Cuánto entra al cajón?'}
          </span>
          <input
            inputMode="numeric"
            className={`${fieldClass} figures mt-1 min-h-14 text-2xl`}
            value={withDots(amount)}
            placeholder="0"
            // biome-ignore lint/a11y/noAutofocus: the panel opens to type the amount
            autoFocus
            onFocus={(e) => e.currentTarget.select()}
            onChange={(e) => {
              setAmount(digitsOnly(e.target.value))
              setConfirming(false)
            }}
          />
        </label>
        {/* Without the expected figure: the cash count is blind. */}
        {isCashOut && amount > reconciliation.cash.expected && (
          <p className="rounded-xl bg-alert-soft p-3 text-alert-text">
            Es más de lo que debería haber en el cajón. Revisa el valor.
          </p>
        )}
        {type === 'tip_payout' ? (
          <>
            {tipPool !== null && (
              <p className="font-semibold">{`En el fondo de propinas hay ${pesos(tipPool)} (acumulado de todos los días).`}</p>
            )}
            {tipPool !== null && tipPool < 0 && (
              <p role="alert" className="rounded-xl bg-alert-soft p-3 text-alert-text">
                {`El fondo de propinas está en ${pesos(tipPool)}: no se puede pagar propina hasta que entren más.`}
              </p>
            )}
            {knowsDays && (tipDays?.length ?? 0) > 0 && (
              <div className="flex flex-col gap-2">
                <span className="font-semibold">¿De qué días son?</span>
                <Group label="¿De qué días son?" className="flex flex-wrap gap-2">
                  {(tipDays ?? []).map((d) => (
                    <Option
                      key={d.day}
                      selected={chosenDays.includes(d.day)}
                      onChoose={() => toggleDay(d.day)}
                    >
                      {`${shortDay(d.day)} · ${pesos(d.pending)}`}
                    </Option>
                  ))}
                </Group>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="figures">{`De esos días falta pagar ${pesos(ofChosen)}.`}</span>
                  {payable > 0 && amount !== payable && (
                    <Button
                      onClick={() => {
                        setAmount(payable)
                        setConfirming(false)
                      }}
                    >
                      {`Poner ${pesos(payable)}`}
                    </Button>
                  )}
                </div>
              </div>
            )}
            {knowsDays && tipDays?.length === 0 && (tipPool ?? 0) <= 0 && (
              <p className="text-muted">No hay propinas pendientes de pagar.</p>
            )}
            {overPool && (
              <p role="alert" className="rounded-xl bg-alert-soft p-3 text-alert-text">
                Es más de lo que hay en el fondo de propinas: no se puede pagar.
              </p>
            )}
            {overDays && (
              <p role="alert" className="rounded-xl bg-alert-soft p-3 text-alert-text">
                {chosenDays.length === 0
                  ? 'Elige de qué días son las propinas.'
                  : `Es más de lo que falta pagar de los días elegidos (${pesos(ofChosen)}): elige más días.`}
              </p>
            )}
            <p className="text-sm text-muted">{`Propinas de este turno: ${pesos(tips)} (de todos los medios).`}</p>
            <label>
              <span className="font-semibold">¿A quién se entregaron?</span>
              <input
                className={`${fieldClass} mt-1`}
                maxLength={100}
                value={toWhom}
                placeholder="Nombre, o elige «Todo el equipo»"
                onChange={(e) => setToWhom(e.target.value)}
              />
            </label>
            <Option
              selected={toWhom === 'Todo el equipo'}
              onChoose={() => setToWhom('Todo el equipo')}
            >
              Todo el equipo
            </Option>
          </>
        ) : (
          type && (
            <ReasonChoice
              label={type === 'withdrawal' ? '¿A dónde va?' : 'Motivo'}
              reasons={REASONS[type]}
              reason={reason}
              other={other}
              onReason={setReason}
              onOther={setOther}
            />
          )
        )}
      </div>
    </SidePanel>
  )
}

/** The usual reasons as options, and «Otro» with the reason in words. */
function ReasonChoice({
  label,
  reasons,
  reason,
  other,
  onReason,
  onOther,
}: {
  label: string
  reasons: readonly string[]
  reason: string | null
  other: string
  onReason: (r: string) => void
  onOther: (t: string) => void
}) {
  return (
    <div className="flex flex-col gap-2">
      <span className="font-semibold">{label}</span>
      <Group label={label} className="flex flex-wrap gap-2">
        {reasons.map((m) => (
          <Option key={m} selected={reason === m} onChoose={() => onReason(m)}>
            {m}
          </Option>
        ))}
        <Option selected={reason === 'other'} onChoose={() => onReason('other')}>
          Otro
        </Option>
      </Group>
      {reason === 'other' && (
        <input
          className={fieldClass}
          maxLength={200}
          value={other}
          aria-label={`${label}: escríbelo`}
          placeholder="Escribe el motivo"
          onChange={(e) => onOther(e.target.value)}
        />
      )}
    </div>
  )
}

/** The reason chosen: an option, or what was typed in «Otro». */
const chosenReason = (reason: string | null, other: string) =>
  reason === 'other' ? other.trim() : (reason ?? '')

/**
 * Void a movement recorded by mistake, with its reason: it stays listed but no longer counts. «Anular
 * y registrar el correcto» opens the movement again with what it had, to fix the value or reason.
 */
export function VoidMovementPanel({
  movement,
  taken,
  onClose,
  onVoid,
}: {
  movement: ShiftMovement | null
  taken: boolean
  onClose: () => void
  onVoid: (m: ShiftMovement, reason: string, again: boolean) => void
}) {
  const [reason, setReason] = useState<string | null>(null)
  const [other, setOther] = useState('')
  const final = chosenReason(reason, other)
  return (
    <SidePanel
      opened={movement !== null}
      title="Anular el movimiento"
      onClose={onClose}
      footer={
        movement && (
          <div className="grid grid-cols-2 gap-2">
            <Button
              variant="danger"
              disabled={!final || taken}
              onClick={() => onVoid(movement, final, false)}
            >
              {taken ? 'Anulando…' : 'Anular'}
            </Button>
            <Button
              variant="main"
              disabled={!final || taken}
              onClick={() => onVoid(movement, final, true)}
            >
              Anular y registrar el correcto
            </Button>
          </div>
        )
      }
    >
      {movement && (
        <div className="flex flex-col gap-4">
          <p className="figures text-lg">
            <span className="font-semibold">{MOVEMENT_NAME[movement.type]}</span>
            {` de ${pesos(movement.amount)} · ${movement.toWhom ?? movement.description}`}
          </p>
          <p className="text-sm text-muted">
            No se borra: queda en la lista como anulado, con el motivo, y ya no cuenta en la caja.
          </p>
          <ReasonChoice
            label="¿Por qué se anula?"
            reasons={VOID_REASONS}
            reason={reason}
            other={other}
            onReason={setReason}
            onOther={setOther}
          />
        </div>
      )}
    </SidePanel>
  )
}

/** Open the drawer without a sale, with its reason: it moves no money and stays in the close. */
export function DrawerPanel({
  opened,
  taken,
  onClose,
  onOpen,
}: {
  opened: boolean
  taken: boolean
  onClose: () => void
  onOpen: (reason: string) => void
}) {
  const [reason, setReason] = useState<string | null>(null)
  const [other, setOther] = useState('')
  const final = chosenReason(reason, other)
  return (
    <SidePanel
      opened={opened}
      title="Abrir el cajón sin venta"
      onClose={onClose}
      footer={
        <Button
          variant="main"
          large
          className="w-full"
          disabled={!final || taken}
          onClick={() => onOpen(final)}
        >
          {taken ? 'Abriendo…' : 'Abrir el cajón'}
        </Button>
      }
    >
      <div className="flex flex-col gap-4">
        <p className="text-sm text-muted">
          No mueve dinero. Queda en el cierre de la caja, con quién lo abrió y por qué.
        </p>
        <ReasonChoice
          label="¿Para qué se abre?"
          reasons={DRAWER_REASONS}
          reason={reason}
          other={other}
          onReason={setReason}
          onOther={setOther}
        />
      </div>
    </SidePanel>
  )
}

/**
 * The close with a blind cash count: counting happens without seeing the expected amount; saving
 * the count shows the variance. «Volver a contar» starts from zero and saves another count (the
 * first is not erased). At the register you count with the keyboard: the number and Enter move to
 * the next denomination.
 */
export function Closeout({
  reconciliation,
  rules,
  quantities,
  onQuantitiesChange,
  methods,
  reports,
  onReportsChange,
  openTables,
  noNetwork,
  online,
  pendingMoney,
  held = [],
  heldNames = {},
  onResolveHeld,
  earlier = [],
  statusReady = true,
  statusFailed = false,
  onRetryStatus,
  onBack,
  onClose,
}: {
  reconciliation: ShiftReconciliation
  rules: CheckoutRules | null
  quantities: Record<string, number>
  onQuantitiesChange: (c: Record<string, number>) => void
  methods: ShiftCloseMethod[]
  /** What was typed for each method (text, so it can start with «-»). */
  reports: Record<string, string>
  onReportsChange: (r: Record<string, string>) => void
  openTables: { id: string; name: string; balance: number }[]
  noNetwork: React.ReactNode
  online: boolean
  /** This shift's money events the hub has not confirmed yet: the count waits for them. */
  pendingMoney: number
  /** The shift's money events the hub holds in quarantine or refused (`/api/register/status`). */
  held?: readonly HeldPayment[]
  /** The name of each order this device knows (to say which one a held payment is of). */
  heldNames?: Readonly<Record<string, string>>
  /** Records again or discards a held payment, with a reason; without it, they are only listed. */
  onResolveHeld?: ResolveHeld
  /** The day's earlier register closes: the card terminal close is of the whole day. */
  earlier?: readonly EarlierClose[]
  /** Whether the status above was read for this shift: the count is not saved without it. */
  statusReady?: boolean
  statusFailed?: boolean
  onRetryStatus?: () => void
  onBack: () => void
  onClose: (reconciliation: ShiftReconciliation) => void
}) {
  const notify = useNotify()
  const { cloud, connection } = useFloor()
  // Without the hub, what it last said about the cloud is stale: better nothing.
  const cloudPending = connection === 'connected' ? pendingOnClose(cloud) : null
  const [cashCountId, setCashCountId] = useState<string | null>(null)
  // The reconciliation of the other methods with what was reported in the saved count.
  const [others, setOthers] = useState<MethodReconciliation[]>([])
  const [justification, setJustification] = useState('')
  const [taken, setTaken] = useState(false)
  const [confirming, setConfirming] = useState(false)
  // The expected amount is fixed when the count is saved: if a payment comes in later, recount.
  const [expectedAtCount, setExpectedAtCount] = useState<number | null>(null)
  const fields = useRef<(HTMLInputElement | null)[]>([])
  const save = useRef<HTMLButtonElement>(null)
  const justificationText = useRef<HTMLTextAreaElement>(null)
  const closeButton = useRef<HTMLButtonElement>(null)
  const justificationId = useId()
  const key = (d: (typeof DENOMINATIONS)[number]) => `${d.type}${d.value}`
  const quantityOf = (d: (typeof DENOMINATIONS)[number]) => quantities[key(d)] ?? 0
  const counted = DENOMINATIONS.reduce((a, d) => a + d.value * quantityOf(d), 0)
  const expected = expectedAtCount ?? reconciliation.cash.expected
  const changedAfter = expectedAtCount !== null && expectedAtCount !== reconciliation.cash.expected
  const variance = counted - expected
  // Methods with charges in the shift must have their closing report typed (empty is not 0).
  const withCharges = new Set(reconciliation.byMethod.map(methodKeyOf))
  const entered = (m: ShiftCloseMethod) =>
    m.method === 'card'
      ? cardEntered(reports, m.providers ?? [], m.key)
      : (reports[m.key] ?? '').trim().length > 0
  // The card also when earlier shifts of today reported it: empty would subtract them from $0.
  const subtractsEarlier = (m: ShiftCloseMethod) =>
    m.method === 'card' && cardReport({}, m.providers ?? [], earlier, m.key).before !== 0
  const notEntered = methods.filter(
    (m) => (withCharges.has(m.key) || subtractsEarlier(m)) && !entered(m),
  )
  // The fields in the order Enter goes through them: the card, one per provider if several.
  const fieldOrder = methods.flatMap((m) =>
    m.method === 'card' && (m.providers?.length ?? 0) > 1
      ? (m.providers ?? []).map(providerKey)
      : [m.key],
  )
  /** What each method reports in the count: the card, net of the day's earlier closes. */
  const reportOf = (m: ShiftCloseMethod) =>
    m.method === 'card'
      ? cardReport(reports, m.providers ?? [], earlier, m.key)
      : { reported: withSign(reports[m.key] ?? '') }
  const threshold = rules?.varianceThreshold ?? DEFAULT_VARIANCE_THRESHOLD
  const large = (d: number) => isLargeVariance(d, threshold)
  // What the hub did not apply is always explained (task 1.7b): it stays out of the expected amount.
  // So is what it holds or refused, and a payment void without its payment (it subtracted nothing).
  const orphans = reconciliation.orphanVoids ?? []
  const onlyUnapplied = held.length === 0 && orphans.length === 0
  const unapplied = reconciliation.unapplied.length > 0 || !onlyUnapplied
  const apartName = onlyUnapplied ? 'los movimientos no aplicados' : 'los pagos que quedaron aparte'
  const requiresJustification =
    large(variance) || others.some((o) => large(o.variance)) || unapplied
  const hasVariance = variance !== 0 || others.some((o) => o.variance !== 0)
  // The lines over the threshold, to say what has to be explained.
  const otherName = (o: MethodReconciliation) =>
    methods.find((m) => m.key === methodKeyOf(o))?.name ??
    methodName(o.method, o.customMethodId, rules)
  const unexplained = [
    ...(large(variance) ? ['efectivo'] : []),
    ...others.filter((o) => large(o.variance)).map(otherName),
  ]
  const dayStart = rules?.businessDayStart ?? '06:00'

  // On saving the count, focus follows the path: the justification if needed, otherwise close.
  // biome-ignore lint/correctness/useExhaustiveDependencies: only on a new count, not on typing
  useEffect(() => {
    if (cashCountId === null) return
    if (requiresJustification) justificationText.current?.focus()
    else closeButton.current?.focus()
  }, [cashCountId])

  const act = async (job: () => Promise<void>) => {
    if (taken) return
    setTaken(true)
    try {
      await job()
    } catch (e) {
      notify(message(e))
    } finally {
      setTaken(false)
    }
  }

  const saveCount = () =>
    act(async () => {
      const id = newId()
      // Bill and coin of the same value (the $1.000) go together in the count.
      const byValue = new Map<number, number>()
      for (const d of DENOMINATIONS)
        if (quantityOf(d) > 0) byValue.set(d.value, (byValue.get(d.value) ?? 0) + quantityOf(d))
      const reportedMethods = methods.map((m) => {
        const r = reportOf(m)
        return {
          method: m.method,
          custom_method_id: m.customMethodId,
          reported: r.reported,
          ...('providers' in r && r.providers ? { providers: r.providers } : {}),
        }
      })
      await floor.recordConfirmed('CashCountRecorded', reconciliation.shiftId, {
        cash_count_id: id,
        tally: [...byValue].map(([value, quantity]) => ({ value, quantity })),
        counted_cash: counted,
        others: reportedMethods,
      })
      // What the hub confirmed while the count was going (a payment it did not apply…) counts:
      // the reconciliation is read again, not the one from before saving.
      const fresh =
        registerReconciliation((await floor.sync?.locals()) ?? [], reconciliation.shiftId) ??
        reconciliation
      setOthers(
        otherMethodsReconciliation(fresh, {
          id,
          tally: [],
          counted,
          others: reportedMethods.map((r) => ({
            method: r.method,
            customMethodId: r.custom_method_id,
            reported: r.reported,
          })),
          time: '',
        }),
      )
      setExpectedAtCount(fresh.cash.expected)
      setConfirming(false)
      setCashCountId(id)
    })

  const close = () =>
    act(async () => {
      if (!cashCountId) return
      const final = justification.trim() || null
      await floor.recordConfirmed('ShiftClosed', reconciliation.shiftId, {
        cash_count_id: cashCountId,
        expected_cash: expected,
        counted_cash: counted,
        variance,
        justification: final,
        other_methods: others.map((o) => ({
          method: o.method,
          custom_method_id: o.customMethodId,
          expected: o.expected,
          reported: o.reported,
          variance: o.variance,
        })),
      })
      notify('Caja cerrada')
      onClose({
        ...reconciliation,
        closed: {
          expected,
          counted,
          variance,
          justification: final,
          otherMethods: others,
          time: new Date().toISOString(),
        },
      })
    })

  const outstanding = openTables.reduce((a, m) => a + m.balance, 0)
  return (
    <>
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-xl font-bold tracking-tight">Cerrar la caja</h2>
        <Button variant="ghost" onClick={onBack}>
          Cancelar el cierre
        </Button>
      </div>
      {openTables.length > 0 && (
        <div className="rounded-xl bg-progress-soft p-3 text-progress-text">
          <p>
            {`${openTables.length === 1 ? 'Queda 1 mesa abierta' : `Quedan ${openTables.length} mesas abiertas`} con ${pesos(outstanding)} por cobrar. Lo que se cobre después de cerrar cae en el próximo turno.`}
          </p>
          <ul className="figures mt-1">
            {openTables.slice(0, 8).map((m) => (
              <li key={m.id}>{`${m.name} · ${pesos(m.balance)}`}</li>
            ))}
          </ul>
        </div>
      )}
      <HeldPayments
        list={held}
        names={heldNames}
        onResolve={cashCountId === null ? onResolveHeld : undefined}
      />
      <OrphanVoids list={orphans} />
      {cashCountId === null ? (
        <section
          className="flex flex-col gap-3 rounded-2xl border border-divider bg-surface p-4"
          aria-label="Conteo del efectivo"
        >
          <p>Cuenta el efectivo del cajón: cuántos billetes y monedas hay de cada uno.</p>
          <p className="text-sm text-muted">
            {threshold <= 1
              ? 'Si algo no cuadra, se pide explicarlo.'
              : `Si algo no cuadra desde ${pesos(threshold)}, se pide explicarlo.`}
          </p>
          <ul className="flex flex-col gap-2">
            {DENOMINATIONS.map((d, i) => {
              const n = quantityOf(d)
              const name = `${d.type === 'bill' ? 'billetes' : 'monedas'} de ${pesos(d.value)}`
              const put = (v: number) =>
                onQuantitiesChange({
                  ...quantities,
                  [key(d)]: Math.min(MAX_QUANTITY, Math.max(0, v)),
                })
              return (
                <li key={key(d)} className="flex items-center gap-2">
                  <span className="figures w-24 shrink-0 font-semibold">
                    {pesos(d.value)}
                    <span className="block text-sm font-normal text-muted">
                      {DENOMINATION_NAMES[d.type]}
                    </span>
                  </span>
                  {/* − and + are for fingers: with a keyboard you type the number (no focus). */}
                  <Button
                    icon="minus"
                    tabIndex={-1}
                    aria-label={`Quitar uno: ${name}`}
                    disabled={n === 0}
                    onClick={() => put(n - 1)}
                  />
                  <input
                    ref={(el) => {
                      fields.current[i] = el
                    }}
                    inputMode="numeric"
                    aria-label={`Cantidad de ${name}`}
                    className={`${fieldClass} figures w-16 text-center`}
                    value={n ? String(n) : ''}
                    placeholder="0"
                    onFocus={(e) => e.currentTarget.select()}
                    onChange={(e) => put(digitsOnly(e.target.value))}
                    onKeyDown={(e) => {
                      if (e.key !== 'Enter') return
                      e.preventDefault()
                      const next = fields.current[i + 1]
                      if (next) next.focus()
                      else save.current?.focus()
                    }}
                  />
                  <Button
                    icon="more"
                    tabIndex={-1}
                    aria-label={`Agregar uno: ${name}`}
                    onClick={() => put(n + 1)}
                  />
                  <span className="figures ml-auto text-right text-muted">
                    {pesos(d.value * n)}
                  </span>
                </li>
              )
            })}
          </ul>
          <p className="figures flex items-baseline justify-between border-t border-divider pt-3">
            <span className="font-semibold">Contado</span>
            <span className="font-heading text-3xl font-bold">{pesos(counted)}</span>
          </p>
          {methods.length > 0 && (
            <div className="flex flex-col gap-2 border-t border-divider pt-3">
              <h3 className="font-semibold">Los demás medios</h3>
              <p className="text-sm text-muted">
                {`Escribe el total del cierre del datáfono (en su app o en el papel del cierre) y lo que llegó a cada app, desde las ${dayStart} de hoy. Si solo hubo devoluciones, empieza con «-».`}
              </p>
              {methods.map((m) => {
                const field = (key: string, label: string) => {
                  const index = fieldOrder.indexOf(key)
                  return (
                    <label key={key} className="flex items-center gap-3">
                      <span className="min-w-0 flex-1">{label}</span>
                      <input
                        ref={(el) => {
                          fields.current[DENOMINATIONS.length + index] = el
                        }}
                        inputMode="numeric"
                        // The shared field is full width: here it gives way so the label fits on one line.
                        className={`${fieldClass} figures w-40! shrink-0 text-right`}
                        value={reports[key] ?? ''}
                        placeholder={withCharges.has(m.key) ? 'Escríbelo' : '0'}
                        onFocus={(e) => e.currentTarget.select()}
                        onChange={(e) =>
                          onReportsChange({
                            ...reports,
                            [key]: e.target.value.replace(/[^\d.,-]/g, '').slice(0, 16),
                          })
                        }
                        onKeyDown={(e) => {
                          if (e.key !== 'Enter') return
                          e.preventDefault()
                          const next = fields.current[DENOMINATIONS.length + index + 1]
                          if (next) next.focus()
                          else save.current?.focus()
                        }}
                      />
                    </label>
                  )
                }
                if (m.method !== 'card') return field(m.key, m.label)
                const providers = m.providers ?? []
                const card = cardReport(reports, providers, earlier, m.key)
                const ofDay = card.before !== 0
                return (
                  <div key={m.key} className="flex flex-col gap-2">
                    {providers.length > 1 ? (
                      <>
                        <span>{ofDay ? `${m.label}, del día` : m.label}</span>
                        {providers.map((p) =>
                          field(providerKey(p), `Cierre de ${PROVIDER_NAME[p] ?? p}`),
                        )}
                      </>
                    ) : (
                      field(m.key, ofDay ? `${m.label}, del día` : m.label)
                    )}
                    {ofDay && (
                      <p className="figures text-sm text-muted">
                        {`Este turno: ${pesos(card.reported)} (el datáfono dice ${pesos(card.typed)} del día, menos ${pesos(card.before)} de turnos anteriores).`}
                      </p>
                    )}
                  </div>
                )
              })}
            </div>
          )}
          {notEntered.length > 0 && (
            <p className="text-sm text-muted">
              {`Falta escribir: ${notEntered.map((m) => m.name).join(', ')}.`}
            </p>
          )}
          {noNetwork}
          {online && pendingMoney > 0 && <WaitingForHub pending={pendingMoney} />}
          {online && !statusReady && !statusFailed && (
            <p role="status" className="text-sm text-muted">
              Leyendo el estado de la caja en el PC de caja…
            </p>
          )}
          {online && statusFailed && (
            <div
              role="alert"
              className="flex flex-col gap-2 rounded-xl bg-alert-soft p-3 text-alert-text"
            >
              <p>
                No se pudo leer el estado de la caja (pagos en revisión y cierres anteriores de
                hoy): sin eso no se guarda el conteo.
              </p>
              {onRetryStatus && (
                <Button className="self-start" onClick={onRetryStatus}>
                  Reintentar
                </Button>
              )}
            </div>
          )}
          <Button
            ref={save}
            variant="main"
            large
            disabled={taken || !online || notEntered.length > 0 || pendingMoney > 0 || !statusReady}
            onClick={saveCount}
          >
            {taken ? 'Guardando…' : 'Guardar el conteo'}
          </Button>
          <p className="text-sm text-muted">
            Lo que debería haber se ve después de guardar el conteo.
          </p>
        </section>
      ) : (
        <>
          <Result
            reconciliation={{
              ...reconciliation,
              closed: {
                expected,
                counted,
                variance,
                justification: null,
                otherMethods: others,
                time: '',
              },
            }}
            rules={rules}
            title="Así queda la caja"
          />
          {changedAfter && (
            <p className="rounded-xl bg-alert-soft p-3 text-alert-text">
              Entró un pago o un movimiento después del conteo: vuelve a contar.
            </p>
          )}
          {(hasVariance || unapplied) && (
            <div>
              <label htmlFor={justificationId} className="font-semibold">
                {unexplained.length > 0 && unapplied
                  ? `Explica por qué no cuadra (${unexplained.join(', ')}) y qué pasó con ${apartName}`
                  : unapplied
                    ? `Explica qué pasó con ${apartName}`
                    : requiresJustification
                      ? `Explica por qué no cuadra: ${unexplained.join(', ')}`
                      : '¿Por qué no cuadra? (opcional)'}
              </label>
              {requiresJustification && (
                <span id={`${justificationId}-hint`} className="block text-sm text-muted">
                  {unexplained.length === 0
                    ? 'Si se recibió o se entregó ese dinero, di qué se hizo con él; queda en el informe.'
                    : threshold <= 1
                      ? 'Toda diferencia se explica; queda en el informe.'
                      : `Desde ${pesos(threshold)} de diferencia hay que explicarla; queda en el informe.`}
                </span>
              )}
              <textarea
                id={justificationId}
                ref={justificationText}
                className={`${fieldClass} mt-1 min-h-24 py-2`}
                maxLength={500}
                // What has to be explained and what is missing to close, read with the field.
                aria-describedby={
                  [
                    requiresJustification && `${justificationId}-hint`,
                    requiresJustification && !justification.trim() && `${justificationId}-missing`,
                  ]
                    .filter(Boolean)
                    .join(' ') || undefined
                }
                placeholder={
                  unapplied ? 'Ej.: el cliente pagó y ya le devolvimos el dinero' : undefined
                }
                value={justification}
                onChange={(e) => setJustification(e.target.value)}
              />
            </div>
          )}
          {noNetwork}
          {requiresJustification && !justification.trim() && (
            <p id={`${justificationId}-missing`} className="text-sm text-muted">
              {unexplained.length === 0
                ? `Para cerrar, falta explicar ${apartName}.`
                : 'Para cerrar, falta explicar la diferencia.'}
            </p>
          )}
          {online && pendingMoney > 0 && <WaitingForHub pending={pendingMoney} />}
          {confirming ? (
            <div
              className="rounded-2xl border-2 border-action-strong bg-action-soft p-3 text-action-text"
              role="alertdialog"
              aria-labelledby="confirm-close"
              aria-describedby={cloudPending ? 'confirm-close-cloud' : undefined}
            >
              <p id="confirm-close" className="mb-3 text-lg font-semibold">
                ¿Cerrar la caja? Después de cerrar ya no se cobra en este turno.
              </p>
              {cloudPending && (
                <p id="confirm-close-cloud" className="mb-3">
                  {cloudPending}
                </p>
              )}
              {cloudPending && cloud?.state === 'stuck' && (
                <SupportLink whatsapp={cloud.support_whatsapp} className="mb-3" />
              )}
              <div className="grid grid-cols-[2fr_3fr] gap-2">
                <Button onClick={() => setConfirming(false)}>Volver</Button>
                <Button variant="main" disabled={taken} onClick={close}>
                  {taken ? 'Cerrando…' : 'Sí, cerrar la caja'}
                </Button>
              </div>
            </div>
          ) : (
            <div className="grid grid-cols-[2fr_3fr] gap-2">
              <Button
                disabled={taken}
                onClick={() => {
                  // Counting again saves another count (the previous one stays); what was typed can
                  // be corrected without starting from zero.
                  setCashCountId(null)
                  setOthers([])
                  setExpectedAtCount(null)
                  setJustification('')
                }}
              >
                Volver a contar
              </Button>
              <Button
                ref={closeButton}
                variant="main"
                large
                disabled={
                  taken ||
                  !online ||
                  changedAfter ||
                  pendingMoney > 0 ||
                  (requiresJustification && !justification.trim())
                }
                onClick={() => setConfirming(true)}
              >
                Cerrar la caja
              </Button>
            </div>
          )}
        </>
      )}
    </>
  )
}

/** How the register ended (or ends): expected, counted, variance and the other methods. */
export function Result({
  reconciliation,
  rules,
  title = 'Cómo quedó la caja',
}: {
  reconciliation: ShiftReconciliation
  rules: CheckoutRules | null
  title?: string
}) {
  const c = reconciliation.closed
  if (!c) return null
  const digital = reconciliation.byMethod.filter((m) => m.method !== 'cash')
  const row = (name: string, value: number, sign = '') =>
    value > 0 && (
      <>
        <dt>{name}</dt>
        <dd className="text-right">{`${sign}${pesos(value)}`}</dd>
      </>
    )
  return (
    <section
      className="flex flex-col gap-3 rounded-2xl border border-divider bg-surface p-4 shadow-float"
      aria-label="Cuadre de la caja"
    >
      <h2 className="text-lg font-semibold">
        {title}
        {c.time && (
          <span className="ml-2 text-sm font-normal text-muted">{`· cerrada a ${when(c.time)}`}</span>
        )}
      </h2>
      <dl className="figures grid grid-cols-[1fr_auto] gap-x-4 gap-y-1">
        <dt>Base</dt>
        <dd className="text-right">{pesos(reconciliation.base)}</dd>
        {row('Efectivo cobrado (con propinas)', reconciliation.cash.charged, '+')}
        {row('Devoluciones', reconciliation.cash.refunds, '-')}
        {row('Entradas', reconciliation.cash.cashIn, '+')}
        {row('Salidas', reconciliation.cash.cashOut, '-')}
        {row('Retiros parciales', reconciliation.cash.withdrawals ?? 0, '-')}
        {row('Pago de propinas', reconciliation.cash.tipPayouts, '-')}
        <dt className="font-semibold">Debería haber</dt>
        <dd className="text-right font-semibold">{pesos(c.expected)}</dd>
        <dt className="font-semibold">Contado</dt>
        <dd className="text-right font-semibold">{pesos(c.counted)}</dd>
      </dl>
      <p className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-semibold">Efectivo</span>
        <Variance value={c.variance} />
      </p>
      {/* A shift closed before 1.8 lacks the other methods' reconciliation: only the record. */}
      {c.otherMethods.length > 0 ? (
        <div>
          <h3 className="font-semibold">Los demás medios</h3>
          <ul className="figures mt-1 flex flex-col gap-2">
            {c.otherMethods.map((m) => (
              <li key={methodKey(m)} className="flex flex-wrap items-center justify-between gap-2">
                <span>
                  {methodName(m.method, m.customMethodId, rules)}
                  <span className="block text-sm text-muted">{`En la caja ${pesos(m.expected)} · según su cierre ${pesos(m.reported)}`}</span>
                </span>
                <Variance value={m.variance} />
              </li>
            ))}
          </ul>
        </div>
      ) : (
        digital.length > 0 && (
          <div>
            <h3 className="font-semibold">Los demás medios</h3>
            <ul className="figures mt-1 flex flex-col gap-1">
              {digital.map((m) => (
                <li key={methodKey(m)} className="flex justify-between">
                  <span>{methodName(m.method, m.customMethodId, rules)}</span>
                  <span>{pesos(m.sale + m.tip)}</span>
                </li>
              ))}
            </ul>
          </div>
        )
      )}
      <Unapplied list={reconciliation.unapplied} rules={rules} />
      <OrphanVoids list={reconciliation.orphanVoids ?? []} />
      <DrawerOpenings list={reconciliation.drawerOpenings ?? []} />
      {c.justification && (
        <p className="border-t border-divider pt-2 text-sm">
          <span className="font-semibold">Por qué no cuadra: </span>
          {c.justification}
        </p>
      )}
    </section>
  )
}

/** How each unapplied money event is named in the close. */
const UNAPPLIED_KIND: Record<UnappliedMovement['type'], string> = {
  PaymentRecorded: 'Pago',
  PaymentVoided: 'Pago anulado',
  RefundRecorded: 'Devolución',
}

/** «+$44.900» or «-$5.000». */
const signed = (n: number) => `${n < 0 ? '-' : '+'}${pesos(Math.abs(n))}`

/**
 * The money events of the shift the hub saved without applying (task 1.7b, DINERO.md#caja): apart
 * from what there should be, with their method and the amount they would have moved.
 */
function Unapplied({
  list,
  rules,
}: {
  list: readonly UnappliedMovement[]
  rules: CheckoutRules | null
}) {
  if (list.length === 0) return null
  return (
    <div className="rounded-xl bg-alert-soft p-3 text-alert-text">
      <h3 className="font-semibold">Movimientos no aplicados</h3>
      <p className="text-sm">
        Se registraron, pero no cambiaron la caja: la cuenta ya estaba cerrada. No van en «Debería
        haber».
      </p>
      <ul className="figures mt-2 flex flex-col gap-1">
        {list.map((m) => (
          <li key={m.eventId} className="flex flex-wrap justify-between gap-x-3">
            <span>
              {m.method
                ? `${UNAPPLIED_KIND[m.type]} · ${methodName(m.method, m.customMethodId, rules)}`
                : UNAPPLIED_KIND[m.type]}
            </span>
            <span className="font-semibold">
              {m.amount === null ? 'monto no disponible' : signed(m.amount)}
            </span>
          </li>
        ))}
      </ul>
    </div>
  )
}

/** Records again (`record`) or discards a held payment, with the reason; throws the hub's words. */
export type ResolveHeld = (
  held: HeldPayment,
  action: 'record' | 'discard',
  reason: string,
) => Promise<void>

/**
 * The shift's money events the hub holds in quarantine or refused: they are not in «Debería haber»,
 * and the close asks to explain them. Before counting, each one can be rescued: «Registrar» (the
 * money did come in: it is recorded again as this cashier's) or «Descartar», both with a reason.
 */
export function HeldPayments({
  list,
  names = {},
  onResolve,
}: {
  list: readonly HeldPayment[]
  /** The name of each order this device knows; the others say only when they arrived. */
  names?: Readonly<Record<string, string>>
  onResolve?: ResolveHeld
}) {
  const [open, setOpen] = useState<{ id: string; action: 'record' | 'discard' } | null>(null)
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  if (list.length === 0) return null
  const choose = (id: string, action: 'record' | 'discard') => {
    setOpen({ id, action })
    setReason('')
    setError(null)
  }
  const confirm = async (h: HeldPayment, action: 'record' | 'discard') => {
    if (!onResolve) return
    setBusy(true)
    setError(null)
    try {
      await onResolve(h, action, reason.trim())
      setOpen(null)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo: vuelve a intentarlo.')
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="rounded-xl bg-alert-soft p-3 text-alert-text">
      <h3 className="font-semibold">Pagos retenidos por el PC de caja</h3>
      <p className="text-sm">
        {onResolve
          ? 'No entraron en la caja: no van en «Debería haber». Si el dinero sí entró, regístralo; si no, descártalo. Las dos cosas piden el motivo.'
          : 'No entraron en la caja: no van en «Debería haber». Explícalos al cerrar.'}
      </p>
      <ul className="figures mt-2 flex flex-col gap-2">
        {list.map((h) => {
          const here = open?.id === h.event_id ? open : null
          return (
            <li key={h.event_id} className="flex flex-col gap-2">
              <span>
                {heldPaymentText(h, pesos)}
                <span className="block text-sm">
                  {[names[h.order_id], arrived(h.received_at)].filter(Boolean).join(' · ')}
                </span>
              </span>
              {onResolve && !here && (
                <div className="flex flex-wrap gap-2">
                  <Button onClick={() => choose(h.event_id, 'record')}>Registrar</Button>
                  <Button variant="danger" onClick={() => choose(h.event_id, 'discard')}>
                    Descartar
                  </Button>
                </div>
              )}
              {onResolve && here && (
                <div className="flex flex-col gap-2 rounded-xl bg-surface p-3 text-foreground">
                  <label>
                    <span className="font-semibold">
                      {here.action === 'record'
                        ? '¿Por qué se registra? (por ejemplo: el cliente sí pagó)'
                        : '¿Por qué se descarta?'}
                    </span>
                    <input
                      className={`${fieldClass} mt-1`}
                      maxLength={200}
                      value={reason}
                      // biome-ignore lint/a11y/noAutofocus: the reason is what comes next
                      autoFocus
                      onChange={(e) => setReason(e.target.value)}
                    />
                  </label>
                  {error && (
                    <p role="alert" className="text-alert-text">
                      {error}
                    </p>
                  )}
                  {reason.trim().length < 3 && (
                    <p className="text-sm text-muted">Escribe el motivo (al menos 3 letras).</p>
                  )}
                  <div className="grid grid-cols-[2fr_3fr] gap-2">
                    <Button disabled={busy} onClick={() => setOpen(null)}>
                      Volver
                    </Button>
                    <Button
                      variant={here.action === 'record' ? 'main' : 'danger'}
                      disabled={busy || reason.trim().length < 3}
                      onClick={() => confirm(h, here.action)}
                    >
                      {busy
                        ? 'Guardando…'
                        : here.action === 'record'
                          ? `Registrar ${pesos(heldSigned(h))}`
                          : 'Sí, descartar'}
                    </Button>
                  </div>
                </div>
              )}
            </li>
          )
        })}
      </ul>
    </div>
  )
}

/** Payment voids of the shift without their payment: they could not subtract anything. */
export function OrphanVoids({ list }: { list: ShiftReconciliation['orphanVoids'] }) {
  if (list.length === 0) return null
  return (
    <p role="alert" className="rounded-xl bg-alert-soft p-3 text-alert-text">
      {list.length === 1
        ? 'Hay una anulación de pago que no tiene su pago en este turno: no se restó. Explícalo en la justificación y avisa al dueño.'
        : `Hay ${list.length} anulaciones de pago que no tienen su pago en este turno: no se restaron. Explícalo en la justificación y avisa al dueño.`}
    </p>
  )
}

/** The drawer opened without a sale in the shift: how many times, when, and why. */
function DrawerOpenings({ list }: { list: ShiftReconciliation['drawerOpenings'] }) {
  if (list.length === 0) return null
  return (
    <div className="border-t border-divider pt-2">
      <h3 className="font-semibold">
        {list.length === 1
          ? 'El cajón se abrió 1 vez sin venta'
          : `El cajón se abrió ${list.length} veces sin venta`}
      </h3>
      <ul className="mt-1 flex flex-col gap-1 text-sm">
        {list.map((o) => (
          <li key={o.eventId}>{`${clock(o.time)} · ${o.reason ?? 'sin motivo'}`}</li>
        ))}
      </ul>
    </div>
  )
}

/** How long the close waits for the hub before saying what to look at. */
export const SLOW_HUB_MS = 20_000

/**
 * The count waits until the hub confirms this device's money events of the shift (task 1.7b). If
 * it takes long (`slowAfterMs`), it says where to look and whom to tell: it is not a dead end.
 */
export function WaitingForHub({
  pending,
  slowAfterMs = SLOW_HUB_MS,
}: {
  pending: number
  slowAfterMs?: number
}) {
  const [slow, setSlow] = useState(slowAfterMs <= 0)
  useEffect(() => {
    if (slowAfterMs <= 0) return
    const timer = setTimeout(() => setSlow(true), slowAfterMs)
    return () => clearTimeout(timer)
  }, [slowAfterMs])
  return (
    <p role="status" className="rounded-xl bg-progress-soft p-3 text-progress-text">
      {`Esperando a que el PC de caja confirme ${pending === 1 ? '1 movimiento' : `${pending} movimientos`}. Cuando los confirme, sigue el cierre.`}
      {slow && (
        <span className="mt-1 block font-semibold">
          Todavía no confirma. Mira el contador de pendientes arriba; si no baja, avisa al dueño.
        </span>
      )}
    </p>
  )
}
