import { type ApplicableEvent, METHOD_NAME, type OrderState } from '@pos/core'
import type { Catalog } from '@pos/sync'
import { pesos } from '../ui/format'
import { methodInSentence, rulesOf } from './checks'
import { reasonInWords } from './engine'
import { CHANNELS } from './order'
import { ofOrder, orderName, toOrder, unappliedText } from './unapplied'

// «Para revisar» (closing of phase 1, docs/SYNC.md#rechazos-cuarentena-y-conflictos): what the
// register PC saved as a conflict, put aside (quarantine) or did not take (rejected), told in
// restaurant words: what happened, why, and what to do. Nothing here changes an order or its money:
// a conflict is marked as reviewed, an event in quarantine that moves no money is discarded, and the
// money that was put aside is explained at the register close (docs/DINERO.md).

/** What every entry carries (`POST /api/review` of the hub). */
export interface ReviewEntry {
  event_id: string
  type: string | null
  order_id: string | null
  order: OrderState | null
  /** Without an order the PC took: where its opening (also put aside) said it was. */
  opened?: { table_id: string | null; channel: string | null } | null
  /** The event as the PC keeps it: a rejected one may not even be a valid event. */
  event: unknown
  user_name: string | null
  device_name: string | null
  at: string
}

export interface ReviewConflict extends ReviewEntry {
  id: string
  conflict: string
  description: string
  unapplied: boolean
  reviewed: { at: string; by: string | null } | null
}

export interface ReviewQuarantine extends ReviewEntry {
  reason: string
  money: boolean
  resolved: { at: string; by: string | null; resolution: string } | null
}

export interface ReviewRejection extends ReviewEntry {
  reason: string
  /** Money the register close already settled: recorded again on the shift, or discarded. */
  resolved?: { at: string; by: string | null; resolution: string } | null
}

export interface Review {
  conflicts: ReviewConflict[]
  quarantined: ReviewQuarantine[]
  rejected: ReviewRejection[]
  pending: number
  can_discard: boolean
}

/** How an entry is told: what happened, why, and what to do (each a sentence or `null`). */
export interface ReviewText {
  what: string
  why: string
  todo: string | null
}

type Fields = Record<string, unknown>
const fieldsOf = (event: unknown): Fields =>
  event && typeof event === 'object' ? (event as Fields) : {}
const dataOf = (event: unknown): Fields => fieldsOf(fieldsOf(event).data)
const num = (v: unknown) => (typeof v === 'number' && Number.isSafeInteger(v) ? v : 0)
const text = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null)

/**
 * «la Mesa 12»: the order of an entry; without one the PC took, the table or channel its opening
 * (put aside too) said, so two such orders are not both «el pedido».
 */
export function placeOf(entry: ReviewEntry, catalog: Catalog | null): string {
  if (entry.order || !entry.opened) return orderName(entry.order, catalog)
  const { table_id, channel } = entry.opened
  const table = table_id ? catalog?.tables.find((m) => m.id === table_id)?.name : undefined
  if (table) return `la Mesa ${table}`
  const name =
    channel && Object.hasOwn(CHANNELS, channel) ? CHANNELS[channel as keyof typeof CHANNELS] : null
  return name ? `el pedido ${name}` : 'el pedido'
}

/** «Agregar 2 Tagliata a la Mesa 12»: the change the event wanted, from whatever it carries. */
export function changeOf(entry: ReviewEntry, catalog: Catalog | null): string {
  const event = fieldsOf(entry.event)
  const d = dataOf(entry.event)
  const order = entry.order
  const place = placeOf(entry, catalog)
  const item = (id: unknown) =>
    (typeof id === 'string' && order && Object.hasOwn(order.items, id)
      ? order.items[id]?.name
      : undefined) ?? 'un producto'
  const rules = rulesOf(catalog)
  const method = (m: unknown, custom: unknown) =>
    typeof m === 'string' && Object.hasOwn(METHOD_NAME, m)
      ? methodInSentence(
          m as Parameters<typeof methodInSentence>[0],
          typeof custom === 'string' ? custom : null,
          rules,
        )
      : 'un medio de pago'
  switch (entry.type ?? text(event.type)) {
    case 'OrderOpened':
      return `Abrir ${place}`
    case 'ItemAdded':
      return `Agregar ${num(d.quantity) || 1} ${text(d.name) ?? 'producto'} ${toOrder(place)}`
    case 'ItemChanged':
      return `Cambiar ${item(d.item_id)} en ${place}`
    case 'ItemRemoved':
      return `Quitar ${item(d.item_id)} ${ofOrder(place)}`
    case 'ItemVoided':
      return `Anular ${num(d.quantity) || 1} ${item(d.item_id)} en ${place}`
    case 'ItemsSent':
      return `Enviar a cocina lo ${ofOrder(place)}`
    case 'ItemsMoved':
      return `Pasar productos ${ofOrder(place)} a otra mesa`
    case 'OrderMovedTable':
      return `Cambiar de mesa ${place}`
    case 'TablesMerged':
    case 'OrdersMerged':
      return `Juntar ${place} con otra mesa`
    case 'DiscountApplied':
      return `Dar un descuento en ${place}`
    case 'DiscountRemoved':
      return `Quitar un descuento en ${place}`
    case 'PaymentRecorded':
      return `Cobro de ${pesos(num(d.amount) + num(d.rounding_adjustment) + num(d.tip))} en ${method(d.method, d.custom_method_id)} ${ofOrder(place)}`
    case 'PaymentVoided': {
      const p =
        typeof d.payment_id === 'string' && order && Object.hasOwn(order.payments, d.payment_id)
          ? order.payments[d.payment_id]
          : undefined
      return p
        ? `Anular el pago de ${pesos(p.amount + p.roundingAdjustment + p.tip)} en ${method(p.method, p.customMethodId)} ${ofOrder(place)}`
        : `Anular un pago ${ofOrder(place)}`
    }
    case 'RefundRecorded':
      return `Devolver ${pesos(num(d.sale_amount) + num(d.tip_amount))} ${ofOrder(place)}`
    case 'OrderClosed':
      return `Cerrar la cuenta ${ofOrder(place)}`
    case 'OrderReopened':
      return `Reabrir la cuenta ${ofOrder(place)}`
    case 'OrderCanceled':
      return `Cancelar ${place}`
    case 'ProductSoldOut':
    case 'ProductAvailable':
      return 'Cambiar si un producto está agotado'
    case 'TableMarkedDirty':
    case 'TableCleaned':
    case 'TableReserved':
    case 'TableReservationCanceled':
      return 'Cambiar el estado de una mesa'
    case 'ShiftOpened':
    case 'ShiftClosed':
    case 'CashCountRecorded':
      return 'Abrir, contar o cerrar la caja'
    case 'CashMovementRecorded':
    case 'CashMovementVoided':
    case 'CashDrawerOpened':
      return 'Un movimiento de efectivo de la caja'
    default:
      return event.aggregate_type === 'order' || order
        ? `Un cambio en ${place}`
        : 'Un cambio de un equipo'
  }
}

/** Who did it, from which device and when: «Ana · Celular de Ana · 18 dic., 8:40 p. m.». */
export function whoAndWhen(entry: ReviewEntry): string {
  const when = new Date(entry.at)
  const at = Number.isNaN(when.getTime())
    ? null
    : when.toLocaleString('es-CO', {
        day: 'numeric',
        month: 'short',
        hour: 'numeric',
        minute: '2-digit',
      })
  return [entry.user_name, entry.device_name, at].filter(Boolean).join(' · ')
}

/** What a conflict's description says after its first sentence («. Revisa también el precio: …»). */
function alsoOf(description: string): string {
  const at = description.indexOf('. ')
  const rest = at < 0 ? '' : description.slice(at + 2).trim()
  if (!rest) return ''
  return ` ${rest.charAt(0).toUpperCase()}${rest.slice(1)}${/[.!?]$/.test(rest) ? '' : '.'}`
}

/** A conflict: saved, but a device that was not up to date sent it. */
export function conflictText(c: ReviewConflict, catalog: Catalog | null): ReviewText {
  const what = changeOf(c, catalog)
  const place = orderName(c.order, catalog)
  // Saved without applying: the device already told whoever did it; the same words here.
  if (c.unapplied && c.event)
    return {
      what,
      why: 'Se guardó pero no se aplicó: no cambió la cuenta y su dinero no cuenta en la caja.',
      todo: unappliedText(c.event as ApplicableEvent, {
        catalog,
        order: c.order,
        conflict: c.conflict,
      }),
    }
  // The hub keeps one conflict per event: a second problem (a price that does not match, two
  // orders on the table) goes after the first sentence of its description, and must be seen.
  const also = alsoOf(c.description)
  switch (c.conflict) {
    case 'duplicate_table':
      return {
        what,
        why: `Dos equipos abrieron la misma mesa sin verse (uno estaba sin conexión): quedaron dos pedidos en esa mesa.${also}`,
        todo:
          c.order?.status === 'open'
            ? 'Abre la mesa y, en «Mesa y pedido», usa «Juntar con otra mesa» para dejarlos en una sola cuenta.'
            : c.order
              ? 'Ya no está abierta: no hay que hacer nada.'
              : 'El PC de caja no encuentra ese pedido: revisa la mesa en el salón y, si quedaron dos pedidos, júntalos.',
      }
    case 'table_locked':
      return {
        what,
        why: `Un mesero cambió la mesa de otro mesero sin estar al día. El cambio quedó hecho.${also}`,
        todo: `Revisa con los dos meseros que ${place} esté bien.`,
      }
    case 'item_moved':
      return {
        what,
        why: 'Ese producto ya lo habían pasado a otra mesa: se aplicó donde estaba.',
        todo: 'No hay que hacer nada.',
      }
    case 'price_mismatch':
      return {
        what,
        why: `El precio con el que se pidió no es el de la carta en ese momento (un equipo con la carta vieja). ${c.description}`,
        todo: `Revisa ${place} antes de cobrar. Si el precio quedó mal, corrígelo con un descuento o avisa al administrador.`,
      }
    case 'order_closed':
      return {
        what,
        why: 'Llegó cuando la cuenta ya estaba cerrada: el PC de caja lo pasó a un pedido aparte para no perderlo.',
        todo: 'Busca ese pedido aparte en el salón y cóbralo o anúlalo.',
      }
    case 'unknown_table':
    case 'table_archived':
      return {
        what,
        why: 'Esa mesa ya no está en el plano.',
        todo: `Revisa ${place} y pásala a una mesa del plano si sigue abierta.`,
      }
    default:
      return {
        what,
        why: `Otro equipo cambió la cuenta antes. ${c.description}`,
        todo: `Revisa ${place}.`,
      }
  }
}

/** Why the register PC put it aside, in words. */
const QUARANTINE_REASON: Record<string, string> = {
  revoked_device: 'Llegó de un equipo que ya se retiró, y se hizo antes de retirarlo.',
  unknown_session:
    'Llegó con una sesión que el PC de caja ya no conoce (por ejemplo, después de reinstalarlo o restaurarlo).',
  password_changed: 'Se hizo antes de que esa persona cambiara su contraseña.',
  user_archived: 'Se hizo antes de que archivaran a esa persona.',
  user_blocked: 'Se hizo antes de que bloquearan a esa persona.',
  permissions_changed: 'Se hizo antes de que le cambiaran los permisos a esa persona.',
  must_change_password: 'Esa persona debía cambiar su contraseña temporal antes de seguir.',
}

/**
 * «Registrado en la caja por Ana» or «Descartado por Ana»: how something put aside was settled. A
 * payment recorded again at the register close (`accepted`) counts; anything else was discarded.
 */
export function settledLabel(resolved: { by: string | null; resolution: string }): string {
  const by = resolved.by ? ` por ${resolved.by}` : ''
  return resolved.resolution === 'accepted' ? `Registrado en la caja${by}` : `Descartado${by}`
}

/** An event in quarantine: never applied, waiting for someone to look at it. */
export function quarantineText(q: ReviewQuarantine, catalog: Catalog | null): ReviewText {
  const reason =
    (Object.hasOwn(QUARANTINE_REASON, q.reason) ? QUARANTINE_REASON[q.reason] : null) ??
    'El PC de caja no pudo comprobar quién lo hizo.'
  return {
    what: changeOf(q, catalog),
    why:
      q.resolved?.resolution === 'accepted'
        ? `${reason} Por eso no se aplicó tal cual: al cerrar la caja lo registraron de nuevo y ya cuenta en la caja.`
        : `${reason} Por eso no se aplicó.`,
    todo: q.money
      ? 'Ese dinero se revisa al cerrar la caja: allí se explica qué pasó con él.'
      : 'Si todavía hace falta, hazlo otra vez desde un equipo de ahora (por ejemplo, vuelve a agregar el producto). Luego descártalo aquí.',
  }
}

/** Something the register PC did not take: the device that sent it already said so. */
export function rejectionText(r: ReviewRejection, catalog: Catalog | null): ReviewText {
  const why = `No se aceptó: ${lowerFirst(reasonInWords(r.reason))}`
  // Settled at the register close: it needs nothing more, and repeating it would charge it twice.
  if (r.resolved)
    return {
      what: changeOf(r, catalog),
      why:
        r.resolved.resolution === 'accepted'
          ? `${why} Al cerrar la caja lo registraron de nuevo: ya cuenta en la caja.`
          : `${why} Al cerrar la caja lo descartaron: no cuenta en la caja.`,
      todo: null,
    }
  return {
    what: changeOf(r, catalog),
    why,
    todo: 'No cambió nada. Si todavía hacía falta, hay que hacerlo otra vez.',
  }
}

const lowerFirst = (s: string) => (s ? s[0]?.toLowerCase() + s.slice(1) : s)

/** What is waiting for someone, in the order the screen shows it: newest first. */
export const pendingOf = (r: Review) => ({
  conflicts: r.conflicts.filter((c) => c.reviewed === null),
  quarantined: r.quarantined.filter((q) => q.resolved === null),
})

/** What is already settled (reviewed or discarded) in the last days. */
export const settledOf = (r: Review) => ({
  conflicts: r.conflicts.filter((c) => c.reviewed !== null),
  quarantined: r.quarantined.filter((q) => q.resolved !== null),
})
