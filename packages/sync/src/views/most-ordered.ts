// «Lo más pedido» (task 1.3): the products ordered most, by units still on their lines. The hub
// computes it for the whole location over the last days and sends it with the menu, so every
// device shows the same list (pending from 1.3: each device counted only what it had seen); a
// device without it (an older hub, offline) folds its own events with the same code.

/** What this fold reads of an event: its type, its data and the hub's verdict. */
export interface ItemEvent {
  type: string
  data: unknown
  unapplied?: boolean
}

/** The event types that change how many units a line has. */
export const ITEM_COUNT_TYPES = [
  'ItemAdded',
  'ItemChanged',
  'ItemRemoved',
  'ItemVoided',
  'ItemSplit',
] as const

/**
 * The products with the most units, from most to least, over `events` in their order. It counts
 * the units left on each line: what was added to an identical line (`ItemChanged`) counts, what
 * was removed or voided does not, and a split line keeps counting under the new line. What the
 * hub saved without applying (`unapplied`, task 1.7b) changed nothing: skipped. On a tie, the
 * product ordered first goes first: in the hub's order, every node gives the same list.
 */
export function mostOrdered(events: Iterable<ItemEvent>, howMany = 12): string[] {
  const lines = new Map<string, { product: string; quantity: number }>()
  for (const e of events) {
    if (e.unapplied) continue
    const d = e.data as {
      item_id?: string
      new_item_id?: string
      product_id?: string
      quantity?: number
    }
    if (typeof d?.item_id !== 'string') continue
    if (e.type === 'ItemAdded') {
      if (typeof d.product_id === 'string' && typeof d.quantity === 'number')
        lines.set(d.item_id, { product: d.product_id, quantity: d.quantity })
      continue
    }
    const line = lines.get(d.item_id)
    if (!line) continue
    if (e.type === 'ItemRemoved') line.quantity = 0
    else if (e.type === 'ItemVoided' && typeof d.quantity === 'number')
      line.quantity = Math.max(0, line.quantity - d.quantity)
    else if (e.type === 'ItemChanged' && typeof d.quantity === 'number') line.quantity = d.quantity
    else if (e.type === 'ItemSplit' && typeof d.quantity === 'number' && d.new_item_id) {
      const moved = Math.min(line.quantity, d.quantity)
      line.quantity -= moved
      lines.set(d.new_item_id, { product: line.product, quantity: moved })
    }
  }
  const tally = new Map<string, number>()
  for (const { product, quantity } of lines.values())
    if (quantity > 0) tally.set(product, (tally.get(product) ?? 0) + quantity)
  return [...tally]
    .sort((a, b) => b[1] - a[1])
    .slice(0, howMany)
    .map(([id]) => id)
}
