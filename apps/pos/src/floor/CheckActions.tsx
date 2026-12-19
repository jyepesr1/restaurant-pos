import {
  type DiscountSpec,
  discountAmount,
  discountData,
  linesOutsideDiscount,
  type OrderDiscount,
  type OrderState,
  type Payment,
  type RoundingMode,
} from '@pos/core'
import { useState } from 'react'
import { Button } from '../ui/Button'
import { digitsOnly, pesos, withDots } from '../ui/format'
import { Group, Option } from '../ui/Options'
import { SidePanel } from '../ui/SidePanel'
import type { CheckLine } from './checks'
import { AuthorizeWithPin, failure, finalReason, noError, theTable } from './OrderActions'
import type { RemoteAsk } from './RemoteAuthorization'
import { fieldClass } from './SignIn'

// What the cashier corrects on a check (task «Caja y dinero», DINERO.md#descuentos): give and
// remove discounts and comps, reopen a closed check and record a refund. The amounts come from
// `discountData` in `@pos/core`; the screen only shows them. Whoever lacks «Dar descuentos» or «Dar
// cortesías» gets the supervisor's PIN or «Pedir autorización a distancia» (ADR-008, ADR-020).

export const DISCOUNT_REASONS = [
  'Cliente frecuente',
  'Demora en el servicio',
  'Producto con problema',
  'Promoción',
] as const
export const COMP_REASONS = ['Cortesía de la casa', 'Cumpleaños', 'Producto con problema'] as const
const REMOVE_REASONS = ['Se dio por error', 'Ya no aplica'] as const
const REOPEN_REASONS = [
  'Corregir un pago',
  'Registrar una devolución',
  'Faltó cobrar un producto',
] as const
const REFUND_REASONS = ['Producto devuelto', 'Se cobró de más', 'Propina por error'] as const

/** The usual percentages: one touch instead of typing. */
const QUICK_PERCENTS = ['5', '10', '15'] as const

const OFFLINE = 'Sin conexión con el PC de caja: no se puede guardar ahora. Revisa el Wi-Fi.'

/** The id the preview uses: the real one is created when giving it. */
const PREVIEW = '00000000000000000000000000'

/** «15» → 1500 basis points; «12,5» → 1250. Null if it is not a percentage from 0,01 to 100. */
export function percentPoints(text: string): number | null {
  const clean = text.trim().replace(',', '.')
  if (!/^\d{1,3}(\.\d{1,2})?$/.test(clean)) return null
  const points = Math.round(Number(clean) * 100)
  return points >= 1 && points <= 10_000 ? points : null
}

/** «15 %», «$5.000», «Cortesía»: how a discount reads on the check. */
export function discountName(d: Pick<OrderDiscount, 'rule' | 'value'>): string {
  if (d.rule === 'comp') return 'Cortesía'
  if (d.rule === 'percent')
    return `${(d.value / 100).toLocaleString('es-CO', { maximumFractionDigits: 2 })} %`
  return pesos(d.value)
}

/** The permission a discount asks for: a comp is «Dar cortesías», the rest «Dar descuentos». */
export const discountPermission = (rule: OrderDiscount['rule']) =>
  rule === 'comp' ? 'comp' : 'apply_discount'

/** The reason, from the list or typed («Otro»). */
function Reason({
  reasons,
  reason,
  other,
  onChoose,
  onType,
}: {
  reasons: readonly string[]
  reason: string | null
  other: string
  onChoose: (r: string) => void
  onType: (t: string) => void
}) {
  return (
    <div className="flex flex-col gap-2">
      <span className="font-semibold">Motivo</span>
      <Group label="Motivo" className="flex flex-wrap gap-2">
        {reasons.map((m) => (
          <Option key={m} selected={reason === m} onChoose={() => onChoose(m)}>
            {m}
          </Option>
        ))}
        <Option selected={reason === 'other'} onChoose={() => onChoose('other')}>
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
          onChange={(e) => onType(e.target.value)}
        />
      )}
    </div>
  )
}

type Kind = 'percent' | 'value' | 'comp'

/** What the discount panel hands over: the choice, its reason and the PIN if one authorized it. */
export interface DiscountChoice {
  spec: DiscountSpec
  reason: string
  pin: string | null
}

/**
 * Give a discount (percentage or value, to a product or to the whole check) or a comp (units of a
 * product), with its reason. The amount is shown before giving it, computed as the hub will see it.
 */
export function DiscountPanel({
  order,
  lines,
  permissions,
  online,
  roundingMode,
  initialItemId = null,
  onClose,
  onApply,
  remote,
}: {
  order: OrderState
  lines: readonly CheckLine[]
  permissions: readonly string[]
  online: boolean
  /** The restaurant's rounding (DINERO.md): the preview is what gets saved. */
  roundingMode?: RoundingMode
  /** Opened from a product: it starts on it. */
  initialItemId?: string | null
  onClose: () => void
  onApply: (c: DiscountChoice) => Promise<void>
  remote?: (c: Omit<DiscountChoice, 'pin'>) => RemoteAsk
}) {
  const [target, setTarget] = useState<string>(initialItemId ?? 'order')
  const [kind, setKind] = useState<Kind>('percent')
  const [text, setText] = useState('')
  const [units, setUnits] = useState(1)
  const [reason, setReason] = useState<string | null>(null)
  const [other, setOther] = useState('')
  const [pin, setPin] = useState(noError)
  const [taken, setTaken] = useState(false)
  const [frozen, setFrozen] = useState(false)
  const line = lines.find((l) => l.id === target) ?? null
  // The product chosen left the check (voided or moved from another device): never the whole check.
  const gone = target !== 'order' && !line
  const effectiveKind: Kind = target === 'order' && kind === 'comp' ? 'percent' : kind
  const spec: DiscountSpec | null = (() => {
    if (gone) return null
    if (effectiveKind === 'comp')
      return line ? { scope: 'item', itemId: line.id, rule: 'comp', units } : null
    if (effectiveKind === 'percent') {
      const points = percentPoints(text)
      if (points === null) return null
      return line
        ? { scope: 'item', itemId: line.id, rule: 'percent', points }
        : { scope: 'order', rule: 'percent', points }
    }
    const value = digitsOnly(text)
    if (value <= 0) return null
    return line
      ? { scope: 'item', itemId: line.id, rule: 'value', pesos: value }
      : { scope: 'order', rule: 'value', pesos: value }
  })()
  const preview = spec ? discountData(order, spec, PREVIEW, roundingMode) : null
  const amount = preview?.ok ? preview.data.amounts.reduce((a, m) => a + m.amount, 0) : 0
  const m = finalReason(reason, other)
  const needed = discountPermission(effectiveKind)
  const withPermission = permissions.includes(needed)
  const ready = !!spec && !!preview?.ok && !!m
  const give = async (key: string | null) => {
    if (!spec || !m || !preview?.ok) return
    setTaken(true)
    try {
      await onApply({ spec, reason: m, pin: key })
    } catch (e) {
      setPin((p) => failure(e, p))
      setTaken(false)
    }
  }
  const what = effectiveKind === 'comp' ? 'la cortesía' : 'el descuento'
  return (
    <SidePanel
      opened
      title={effectiveKind === 'comp' ? 'Dar una cortesía' : 'Dar un descuento'}
      onClose={onClose}
      footer={
        <div className="flex flex-col gap-2">
          {withPermission && pin.error && (
            <p role="alert" className="text-alert-text">
              {pin.error}
            </p>
          )}
          {withPermission && !online && <p className="text-alert-text">{OFFLINE}</p>}
          <div className="flex gap-2">
            <Button large className="flex-1" onClick={onClose}>
              Volver
            </Button>
            {withPermission && (
              <Button
                variant="main"
                large
                className="flex-1"
                disabled={taken || !ready || !online}
                onClick={() => give(null)}
              >
                {taken
                  ? 'Guardando…'
                  : gone
                    ? 'Elige a qué'
                    : !spec || !preview?.ok
                      ? 'Escribe el valor'
                      : !m
                        ? 'Elige el motivo'
                        : `Dar ${what} de ${pesos(amount)}`}
              </Button>
            )}
          </div>
        </div>
      }
    >
      <fieldset disabled={frozen || taken} className="m-0 flex min-w-0 flex-col gap-5 border-0 p-0">
        <div className="flex flex-col gap-2">
          <span className="font-semibold">¿A qué?</span>
          <Group label="A qué" single className="flex flex-col gap-2">
            <Option
              radio
              shape="card"
              selected={target === 'order'}
              onChoose={() => setTarget('order')}
            >
              A toda la cuenta
            </Option>
            {lines.map((l) => (
              <Option
                key={l.id}
                radio
                shape="card"
                selected={target === l.id}
                detail={pesos(l.net)}
                onChoose={() => {
                  setTarget(l.id)
                  setUnits(1)
                }}
              >
                {`${l.quantity} × ${l.name}`}
              </Option>
            ))}
          </Group>
        </div>
        {gone && (
          <p role="alert" className="-mt-3 rounded-xl bg-alert-soft p-3 text-alert-text">
            Ese producto ya no está en la cuenta: elige otra vez a qué.
          </p>
        )}
        <Group label="Cómo" single className="grid grid-cols-3 gap-2">
          <Option
            radio
            shape="card"
            selected={effectiveKind === 'percent'}
            onChoose={() => setKind('percent')}
          >
            Porcentaje
          </Option>
          <Option
            radio
            shape="card"
            selected={effectiveKind === 'value'}
            onChoose={() => setKind('value')}
          >
            Valor
          </Option>
          <Option
            radio
            shape="card"
            selected={effectiveKind === 'comp'}
            disabled={!line}
            describedBy={!line ? 'comp-only-product' : undefined}
            onChoose={() => line && setKind('comp')}
          >
            Cortesía
          </Option>
        </Group>
        {!line && (
          <p id="comp-only-product" className="-mt-3 text-sm text-muted">
            La cortesía es de un producto: elígelo arriba.
          </p>
        )}
        {effectiveKind === 'comp' && line ? (
          <div className="flex items-center gap-3 rounded-2xl border border-divider bg-surface p-3">
            <span className="flex-1 font-semibold">¿Cuántas unidades?</span>
            <Button
              icon="minus"
              aria-label={`Una menos: quedan ${units - 1}`}
              disabled={units <= 1}
              onClick={() => setUnits(units - 1)}
            />
            <span className="figures w-8 text-center text-xl font-semibold">{units}</span>
            <Button
              icon="more"
              aria-label={`Una más: quedan ${units + 1}`}
              disabled={units >= line.quantity}
              onClick={() => setUnits(units + 1)}
            />
          </div>
        ) : (
          <div className="flex flex-col gap-2">
            {effectiveKind === 'percent' && (
              <Group label="Porcentajes rápidos" single className="grid grid-cols-3 gap-2">
                {QUICK_PERCENTS.map((q) => (
                  <Option key={q} radio selected={text === q} onChoose={() => setText(q)}>
                    {`${q} %`}
                  </Option>
                ))}
              </Group>
            )}
            <label>
              <span className="font-semibold">
                {effectiveKind === 'percent' ? 'Porcentaje (%)' : 'Valor (con impuestos)'}
              </span>
              <input
                inputMode={effectiveKind === 'percent' ? 'decimal' : 'numeric'}
                className={`${fieldClass} figures mt-1 min-h-14 text-2xl`}
                value={effectiveKind === 'value' ? withDots(digitsOnly(text)) : text}
                placeholder={effectiveKind === 'percent' ? '10' : '0'}
                onChange={(e) =>
                  setText(
                    effectiveKind === 'percent'
                      ? e.target.value.replace(/[^\d,.]/g, '').slice(0, 6)
                      : String(digitsOnly(e.target.value)),
                  )
                }
              />
            </label>
          </div>
        )}
        {spec && preview && (
          <p
            role="status"
            className={
              preview.ok
                ? 'rounded-xl bg-free-soft p-3 text-free-text'
                : 'rounded-xl bg-alert-soft p-3 text-alert-text'
            }
          >
            {preview.ok
              ? `${effectiveKind === 'comp' ? 'Cortesía' : 'Descuento'}: ${pesos(amount)}`
              : preview.reason}
          </p>
        )}
        <Reason
          reasons={effectiveKind === 'comp' ? COMP_REASONS : DISCOUNT_REASONS}
          reason={reason}
          other={other}
          onChoose={setReason}
          onType={setOther}
        />
      </fieldset>
      {!withPermission && (
        <div className="mt-5">
          <AuthorizeWithPin
            ready={ready}
            missing={
              effectiveKind === 'comp'
                ? 'Elige el producto, las unidades y el motivo; después, el PIN de quien autoriza.'
                : 'Escribe el valor y el motivo; después, el PIN de quien autoriza.'
            }
            online={online}
            status={pin}
            taken={taken}
            onPin={(key) => give(key)}
            remote={ready && spec && m && remote ? remote({ spec, reason: m }) : undefined}
            onWaitingRemote={setFrozen}
          />
        </div>
      )}
    </SidePanel>
  )
}

/**
 * The check's discounts and comps, each with what it takes off and its reason, and «Quitar». An
 * order discount stays fixed in pesos on the products it had (DINERO.md#descuentos): if more came
 * later (another table joined), it says so and «Reaplicar sobre todo» gives it again on everything.
 */
export function DiscountList({
  order,
  lines,
  canChange,
  canReapply = canChange,
  online,
  taken,
  onRemove,
  onReapply,
}: {
  order: OrderState
  lines: readonly CheckLine[]
  /** Whether the check can change (open, not split): otherwise only the list. */
  canChange: boolean
  /** Whether this session can give the discount again («Dar descuentos»). */
  canReapply?: boolean
  online: boolean
  taken: boolean
  onRemove: (d: OrderDiscount) => void
  onReapply: (d: OrderDiscount) => void
}) {
  const discounts = Object.values(order.discounts)
  if (discounts.length === 0) return null
  const nameOf = (d: OrderDiscount) => {
    if (d.scope === 'order') return 'Toda la cuenta'
    const id = Object.keys(d.amounts)[0]
    return (
      lines.find((l) => l.id === id)?.name ?? (id ? order.items[id]?.name : undefined) ?? 'Producto'
    )
  }
  return (
    <section id="descuentos" className="border-t border-divider p-4" aria-label="Descuentos">
      <h2 className="mb-2 font-semibold">Descuentos y cortesías</h2>
      <ul className="flex flex-col gap-3">
        {discounts.map((d) => {
          const outside = linesOutsideDiscount(order, d)
          return (
            <li key={d.id} className="flex flex-col gap-2">
              <span className="figures flex flex-wrap items-center justify-between gap-2">
                <span>
                  <span className="font-semibold">{`${discountName(d)} · ${nameOf(d)}`}</span>
                  {d.reason && <span className="block text-sm text-muted">{d.reason}</span>}
                </span>
                <span className="flex items-center gap-2">
                  {`-${pesos(discountAmount(d))}`}
                  {canChange && (
                    <Button
                      variant="ghost"
                      disabled={taken || !online}
                      aria-label={`Quitar ${discountName(d)} de ${nameOf(d)}`}
                      onClick={() => onRemove(d)}
                    >
                      Quitar
                    </Button>
                  )}
                </span>
              </span>
              {outside.length > 0 && d.rule !== 'comp' && (
                <div className="rounded-xl bg-progress-soft p-3 text-progress-text">
                  <p>
                    {`No cubre ${outside.length === 1 ? '1 producto que llegó' : `${outside.length} productos que llegaron`} después: ${outside.map((i) => i.name).join(', ')}.`}
                  </p>
                  {canChange && canReapply && (
                    <Button
                      className="mt-2"
                      disabled={taken || !online}
                      onClick={() => onReapply(d)}
                    >
                      {`Reaplicar ${discountName(d)} sobre todo`}
                    </Button>
                  )}
                  {canChange && !canReapply && (
                    <p className="mt-1 text-sm">
                      Para reaplicarlo, quítalo y dalo otra vez con el PIN de quien autoriza.
                    </p>
                  )}
                </div>
              )}
            </li>
          )
        })}
      </ul>
    </section>
  )
}

/** Remove a discount or a comp, with a reason; without the permission, the supervisor's PIN. */
export function RemoveDiscountPanel({
  discount,
  withPermission,
  online,
  onClose,
  onRemove,
  remote,
}: {
  discount: OrderDiscount
  withPermission: boolean
  online: boolean
  onClose: () => void
  onRemove: (d: { reason: string; pin: string | null }) => Promise<void>
  remote?: (d: { reason: string }) => RemoteAsk
}) {
  const [reason, setReason] = useState<string | null>(null)
  const [other, setOther] = useState('')
  const [pin, setPin] = useState(noError)
  const [taken, setTaken] = useState(false)
  const [frozen, setFrozen] = useState(false)
  const m = finalReason(reason, other)
  const remove = async (key: string | null) => {
    if (!m) return
    setTaken(true)
    try {
      await onRemove({ reason: m, pin: key })
    } catch (e) {
      setPin((p) => failure(e, p))
      setTaken(false)
    }
  }
  const what = discount.rule === 'comp' ? 'la cortesía' : 'el descuento'
  return (
    <SidePanel
      opened
      title={`Quitar ${what}`}
      onClose={onClose}
      footer={
        <div className="flex flex-col gap-2">
          {withPermission && pin.error && (
            <p role="alert" className="text-alert-text">
              {pin.error}
            </p>
          )}
          {withPermission && !online && <p className="text-alert-text">{OFFLINE}</p>}
          <div className="flex gap-2">
            <Button large className="flex-1" onClick={onClose}>
              Volver
            </Button>
            {withPermission && (
              <Button
                variant="danger"
                large
                className="flex-1"
                disabled={taken || !m || !online}
                onClick={() => remove(null)}
              >
                {taken ? 'Quitando…' : m ? `Quitar ${what}` : 'Elige el motivo'}
              </Button>
            )}
          </div>
        </div>
      }
    >
      <div className="flex flex-col gap-5">
        <p>
          {`${discountName(discount)}: la cuenta vuelve a cobrar ${pesos(discountAmount(discount))}. Queda registrado quién lo quitó y por qué.`}
        </p>
        <fieldset disabled={frozen} className="m-0 min-w-0 border-0 p-0">
          <Reason
            reasons={REMOVE_REASONS}
            reason={reason}
            other={other}
            onChoose={setReason}
            onType={setOther}
          />
        </fieldset>
        {!withPermission && (
          <AuthorizeWithPin
            ready={!!m}
            missing="Elige el motivo y después pásale el equipo a quien autoriza para su PIN."
            online={online}
            status={pin}
            taken={taken}
            onPin={(key) => remove(key)}
            remote={m && remote ? remote({ reason: m }) : undefined}
            onWaitingRemote={setFrozen}
          />
        )}
      </div>
    </SidePanel>
  )
}

/** Reopen a closed check to correct it (`OrderReopened`), with a reason. */
export function ReopenPanel({
  title,
  taken,
  onClose,
  onReopen,
}: {
  title: string
  taken: boolean
  onClose: () => void
  onReopen: (reason: string) => void
}) {
  const [reason, setReason] = useState<string | null>(null)
  const [other, setOther] = useState('')
  const m = finalReason(reason, other)
  return (
    <SidePanel
      opened
      title={`Reabrir la cuenta de ${theTable(title)}`}
      onClose={onClose}
      footer={
        <Button
          variant="main"
          large
          className="w-full"
          disabled={!m || taken}
          onClick={() => m && onReopen(m)}
        >
          {taken ? 'Reabriendo…' : m ? 'Sí, reabrir la cuenta' : 'Elige el motivo'}
        </Button>
      }
    >
      <div className="flex flex-col gap-4">
        <p>
          La cuenta vuelve a quedar abierta para corregirla: anular un pago, devolver dinero o
          cobrar lo que faltó. Cuando el saldo quede en $0, ciérrala otra vez.
        </p>
        <Reason
          reasons={REOPEN_REASONS}
          reason={reason}
          other={other}
          onChoose={setReason}
          onType={setOther}
        />
      </div>
    </SidePanel>
  )
}

/** What is left to refund of a payment: of the sale and of the tip (DINERO.md: refund caps). */
export function refundable(p: Payment) {
  return { sale: p.amount - p.refundedSale, tip: p.tip - p.refundedTip }
}

/**
 * Give back part of a payment by the same method (`RefundRecorded`): how much of the sale and how
 * much of the tip, with a reason. The sale refunded goes back to the balance: void, discount or
 * charge again what was returned so the check can close.
 */
export function RefundPanel({
  payment,
  methodName,
  tipPool = null,
  taken,
  onClose,
  onRefund,
}: {
  payment: Payment
  /** «efectivo», «Nequi»: the method it goes back by. */
  methodName: string
  /** The tip pool now (from the hub); null: not known. */
  tipPool?: number | null
  taken: boolean
  onClose: () => void
  onRefund: (d: { sale: number; tip: number; reason: string }) => void
}) {
  const left = refundable(payment)
  const [sale, setSale] = useState(0)
  const [tip, setTip] = useState(0)
  const [reason, setReason] = useState<string | null>(null)
  const [other, setOther] = useState('')
  const m = finalReason(reason, other)
  // The whole sale of a cash payment with rounding is voided instead: the adjustment goes back too.
  const useVoid =
    payment.roundingAdjustment !== 0 &&
    payment.refundedSale + sale >= payment.amount + Math.min(0, payment.roundingAdjustment)
  const tooMuch = sale > left.sale || tip > left.tip
  const ready = sale + tip > 0 && !tooMuch && !useVoid && !!m
  // Money goes out: one more touch to confirm it, as with the register's movements.
  const [confirming, setConfirming] = useState(false)
  const total = pesos(sale + tip)
  return (
    <SidePanel
      opened
      title="Devolver dinero"
      onClose={onClose}
      footer={
        confirming && ready ? (
          <div className="flex flex-col gap-2">
            <p className="font-semibold">{`¿Devolver ${total} en ${methodName}?`}</p>
            <div className="flex gap-2">
              <Button
                large
                className="flex-1"
                disabled={taken}
                onClick={() => setConfirming(false)}
              >
                Volver
              </Button>
              <Button
                variant="danger"
                large
                className="flex-1"
                disabled={taken}
                onClick={() => m && onRefund({ sale, tip, reason: m })}
              >
                {taken ? 'Devolviendo…' : `Sí, devolver ${total}`}
              </Button>
            </div>
          </div>
        ) : (
          <Button
            variant="danger"
            large
            className="w-full"
            disabled={!ready || taken}
            onClick={() => setConfirming(true)}
          >
            {sale + tip === 0
              ? 'Escribe cuánto'
              : !m && !tooMuch && !useVoid
                ? 'Elige el motivo'
                : `Devolver ${total} en ${methodName}`}
          </Button>
        )
      }
    >
      <div className="flex flex-col gap-4">
        <p className="text-muted">
          {`Se devuelve por el mismo medio del pago (${methodName}). Puedes devolver hasta ${pesos(left.sale)} de la venta${left.tip > 0 ? ` y ${pesos(left.tip)} de propina` : ''}.`}
        </p>
        <label>
          <span className="font-semibold">De la venta</span>
          <input
            inputMode="numeric"
            className={`${fieldClass} figures mt-1 min-h-14 text-2xl`}
            value={withDots(sale)}
            placeholder="0"
            // biome-ignore lint/a11y/noAutofocus: the panel opens to type the amount
            autoFocus
            onChange={(e) => setSale(digitsOnly(e.target.value))}
          />
        </label>
        {left.tip > 0 && (
          <label>
            <span className="font-semibold">De la propina</span>
            <input
              inputMode="numeric"
              className={`${fieldClass} figures mt-1`}
              value={withDots(tip)}
              placeholder="0"
              onChange={(e) => setTip(digitsOnly(e.target.value))}
            />
          </label>
        )}
        {tooMuch && (
          <p className="rounded-xl bg-alert-soft p-3 text-alert-text">
            Es más de lo que queda de ese pago.
          </p>
        )}
        {/* Allowed (the customer gets it back), but the pool goes below zero: say so first. */}
        {tip > 0 && !tooMuch && tipPool !== null && tip > tipPool && (
          <p role="alert" className="rounded-xl bg-alert-soft p-3 text-alert-text">
            {`Esa propina ya se repartió: el fondo de propinas quedará en ${pesos(tipPool - tip)}. No se podrá pagar más propina hasta que entren propinas que lo cubran.`}
          </p>
        )}
        {useVoid && (
          <p className="rounded-xl bg-alert-soft p-3 text-alert-text">
            Para devolver toda la venta de este pago, anúlalo: así también se devuelve el redondeo.
          </p>
        )}
        {sale > 0 && !tooMuch && !useVoid && (
          <p className="rounded-xl bg-progress-soft p-3 text-progress-text">
            {`Lo devuelto de la venta (${pesos(sale)}) vuelve a quedar por cobrar. Después, cóbralo o descuéntalo para cerrar la cuenta.`}
          </p>
        )}
        <Reason
          reasons={REFUND_REASONS}
          reason={reason}
          other={other}
          onChoose={setReason}
          onType={setOther}
        />
      </div>
    </SidePanel>
  )
}
