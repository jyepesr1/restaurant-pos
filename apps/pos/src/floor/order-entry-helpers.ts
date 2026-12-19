import type { OrderItem } from '@pos/core'
import type { Catalog } from '@pos/sync'
import type { JoinOption } from './OrderActions'
import { type CHANNELS, tableLabel, whyNotJoin } from './order'
import { currentItems, occupiesTable, unsentChangeCount, type VisibleOrder } from './projection'

// The order screen's pure parts (OrderEntry.tsx): constants, words, and the lists it computes from
// the orders on this device.

/** Units (not lines) of some items: 2 Aperol on one line are 2. */
export const unitsOf = (items: readonly OrderItem[]) =>
  items.reduce((n, i) => n + i.quantity - i.voidedQuantity, 0)

/** What is in the kitchen and the waiter can mark as delivered (ADR-015). */
export const IN_KITCHEN = new Set(['sent', 'in_preparation', 'ready'])

export const STATUS_TEXT: Record<string, string> = {
  pending: 'sin enviar',
  held: 'retenido',
  sent: 'en cocina',
  in_preparation: 'en preparación',
  ready: 'listo para llevar',
  served: 'entregado',
}

export type Channel = 'dine_in' | keyof typeof CHANNELS
/** The most a line can hold from the screen (the schema allows up to 999). */
export const MAX_PER_LINE = 99

export const FAVORITES = '__favorites'
export const MORE_ORDERS = '__more'
export const MAX_RESULTS = 40

export const guestName = (c: number | null) => (c === null ? 'Mesa' : `P${c}`)
export const guestLabel = (c: number | null) =>
  c === null ? 'Mesa, para todos' : `P${c}, persona ${c}`
export const peopleFor = (guests: number) => [
  null,
  ...Array.from({ length: guests }, (_, i) => i + 1),
]
/** What gets tapped most when seating a table; more than 6 is raised with + in the order. */
export const QUICK_GUEST_COUNTS = [1, 2, 3, 4, 5, 6]
export const MANY_GUEST_COUNTS = Array.from({ length: 14 }, (_, i) => i + 7)

/** «1 cambio», «3 cambios». */
export const changesText = (n: number) => `${n} ${n === 1 ? 'cambio' : 'cambios'}`

/** The text field of a note (a line's, the order's, a reservation's). */
export const noteClass =
  'rounded-xl border border-border bg-surface px-3 py-2 text-lg focus-visible:outline-3 focus-visible:outline-focus'

export type MarkType =
  | 'TableMarkedDirty'
  | 'TableCleaned'
  | 'TableReserved'
  | 'TableReservationCanceled'

export const MARK_DONE: Record<MarkType, (name: string) => string> = {
  TableMarkedDirty: (n) => `Mesa ${n}: sucia`,
  TableCleaned: (n) => `Mesa ${n}: limpia`,
  TableReserved: (n) => `Mesa ${n}: reservada`,
  TableReservationCanceled: (n) => `Mesa ${n}: sin reserva`,
}

/**
 * Adds the quick note to the text, or takes it out if it is there («sin hielo, salsa aparte»).
 * `null` if adding it does not fit in the 200 letters of a note: nothing is cut off a kitchen
 * instruction (review, closing of phase 1); what was written is not touched.
 */
export function toggleQuickNote(text: string, note: string): string | null {
  const parts = text
    .split(',')
    .map((x) => x.trim())
    .filter(Boolean)
  const same = (x: string) => x.toLocaleLowerCase('es') === note.toLocaleLowerCase('es')
  if (parts.some(same)) return parts.filter((x) => !same(x)).join(', ')
  const written = text.trim().replace(/,\s*$/, '')
  const next = written ? `${written}, ${note}` : note
  return next.length > NOTE_MAX ? null : next
}

export const NOTE_MAX = 200

/**
 * Tables taken by the other open orders (their table and the merged ones), to pick where to move.
 * One left empty after moving everything elsewhere no longer takes its own table (as in the hub).
 */
export function occupiedTables(
  catalog: Catalog,
  orders: readonly VisibleOrder[],
  order: VisibleOrder | null,
): Map<string, string> {
  const occupiedIds = new Map<string, string>()
  for (const p of orders) {
    if (!p.status.tableId || p.status.id === order?.status.id || !occupiesTable(p.status)) continue
    const waiter = catalog?.staff.find((u) => u.id === p.status.assignedWaiterId)?.name
    for (const m of [p.status.tableId, ...p.status.mergedTables])
      occupiedIds.set(m, waiter ?? 'ocupada')
  }
  return occupiedIds
}

/**
 * The other occupied tables whose check can be joined into this one (owner, 10-nov-2026), with
 * why not when the reducer would refuse it.
 */
export function joinOptionsFor(
  catalog: Catalog,
  orders: readonly VisibleOrder[],
  order: VisibleOrder | null,
): JoinOption[] {
  const joinOptions: JoinOption[] = []
  for (const p of orders) {
    if (!order || !p.status.tableId || p.status.id === order.status.id) continue
    if (!occupiesTable(p.status)) continue
    const label = tableLabel(catalog, p.status)
    joinOptions.push({
      orderId: p.status.id,
      label,
      waiter: catalog.staff.find((u) => u.id === p.status.assignedWaiterId)?.name ?? null,
      units: unitsOf(currentItems(p.status)),
      total: p.total,
      notes: p.status.notes,
      changes: unsentChangeCount(p.status),
      block: whyNotJoin(order.status, p.status, label),
      discounted: Object.keys(p.status.discounts).length > 0,
      zone: (() => {
        const zoneId = catalog.tables.find((m) => m.id === p.status.tableId)?.zoneId
        return catalog.zones.find((z) => z.id === zoneId)?.name ?? null
      })(),
    })
  }
  // By zone (in the plan's order) and, inside it, by table name.
  const zoneOrder = (o: JoinOption) => catalog.zones.findIndex((z) => z.name === o.zone)
  joinOptions.sort(
    (a, b) =>
      zoneOrder(a) - zoneOrder(b) || a.label.localeCompare(b.label, 'es', { numeric: true }),
  )
  return joinOptions
}
