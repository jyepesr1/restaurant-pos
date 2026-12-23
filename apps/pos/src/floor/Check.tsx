import {
  discountData,
  newId,
  type OrderDiscount,
  type OrderState,
  orderTaxes,
  orderTotals,
  percentText,
  reapplyDiscount,
} from '@pos/core'
import type { Catalog } from '@pos/sync'
import { useEffect, useRef, useState } from 'react'
import { Button } from '../ui/Button'
import { digitsOnly, pesos, withDots } from '../ui/format'
import { useHotkeys, useWithKeyboard } from '../ui/hotkeys'
import { Label } from '../ui/Label'
import { Group, Option } from '../ui/Options'
import { navigate, useRoute } from '../ui/route'
import { SidePanel } from '../ui/SidePanel'
import { useNotify } from '../ui/toasts'
import { ApiError } from './api'
import {
  type DiscountChoice,
  DiscountList,
  DiscountPanel,
  discountPermission,
  RefundPanel,
  RemoveDiscountPanel,
  ReopenPanel,
  refundable,
} from './CheckActions'
import { type Charging, CheckoutPanel, type NewPayment } from './Checkout'
import {
  byAmounts,
  byGuests,
  byProducts,
  inEqualParts,
  linesOf,
  methodInSentence,
  methodName,
  outstanding,
  rulesOf,
  suggestedTipOf,
  taxName,
  trimAssignments,
} from './checks'
import { floor, useFloor, useLocalView } from './context'
import { type HeldPayment, isNotGiven, isRefusal, NotConfirmedError, SetAsideError } from './engine'
import { FloorFrame, focusUnappliedNotice } from './FloorFrame'
import { HeldPayments, type ResolveHeld, tellResolved, useHeldMoney } from './HeldPayments'
import { CHANNELS, unitsToSend } from './order'
import type { RemoteAsk } from './RemoteAuthorization'
import { fieldClass } from './SignIn'
import { NOT_CHARGED, NOT_VOIDED, UnappliedError } from './unapplied'

// The check for an order (task 1.6, brief §4.5): the pre-bill on screen and on paper, splitting it
// (into equal parts or by products) and charging each part. The BALANCE is split: what was already
// paid stays aside. Charging only works on a register device with the register open and connected
// to the hub; when the balance reaches 0, the order closes itself and the table becomes free.

type Mode = 'single' | 'even' | 'products' | 'amounts'

const HELD_FIRST =
  'Esta cuenta tiene un pago apartado: hay que registrarlo o descartarlo antes de cobrar.'
/** To whoever does not move its money: what they can do, not what it is. */
const HELD_CHANGE =
  'La caja está revisando un pago de esta cuenta. Hasta que lo resuelva no se puede descontar ni dividir.'
const ARRIVING =
  'Está llegando un pago de esta cuenta: espera un momento antes de seguir, para no cobrarlo dos veces.'
const CHANGED = 'La cuenta cambió: entró otro movimiento. Mira cuánto falta y vuelve a intentarlo.'
const NOT_ASKED =
  'El PC de caja no contestó si esta cuenta tiene un pago apartado. No se guardó nada: vuelve a intentarlo.'
/** Changes with the money the order has here: payments, voids and refunds. */
const moneySeen = (order: OrderState | null | undefined) =>
  Object.values(order?.payments ?? {})
    .map((p) => `${p.id}${p.voided ? 'v' : ''}${p.refundIds.length}`)
    .join()
const heldTitle = (held: readonly HeldPayment[]) => {
  if (held.length > 1) return `${held.length} movimientos apartados`
  if (held[0]?.type === 'PaymentVoided') return 'Una anulación apartada'
  return held[0]?.type === 'RefundRecorded' ? 'Una devolución apartada' : 'Un pago apartado'
}
const DISCOUNT_PENDING =
  'La caja no contestó a tiempo. El cambio quedó guardado y sale solo cuando conteste: no lo repitas.'

/** Most parts one check can take of a shared product (the fraction's denominator stays ≤ 100). */
const MAX_PARTS = 9

const PAYMENT_VOID_REASONS = ['Se registró por error', 'Pagó con otro medio'] as const

const message = (e: unknown) => (e instanceof Error ? e.message : 'Algo falló. Intenta de nuevo.')

/** «Mesa 5 + 6», «Para llevar #12». */
function titleOf(catalog: Catalog, order: OrderState): string {
  if (order.tableId) {
    const names = [order.tableId, ...order.mergedTables].map(
      (id) => catalog.tables.find((m) => m.id === id)?.name ?? '?',
    )
    return `Mesa ${names.join(' + ')}`
  }
  const channel = CHANNELS[order.channel as keyof typeof CHANNELS] ?? 'Pedido'
  return order.dayNumber ? `${channel} #${order.dayNumber}` : channel
}

export function Check() {
  const { params } = useRoute()
  const orderId = params.get('order')
  const view = useLocalView()
  const { catalog, session, device, connection } = useFloor()
  const notify = useNotify()
  // What was charged and closed the order: it stays visible (the change to hand back).
  const [closed, setClosed] = useState<{ title: string; change: number | null } | null>(null)
  // The change of each payment made here, in order: the one to hand back is that of the last one the
  // order has. If the hub refuses a payment, its change goes with it.
  const [changes, setChanges] = useState<{ paymentId: string; change: number | null }[]>([])
  const [mode, setMode] = useState<Mode>('single')
  const [people, setPeople] = useState(2)
  const [checks, setChecks] = useState(2)
  const [assignedChecks, setAssignedChecks] = useState<Map<string, number[]>>(new Map())
  // «Por monto»: what each check pays, typed by the cashier.
  const [amounts, setAmounts] = useState<number[]>([0, 0])
  // Discounts and comps (task «Caja y dinero»): the panel open, and the one being removed.
  const [discounting, setDiscounting] = useState<{ itemId: string | null } | null>(null)
  const [removing, setRemoving] = useState<OrderDiscount | null>(null)
  const [reopening, setReopening] = useState(false)
  const [refunding, setRefunding] = useState<{ paymentId: string; refundId: string } | null>(null)
  const [voiding, setVoiding] = useState<string | null>(null)
  // The tip pool, to warn before giving back a tip already paid out (DINERO.md#fondo-de-propinas).
  const [refundPool, setRefundPool] = useState<number | null>(null)
  // Also before voiding a payment: its tip leaves the pool the same way.
  const refundingId = refunding?.refundId ?? voiding
  const refundShift = view?.shift?.id ?? null
  useEffect(() => {
    setRefundPool(null)
    if (!refundingId) return
    let live = true
    floor
      .registerStatus(refundShift)
      .then((s) => {
        if (live) setRefundPool(s.tip_pool)
      })
      .catch(() => {})
    return () => {
      live = false
    }
  }, [refundingId, refundShift])
  // A closed order is not among the open ones: it is read from what is saved here, to reopen it.
  const [closedOrder, setClosedOrder] = useState<OrderState | null>(null)
  const isOpenHere = view?.orders.some((p) => p.status.id === orderId) ?? false
  // biome-ignore lint/correctness/useExhaustiveDependencies: `view` signals the events changed
  useEffect(() => {
    if (!orderId || isOpenHere) {
      setClosedOrder(null)
      return
    }
    let current = true
    floor.sync
      ?.order(orderId)
      .then((o) => current && setClosedOrder(o?.status === 'closed' ? o : null))
      .catch(() => {})
    return () => {
      current = false
    }
  }, [orderId, isOpenHere, view])
  // «Ver descuentos» from a notice: the list of discounts is where to look.
  const toDiscounts = params.get('discounts') === '1'
  const hasDiscounts = view?.orders.find((p) => p.status.id === orderId)?.status.discounts ?? {}
  const discountCount = Object.keys(hasDiscounts).length
  useEffect(() => {
    if (toDiscounts && discountCount > 0)
      document.getElementById('descuentos')?.scrollIntoView({ block: 'center' })
  }, [toDiscounts, discountCount])
  const [charging, setCharging] = useState<Charging | null>(null)
  const panelOpen = useRef(false)
  // Set below, where the panel is drawn: a screen that returns early has none.
  panelOpen.current = false
  useEffect(
    () => () => {
      panelOpen.current = false
    },
    [],
  )
  // The payment the hub did not answer in time: the panel says how it is going.
  const [timedOut, setTimedOut] = useState<string | null>(null)
  // The one it set aside for review: known here before the saved events are read again.
  const [asideId, setAsideId] = useState<string | null>(null)
  // The hub tells what it is to whoever moves the order's money or resolves it, at a register; to
  // everyone else, only that the check waits.
  const canSeeHeld = ['record_payment', 'void_payment', 'close_register_shift'].some((p) =>
    session?.permissions.some((x) => x === p),
  )
  const seesHeld = device?.type === 'register' && canSeeHeld
  const heldMoney = useHeldMoney(
    orderId,
    connection === 'connected',
    view?.setAside ?? [],
    moneySeen(view?.orders.find((p) => p.status.id === orderId)?.status ?? closedOrder),
    seesHeld,
  )
  const connectionNow = useRef(connection)
  connectionNow.current = connection
  const [taken, setTaken] = useState(false)
  // The same, known at once: two taps before the next render are still one job.
  const busy = useRef(false)
  const [selectedTip, setSelectedTip] = useState<number | null>(null)
  const [editingTip, setEditingTip] = useState(false)
  // What the hub saved without applying (task 1.7b): said here, the details in the notice above.
  const [notApplied, setNotApplied] = useState<string | null>(null)
  // The notice at the top is where to look: the focus goes there.
  useEffect(() => {
    if (notApplied) focusUnappliedNotice()
  }, [notApplied])
  // Register shortcuts (brief §5, rule 8; closing of phase 1): F6 the pre-bill, F9 charges the whole
  // bill. They are set below, once the bill is known.
  const keys = useRef<{ preBill?: () => void; charge?: () => void }>({})
  useHotkeys(
    Object.fromEntries([
      ['F6', () => keys.current.preBill?.()],
      ['F9', () => keys.current.charge?.()],
    ]),
  )
  const withKeyboard = useWithKeyboard()
  // Every render starts without them: a screen that returns early (the order closed or moved
  // meanwhile) must not keep the previous bill's actions (money audit, closing of phase 1).
  keys.current = {}

  if (closed)
    return (
      <FloorFrame title={closed.title} back="/">
        <div className="mx-auto flex max-w-md flex-col gap-4 p-4">
          <p className="rounded-xl bg-free-soft p-4 text-free-text">
            <span className="block text-lg font-semibold">Pagado y cerrado</span>
            {closed.change !== null && closed.change > 0 && (
              <>
                <span className="mt-2 block">Cambio a entregar</span>
                <span className="figures text-4xl font-bold">{pesos(closed.change)}</span>
              </>
            )}
          </p>
          <Button variant="main" large icon="table" onClick={() => navigate('/')}>
            Volver al salón
          </Button>
        </div>
      </FloorFrame>
    )

  if (!catalog || !view) return null
  const visibleOrder = view.orders.find((p) => p.status.id === orderId)
  const order = visibleOrder?.status ?? closedOrder
  if (!order)
    return (
      <FloorFrame title="Cuenta" back="/">
        <div className="flex flex-col gap-3 p-6">
          {notApplied && <NotApplied text={notApplied} />}
          <p className="text-muted">Este pedido ya no está abierto.</p>
        </div>
      </FloorFrame>
    )
  const isClosed = order.status === 'closed'
  const title = titleOf(catalog, order)
  const backToOrder = `/order?order=${order.id}${order.tableId ? `&table=${order.tableId}` : ''}`
  const rules = rulesOf(catalog)
  if (!rules)
    return (
      <FloorFrame title={`Cuenta · ${title}`} back="/">
        <p className="p-6 text-muted">
          La caja tiene una versión anterior que no sabe cobrar: hay que actualizarla.
        </p>
      </FloorFrame>
    )

  const permissions = session?.permissions ?? []
  const online = connection === 'connected'
  const isRegister = device?.type === 'register'
  const canSplit = permissions.includes('split_check')
  const canCharge = isRegister && permissions.includes('record_payment')
  const canVoidPayment = isRegister && permissions.includes('void_payment')
  const canClose = isRegister && permissions.includes('close_table')
  const canReopen = isRegister && permissions.includes('reopen_check')
  // Money of this order set aside for review: until it is recorded or discarded nothing else is
  // charged, voided or refunded, or the same money could end up twice. What is owed does not change
  // from here either (discounts, the split, the close): then it could no longer be recorded.
  const held = heldMoney.list
  const isHeld = heldMoney.stopped
  // The same while money the hub already has is on its way here: what is owed is not true yet.
  const isBehind = heldMoney.behind
  const isStopped = isHeld || isBehind
  // Discounts change while the check is open and not split (the reducer's rules).
  const canDiscount = !isClosed && !order.checks && !isStopped
  const shift = view.shift
  const totals = orderTotals(order)
  const lines = linesOf(order)
  const { balance, checks: splitChecks, unassigned } = outstanding(order)
  const balanceTip = suggestedTipOf(order, balance, rules)
  const tipFive = suggestedTipOf(order, balance, { ...rules, suggestedTip: 500 })
  // The tip the customer asks for on seeing the pre-bill (no tip, another amount); it goes on
  // paper and to checkout.
  const shownTip = selectedTip ?? balanceTip
  const taxes = orderTaxes(order, rules.roundingMode)
  const payments = Object.values(order.payments).filter((p) => !p.voided)
  // Voided, it is not handed back; and the one before it was already handed back.
  const latest = changes.findLast((c) => order.payments[c.paymentId])
  const lastChange = latest && !order.payments[latest.paymentId]?.voided ? latest.change : null
  const unsent = unitsToSend(order)

  /**
   * A job that records events: one at a time, and the error is reported. `whenUnapplied` is what
   * the check says if the hub saves it without applying it.
   */
  const act = async (job: () => Promise<void>, whenUnapplied = NOT_CHARGED) => {
    if (busy.current) return
    busy.current = true
    setTaken(true)
    setNotApplied(null)
    try {
      await job()
    } catch (e) {
      // The hub saved it without applying it (the order was already closed): the panel closes,
      // since doing it again would not apply either, and the notice at the top stays until
      // «Entendido»; a toast that goes away is not enough for money.
      if (e instanceof UnappliedError) {
        setCharging(null)
        setVoiding(null)
        setRefunding(null)
        setNotApplied(whenUnapplied)
      } else {
        // Set aside for review: it is resolved on the check, so the panel that asked for it closes.
        if (e instanceof SetAsideError) {
          setVoiding(null)
          setRefunding(null)
        }
        notify.error(message(e))
      }
    } finally {
      busy.current = false
      setTaken(false)
    }
  }

  const print = (checkId: string | null, subtotal: number, tip: number) =>
    act(async () => {
      await floor.record('PreBillPrinted', order.id, {
        check_id: checkId,
        subtotal,
        suggested_tip: tip,
      })
      notify(rules.printsPreBill ? 'Precuenta enviada a la impresora' : `${title}: pidió la cuenta`)
    })

  const split = (equalParts: ReturnType<typeof inEqualParts>) =>
    act(async () => {
      await nothingWaits()
      await floor.record('CheckSplit', order.id, { checks: equalParts })
      setMode('single')
      setAssignedChecks(new Map())
    })

  const undo = () =>
    act(async () => {
      await floor.record('SplitUndone', order.id, {})
    })

  /**
   * Closes the order with a 0 balance; the hub confirms before it is shown as closed. With change
   * to hand over the screen stays until the cashier reads it; without it, back to the floor.
   */
  const close = async (change: number | null) => {
    await floor.recordConfirmed('OrderClosed', order.id, {})
    notify(`${title}: pagada y cerrada`)
    if (change !== null && change > 0) setClosed({ title, change })
    else navigate('/')
  }

  /**
   * Asked right before money moves: another register may have had this order's payment set aside, or
   * recorded one that has not arrived here. If the hub cannot say it, nothing is saved.
   */
  const nothingHeld = async () => {
    const money = await heldMoney.ask(order.id).catch(() => {
      throw new Error(NOT_ASKED)
    })
    // The network may have gone meanwhile: what is recorded now would stay here, unanswered.
    if (connectionNow.current !== 'connected') throw new Error(NOT_ASKED)
    if (money.stopped) throw new Error(HELD_FIRST)
    if (money.behind) throw new Error(ARRIVING)
    // Money that arrived while asking: what was typed was for what was owed before.
    const now = await floor.sync?.order(order.id)
    if (now && moneySeen(now) !== moneySeen(order)) throw new Error(CHANGED)
  }

  /**
   * The same right before what is owed changes (a discount, the split): this check may have been open
   * since before the payment was set aside. Without the network it goes on, as the order does: the
   * hub takes it later, and it cannot leave the money twice.
   */
  const nothingWaits = async () => {
    const offline = () => connectionNow.current !== 'connected'
    if (offline()) return
    const money = await heldMoney.ask(order.id).catch(() => {
      if (offline()) return null
      throw new Error(NOT_ASKED)
    })
    if (money?.stopped) throw new Error(HELD_CHANGE)
    if (money?.behind) throw new Error(ARRIVING)
  }

  // Money is shown as charged only when the hub accepts it: a payment the hub rejects would
  // disappear from the check after the customer already paid.
  const charge = (payment: NewPayment) =>
    act(async () => {
      if (!shift) throw new Error('Abre la caja para cobrar')
      // The network may have gone since the panel opened: nothing is saved then.
      if (noCheckout) throw new Error(noCheckout)
      await nothingHeld()
      // Shown once there is an answer, or once it is known to be saved here without one: the guest is
      // waiting for this change, not for the one of the payment before.
      const showChange = () =>
        setChanges((all) => [
          ...all.filter((c) => c.paymentId !== payment.payment_id),
          { paymentId: payment.payment_id, change: payment.change },
        ])
      setTimedOut(null)
      try {
        await floor.recordConfirmed('PaymentRecorded', order.id, {
          ...payment,
          register_shift_id: shift.id,
        })
      } catch (e) {
        const aside = e instanceof SetAsideError
        if (!aside && !(e instanceof NotConfirmedError)) throw e
        // Set aside, its change shows once it is recorded from the check: it is the same payment.
        showChange()
        if (aside) setAsideId(payment.payment_id)
        setTimedOut(payment.payment_id)
        // The open panel tells it and follows it; a notice would still say «pendiente» afterwards.
        if (panelOpen.current) return
        throw e
      }
      showChange()
      setCharging(null)
      // What is left according to what is already saved with the payment (another device may have
      // charged at the same time).
      const after = await floor.sync?.order(order.id)
      const hasRemaining = after ? orderTotals(after).balance : balance - payment.amount
      // The table closes itself when the balance reaches 0 (owner decision, 26-oct-2026). If the
      // close fails, the payment is already recorded and «Cerrar la mesa» tries again.
      if (hasRemaining === 0 && canClose)
        await close(payment.change).catch((e) => {
          throw new Error(
            e instanceof NotConfirmedError
              ? 'El pago quedó registrado. La caja no confirmó a tiempo el cierre de la mesa: revísala en un momento.'
              : `El pago quedó registrado, pero la mesa no se cerró. ${message(e)}`,
          )
        })
      else
        notify(
          hasRemaining === 0 ? 'Pago registrado' : `Pago registrado. Queda ${pesos(hasRemaining)}`,
        )
    })

  const voidPayment = (paymentId: string, reason: string) =>
    act(async () => {
      if (!shift) throw new Error('Abre la caja para anular un pago')
      await nothingHeld()
      await floor.recordConfirmed(
        'PaymentVoided',
        order.id,
        { payment_id: paymentId, register_shift_id: shift.id },
        { reason },
      )
      setVoiding(null)
      notify('Pago anulado')
    }, NOT_VOIDED)

  /** The PIN goes with the event only when whoever is here lacks the permission. */
  const withPin = (pin: string | null, permission: string) =>
    pin ? { authorizes: { pin, permission } } : {}

  /**
   * The discount data with the saved order (another device may have changed it) and the rules'
   * rounding: what the panel previewed is computed again, the same way, right before saving.
   */
  const discountDataOf = async (c: Omit<DiscountChoice, 'pin'>) => {
    const saved = (await floor.sync?.order(order.id)) ?? order
    const r = discountData(saved, c.spec, newId(), rules.roundingMode)
    if (!r.ok) throw new Error(r.reason)
    return r.data
  }

  /**
   * A discount change the hub did not answer in time is saved and already shows on the check: its
   * panel closes, since doing it again from there would leave it twice.
   */
  const savedOrDone = async (job: Promise<unknown>, closePanel: () => void) => {
    try {
      await job
    } catch (e) {
      if (!(e instanceof NotConfirmedError)) throw e
      closePanel()
      notify.error(DISCOUNT_PENDING)
      return false
    }
    closePanel()
    return true
  }

  // Not inside `act`: the panel shows the error itself (a wrong PIN, a value too large).
  const applyDiscount = async (c: DiscountChoice) => {
    await nothingWaits()
    const data = await discountDataOf(c)
    const done = await savedOrDone(
      floor.recordConfirmed('DiscountApplied', order.id, data, {
        reason: c.reason,
        ...withPin(c.pin, discountPermission(data.rule)),
      }),
      () => setDiscounting(null),
    )
    if (!done) return
    const total = data.amounts.reduce((a, m) => a + m.amount, 0)
    notify(`${data.rule === 'comp' ? 'Cortesía' : 'Descuento'} de ${pesos(total)} en la cuenta`)
  }

  const discountRemotely = (c: Omit<DiscountChoice, 'pin'>): RemoteAsk => ({
    follower: floor,
    ask: async () => {
      await nothingWaits()
      return floor.requestRemoteAuthorization(
        'DiscountApplied',
        order.id,
        await discountDataOf(c),
        { reason: c.reason },
      )
    },
    onApproved: async (r) => {
      await nothingWaits()
      const done = await savedOrDone(
        floor.recordRemotelyAuthorizedConfirmed(r.id, r.authorizationId as string),
        () => setDiscounting(null),
      )
      if (done) notify(`Descuento dado: lo autorizó ${r.decidedBy ?? 'el panel'}`)
    },
  })

  const removeDiscount =
    (d: OrderDiscount) => async (r: { reason: string; pin: string | null }) => {
      await nothingWaits()
      const done = await savedOrDone(
        floor.recordConfirmed(
          'DiscountRemoved',
          order.id,
          { discount_id: d.id },
          { reason: r.reason, ...withPin(r.pin, discountPermission(d.rule)) },
        ),
        () => setRemoving(null),
      )
      if (done) notify(d.rule === 'comp' ? 'Cortesía quitada' : 'Descuento quitado')
    }

  const removeRemotely =
    (d: OrderDiscount) =>
    (r: { reason: string }): RemoteAsk => ({
      follower: floor,
      ask: async () => {
        await nothingWaits()
        return floor.requestRemoteAuthorization(
          'DiscountRemoved',
          order.id,
          { discount_id: d.id },
          { reason: r.reason },
        )
      },
      onApproved: async (x) => {
        await nothingWaits()
        const done = await savedOrDone(
          floor.recordRemotelyAuthorizedConfirmed(x.id, x.authorizationId as string),
          () => setRemoving(null),
        )
        if (done) notify(`Descuento quitado: lo autorizó ${x.decidedBy ?? 'el panel'}`)
      },
    })

  /**
   * An order discount given again on everything there is now (DINERO.md#descuentos): it is
   * removed and given with the same rule and value, both saved at once. Only with the permission (at
   * the register).
   */
  const reapply = (d: OrderDiscount) =>
    act(async () => {
      if (!permissions.includes(discountPermission(d.rule)))
        throw new Error('Para reaplicar el descuento hace falta el permiso «Dar descuentos»')
      await nothingWaits()
      const saved = (await floor.sync?.order(order.id)) ?? order
      const r = reapplyDiscount(saved, d.id, newId(), rules.roundingMode)
      if (!r.ok) throw new Error(r.reason)
      const { removed, given, later } = await floor.replaceDiscount(
        order.id,
        { discountId: d.id, reason: 'Reaplicar sobre todo' },
        { data: r.data, reason: d.reason ?? 'Reaplicado sobre todo' },
      )
      // No answer in time is not a refusal: both are saved here and go out by themselves. Giving the
      // original back now would leave the order with two discounts.
      // Neither is not being able to read the answer here.
      const late = [removed, given].some((x) => x.status === 'rejected' && !isRefusal(x.reason))
      if (late) {
        // Followed until the hub decides: a late refusal of only the new one leaves the order
        // without a discount, and whoever gave it has to know.
        void later().then((end) => {
          if (end.given.status === 'fulfilled' || !isRefusal(end.given.reason)) return
          notify.error(
            end.removed.status === 'fulfilled'
              ? `${title}: la caja no aceptó el descuento nuevo y el de antes quedó quitado. Dalo otra vez con «Descuento o cortesía».`
              : `${title}: el descuento no se reaplicó; sigue como estaba.`,
          )
        })
        throw new Error(DISCOUNT_PENDING)
      }
      // The hub did not take the removal, nor what came after it: nothing changed.
      if (removed.status === 'rejected')
        throw new Error(
          `No se pudo reaplicar; el descuento sigue como estaba. ${message(removed.reason)}`,
        )
      if (given.status === 'rejected') {
        // Only the new one was refused (the order changed in between): the customer does not lose
        // the discount.
        const again = await floor.giveDiscountAgain(order.id, d, rules.roundingMode).catch((e) => {
          throw new Error(
            !isNotGiven(e)
              ? `La cuenta cambió mientras se reaplicaba. ${e instanceof NotConfirmedError ? DISCOUNT_PENDING : `No se supo si el descuento quedó: revisa la cuenta antes de darlo otra vez. ${message(e)}`}`
              : `No se pudo reaplicar y el descuento quedó quitado: dalo otra vez con «Descuento o cortesía». ${message(e)}`,
          )
        })
        if (again.fixed)
          throw new Error(
            `No se pudo reaplicar sobre todo: el descuento sigue, como un valor fijo de ${pesos(again.amount)}.`,
          )
        notify(`Descuento reaplicado: ${pesos(again.amount)}`)
        return
      }
      notify(`Descuento reaplicado: ${pesos(r.data.amounts.reduce((a, m) => a + m.amount, 0))}`)
    })

  const reopen = (reason: string) =>
    act(async () => {
      await floor.recordConfirmed('OrderReopened', order.id, {}, { reason })
      setReopening(false)
      notify(`${title}: cuenta reabierta`)
    })

  const refund = (
    paymentId: string,
    refundId: string,
    d: { sale: number; tip: number; reason: string },
  ) =>
    act(async () => {
      if (!shift) throw new Error('Abre la caja para devolver dinero')
      const p = order.payments[paymentId]
      if (!p) throw new Error('Ese pago ya no está en la cuenta')
      await nothingHeld()
      await floor.recordConfirmed(
        'RefundRecorded',
        order.id,
        {
          payment_id: paymentId,
          refund_id: refundId,
          sale_amount: d.sale,
          tip_amount: d.tip,
          method: p.method,
          register_shift_id: shift.id,
        },
        { reason: d.reason },
      )
      setRefunding(null)
      notify(`Devolución de ${pesos(d.sale + d.tip)} registrada`)
    }, NOT_VOIDED)

  // Why checkout is not possible here, if it is not.
  const noCheckout = !canCharge
    ? null
    : !online
      ? 'Sin conexión con el PC de caja: para cobrar hace falta la red. Revisa el cable o el Wi-Fi.'
      : !shift
        ? 'La caja está cerrada: ábrela con la base para empezar a cobrar.'
        : shift.pendingConfirmation
          ? 'La caja se está abriendo: espera a que el PC de caja lo confirme.'
          : null
  const canResolveHeld = permissions.includes('close_register_shift')
  const resolveHeld: ResolveHeld = async (h, action, reason, distinct) => {
    if (!shift) throw new Error('Abre la caja para resolverlo')
    try {
      const r = await floor.resolveHeldPayment(
        h.shift_id,
        h.event_id,
        action,
        reason,
        h.content_hash,
        ...(distinct ? [distinct] : []),
      )
      // Asked again before it is let go: if what was recorded is not here yet, the check stays
      // blocked until it arrives.
      await heldMoney.ask(order.id).catch(() => heldMoney.refresh())
      heldMoney.drop(h.event_id)
      tellResolved(notify, h, r)
    } catch (e) {
      // Nothing was done: the list asks whether they are two payments.
      if (e instanceof ApiError && e.code === 'same_payment') throw e
      // Without an answer it may have been recorded, or it was resolved somewhere else: the list may
      // lose this one, and its error with it. It is also said outside.
      heldMoney.refresh()
      notify.error(message(e))
      throw e
    }
  }
  const openCheckout = (c: Charging) => {
    if (!noCheckout && !isStopped) setCharging(c)
  }
  const chargedCheck = splitChecks.find((c) => c.id === charging?.checkId)
  /**
   * What is owed now of what the panel charges: another device may have changed the order. Null if
   * that is no longer there (split, or not split any more).
   */
  const owed =
    charging && charging.split !== Boolean(order.checks)
      ? null
      : charging?.checkId
        ? (chargedCheck?.balance ?? null)
        : order.checks
          ? unassigned
          : balance

  const byAmountsView = mode === 'amounts' ? byAmounts(order, amounts, rules, newId) : null
  const viewAmounts =
    mode === 'even'
      ? inEqualParts(order, people, rules, newId)
      : mode === 'products'
        ? byProducts(order, assignedChecks, checks, rules, newId).checks
        : mode === 'amounts'
          ? (byAmountsView?.checks ?? [])
          : []
  const unassignedView =
    mode === 'products'
      ? byProducts(order, assignedChecks, checks, rules, newId).unassigned
      : (byAmountsView?.unassigned ?? 0)
  const guestsSplit = byGuests(order)
  // By products only before the first payment: afterwards what is left is split into equal parts.
  const byProductsPossible = totals.paid === 0

  const tapItem = (id: string, check: number) =>
    setAssignedChecks((a) => {
      const b = new Map(a)
      const currentChecks = b.get(id) ?? []
      const nextChecks = currentChecks.includes(check)
        ? currentChecks.filter((c) => c !== check)
        : [...currentChecks, check].sort((x, y) => x - y)
      if (nextChecks.length === 0) b.delete(id)
      else b.set(id, nextChecks)
      return b
    })
  /** One part more or less of a shared product for that check (2/3 of the bottle). */
  const changeParts = (id: string, check: number, delta: 1 | -1) =>
    setAssignedChecks((a) => {
      const b = new Map(a)
      const current = b.get(id) ?? []
      const mine = current.filter((c) => c === check).length
      if (delta === 1 && mine >= MAX_PARTS) return a
      if (delta === -1 && mine <= 1) return a
      const next =
        delta === 1
          ? [...current, check].sort((x, y) => x - y)
          : current.filter((c, i) => c !== check || i !== current.indexOf(check))
      b.set(id, next)
      return b
    })

  const canPrint = !taken && balance > 0
  // Only where «Cobrar» shows: never on a split bill (each check is charged on its own).
  const chargesAll =
    mode === 'single' && !order.checks && canCharge && balance > 0 && !noCheckout && !taken
  keys.current = {
    preBill: canPrint ? () => print(null, balance, shownTip) : undefined,
    charge: chargesAll
      ? () => {
          if (isStopped) return notify.error(isHeld ? HELD_FIRST : ARRIVING)
          openCheckout({
            checkId: null,
            name: title,
            available: balance,
            check: null,
            initialTip: selectedTip,
            tipPoints: selectedTip !== null && selectedTip === tipFive ? 500 : undefined,
            split: false,
          })
        }
      : undefined,
  }
  panelOpen.current = charging !== null
  const hint = (key: string) =>
    withKeyboard ? <kbd className="ml-1 text-sm font-normal">{key}</kbd> : null

  return (
    <FloorFrame title={`Cuenta · ${title}`} back={backToOrder}>
      <div className="mx-auto grid max-w-5xl gap-4 p-3 pb-28 md:grid-cols-[minmax(0,1fr)_20rem] md:p-5 lg:grid-cols-[minmax(0,1fr)_24rem]">
        {notApplied && <NotApplied text={notApplied} className="md:col-span-2" />}
        <section className="rounded-xl border border-divider bg-surface" aria-label="Precuenta">
          <ul>
            {lines.map((l) => (
              <li key={l.id} className="border-b border-divider px-4 py-3">
                <div className="flex items-start gap-3">
                  <span className="figures w-6 font-semibold">{l.quantity}</span>
                  <span className="flex-1">
                    <span className="font-semibold">{l.name}</span>
                    {l.options.length > 0 && (
                      <span className="block text-sm text-muted">{l.options.join(' · ')}</span>
                    )}
                  </span>
                  <span className="figures">{pesos(l.net)}</span>
                </div>
                {mode === 'products' && byProductsPossible && !order.checks && (
                  <Group label={`Quién paga ${l.name}`} className="mt-2 flex flex-wrap gap-2 pl-9">
                    {Array.from({ length: checks }, (_, c) => (
                      <Option
                        // biome-ignore lint/suspicious/noArrayIndexKey: the checks are positions
                        key={c}
                        selected={assignedChecks.get(l.id)?.includes(c) ?? false}
                        onChoose={() => tapItem(l.id, c)}
                      >
                        {`Cuenta ${c + 1}`}
                      </Option>
                    ))}
                  </Group>
                )}
                {mode === 'products' &&
                  byProductsPossible &&
                  !order.checks &&
                  new Set(assignedChecks.get(l.id) ?? []).size >= 2 && (
                    <Parts
                      name={l.name}
                      assigned={assignedChecks.get(l.id) ?? []}
                      onChange={(c, delta) => changeParts(l.id, c, delta)}
                    />
                  )}
              </li>
            ))}
            {lines.length === 0 && (
              <li className="p-4 text-muted">El pedido no tiene productos.</li>
            )}
          </ul>
          <dl className="figures grid grid-cols-[1fr_auto] gap-x-4 gap-y-1 p-4">
            {taxes.length > 0 && (
              <>
                <dt className="text-muted">Base sin impuestos</dt>
                <dd className="text-right text-muted">
                  {pesos(taxes.reduce((a, i) => a + i.base, 0))}
                </dd>
                {taxes
                  .filter((i) => i.tax > 0)
                  .map((i) => (
                    <div key={`${i.type}${i.rate}`} className="contents">
                      <dt className="text-muted">{taxName(i.type, i.rate)}</dt>
                      <dd className="text-right text-muted">{pesos(i.tax)}</dd>
                    </div>
                  ))}
              </>
            )}
            <dt className="font-semibold">Total</dt>
            <dd className="text-right font-semibold">{pesos(totals.net)}</dd>
            {totals.paid > 0 && (
              <>
                <dt className="text-free-text">Ya pagado</dt>
                <dd className="text-right text-free-text">{`-${pesos(totals.paid)}`}</dd>
                <dt className="font-semibold">Saldo</dt>
                <dd className="text-right font-semibold">{pesos(balance)}</dd>
              </>
            )}
            {balance > 0 && (
              <>
                <dt className="flex items-center gap-2 text-muted">
                  {selectedTip === null
                    ? `Propina sugerida (${percentText(rules.suggestedTip).replace(' ', '\u00a0')}, voluntaria)`
                    : 'Propina (voluntaria)'}
                  <Button
                    variant="ghost"
                    aria-label="Cambiar la propina"
                    className="px-2! text-sm"
                    onClick={() => setEditingTip((v) => !v)}
                  >
                    Cambiar
                  </Button>
                </dt>
                <dd className="self-center text-right text-muted">{pesos(shownTip)}</dd>
                <dt className="text-2xl font-bold">{shownTip > 0 ? 'Con propina' : 'A pagar'}</dt>
                <dd className="text-right text-2xl font-bold">{pesos(balance + shownTip)}</dd>
              </>
            )}
          </dl>
          {editingTip && balance > 0 && (
            <div className="mx-4 mb-4 flex flex-col gap-2 rounded-lg bg-surface-2/60 p-3">
              <Group label="Propina" className="flex flex-wrap gap-2">
                <Option
                  selected={selectedTip === null}
                  onChoose={() => {
                    setSelectedTip(null)
                    setEditingTip(false)
                  }}
                >
                  {`${percentText(rules.suggestedTip)} (sugerida) · ${pesos(balanceTip)}`}
                </Option>
                {rules.suggestedTip !== 500 && (
                  <Option
                    selected={selectedTip === tipFive}
                    onChoose={() => {
                      setSelectedTip(tipFive)
                      setEditingTip(false)
                    }}
                  >
                    {`5 % · ${pesos(tipFive)}`}
                  </Option>
                )}
                <Option
                  selected={selectedTip === 0}
                  onChoose={() => {
                    setSelectedTip(0)
                    setEditingTip(false)
                  }}
                >
                  Sin propina
                </Option>
              </Group>
              <label>
                <span className="text-sm font-semibold">Otro valor</span>
                <input
                  inputMode="numeric"
                  className={`${fieldClass} figures mt-1`}
                  value={selectedTip ? withDots(selectedTip) : ''}
                  placeholder="0"
                  onChange={(e) => setSelectedTip(digitsOnly(e.target.value))}
                  onKeyDown={(e) => e.key === 'Enter' && setEditingTip(false)}
                />
              </label>
            </div>
          )}
          <DiscountList
            order={order}
            lines={lines}
            canChange={canDiscount}
            canReapply={permissions.includes('apply_discount')}
            online={online}
            taken={taken}
            onRemove={setRemoving}
            onReapply={reapply}
          />
          {payments.length > 0 && (
            <div className="border-t border-divider p-4">
              <h2 className="mb-2 font-semibold">Pagos</h2>
              <ul className="figures flex flex-col gap-2">
                {payments.map((p) => (
                  <li key={p.id} className="flex flex-wrap items-center justify-between gap-2">
                    <span>
                      {methodName(p.method, p.customMethodId, rules)}
                      {p.checkId &&
                        ` · ${splitChecks.find((c) => c.id === p.checkId)?.name ?? 'Cuenta'}`}
                    </span>
                    <span className="flex items-center gap-2 text-right">
                      {pesos(p.amount)}
                      {p.tip > 0 && ` + propina ${pesos(p.tip)}`}
                      {p.roundingAdjustment !== 0 &&
                        ` (redondeo ${p.roundingAdjustment > 0 ? '+' : ''}${pesos(p.roundingAdjustment)})`}
                      {(p.refundedSale > 0 || p.refundedTip > 0) && (
                        <span className="text-sm text-muted">{`devuelto ${pesos(p.refundedSale + p.refundedTip)}`}</span>
                      )}
                      {canVoidPayment && shift && online && !isClosed && !isStopped && (
                        <>
                          {p.refundedSale === 0 && p.refundedTip === 0 && (
                            <Button variant="ghost" onClick={() => setVoiding(p.id)}>
                              Anular
                            </Button>
                          )}
                          {/* A split check's payment is voided, not refunded: the split cannot
                              be undone with payments and nothing else could charge it again. */}
                          {refundable(p).sale + refundable(p).tip > 0 && !p.checkId && (
                            <Button
                              variant="ghost"
                              onClick={() => setRefunding({ paymentId: p.id, refundId: newId() })}
                            >
                              Devolver
                            </Button>
                          )}
                        </>
                      )}
                    </span>
                  </li>
                ))}
              </ul>
              {isClosed && canVoidPayment && (
                <p className="mt-2 text-sm text-muted">
                  Para anular un pago o devolver dinero, primero reabre la cuenta.
                </p>
              )}
              {!isClosed && canVoidPayment && shift && !online && (
                <p className="mt-2 text-sm text-muted">
                  Sin conexión: para anular o devolver hace falta el PC de caja.
                </p>
              )}
              {lastChange !== null && lastChange > 0 && (
                <p className="mt-3 rounded-lg bg-free-soft p-3 text-free-text">
                  <span className="block">Cambio a entregar</span>
                  <span className="figures text-3xl font-bold">{pesos(lastChange)}</span>
                </p>
              )}
            </div>
          )}
        </section>

        {/* On the phone, actions go on top, before the list (the thumb does not reach down). */}
        <section
          className="order-first flex flex-col gap-3 md:order-none"
          aria-label="Cómo se paga"
        >
          {isClosed && (
            <div className="flex flex-col gap-3 rounded-xl bg-free-soft p-4 text-free-text">
              <p>
                <span className="block text-lg font-semibold">Cuenta cerrada</span>
                {order.closedAt &&
                  `Se cerró a las ${new Intl.DateTimeFormat('es-CO', { hour: 'numeric', minute: '2-digit' }).format(new Date(order.closedAt))}.`}
              </p>
              {canReopen ? (
                <Button
                  variant="main"
                  large
                  icon="undo"
                  disabled={taken || !online}
                  onClick={() => setReopening(true)}
                >
                  Reabrir la cuenta
                </Button>
              ) : (
                <p className="text-sm">
                  Para corregirla, quien tenga el permiso «Reabrir una cuenta cerrada» la reabre en
                  caja.
                </p>
              )}
            </div>
          )}
          {isHeld && held.length === 0 && (
            <p role="status" className="rounded-lg bg-alert-soft p-3 text-alert-text">
              {HELD_CHANGE}
            </p>
          )}
          {held.length > 0 && (
            <section aria-label="Apartado para revisar" className="flex flex-col gap-2">
              <HeldPayments
                list={held}
                title={heldTitle(held)}
                intro={
                  canResolveHeld
                    ? 'La caja lo apartó para revisar y no está en esta cuenta. No lo repitas: si el dinero ya se movió, regístralo; si no, descártalo. Después puedes seguir cobrando.'
                    : 'La caja lo apartó para revisar y no está en esta cuenta. No lo repitas: pídele a quien cierra la caja que entre y lo registre o lo descarte aquí.'
                }
                onResolve={canResolveHeld && heldMoney.known && shift ? resolveHeld : undefined}
                elsewhere={(h) =>
                  h.shift_id === shift?.id
                    ? null
                    : heldMoney.isRetired(h)
                      ? {
                          canDiscard: true,
                          why: `Es de una caja que ya no se usa. Descártalo aquí y, si el cliente ya había pagado, registra ese pago en esta cuenta sin pedirle el dinero otra vez.${
                            h.type === 'PaymentRecorded' && h.method === 'cash'
                              ? ' Fue en efectivo: pasa ese dinero del cajón viejo a este.'
                              : ''
                          }`,
                        }
                      : { canDiscard: false, why: 'Es de otra caja: se resuelve en esa caja.' }
                }
              />
            </section>
          )}
          {isBehind && !isHeld && (
            <p role="status" className="rounded-lg bg-alert-soft p-3 text-alert-text">
              {ARRIVING}
            </p>
          )}
          {online && heldMoney.failed && (
            <p role="status" className="text-sm text-alert-text">
              No se pudo consultar al PC de caja si esta cuenta tiene pagos apartados.
            </p>
          )}
          {online &&
            (heldMoney.failed ||
              isBehind ||
              (isHeld && held.length === 0) ||
              held.some((h) => h.shift_id !== shift?.id)) && (
              <Button onClick={heldMoney.refresh}>Volver a consultar</Button>
            )}
          {!isClosed && heldMoney.past.length > 0 && (
            <HeldPayments
              list={heldMoney.past}
              title="Apartado en una caja ya cerrada"
              intro="No está en esta cuenta y ya no se puede registrar. Antes de cobrar, confirma con quien cerró esa caja si el cliente ya pagó."
            />
          )}
          {!isClosed && (
            <>
              <Button
                variant="secondary"
                large
                icon="receipt"
                disabled={taken || balance === 0}
                onClick={() => print(null, balance, shownTip)}
              >
                {rules.printsPreBill ? 'Imprimir precuenta' : 'Pidió la cuenta'}
                {hint('F6')}
              </Button>
              {!rules.printsPreBill && (
                <p className="text-sm text-muted">
                  Sin impresora de precuentas: muéstrale esta pantalla al cliente.
                </p>
              )}

              {balance === 0 && canClose && !isStopped && (
                <Button
                  variant="main"
                  large
                  icon="check"
                  disabled={taken || !online}
                  onClick={() => act(() => close(lastChange))}
                >
                  Cerrar la mesa
                </Button>
              )}

              {unsent > 0 && (
                <div className="rounded-lg bg-progress-soft p-3 text-progress-text">
                  <p>
                    {unsent === 1
                      ? 'Hay 1 producto que no se ha enviado a cocina.'
                      : `Hay ${unsent} productos que no se han enviado a cocina.`}
                  </p>
                  <Button className="mt-2" onClick={() => navigate(backToOrder)}>
                    Volver al pedido
                  </Button>
                </div>
              )}

              {!canCharge && balance > 0 && (
                <p className="text-sm text-muted">El cobro lo hace la caja.</p>
              )}

              {noCheckout && (
                <div className="rounded-lg bg-progress-soft p-3 text-progress-text">
                  <p>{noCheckout}</p>
                  {!shift && online && (
                    <Button
                      className="mt-2"
                      onClick={() =>
                        navigate(`/register?back=${encodeURIComponent(`/check?order=${order.id}`)}`)
                      }
                    >
                      Abrir la caja
                    </Button>
                  )}
                </div>
              )}

              {canDiscount && lines.length > 0 && (
                <Button
                  icon="pencil"
                  disabled={taken}
                  onClick={() => setDiscounting({ itemId: null })}
                >
                  Descuento o cortesía
                </Button>
              )}

              {order.checks ? (
                <SplitChecks
                  checks={splitChecks}
                  unassigned={unassigned}
                  canCharge={canCharge && !noCheckout && !isStopped}
                  canUndo={canSplit && !isBehind && !payments.some((p) => p.checkId !== null)}
                  taken={taken}
                  onCharge={openCheckout}
                  onPrint={(c) => print(c.id, c.balance, c.pendingTip)}
                  onUndo={undo}
                />
              ) : (
                <>
                  {canSplit && balance > 0 && !isStopped && (
                    <Group label="Cómo se paga" className="grid grid-cols-2 gap-2">
                      {(
                        [
                          ['single', 'Una cuenta'],
                          ['even', 'Partes iguales'],
                          ['products', 'Por productos'],
                          ['amounts', 'Por monto'],
                        ] as const
                      ).map(([m, text]) => (
                        <Option
                          key={m}
                          shape="card"
                          selected={mode === m}
                          onChoose={() => setMode(m)}
                        >
                          {text}
                        </Option>
                      ))}
                    </Group>
                  )}
                  {mode === 'single' && canCharge && balance > 0 && (
                    <Button
                      variant="main"
                      large
                      icon="bill"
                      disabled={!!noCheckout || isStopped || taken}
                      onClick={(e) =>
                        openCheckout({
                          tappedAt: { x: e.clientX, y: e.clientY },
                          checkId: null,
                          name: title,
                          available: balance,
                          check: null,
                          initialTip: selectedTip,
                          tipPoints:
                            selectedTip !== null && selectedTip === tipFive ? 500 : undefined,
                          split: false,
                        })
                      }
                    >
                      {`Cobrar ${pesos(balance)}`}
                      {hint('F9')}
                    </Button>
                  )}
                  {mode === 'even' && (
                    <Accountant
                      name="Personas"
                      value={people}
                      minimum={2}
                      maximum={20}
                      onChange={setPeople}
                    />
                  )}
                  {mode === 'products' &&
                    (byProductsPossible ? (
                      <>
                        <Accountant
                          name="Cuentas"
                          value={checks}
                          minimum={2}
                          maximum={10}
                          onChange={(n) => {
                            setChecks(n)
                            setAssignedChecks((a) => trimAssignments(a, n))
                          }}
                        />
                        {guestsSplit && (
                          <Button
                            icon="people"
                            onClick={() => {
                              setChecks(guestsSplit.checks)
                              setAssignedChecks(guestsSplit.assigned)
                            }}
                          >
                            {`Usar las personas del pedido (${guestsSplit.checks})`}
                          </Button>
                        )}
                        <p className="text-sm text-muted">
                          Toca en cada producto quién lo paga. Si lo tocan dos o más, se reparte
                          entre ellos; con el − y el + de cada cuenta, uno paga más partes (2 de 3
                          partes de la botella).
                        </p>
                      </>
                    ) : (
                      <p className="rounded-lg bg-progress-soft p-3 text-progress-text">
                        Ya hay pagos: divide lo que queda en partes iguales.
                      </p>
                    ))}
                  {mode === 'amounts' && (
                    <AmountsEditor amounts={amounts} balance={balance} onChange={setAmounts} />
                  )}
                  {mode !== 'single' &&
                    !isStopped &&
                    (mode !== 'products' || byProductsPossible) && (
                      <>
                        <ul className="flex flex-col gap-2">
                          {viewAmounts.map((c) => (
                            <li
                              key={c.check_id}
                              className="figures flex justify-between rounded-lg border border-divider bg-surface p-3"
                            >
                              <span className="font-semibold">{c.name}</span>
                              <span>{`${pesos(c.amount)} + propina ${pesos(c.suggested_tip)}`}</span>
                            </li>
                          ))}
                          {unassignedView > 0 && (
                            <li className="figures flex justify-between rounded-lg bg-progress-soft p-3 text-progress-text">
                              <span>Sin asignar (se cobra aparte)</span>
                              <span className="font-semibold">{pesos(unassignedView)}</span>
                            </li>
                          )}
                        </ul>
                        <Button
                          variant="main"
                          large
                          disabled={
                            taken ||
                            viewAmounts.every((c) => c.amount === 0) ||
                            (mode === 'amounts' &&
                              (!byAmountsView || viewAmounts.some((c) => c.amount === 0)))
                          }
                          onClick={() => split(viewAmounts)}
                        >
                          {`Dividir en ${viewAmounts.length}`}
                        </Button>
                      </>
                    )}
                </>
              )}
            </>
          )}
        </section>
      </div>

      <CheckoutPanel
        charging={charging}
        order={order}
        owed={owed}
        rules={rules}
        cardTerminals={catalog.cardTerminals ?? []}
        taken={taken}
        unconfirmed={visibleOrder?.pendingConfirmation ?? false}
        onClose={() => setCharging(null)}
        timedOut={timedOut}
        setAside={
          timedOut !== null &&
          (asideId === timedOut || view.setAside.some((h) => h.payment_id === timedOut))
        }
        onRefresh={(chosen) =>
          setCharging(
            (c) =>
              c && {
                ...c,
                available: owed ?? 0,
                check: chargedCheck ?? null,
                chosen,
                tappedAt: undefined,
              },
          )
        }
        onCharge={charge}
      />
      {discounting && canDiscount && (
        <DiscountPanel
          order={order}
          lines={lines}
          permissions={permissions}
          online={online}
          roundingMode={rules.roundingMode}
          initialItemId={discounting.itemId}
          onClose={() => setDiscounting(null)}
          onApply={applyDiscount}
          remote={discountRemotely}
        />
      )}
      {removing && order.discounts[removing.id] && (
        <RemoveDiscountPanel
          discount={removing}
          withPermission={permissions.includes(discountPermission(removing.rule))}
          online={online}
          onClose={() => setRemoving(null)}
          onRemove={removeDiscount(removing)}
          remote={removeRemotely(removing)}
        />
      )}
      {reopening && isClosed && (
        <ReopenPanel
          title={title}
          taken={taken}
          onClose={() => setReopening(false)}
          onReopen={reopen}
        />
      )}
      {refunding && order.payments[refunding.paymentId] && (
        <RefundPanel
          key={refunding.refundId}
          payment={
            order.payments[refunding.paymentId] as NonNullable<OrderState['payments'][string]>
          }
          methodName={methodInSentence(
            order.payments[refunding.paymentId]?.method ?? 'cash',
            order.payments[refunding.paymentId]?.customMethodId,
            rules,
          )}
          tipPool={refundPool}
          taken={taken}
          onClose={() => setRefunding(null)}
          onRefund={(d) => refund(refunding.paymentId, refunding.refundId, d)}
        />
      )}
      <VoidPaymentPanel
        key={voiding ?? 'ninguno'}
        paymentId={voiding}
        tip={voiding ? (order.payments[voiding]?.tip ?? 0) : 0}
        tipPool={refundPool}
        taken={taken}
        onClose={() => setVoiding(null)}
        onVoid={voidPayment}
      />
    </FloorFrame>
  )
}

function SplitChecks({
  checks,
  unassigned,
  canCharge,
  canUndo,
  taken,
  onCharge,
  onPrint,
  onUndo,
}: {
  checks: ReturnType<typeof outstanding>['checks']
  unassigned: number
  canCharge: boolean
  canUndo: boolean
  taken: boolean
  onCharge: (c: Charging) => void
  onPrint: (c: ReturnType<typeof outstanding>['checks'][number]) => void
  onUndo: () => void
}) {
  return (
    <>
      <ul className="flex flex-col gap-2">
        {checks.map((c) => (
          <li
            key={c.id}
            className="flex flex-col gap-2 rounded-lg border border-divider bg-surface p-3"
          >
            <span className="flex items-baseline justify-between gap-2">
              <span className="font-semibold">{c.name}</span>
              {c.balance === 0 ? (
                <Label tone="free" icon="check">
                  Pagada
                </Label>
              ) : (
                <span className="figures text-sm text-muted">{`${pesos(c.balance)} + propina ${pesos(c.pendingTip)}`}</span>
              )}
            </span>
            {c.balance > 0 && (
              <span className="flex gap-2">
                <Button
                  icon="receipt"
                  aria-label={`Precuenta de ${c.name}`}
                  disabled={taken}
                  onClick={() => onPrint(c)}
                >
                  Precuenta
                </Button>
                {canCharge && (
                  <Button
                    variant="main"
                    className="flex-1"
                    disabled={taken}
                    onClick={(e) =>
                      onCharge({
                        tappedAt: { x: e.clientX, y: e.clientY },
                        checkId: c.id,
                        name: c.name,
                        available: c.balance,
                        check: c,
                        initialTip: null,
                        split: true,
                      })
                    }
                  >
                    {`Cobrar ${pesos(c.balance)}`}
                  </Button>
                )}
              </span>
            )}
          </li>
        ))}
        {unassigned > 0 && (
          <li className="flex flex-col gap-2 rounded-lg bg-progress-soft p-3 text-progress-text">
            <span className="figures flex justify-between">
              <span className="font-semibold">Sin asignar</span>
              <span>{pesos(unassigned)}</span>
            </span>
            {canCharge && (
              <Button
                variant="main"
                disabled={taken}
                onClick={(e) =>
                  onCharge({
                    tappedAt: { x: e.clientX, y: e.clientY },
                    checkId: null,
                    name: 'Sin asignar',
                    available: unassigned,
                    check: null,
                    initialTip: null,
                    split: true,
                  })
                }
              >
                {`Cobrar ${pesos(unassigned)}`}
              </Button>
            )}
          </li>
        )}
      </ul>
      {canUndo && (
        <Button variant="ghost" disabled={taken} onClick={onUndo}>
          Deshacer la división
        </Button>
      )}
    </>
  )
}

/** How many parts of a shared product each check pays: 1 each by default. */
function Parts({
  name,
  assigned,
  onChange,
}: {
  name: string
  assigned: readonly number[]
  onChange: (check: number, delta: 1 | -1) => void
}) {
  const checks = [...new Set(assigned)]
  const total = assigned.length
  return (
    <fieldset className="m-0 mt-2 flex flex-col gap-1 border-0 p-0 pl-9">
      <legend className="sr-only">{`Partes de ${name}`}</legend>
      {checks.map((c) => {
        const mine = assigned.filter((x) => x === c).length
        return (
          <div key={c} className="flex items-center gap-2">
            <span className="flex-1 text-sm">{`Cuenta ${c + 1}: ${mine} de ${total} partes`}</span>
            <Button
              icon="minus"
              aria-label={`Una parte menos para la cuenta ${c + 1}`}
              disabled={mine <= 1}
              onClick={() => onChange(c, -1)}
            />
            <Button
              icon="more"
              aria-label={`Una parte más para la cuenta ${c + 1}`}
              disabled={mine >= MAX_PARTS}
              onClick={() => onChange(c, 1)}
            />
          </div>
        )
      })}
    </fieldset>
  )
}

/** «Por monto»: what each check pays; what is left stays unassigned and is charged apart. */
function AmountsEditor({
  amounts,
  balance,
  onChange,
}: {
  amounts: number[]
  balance: number
  onChange: (a: number[]) => void
}) {
  const total = amounts.reduce((a, m) => a + m, 0)
  return (
    <div className="flex flex-col gap-2">
      <Accountant
        name="Cuentas"
        value={amounts.length}
        minimum={2}
        maximum={10}
        onChange={(n) =>
          onChange(
            n > amounts.length
              ? [...amounts, ...Array.from({ length: n - amounts.length }, () => 0)]
              : amounts.slice(0, n),
          )
        }
      />
      {amounts.map((m, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: the checks are positions
        <label key={i} className="flex items-center gap-3">
          <span className="flex-1 font-semibold">{`Cuenta ${i + 1}`}</span>
          <input
            inputMode="numeric"
            className={`${fieldClass} figures w-40! text-right`}
            value={m ? withDots(m) : ''}
            placeholder="0"
            onChange={(e) =>
              onChange(amounts.map((x, j) => (j === i ? digitsOnly(e.target.value) : x)))
            }
          />
        </label>
      ))}
      {total > balance ? (
        <p className="rounded-lg bg-alert-soft p-3 text-alert-text">
          {`Suman ${pesos(total)}: es más que el saldo (${pesos(balance)}).`}
        </p>
      ) : (
        <Button
          variant="ghost"
          className="self-start"
          disabled={balance - total === 0}
          onClick={() => {
            const last = amounts.length - 1
            onChange(amounts.map((x, j) => (j === last ? x + balance - total : x)))
          }}
        >
          {`Lo que falta (${pesos(balance - total)}) en la última cuenta`}
        </Button>
      )}
    </div>
  )
}

function Accountant({
  name,
  value,
  minimum,
  maximum,
  onChange,
}: {
  name: string
  value: number
  minimum: number
  maximum: number
  onChange: (n: number) => void
}) {
  return (
    <div className="flex items-center gap-3 rounded-xl border border-divider bg-surface p-3">
      <span className="flex-1 font-semibold">{name}</span>
      <Button
        icon="minus"
        aria-label={`Quitar: quedan ${value - 1}`}
        disabled={value <= minimum}
        onClick={() => onChange(value - 1)}
      />
      <span className="figures w-8 text-center text-xl font-semibold">{value}</span>
      <Button
        icon="more"
        aria-label={`Agregar: quedan ${value + 1}`}
        disabled={value >= maximum}
        onClick={() => onChange(value + 1)}
      />
    </div>
  )
}

/** Void a misrecorded payment, with a reason. The reversal goes to this register's open shift. */
export function VoidPaymentPanel({
  paymentId,
  tip = 0,
  tipPool = null,
  taken,
  onClose,
  onVoid,
}: {
  paymentId: string | null
  /** The payment's tip: voiding it takes it out of the tip pool. */
  tip?: number
  /** The tip pool now (null while it is not known): to warn if it goes below zero. */
  tipPool?: number | null
  taken: boolean
  onClose: () => void
  onVoid: (paymentId: string, reason: string) => void
}) {
  const [reason, setReason] = useState<string | null>(null)
  const [other, setOther] = useState('')
  const final = reason === 'other' ? other.trim() || null : reason
  return (
    <SidePanel
      opened={paymentId !== null}
      title="Anular el pago"
      onClose={onClose}
      footer={
        <Button
          variant="danger"
          large
          className="w-full"
          disabled={!final || taken}
          onClick={() => paymentId && final && onVoid(paymentId, final)}
        >
          {taken ? 'Anulando…' : final ? 'Anular el pago' : 'Elige el motivo'}
        </Button>
      }
    >
      <div className="flex flex-col gap-3">
        <p>El saldo vuelve a quedar por cobrar. Si fue en efectivo, devuelve el dinero.</p>
        {/* Allowed (the payment did not happen), but the pool goes below zero: say so first. */}
        {tip > 0 && tipPool !== null && tip > tipPool && (
          <p role="alert" className="rounded-lg bg-alert-soft p-3 text-alert-text">
            {`La propina de este pago ya se repartió: el fondo de propinas quedará en ${pesos(tipPool - tip)}. No se podrá pagar propina hasta que entren más.`}
          </p>
        )}
        <Group label="Motivo" className="flex flex-wrap gap-2">
          {PAYMENT_VOID_REASONS.map((m) => (
            <Option key={m} selected={reason === m} onChoose={() => setReason(m)}>
              {m}
            </Option>
          ))}
          <Option selected={reason === 'other'} onChoose={() => setReason('other')}>
            Otro
          </Option>
        </Group>
        {reason === 'other' && (
          <input
            className={fieldClass}
            maxLength={200}
            value={other}
            placeholder="Escribe el motivo"
            // biome-ignore lint/a11y/noAutofocus: «Otro» was chosen precisely to type it
            autoFocus
            onChange={(e) => setOther(e.target.value)}
          />
        )}
      </div>
    </SidePanel>
  )
}

/** What the check says when the hub saved a charge or a void without applying it (task 1.7b). */
export function NotApplied({ text, className = '' }: { text: string; className?: string }) {
  return (
    <p
      role="status"
      className={`rounded-xl border border-alert-strong bg-alert-soft p-3 font-semibold text-alert-text ${className}`}
    >
      {text}
    </p>
  )
}
