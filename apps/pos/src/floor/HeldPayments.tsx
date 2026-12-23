import { useCallback, useEffect, useRef, useState } from 'react'
import { Button } from '../ui/Button'
import { pesos } from '../ui/format'
import type { Notify } from '../ui/toasts'
import { ApiError } from './api'
import { floor } from './context'
import type { HeldPayment, OrderMoney } from './engine'
import { heldPaymentText, heldSigned, when } from './register-cash'
import { fieldClass } from './SignIn'

// The money the hub did not take: set aside for review (quarantine) or refused. It is recorded or
// discarded at the register close, and also on the check it belongs to, where nothing is charged
// until then: charging it again would leave it twice.

/** «llegó a las 3:05 p. m.», «llegó ayer a las …», «llegó el 3 de octubre a las …». */
const arrived = (iso: string) => {
  const at = when(iso)
  return `llegó ${at.startsWith('las ') ? `a ${at}` : at}`
}

/**
 * Records again (`record`) or discards a held payment, with the reason; throws the hub's words.
 * `distinct`: the check has a later payment for the same, and the person said they are two.
 */
export type ResolveHeld = (
  held: HeldPayment,
  action: 'record' | 'discard',
  reason: string,
  distinct?: boolean,
) => Promise<void>

/**
 * The shift's money events the hub holds in quarantine or refused: they are not in «Debería haber»,
 * and the close asks to explain them. Before counting, each one can be rescued: «Registrar» (the
 * money did come in: it is recorded again as this cashier's) or «Descartar», both with a reason.
 */
export function HeldPayments({
  list,
  names = {},
  title = 'Pagos retenidos por el PC de caja',
  intro,
  onResolve,
  elsewhere,
}: {
  list: readonly HeldPayment[]
  /** The name of each order this device knows; the others say only when they arrived. */
  names?: Readonly<Record<string, string>>
  title?: string
  /** What to do with them; without it, what it means for the close. */
  intro?: string
  onResolve?: ResolveHeld
  /** Why one of them cannot be recorded here, in words, and whether it can be discarded. */
  elsewhere?: (held: HeldPayment) => { why: string; canDiscard: boolean } | null
}) {
  const [open, setOpen] = useState<{ id: string; action: 'record' | 'discard' } | null>(null)
  const [reason, setReason] = useState('')
  // While an answer is on its way no other one is opened: what comes back is of this one.
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // The check already has another payment for the same: it asks before recording a second one.
  const [again, setAgain] = useState<string | null>(null)
  if (list.length === 0) return null
  const choose = (id: string, action: 'record' | 'discard') => {
    setOpen({ id, action })
    setReason('')
    setError(null)
    setAgain(null)
  }
  const confirm = async (h: HeldPayment, action: 'record' | 'discard', distinct = false) => {
    if (!onResolve) return
    setBusy(true)
    setError(null)
    try {
      await (distinct
        ? onResolve(h, action, reason.trim(), true)
        : onResolve(h, action, reason.trim()))
      setOpen(null)
    } catch (e) {
      if (e instanceof ApiError && e.code === 'same_payment') return setAgain(e.message)
      setError(e instanceof Error ? e.message : 'No se pudo: vuelve a intentarlo.')
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="rounded-lg bg-alert-soft p-3 text-alert-text">
      <h3 className="font-semibold">{title}</h3>
      <p className="text-sm">
        {intro ??
          (onResolve
            ? 'No entraron en la caja: no van en «Debería haber». Si el dinero sí entró, regístralo; si no, descártalo. Las dos cosas piden el motivo.'
            : 'No entraron en la caja: no van en «Debería haber». Explícalos al cerrar.')}
      </p>
      <ul className="figures mt-2 flex flex-col gap-2">
        {list.map((h) => {
          const here = open?.id === h.event_id ? open : null
          const notHere = elsewhere?.(h) ?? null
          return (
            <li key={h.event_id} className="flex flex-col gap-2">
              <span>
                {heldPaymentText(h, pesos)}
                <span className="block text-sm">
                  {[names[h.order_id], arrived(h.received_at)].filter(Boolean).join(' · ')}
                </span>
              </span>
              {notHere && <span className="text-sm">{notHere.why}</span>}
              {onResolve && !here && (!notHere || notHere.canDiscard) && (
                <div className="flex flex-wrap gap-2">
                  {!notHere && (
                    <Button
                      variant="main"
                      disabled={busy}
                      onClick={() => choose(h.event_id, 'record')}
                    >
                      Registrar
                    </Button>
                  )}
                  <Button disabled={busy} onClick={() => choose(h.event_id, 'discard')}>
                    Descartar
                  </Button>
                </div>
              )}
              {onResolve && here && again && (
                <div
                  role="alert"
                  className="flex flex-col gap-2 rounded-lg bg-surface p-3 text-foreground"
                >
                  <p className="font-semibold">¿Son dos pagos distintos?</p>
                  <p>{again}</p>
                  {error && <p className="text-alert-text">{error}</p>}
                  <div className="grid grid-cols-2 gap-2">
                    <Button variant="main" disabled={busy} onClick={() => setOpen(null)}>
                      No, es el mismo
                    </Button>
                    <Button disabled={busy} onClick={() => confirm(h, 'record', true)}>
                      {busy ? 'Guardando…' : `Sí, registrar ${pesos(heldSigned(h))}`}
                    </Button>
                  </div>
                </div>
              )}
              {onResolve && here && !again && (
                <div className="flex flex-col gap-2 rounded-lg bg-surface p-3 text-foreground">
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

/** What is said once a held one is recorded or discarded. */
export function tellResolved(
  notify: Notify,
  h: HeldPayment,
  r: { status: 'recorded' | 'discarded'; conflict: string | null },
) {
  if (r.status === 'discarded') notify('Quedó descartado, con el motivo.')
  else if (r.conflict)
    notify.error('Quedó registrado, pero como conflicto: sale en lo no aplicado.')
  else notify(`Quedó registrado en la caja: ${pesos(heldSigned(h))}`)
}

/**
 * What the hub set aside of an order's money and nobody has resolved yet, from any register. The
 * hub is who knows it (it may have been resolved at the close, or have come from another device);
 * until it answers, what it said before and what this device saw set aside count, without a way to
 * resolve it from here. `seen` changes with the money the order has here: it is asked again then.
 * `details`: whoever moves the order's money at a register sees what it is; the rest, only that the
 * check has to wait.
 */
export function useHeldMoney(
  orderId: string | null,
  online: boolean,
  seenHere: readonly HeldPayment[],
  seen: string,
  details = true,
) {
  const mine = seenHere.filter((h) => h.order_id === orderId)
  // Asked again when who asks sees more or less, when one more is set aside here, when the network is back, and on `refresh`.
  const key = [orderId, online, details, seen, ...mine.map((h) => h.event_id)].join(' ')
  const [answer, setAnswer] = useState<{ key: string; orderId: string; money: OrderMoney } | null>(
    null,
  )
  const [gone, setGone] = useState<readonly string[]>([])
  const [failed, setFailed] = useState(false)
  const [round, setRound] = useState(0)
  const now = useRef(key)
  now.current = key
  // biome-ignore lint/correctness/useExhaustiveDependencies: `key` says when to ask again
  useEffect(() => {
    setFailed(false)
    if (!orderId || !online) return
    let current = true
    floor
      // Nobody tapped anything: it does not keep an unattended session open.
      .orderMoney(orderId, { touch: false })
      .then((money) => {
        if (current) setAnswer({ key, orderId, money })
      })
      .catch(() => {
        if (current) setFailed(true)
      })
    return () => {
      current = false
    }
  }, [key, round])
  const known = answer?.key === key
  const before = answer && answer.orderId === orderId ? answer.money : null
  const blocking = (money: OrderMoney) => money.held.filter((h) => h.shift_open)
  const said = before ? blocking(before) : []
  const list = (
    known ? said : [...said, ...mine.filter((h) => !said.some((x) => x.event_id === h.event_id))]
  ).filter((h) => !gone.includes(h.event_id))
  // The hub only said that it waits: what it is has not been told to whoever asks now.
  const untold = !!before?.stopped && before.held.length === 0
  return {
    list: details ? list : [],
    /** Its money, discounts and split wait. */
    stopped:
      details && !untold
        ? list.length > 0
        : (before?.stopped ?? false) || (!known && mine.length > 0),
    /** Set aside on a shift already closed: it was explained there and can only be told. */
    past: details ? (before?.held.filter((h) => !h.shift_open) ?? []) : [],
    /** The hub has money of this order that is still on its way here. */
    behind: before?.behind ?? false,
    /** The hub said it: they can be resolved here. */
    known,
    failed: failed && !known,
    /** Of a register no longer in use: nobody can record it, and any other one may discard it. */
    isRetired: (h: HeldPayment) =>
      before?.held.some((x) => x.event_id === h.event_id && x.register_retired) ?? false,
    refresh: useCallback(() => setRound((n) => n + 1), []),
    /** Already resolved: gone at once, without waiting for the hub to say it again. */
    drop: useCallback((eventId: string) => setGone((g) => [...g, eventId]), []),
    /** Asks right before money or what is owed changes; throws if the hub cannot say it. */
    ask: async (order: string) => {
      const asked = now.current
      const money = await floor.orderMoney(order)
      setAnswer({ key: asked, orderId: order, money })
      return { stopped: money.stopped || blocking(money).length > 0, behind: money.behind }
    },
  }
}
