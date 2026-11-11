import type { OrderItem, OrderState } from './state'

// What changed after the first send and waits for «Enviar» (`ChangesSent`, owner 10-nov-2026).
// Only what still matters to the kitchen counts: a change to a dish voided or delivered since, or a
// note when nothing is left in the kitchen, has nowhere to go.

/** Sent and not yet delivered: the kitchen has it. */
export const inKitchen = (item: OrderItem) =>
  (item.status === 'sent' || item.status === 'in_preparation' || item.status === 'ready') &&
  item.quantity > item.voidedQuantity

/** The dishes and the order note waiting for «Enviar». */
export function pendingChanges(order: OrderState): { itemIds: string[]; note: boolean } {
  const itemIds = order.unsentChanges.filter((id) => {
    const item = order.items[id]
    return item !== undefined && inKitchen(item)
  })
  return { itemIds, note: order.unsentNote && Object.values(order.items).some(inKitchen) }
}

/** How many changes wait: one per dish and one for the order note. */
export const pendingChangeCount = (order: OrderState) => {
  const p = pendingChanges(order)
  return p.itemIds.length + (p.note ? 1 : 0)
}
