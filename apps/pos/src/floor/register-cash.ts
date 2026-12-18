import {
  CardProvider,
  METHOD_NAME,
  type OrderState,
  orderTotals,
  type PaymentMethod,
  rebuild,
} from '@pos/core'
import { type Catalog, type LocalEvent, ordersOf } from '@pos/sync'
import { isCurrent } from '@pos/sync/views'
import { orderKeyOf } from './checks'
import type { EarlierClose, HeldPayment, RegisterConfig } from './engine'

// What the register screen computes beyond the reconciliation (task «Caja y dinero»): the card
// close split by provider and by the day's earlier shifts, the count draft, the closed checks of
// the shift and the order of the methods at checkout. Pure functions, tested apart.

// ── Card terminal close: several providers and several shifts in a day ───────

/** The card terminal providers, as the close names them. */
export const PROVIDER_NAME: Record<string, string> = {
  bold: 'Bold',
  redeban: 'Redeban',
  credibanco: 'Credibanco',
  other: 'Otro proveedor',
}

/**
 * The providers of the restaurant's card terminals, in the order they first appear (an unknown
 * one counts as «other»).
 */
export const cardProviders = (catalog: Catalog | null): CardProvider[] => [
  ...new Set(
    (catalog?.cardTerminals ?? []).map((d) => {
      const p = CardProvider.safeParse(d.provider)
      return p.success ? p.data : 'other'
    }),
  ),
]

/** The report key of a provider's field (`card:bold`). */
export const providerKey = (provider: string) => `card:${provider}`

/**
 * What the day's earlier shifts already reported of the card: in total and per provider. A close
 * without a breakdown per provider goes in `unsplit` (it cannot be split among providers).
 */
export function earlierCard(earlier: readonly EarlierClose[]): {
  total: number
  byProvider: Record<string, number>
  unsplit: number
} {
  let total = 0
  let unsplit = 0
  const byProvider: Record<string, number> = {}
  for (const close of earlier)
    for (const o of close.others) {
      if (o.method !== 'card') continue
      total += o.reported
      if (o.providers && o.providers.length > 0)
        for (const p of o.providers)
          byProvider[p.provider] = (byProvider[p.provider] ?? 0) + p.reported
      else unsplit += o.reported
    }
  return { total, byProvider, unsplit }
}

/** A value that can be negative (a method with only refunds): «-5.000» → -5000. */
const signedOf = (text: string) => {
  const digits = Number(text.replace(/\D/g, '') || 0)
  return (text.trim().startsWith('-') ? -1 : 1) * digits || 0
}

/**
 * What this shift reports of the card: the terminal close is of the whole day (Bold, Redeban), so
 * what the day's earlier shifts already reported is subtracted. With several providers, one field
 * per provider; the breakdown goes in the count only if it adds up to what is reported (an earlier
 * close without breakdown cannot be split, then it goes without it).
 */
export function cardReport(
  reports: Record<string, string>,
  providers: readonly CardProvider[],
  earlier: readonly EarlierClose[],
  cardKey = 'card',
): {
  /** What the closes typed say (the whole day). */
  typed: number
  /** What earlier shifts of today reported. */
  before: number
  reported: number
  providers?: { provider: CardProvider; reported: number }[]
} {
  const prior = earlierCard(earlier)
  if (providers.length <= 1) {
    const typed = signedOf(reports[cardKey] ?? '')
    return { typed, before: prior.total, reported: typed - prior.total }
  }
  const lines = providers.map((p) => {
    const typed = signedOf(reports[providerKey(p)] ?? '')
    return { provider: p, typed, reported: typed - (prior.byProvider[p] ?? 0) }
  })
  const typed = lines.reduce((a, l) => a + l.typed, 0)
  const reported = typed - prior.total
  // What earlier shifts reported of a provider no longer configured, or without breakdown.
  const split = lines.reduce((a, l) => a + l.reported, 0) === reported
  return {
    typed,
    before: prior.total,
    reported,
    ...(split
      ? { providers: lines.map((l) => ({ provider: l.provider, reported: l.reported })) }
      : {}),
  }
}

/** Whether a card provider field (or the card field) is still empty. */
export const cardEntered = (
  reports: Record<string, string>,
  providers: readonly string[],
  cardKey = 'card',
) =>
  providers.length <= 1
    ? (reports[cardKey] ?? '').trim().length > 0
    : providers.every((p) => (reports[providerKey(p)] ?? '').trim().length > 0)

// ── Count draft ────────────────────────────────────────────────────────────

/** What was typed in a count not yet saved: it survives leaving the screen or reloading. */
export interface CountDraft {
  quantities: Record<string, number>
  reports: Record<string, string>
}

const draftKey = (shiftId: string) => `faro.cash-count-draft.${shiftId}`

type DraftStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

const storageOf = (): DraftStorage | null => {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return null
  }
}

/** The draft of the count of that shift, if one was left. */
export function loadCountDraft(shiftId: string, storage = storageOf()): CountDraft | null {
  try {
    const raw = storage?.getItem(draftKey(shiftId))
    if (!raw) return null
    const d = JSON.parse(raw) as Partial<CountDraft>
    const quantities: Record<string, number> = {}
    for (const [k, v] of Object.entries(d.quantities ?? {}))
      if (Number.isSafeInteger(v) && v > 0) quantities[k] = v
    const reports: Record<string, string> = {}
    for (const [k, v] of Object.entries(d.reports ?? {}))
      if (typeof v === 'string') reports[k] = v.slice(0, 13)
    return { quantities, reports }
  } catch {
    return null
  }
}

/** Saves what was typed; with nothing typed, it is cleared. */
export function saveCountDraft(shiftId: string, draft: CountDraft, storage = storageOf()) {
  try {
    const empty =
      Object.values(draft.quantities).every((v) => !v) &&
      Object.values(draft.reports).every((v) => !v.trim())
    if (empty) storage?.removeItem(draftKey(shiftId))
    else storage?.setItem(draftKey(shiftId), JSON.stringify(draft))
  } catch {
    // Without storage (private mode, full) the count stays only on screen.
  }
}

export function clearCountDraft(shiftId: string, storage = storageOf()) {
  try {
    storage?.removeItem(draftKey(shiftId))
  } catch {
    // Nothing to clear.
  }
}

// ── Closed checks of the shift ──────────────────────────────────────────────

/** A check closed with payments of this shift: it can be reopened to correct it or refund. */
export interface ClosedCheck {
  orderId: string
  tableId: string | null
  mergedTables: string[]
  dayNumber: number | null
  total: number
  closedAt: string
}

/**
 * The orders that had a payment of this shift and are closed now, newest first (at most `limit`).
 * Rebuilt from the events saved here, like the open ones.
 */
export function closedChecksOfShift(
  locals: readonly LocalEvent[],
  shiftId: string,
  limit = 20,
): ClosedCheck[] {
  const ids = new Set<string>()
  for (const l of locals) {
    if (!isCurrent(l) || l.event.unapplied) continue
    const e = l.event
    if (e.type === 'PaymentRecorded' && e.data.register_shift_id === shiftId)
      ids.add(e.aggregate_id)
  }
  if (ids.size === 0) return []
  const byOrder = new Map<string, LocalEvent['event'][]>()
  for (const l of locals) {
    if (!isCurrent(l) || l.event.aggregate_type !== 'order') continue
    for (const id of ordersOf(l.event))
      if (ids.has(id)) byOrder.set(id, [...(byOrder.get(id) ?? []), l.event])
  }
  const list: ClosedCheck[] = []
  for (const [id, events] of byOrder) {
    const status: OrderState | null = rebuild(events, id)
    if (status?.status !== 'closed' || !status.closedAt) continue
    list.push({
      orderId: id,
      tableId: status.tableId,
      mergedTables: status.mergedTables,
      dayNumber: status.dayNumber,
      total: orderTotals(status).net,
      closedAt: status.closedAt,
    })
  }
  return list.sort((a, b) => b.closedAt.localeCompare(a.closedAt)).slice(0, limit)
}

// ── Held payments ───────────────────────────────────────────────────────────

const HELD_TYPE: Record<HeldPayment['type'], string> = {
  PaymentRecorded: 'Pago',
  PaymentVoided: 'Anulación de pago',
  RefundRecorded: 'Devolución',
}

/** Why the hub kept it apart, in words. */
const HELD_REASON: Record<string, string> = {
  no_session: 'la sesión ya no existía',
  foreign_session: 'la sesión era de otro equipo',
  session_closed: 'la sesión estaba cerrada',
  user_inactive: 'el usuario estaba archivado',
  user_blocked: 'el usuario estaba bloqueado',
  no_permission: 'no tenía permiso',
  register_only: 'no venía de un equipo de caja',
  revoked_device: 'el equipo fue retirado',
  revoked_token: 'el equipo fue retirado',
  no_shift: 'la caja no tenía turno abierto',
  other_register_shift: 'era de otra caja',
  payment_exceeds_balance: 'superaba lo que faltaba',
  method_not_enabled: 'el medio no estaba habilitado',
}

/** «Pago · Efectivo · $40.000 · en cuarentena, por revisar (el equipo fue retirado)». */
export function heldPaymentText(h: HeldPayment, pesos: (n: number) => string): string {
  const method =
    h.method && h.method in METHOD_NAME ? METHOD_NAME[h.method as PaymentMethod] : h.method
  const state = h.kind === 'quarantined' ? 'en cuarentena, por revisar' : 'rechazado'
  const why = HELD_REASON[h.reason]
  return [HELD_TYPE[h.type], method, pesos(h.amount + h.tip), `${state}${why ? ` (${why})` : ''}`]
    .filter(Boolean)
    .join(' · ')
}

// ── Order of the methods at checkout ────────────────────────────────────────

/** A method in the checkout order list of «Caja y pagos». */
export interface OrderedMethod {
  key: string
  name: string
}

/**
 * The enabled methods (the card once, as «Tarjeta») and the active custom ones, in the order the
 * restaurant chose (`checkout_order`); what is not in it goes after, as it comes.
 */
export function orderedMethods(config: RegisterConfig): OrderedMethod[] {
  const natural: OrderedMethod[] = [
    ...config.payment_methods.map((m) => ({
      key: orderKeyOf({ method: m, customMethodId: null }),
      name: m === 'card' ? 'Tarjeta crédito y débito' : METHOD_NAME[m],
    })),
    ...config.custom_methods
      .filter((m) => m.active && m.id)
      .map((m) => ({ key: m.id as string, name: m.name })),
  ]
  const order = config.checkout_order ?? []
  const rank = (k: string) => {
    const i = order.indexOf(k)
    return i === -1 ? order.length : i
  }
  return natural
    .map((m, i) => ({ m, i }))
    .sort((a, b) => rank(a.m.key) - rank(b.m.key) || a.i - b.i)
    .map(({ m }) => m)
}

/** The keys with the one at `index` moved one place up (-1) or down (+1). */
export function moved(keys: readonly string[], index: number, by: -1 | 1): string[] {
  const target = index + by
  if (index < 0 || index >= keys.length || target < 0 || target >= keys.length) return [...keys]
  const next = [...keys]
  const [k] = next.splice(index, 1)
  next.splice(target, 0, k as string)
  return next
}
