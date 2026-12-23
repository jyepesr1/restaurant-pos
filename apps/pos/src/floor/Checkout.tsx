import { newId, type OrderState, type PaymentMethod } from '@pos/core'
import type { Catalog } from '@pos/sync'
import { type MouseEvent, useEffect, useRef, useState } from 'react'
import { Button } from '../ui/Button'
import { digitsOnly, pesos, withDots } from '../ui/format'
import type { IconName } from '../ui/icons'
import { Label } from '../ui/Label'
import { Group, Option } from '../ui/Options'
import { DOUBLE_TAP_MS, SidePanel } from '../ui/SidePanel'
import {
  type CheckoutOption,
  type CheckoutRules,
  cashPayment,
  cashTip,
  checkoutOptions,
  optionInSentence,
  paymentTip,
  tipWithPercent,
} from './checks'
import { fieldClass } from './SignIn'

// Recording a payment (brief §4.5, docs/DINERO.md#pagos): the method (card, as credit or
// debit, and the restaurant's custom methods), the tip (the suggested one already selected;
// changed by percentage or by value) and, only in cash, what the guest hands over and their
// change. With digital methods the exact amount is always charged. Cash is rounded only in the
// payment that leaves the check at 0. This panel is the confirmation of the money (brief §5, rule 5;
// owner, 22-dec-2026): it opens with everything in view and its only button says how much and how,
// «Registrar $63.800 en efectivo».

const CARD_TERMINAL_KEY = 'pos-last-card-terminal'

/** Two taps this close are a double tap. */
const SAME_PLACE_PX = 40

const PROVIDER: Record<string, string> = {
  bold: 'Bold',
  redeban: 'Redeban',
  credibanco: 'Credibanco',
}

const remembered = () => {
  try {
    return localStorage.getItem(CARD_TERMINAL_KEY)
  } catch {
    return null
  }
}
const remember = (id: string) => {
  try {
    localStorage.setItem(CARD_TERMINAL_KEY, id)
  } catch {}
}

/** How the tip was chosen: the suggested one, another percentage or a fixed value. */
type Choice =
  | { type: 'suggested' }
  | { type: 'percent'; points: number }
  | { type: 'value'; pesos: number }

/** What the cashier had already chosen, when the panel opens again because the order changed. */
export interface Chosen {
  method: string
  cardTerminal: string | null
  tip: Choice
  /** What the guest hands over in cash, if it was typed. */
  tendered: number | null
}

/** What is charged: a check of the split, what did not end up in any, or the whole balance. */
export interface Charging {
  checkId: string | null
  name: string
  /** What that check (or the order) still owes: the payment's cap. */
  available: number
  /** The check of the split being charged (its amount and its tip), or null. */
  check: { amount: number; suggestedTip: number } | null
  /** The tip the guest asked for on the pre-bill (no tip, another value), or null. */
  initialTip: number | null
  /** The percentage that tip was asked as, if it was one: with another balance it is worked out again. */
  tipPoints?: number
  /** The bill was split when it opened (a check of it or what is in none). */
  split: boolean
  chosen?: Chosen
  /** Where the «Cobrar» that opened it was tapped; not known if a key opened it. */
  tappedAt?: { x: number; y: number }
}

/** The `PaymentRecorded` data without the shift (whoever records it sets it). */
export interface NewPayment {
  payment_id: string
  check_id: string | null
  method: PaymentMethod
  amount: number
  tip: number
  tendered: number | null
  change: number | null
  rounding_adjustment: number
  rounding: { multiple: number; mode: CheckoutRules['cashRoundingMode'] } | null
  cardTerminal: {
    card_terminal_id: string
    franchise: null
    last4: null
    approval_code: null
    receipt: null
    card_type: 'credit' | 'debit' | null
  } | null
  charge_reference: null
  custom_method_id: string | null
}

/** The icon of each way to pay; a method of the restaurant's own (bonos, propias) gets the receipt. */
const METHOD_ICON: Record<PaymentMethod, IconName> = {
  cash: 'bill',
  card: 'card',
  nequi: 'phone',
  daviplata: 'phone',
  breb: 'transfer',
  transfer: 'transfer',
  voucher: 'receipt',
  other: 'receipt',
}

const percent = (points: number) => `${`${points / 100}`.replace('.', ',')} %`

export function CheckoutPanel({
  charging,
  order,
  owed,
  rules,
  cardTerminals,
  taken,
  unconfirmed,
  timedOut,
  setAside,
  onClose,
  onRefresh,
  onCharge,
}: {
  charging: Charging | null
  order: OrderState
  /**
   * What is owed right now of what is being charged: it may have changed since the panel opened.
   * Null if it is no longer there: the bill was split, or split again, meanwhile.
   */
  owed: number | null
  rules: CheckoutRules
  cardTerminals: NonNullable<Catalog['cardTerminals']>
  taken: boolean
  /** Something of this order saved here still waits for the hub's answer. */
  unconfirmed: boolean
  /** The payment that did not get a yes: no answer in time (it goes out by itself) or set aside. */
  timedOut: string | null
  /** The hub set that payment aside for review: it is resolved on the check. */
  setAside: boolean
  onClose: () => void
  /** Opens it again with what is owed now, keeping what was chosen. */
  onRefresh: (chosen: Chosen) => void
  onCharge: (payment: NewPayment) => void
}) {
  if (!charging)
    return (
      <SidePanel opened={false} title="Cobrar" onClose={onClose}>
        {null}
      </SidePanel>
    )
  return (
    <CheckoutForm
      key={`${charging.checkId}-${charging.available}`}
      charging={charging}
      order={order}
      owed={owed}
      rules={rules}
      cardTerminals={cardTerminals}
      taken={taken}
      unconfirmed={unconfirmed}
      timedOut={timedOut}
      setAside={setAside}
      onClose={onClose}
      onRefresh={onRefresh}
      onCharge={onCharge}
    />
  )
}

function CheckoutForm({
  charging,
  order: current,
  owed,
  rules,
  cardTerminals,
  taken,
  unconfirmed,
  timedOut,
  setAside,
  onClose,
  onRefresh,
  onCharge,
}: {
  charging: Charging
  order: OrderState
  owed: number | null
  rules: CheckoutRules
  cardTerminals: NonNullable<Catalog['cardTerminals']>
  taken: boolean
  unconfirmed: boolean
  timedOut: string | null
  setAside: boolean
  onClose: () => void
  onRefresh: (chosen: Chosen) => void
  onCharge: (payment: NewPayment) => void
}) {
  // The same id on every attempt: if the hub is slow and it is retried, there is no double payment.
  const [paymentId] = useState(newId)
  const inOrder = current.payments[paymentId] !== undefined
  // The amounts are worked out on the last order that owes `available`: once it owes something else
  // (this payment went in, another device charged), the panel's amounts are not of that order.
  const matching = useRef(current)
  if (!inOrder && owed === charging.available) matching.current = current
  const order = matching.current
  // What was sent, as the button said it: what is shown of a saved payment is this.
  const [sent, setSent] = useState<{ text: string; change: number } | null>(null)
  // The hub did not answer this payment in time: it is not offered again until there is a verdict.
  const held = !taken && sent !== null && timedOut === paymentId
  const voided = held && current.payments[paymentId]?.voided === true
  // While it waits it may not count in the order: another register's payment may have left less owed
  // than this one. Set aside for review, or with nothing waiting (the hub refused it), this panel
  // does not offer it again either.
  const refused = held && !inOrder && (setAside || !unconfirmed)
  const changed = !taken && !held && !inOrder && owed !== charging.available
  const options = checkoutOptions(rules)
  const { available } = charging
  const [key, setKey] = useState(
    options.find((o) => o.key === charging.chosen?.method)?.key ?? options[0]?.key ?? 'cash',
  )
  const option: CheckoutOption =
    options.find((o) => o.key === key) ??
    ({
      key: 'cash',
      name: 'Efectivo',
      method: 'cash',
      cardType: null,
      customMethodId: null,
    } as const)
  const isCash = option.method === 'cash'
  const [amount, setAmount] = useState(available)
  /** A tip in pesos was for the whole of before: it stays, but never above the suggested one of now. */
  const tipAgain = (tip: Choice): Choice =>
    tip.type === 'value' &&
    tip.pesos > 0 &&
    tip.pesos > paymentTip(order, charging.check, available, available, rules)
      ? { type: 'suggested' }
      : tip
  const [choice, setChoice] = useState<Choice>(
    () =>
      (charging.chosen && tipAgain(charging.chosen.tip)) ??
      (charging.initialTip !== null
        ? { type: 'value', pesos: charging.initialTip }
        : { type: 'suggested' }),
  )
  // Typing another value: in pesos or as a percentage.
  const [inPercent, setInPercent] = useState(
    charging.chosen?.tip.type === 'percent' && charging.chosen.tip.points !== 500,
  )
  const [tendered, setTendered] = useState<number | null>(charging.chosen?.tendered ?? null)
  // One card terminal per provider: those from the same provider deliver a single settlement
  // (Bold joins all of its own), so it does not matter which one the card went through. It is only
  // chosen if there are different providers (Bold and Redeban), because each one is reconciled
  // separately at close.
  const latest = remembered()
  const byProvider = [
    ...cardTerminals
      .reduce((groups, d) => {
        // «Otro» does not say which: each of those goes separately.
        const key = d.provider && d.provider !== 'other' ? d.provider : d.id
        const current = groups.get(key)
        if (!current || d.id === latest) groups.set(key, d)
        return groups
      }, new Map<string, (typeof cardTerminals)[number]>())
      .entries(),
  ].map(([key, d]) => ({ id: d.id, name: PROVIDER[key] ?? d.name }))
  const [cardTerminal, setCardTerminal] = useState(
    () =>
      byProvider.find((d) => d.id === charging.chosen?.cardTerminal)?.id ??
      byProvider.find((d) => d.id === latest)?.id ??
      byProvider[0]?.id ??
      null,
  )
  const recordButton = useRef<HTMLButtonElement>(null)
  const openedAt = useRef(performance.now())

  const validAmount = amount > 0 && amount <= available
  const value = validAmount ? amount : 0
  /** The tip with a percentage; in cash, rounded to pay it with bills. */
  const withPercent = (points: number) => {
    const exact =
      points === rules.suggestedTip
        ? paymentTip(order, charging.check, available, value, rules)
        : tipWithPercent(order, available, value, points, rules)
    return isCash ? cashTip(exact, rules) : exact
  }
  const tip =
    choice.type === 'value'
      ? choice.pesos
      : withPercent(choice.type === 'suggested' ? rules.suggestedTip : choice.points)
  const quickTips = [...new Set([0, 500, rules.suggestedTip])].sort((a, b) => a - b)

  const selectOption = (o: CheckoutOption) => {
    setKey(o.key)
    setTendered(null)
  }

  const cash = validAmount
    ? cashPayment({ balance: available, amount, tip, tendered: 0 }, rules)
    : null
  // By default, the guest hands over exactly what has to be charged (one tap less).
  const served = tendered ?? cash?.amountDue ?? 0
  const calculation = validAmount
    ? cashPayment({ balance: available, amount, tip, tendered: served }, rules)
    : null
  const toCharge = isCash ? (calculation?.amountDue ?? 0) : amount + tip
  const noCardTerminal = option.method === 'card' && cardTerminal === null
  const can =
    validAmount &&
    !taken &&
    !held &&
    !inOrder &&
    !changed &&
    !noCardTerminal &&
    (!isCash || calculation?.missing === 0)
  // The second tap of a double tap on the «Cobrar» that opened the panel: it was not for what
  // appeared under the finger. A key has no such second tap (`detail` is 0).
  const justOpened = () => performance.now() - openedAt.current < DOUBLE_TAP_MS
  const early = (e: MouseEvent) => e.detail > 0 && justOpened()
  // Over the rest of the panel only where the first tap was: someone quick may already be choosing
  // the method somewhere else, and that must not be lost.
  const strayTap = (e: MouseEvent) =>
    early(e) &&
    charging.tappedAt !== undefined &&
    Math.hypot(e.clientX - charging.tappedAt.x, e.clientY - charging.tappedAt.y) < SAME_PLACE_PX

  const record = () => {
    if (!can || !calculation) return
    if (option.method === 'card' && cardTerminal) remember(cardTerminal)
    setSent({
      text: `${pesos(toCharge)} en ${where}`,
      change: isCash ? calculation.change : 0,
    })
    onCharge({
      payment_id: paymentId,
      check_id: charging.checkId,
      method: option.method,
      amount,
      tip,
      tendered: isCash ? served : null,
      change: isCash ? calculation.change : null,
      rounding_adjustment: isCash ? calculation.adjustment : 0,
      rounding: isCash ? calculation.rounding : null,
      cardTerminal:
        option.method === 'card' && cardTerminal
          ? {
              card_terminal_id: cardTerminal,
              franchise: null,
              last4: null,
              approval_code: null,
              receipt: null,
              card_type: option.cardType,
            }
          : null,
      charge_reference: null,
      custom_method_id: option.customMethodId,
    })
  }

  const cardTerminalName = byProvider.find((d) => d.id === cardTerminal)?.name
  const where =
    option.method === 'card' && cardTerminalName && byProvider.length > 1
      ? `${optionInSentence(option)} (${cardTerminalName})`
      : optionInSentence(option)

  // Register shortcuts (task 0.9): F2 cash, F3 credit, F4 debit, Enter records and Esc closes the
  // panel. The shortcut never beats the button that has focus. In a field, Enter only finishes
  // typing: it goes to the button, which says what will be recorded, and the next one records it. The
  // same right after opening, when it could be a second press of the Enter that opened the panel.
  const shortcut: Record<string, string> = { F2: 'cash', F3: 'credit', F4: 'debit' }
  // Shortcuts are only announced where there is a mouse and keyboard (the register); on the
  // phone they get in the way.
  const [withKeyboard] = useState(
    () => typeof matchMedia === 'function' && matchMedia('(pointer: fine)').matches,
  )
  const hotkeys = useRef<(e: KeyboardEvent) => void>(() => {})
  hotkeys.current = (e: KeyboardEvent) => {
    if (e.repeat) {
      // Holding Enter must not press the button the focus just moved to.
      if (e.key === 'Enter') e.preventDefault()
      return
    }
    const target = e.target as HTMLElement | null
    const onButton = target?.closest('button, a')
    const fromShortcut = options.find((o) => o.key === shortcut[e.key])
    if (fromShortcut) {
      e.preventDefault()
      if (!taken) selectOption(fromShortcut)
    } else if (e.key === 'Enter' && !onButton && can) {
      e.preventDefault()
      if (target?.closest('input') || justOpened()) recordButton.current?.focus()
      else record()
    }
  }
  useEffect(() => {
    const onKeystroke = (e: KeyboardEvent) => hotkeys.current(e)
    window.addEventListener('keydown', onKeystroke, true)
    return () => window.removeEventListener('keydown', onKeystroke, true)
  }, [])

  const footer = held ? (
    <Button variant="main" large className="w-full" onClick={onClose}>
      Ver la cuenta
    </Button>
  ) : changed ? (
    <div className="flex flex-col gap-3">
      <p role="alert" className="rounded-lg bg-progress-soft p-3 text-progress-text">
        {owed === null
          ? 'La división de la cuenta cambió mientras cobrabas: vuelve a la cuenta para cobrarla.'
          : owed > 0
            ? `La cuenta cambió mientras cobrabas: ahora faltan ${pesos(owed)}.`
            : 'La cuenta cambió mientras cobrabas: aquí ya no falta nada por cobrar.'}
      </p>
      {owed ? (
        <Button
          variant="main"
          large
          className="w-full"
          onClick={() =>
            onRefresh({
              method: key,
              cardTerminal,
              tip:
                charging.tipPoints !== undefined &&
                choice.type === 'value' &&
                choice.pesos === charging.initialTip
                  ? { type: 'percent', points: charging.tipPoints }
                  : choice,
              tendered,
            })
          }
        >
          {`Cobrar ${pesos(owed)}`}
        </Button>
      ) : (
        <Button variant="main" large className="w-full" onClick={onClose}>
          Ver la cuenta
        </Button>
      )}
    </div>
  ) : (
    <Button
      ref={recordButton}
      variant="main"
      large
      className="w-full flex-col gap-0! py-2 leading-tight"
      disabled={!can}
      onClick={(e) => {
        if (!early(e)) record()
      }}
    >
      {taken ? (
        'Registrando…'
      ) : (
        <>
          <span className="figures text-lg">{`Registrar ${pesos(toCharge)}`}</span>{' '}
          <span className="text-sm">{`en ${where}`}</span>
        </>
      )}
    </Button>
  )

  if (held)
    return (
      <SidePanel opened title={`Cobrar · ${charging.name}`} onClose={onClose} footer={footer}>
        <div className="flex flex-col gap-4">
          {refused || voided ? (
            <div role="alert" className="rounded-xl bg-alert-soft p-4 text-alert-text">
              <p className="text-lg font-semibold">
                {`Pago de ${sent.text}: ${voided ? 'anulado' : setAside ? 'apartado para revisar' : 'no entró a la cuenta'}`}
              </p>
              <p className="mt-2">
                {voided
                  ? 'Otra caja lo anuló. Vuelve a la cuenta para ver cuánto falta.'
                  : setAside
                    ? 'No entró a la cuenta. No lo cobres otra vez: en la cuenta se registra o se descarta.'
                    : 'La caja no lo aceptó. Vuelve a la cuenta para ver cuánto falta.'}
              </p>
            </div>
          ) : unconfirmed ? (
            <div role="alert" className="rounded-xl bg-progress-soft p-4 text-progress-text">
              <p className="text-lg font-semibold">
                {`Pago de ${sent.text}: guardado, sin confirmar`}
              </p>
              <p className="mt-2">
                La caja no contestó a tiempo. Se registra solo cuando conteste: no lo cobres otra
                vez.
              </p>
            </div>
          ) : (
            <div className="rounded-xl bg-free-soft p-4 text-free-text">
              <p className="text-lg font-semibold">{`Pago de ${sent.text}: registrado`}</p>
              <p className="mt-2">La caja ya lo confirmó.</p>
            </div>
          )}
          {sent.change > 0 && !refused && !voided && (
            <p className="rounded-xl bg-free-soft p-4 text-free-text">
              <span className="block">Cambio a entregar</span>
              <span className="figures text-4xl font-bold">{pesos(sent.change)}</span>
            </p>
          )}
        </div>
      </SidePanel>
    )

  return (
    <SidePanel
      opened
      ignoreDoubleTap
      title={`Cobrar · ${charging.name}`}
      onClose={onClose}
      footer={footer}
    >
      <fieldset
        // What is being recorded does not change while the hub answers.
        disabled={taken}
        className="m-0 flex min-w-0 flex-col gap-4 border-0 p-0"
        onClickCapture={(e) => {
          if (!strayTap(e)) return
          e.preventDefault()
          e.stopPropagation()
        }}
      >
        <section
          className="rounded-xl border border-divider bg-surface-2/60 p-4"
          aria-label="Saldo"
        >
          <p className="text-muted">Por cobrar</p>
          <p className="figures text-4xl font-bold">{pesos(available)}</p>
          <label className="mt-3 block">
            <span className="font-semibold">Valor de este pago</span>
            <input
              inputMode="numeric"
              className={`${fieldClass} figures mt-1 text-xl`}
              value={withDots(amount)}
              onChange={(e) => {
                setAmount(Math.min(digitsOnly(e.target.value), available))
                setTendered(null)
              }}
            />
          </label>
          {amount < available && amount > 0 && (
            <p className="mt-2 text-sm text-muted">
              {`Pago parcial: quedan ${pesos(available - amount)} por cobrar.`}
            </p>
          )}
        </section>

        <Group label="Medio de pago" className="grid grid-cols-3 gap-2">
          {options.map((o) => (
            <Option
              key={o.key}
              shape="tile"
              icon={METHOD_ICON[o.method]}
              selected={key === o.key}
              onChoose={() => selectOption(o)}
              detail={(() => {
                const hotkey = Object.keys(shortcut).find((k) => shortcut[k] === o.key)
                return withKeyboard && hotkey ? `Tecla ${hotkey}` : undefined
              })()}
            >
              {o.name}
            </Option>
          ))}
        </Group>

        <section className="rounded-xl border border-divider bg-surface p-4" aria-label="Propina">
          <div className="flex items-baseline justify-between gap-2">
            <span className="font-semibold">Propina (voluntaria)</span>
            <span className="figures text-2xl font-bold">{pesos(tip)}</span>
          </div>
          <Group label="Propina" className="mt-3 flex flex-wrap gap-2">
            {quickTips.map((p) => {
              const selected =
                p === 0
                  ? choice.type === 'value' && choice.pesos === 0
                  : p === rules.suggestedTip
                    ? choice.type === 'suggested'
                    : choice.type === 'percent' && choice.points === p
              return (
                <Option
                  key={p}
                  selected={selected}
                  onChoose={() =>
                    setChoice(
                      p === 0
                        ? { type: 'value', pesos: 0 }
                        : p === rules.suggestedTip
                          ? { type: 'suggested' }
                          : { type: 'percent', points: p },
                    )
                  }
                >
                  {p === 0
                    ? 'Sin propina'
                    : p === rules.suggestedTip
                      ? `${percent(p)} (sugerida)`
                      : percent(p)}
                </Option>
              )
            })}
          </Group>
          <div className="mt-3 flex items-end gap-2">
            <label className="min-w-0 flex-1">
              <span className="text-sm font-semibold">
                {inPercent ? 'Otro porcentaje' : 'Otro valor'}
              </span>
              <input
                inputMode="numeric"
                className={`${fieldClass} figures mt-1`}
                placeholder={inPercent ? 'Ej. 12' : 'Ej. 5.000'}
                value={
                  inPercent
                    ? choice.type === 'percent' && !quickTips.includes(choice.points)
                      ? String(choice.points / 100)
                      : ''
                    : choice.type === 'value' && choice.pesos > 0
                      ? withDots(choice.pesos)
                      : ''
                }
                onChange={(e) => {
                  const n = digitsOnly(e.target.value)
                  if (inPercent) setChoice({ type: 'percent', points: Math.min(n, 100) * 100 })
                  else setChoice({ type: 'value', pesos: n })
                }}
              />
            </label>
            <Group label="Escribir en" className="flex gap-1">
              <Option selected={!inPercent} onChoose={() => setInPercent(false)}>
                $
              </Option>
              <Option selected={inPercent} onChoose={() => setInPercent(true)}>
                %
              </Option>
            </Group>
          </div>
        </section>

        {isCash && calculation && (
          <section
            className="rounded-xl border border-divider bg-surface p-4"
            aria-label="Efectivo"
          >
            <p className="text-muted">
              {calculation.adjustment !== 0
                ? `A cobrar (venta redondeada a ${pesos(rules.cashRounding)} + propina)`
                : 'A cobrar (venta + propina)'}
            </p>
            <p className="figures text-3xl font-bold">{pesos(calculation.amountDue)}</p>
            <label className="mt-3 block">
              <span className="font-semibold">El cliente entrega</span>
              <input
                inputMode="numeric"
                className={`${fieldClass} figures mt-1 min-h-14 text-2xl`}
                value={withDots(served)}
                onChange={(e) => {
                  setTendered(digitsOnly(e.target.value))
                }}
              />
            </label>
            <div className="figures mt-3 flex flex-wrap items-center gap-2 text-lg">
              {calculation.missing > 0 ? (
                <Label
                  tone="warning"
                  icon="warning"
                >{`Faltan ${pesos(calculation.missing)}`}</Label>
              ) : (
                <Label tone="free" icon="check">{`Cambio ${pesos(calculation.change)}`}</Label>
              )}
              {calculation.change > 0 && (
                <Button
                  onClick={() => setChoice({ type: 'value', pesos: tip + calculation.change })}
                >
                  Deja el cambio de propina
                </Button>
              )}
            </div>
          </section>
        )}

        {!isCash && (
          <section
            className="rounded-xl border border-divider bg-surface p-4"
            aria-label="A cobrar"
          >
            <p className="text-muted">
              {option.method === 'card'
                ? 'Total en el datáfono (venta + propina)'
                : `A cobrar por ${option.name} (venta + propina)`}
            </p>
            <p className="figures text-3xl font-bold">{pesos(toCharge)}</p>
            {option.method === 'card' &&
              (cardTerminals.length === 0 ? (
                <p className="mt-2 rounded-lg bg-progress-soft p-3 text-progress-text">
                  No hay datáfonos: agrégalos en «Caja y pagos» para cobrar con tarjeta.
                </p>
              ) : (
                byProvider.length > 1 && (
                  <Group label="Datáfono" className="mt-3 flex flex-wrap gap-2">
                    {byProvider.map((d) => (
                      <Option
                        key={d.id}
                        selected={cardTerminal === d.id}
                        onChoose={() => setCardTerminal(d.id)}
                      >
                        {d.name}
                      </Option>
                    ))}
                  </Group>
                )
              ))}
            {option.method !== 'card' && (
              <p className="mt-2 text-sm text-muted">Revisa que llegó antes de registrarlo.</p>
            )}
          </section>
        )}
      </fieldset>
    </SidePanel>
  )
}
