import type { OrderItem } from '@pos/core'
import type { LocalEvent } from '../device/store'
import { isCurrent, type VisibleOrder } from './floor'

// What is in the kitchen (ADR-015), computed from the events: each ticket sent with what is still
// to be delivered. The kitchen screen and «Pedidos en cocina» at the register show it, and so does
// the owner's panel (task 1.11c-2). A ticket leaves here when the waiter delivers all of it (or it
// is voided).

export interface KitchenTicket {
  /** Unique per card: a ticket whose dishes were split across two tables gives two cards. */
  key: string
  ticketId: string
  order: VisibleOrder
  stationId: string
  /** The day's number the hub assigned; until it confirms, nothing. */
  number: number | null
  /** Since when it is in the kitchen: when the hub received it (or when sent, if not there yet). */
  sentAt: string
  /** What is still to be delivered from this ticket. */
  items: OrderItem[]
  /** Everything still pending is ready to take to the table. */
  list: boolean
}

const IN_KITCHEN = new Set(['sent', 'in_preparation', 'ready'])

export function kitchenTickets(
  locals: readonly LocalEvent[],
  orders: readonly VisibleOrder[],
): KitchenTicket[] {
  // Each dish is in the order that has it now: if it was moved to another table, the ticket is
  // still the one it was sent with, but the card shows the new table.
  const whereIs = new Map<string, VisibleOrder>()
  for (const p of orders) for (const id of Object.keys(p.status.items)) whereIs.set(id, p)
  const { splitOff, asSent } = history(locals)
  /** The line and those split off it (to move one unit of several): they went out together. */
  const withSplits = (id: string): string[] => [id, ...(splitOff.get(id) ?? []).flatMap(withSplits)]
  const tickets: KitchenTicket[] = []
  for (const l of locals) {
    // A send the hub saved without applying (task 1.7b) put nothing in the kitchen: its dishes had
    // already gone out with another ticket, which is the card.
    if (!isCurrent(l) || l.event.type !== 'ItemsSent' || l.event.unapplied) continue
    const numbers = l.event.assignments?.ticket_numbers
    for (const c of l.event.data.tickets) {
      const byOrder = new Map<VisibleOrder, OrderItem[]>()
      for (const id of c.item_ids.flatMap(withSplits)) {
        const order = whereIs.get(id)
        const current = order?.status.items[id]
        if (!order || !current || !IN_KITCHEN.has(current.status)) continue
        if (current.quantity <= current.voidedQuantity) continue
        // A change still waiting for «Enviar» is not in the kitchen yet: it shows as it went out.
        const sent = order.status.unsentChanges.includes(id) ? asSent.get(id) : undefined
        const i = sent ? { ...current, ...sent } : current
        byOrder.set(order, [...(byOrder.get(order) ?? []), i])
      }
      for (const [order, items] of byOrder)
        tickets.push({
          key: `${c.ticket_id}:${order.status.id}`,
          ticketId: c.ticket_id,
          order,
          stationId: c.station_id,
          number: numbers?.[c.ticket_id] ?? null,
          sentAt: l.event.received_at ?? l.event.hub_estimated_time,
          items: items.sort((a, b) => a.position - b.position),
          list: items.every((i) => i.status === 'ready'),
        })
    }
  }
  return tickets.sort((a, b) => a.sentAt.localeCompare(b.sentAt))
}

type Sent = Pick<OrderItem, 'notes' | 'modifiers'>

/**
 * What the events say beyond the current state: the lines split off each line (`ItemSplit`) and,
 * for each line, its notes and options as they last went to the kitchen (`ItemsSent`,
 * `ChangesSent`). Confirmed ones by sequence, then this device's pending ones.
 */
function history(locals: readonly LocalEvent[]) {
  const ordered = locals
    .filter(isCurrent)
    .sort(
      (a, b) =>
        Number(a.status === 'pending') - Number(b.status === 'pending') ||
        (a.status === 'pending'
          ? a.position - b.position
          : (a.event.sequence ?? 0) - (b.event.sequence ?? 0)),
    )
  const splitOff = new Map<string, string[]>()
  const current = new Map<string, Sent>()
  const asSent = new Map<string, Sent>()
  const modifiersOf = (m: { modifier_id: string; name: string; extra_price: number }[]) =>
    m.map((x) => ({ modifierId: x.modifier_id, name: x.name, extraPrice: x.extra_price }))
  for (const { event: e } of ordered) {
    if (e.unapplied) continue
    switch (e.type) {
      case 'ItemAdded':
        current.set(e.data.item_id, {
          notes: e.data.notes,
          modifiers: modifiersOf(e.data.modifiers),
        })
        break
      case 'ItemChanged': {
        const before = current.get(e.data.item_id)
        if (before && e.data.notes !== undefined)
          current.set(e.data.item_id, { ...before, notes: e.data.notes })
        break
      }
      case 'ItemModifiedAfterSend': {
        const before = current.get(e.data.item_id)
        if (!before) break
        current.set(e.data.item_id, {
          notes: e.data.notes !== undefined ? e.data.notes : before.notes,
          modifiers: e.data.modifiers ? modifiersOf(e.data.modifiers) : before.modifiers,
        })
        break
      }
      case 'ItemsSent':
        for (const id of e.data.tickets.flatMap((c) => c.item_ids)) {
          const v = current.get(id)
          if (v) asSent.set(id, v)
        }
        break
      case 'ChangesSent':
        for (const id of e.data.item_ids) {
          const v = current.get(id)
          if (v) asSent.set(id, v)
        }
        break
      case 'ItemSplit': {
        const { item_id, new_item_id } = e.data
        const v = current.get(item_id)
        if (v) current.set(new_item_id, v)
        // Only a line split after it was sent goes on its ticket; split before, it gets its own.
        const sent = asSent.get(item_id)
        if (sent) {
          asSent.set(new_item_id, sent)
          splitOff.set(item_id, [...(splitOff.get(item_id) ?? []), new_item_id])
        }
        break
      }
      case 'ItemsMoved':
        // The move ticket prints the dish as it is now: that is what the kitchen has.
        for (const m of e.data.items) {
          const v = { notes: m.item.notes, modifiers: modifiersOf(m.item.modifiers) }
          current.set(m.item.item_id, v)
          if (m.status !== 'held' && m.status !== 'pending') asSent.set(m.item.item_id, v)
        }
        break
    }
  }
  return { splitOff, asSent }
}

export type Delay = 'on_time' | 'late' | 'very_late'

/** How it is doing on time: amber from `yellow` minutes and red from `red` (location settings). */
export function delay(
  sentAt: string,
  now: number,
  { yellow, red }: { yellow: number; red: number },
): Delay {
  const minutes = (now - Date.parse(sentAt)) / 60_000
  if (minutes >= red) return 'very_late'
  if (minutes >= yellow) return 'late'
  return 'on_time'
}

/** The location's timers, or the factory defaults if the hub predates 1.4. */
export const timersOf = (restaurant: { kitchenYellowMin?: number; kitchenRedMin?: number }) => ({
  yellow: restaurant.kitchenYellowMin ?? 10,
  red: restaurant.kitchenRedMin ?? 20,
})
