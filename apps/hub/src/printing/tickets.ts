import type { OrderEvent, OrderItem, OrderState } from '@pos/core'
import {
  checkBalance,
  checkPendingTip,
  fullConfig,
  itemTotals,
  newId,
  orderTaxes,
  orderTip,
  orderTotals,
  pendingChanges,
} from '@pos/core'
import type { Row, SqliteDatabase } from '@pos/db'
import { type PreBill, type Ticket, type TicketItem, type TicketType, taxName } from '@pos/printing'
import type { OrderChange } from '@pos/sync'
import { enqueueZReport } from '../reports/z-report'

// From an accepted event to the print jobs for its tickets (ADR-015). Runs inside the event's
// transaction (`ConfigHub.onSave`): if the hub goes down right after, the tickets are already in
// the queue. It only builds data; the queue (`queue.ts`) turns them into bytes when printing, at
// the width of the printer that ends up printing it (it may be the fallback one).

const IN_KITCHEN = new Set(['sent', 'in_preparation', 'ready'])

const CHANNELS: Record<string, string> = {
  dine_in: 'Mesa',
  takeout: 'Para llevar',
  delivery: 'Domicilio',
  bar: 'Barra',
}

/** A ticket already sent: which station it belongs to, what it had and its number for the day. */
interface SentTicket {
  ticketId: string
  stationId: string
  itemIds: string[]
  number: number | null
  /** Position of its send in the order (only when read from the order's own events). */
  sequence: number | null
}

export interface TicketOptions {
  db: SqliteDatabase
  restaurantId: string
  timeZone: string
}

/** Creates the print jobs the event calls for. Returns how many it created. */
export function jobsForEvent(
  o: TicketOptions,
  event: OrderEvent,
  changes: readonly OrderChange[],
): number {
  // Closing the register prints the Z report (task 1.9).
  // A failure here is not a ticket's: it is logged separately and the report is reprinted from
  // Reportes.
  if (event.type === 'ShiftClosed') {
    try {
      return enqueueZReport(o, event.aggregate_id, { event }) === 'queued' ? 1 : 0
    } catch (error) {
      console.error(`Could not build the Z report for shift ${event.aggregate_id}:`, error)
      return 0
    }
  }
  // What the hub saved without applying (task 1.7b) changed nothing in the order, so the kitchen has
  // nothing to be told: a stale void or cancellation would otherwise print «ANULAR» from the state
  // before it. No printing event needs to get past this: the pre-bill and the reprint are valid on
  // any order (the reducer never rejects them) and the register close does not go through it.
  if (event.unapplied) return 0
  const change = changes[0]
  const before = change?.before ?? null
  const after = change?.after ?? null
  if (!after) return 0
  if (event.type === 'PreBillPrinted') return preBillJob(o, event, after)

  const toCreate: { ticketId: string; stationId: string; ticket: Ticket }[] = []
  const build = (
    type: TicketType,
    sent: SentTicket,
    items: TicketItem[],
    order: OrderState = after,
    from: string | null = null,
  ) => {
    if (items.length > 0)
      toCreate.push({
        ticketId: sent.ticketId,
        stationId: sent.stationId,
        ticket: { ...ticketData(o, event, order, type, sent, items), before: from },
      })
  }
  /** What is still in the kitchen for an order, grouped by the ticket it went out with. */
  const inKitchenByTicket = (order: OrderState, ids?: readonly string[]) => {
    const groups = new Map<string, { sent: SentTicket; items: TicketItem[] }>()
    for (const item of Object.values(order.items)) {
      if (ids && !ids.includes(item.id)) continue
      if (!IN_KITCHEN.has(item.status) || item.quantity <= item.voidedQuantity) continue
      const sent = sentTicketOf(o, order.id, item.id)
      if (!sent) continue
      const g = groups.get(sent.ticketId) ?? { sent, items: [] }
      g.items.push(ticketItem(item))
      groups.set(sent.ticketId, g)
    }
    return [...groups.values()]
  }

  switch (event.type) {
    case 'ItemsSent': {
      // Only what actually became sent: what another device already sent is not repeated.
      for (const c of event.data.tickets) {
        const items = c.item_ids
          .filter(
            (id) => before?.items[id]?.status === 'pending' && after.items[id]?.status === 'sent',
          )
          .map((id) => after.items[id])
          .filter((i): i is OrderItem => !!i)
          .map((i) => ticketItem(i))
        build(
          'new',
          {
            ticketId: c.ticket_id,
            stationId: c.station_id,
            itemIds: c.item_ids,
            number: event.assignments.ticket_numbers?.[c.ticket_id] ?? null,
            sequence: event.sequence ?? null,
          },
          items,
        )
      }
      break
    }
    case 'TicketReprinted': {
      // If its dishes moved to another table, the send is in the source order.
      const sent =
        sentTickets(o, after.id).find((e) => e.ticketId === event.data.ticket_id) ??
        globalSentTicket(o, event.data.ticket_id)
      if (!sent) break
      build('reprint', sent, currentItems(after, [...sent.itemIds, ...splitOff(o, sent.itemIds)]))
      break
    }
    case 'ItemVoided': {
      const item = before?.items[event.data.item_id]
      // What had not been sent is not in the kitchen, and what was served is already out: there
      // is nothing to tell them.
      if (!item || !['sent', 'in_preparation', 'ready'].includes(item.status)) break
      const sent = sentTicketOf(o, after.id, item.id)
      if (!sent) break
      build('void', sent, [
        ticketItem({ ...item, quantity: event.data.quantity, voidedQuantity: 0 }),
      ])
      break
    }
    case 'OrderCanceled': {
      // What the kitchen had from a canceled order goes out as a void.
      if (!before) break
      for (const g of inKitchenByTicket(before)) build('void', g.sent, g.items)
      break
    }
    case 'OrderMovedTable': {
      if (!before || before.tableId === after.tableId) break
      for (const g of inKitchenByTicket(after))
        build('move', g.sent, g.items, after, targetOf(o, before))
      break
    }
    case 'ItemsMoved': {
      // The event goes on the source order; the target one comes as related.
      const target = changes.find((c) => c.after?.id === event.data.target_order_id)?.after
      if (!before || !target) break
      const ids = event.data.items.map((m) => m.item.item_id)
      for (const g of inKitchenByTicket({ ...before, items: pickItems(before, ids) }))
        build('move', g.sent, g.items, target, targetOf(o, before))
      break
    }
    case 'ChangesSent': {
      // What changed after the first send waited in the order (owner, 10-nov-2026): it goes out
      // now, one «CAMBIO» per ticket the dishes went out with. Only what this event took out of
      // waiting: what another device already sent is not repeated.
      if (!before) break
      const waiting = pendingChanges(before)
      const changed = new Map<string, { sent: SentTicket; items: TicketItem[] }>()
      for (const id of event.data.item_ids) {
        if (!waiting.itemIds.includes(id) || after.unsentChanges.includes(id)) continue
        const item = after.items[id]
        if (!item) continue
        const sent = sentTicketOf(o, after.id, id)
        if (!sent) continue
        const g = changed.get(sent.ticketId) ?? { sent, items: [] }
        g.items.push(ticketItem(item))
        changed.set(sent.ticketId, g)
      }
      // The new (or removed) order note, at each station with something in the kitchen that did
      // not get it yet: an allergy cannot stay only on the screen. Where a «CAMBIO» goes, it rides
      // on it; elsewhere it goes on its own «NOTA NUEVA».
      const needNote = waiting.note && !after.unsentNote ? stationsWithoutNote(o, after) : new Map()
      for (const g of changed.values()) {
        const withNote = needNote.delete(g.sent.stationId)
        toCreate.push({
          ticketId: g.sent.ticketId,
          stationId: g.sent.stationId,
          ticket: {
            ...ticketData(o, event, after, 'modification', g.sent, g.items),
            orderNote: withNote ? after.notes : null,
            orderNoteRemoved: withNote && after.notes === null,
          },
        })
      }
      for (const e of needNote.values())
        toCreate.push({
          ticketId: e.ticketId,
          stationId: e.stationId,
          ticket: ticketData(o, event, after, 'note', e, []),
        })
      break
    }
    default:
      return 0
  }

  // All or nothing: the event's transaction has no savepoints of its own (`inTransaction`), and a
  // half-printed ticket is worse than none (ADR-015).
  if (toCreate.length === 0) return 0
  o.db.exec('SAVEPOINT tickets')
  try {
    const createdList = insert(o, event, toCreate)
    o.db.exec('RELEASE tickets')
    return createdList
  } catch (error) {
    o.db.exec('ROLLBACK TO tickets')
    o.db.exec('RELEASE tickets')
    throw error
  }
}

function insert(
  o: TicketOptions,
  event: OrderEvent,
  toCreate: readonly { ticketId: string; stationId: string; ticket: Ticket }[],
): number {
  let createdList = 0
  for (const { ticketId, stationId, ticket } of toCreate) {
    for (const printerId of printersOf(o, stationId)) {
      o.db
        .prepare(
          `INSERT INTO print_jobs
             (id, restaurant_id, printer_id, type, event_id, ticket_id, content, created_at)
           VALUES (?, ?, ?, 'ticket', ?, ?, ?, ?)
           ON CONFLICT DO NOTHING`,
        )
        .run(
          newId(),
          o.restaurantId,
          printerId,
          event.id,
          ticketId,
          JSON.stringify(ticket),
          event.received_at,
        )
      createdList += 1
    }
  }
  return createdList
}

/**
 * The pre-bill goes to the printer chosen in «Caja y pagos» (task 1.6). Without a printer, or if
 * the chosen one is archived, it is only shown on screen: nothing is created.
 */
function preBillJob(
  o: TicketOptions,
  event: Extract<OrderEvent, { type: 'PreBillPrinted' }>,
  order: OrderState,
): number {
  const row = value(o, 'SELECT name, config FROM restaurants WHERE id = ?')
  const config = fullConfig(JSON.parse(String(row?.config ?? '{}')))
  const printerId = config.pre_bill_printer_id
  if (
    !printerId ||
    !value(o, 'SELECT 1 FROM printers WHERE restaurant_id = ? AND id = ? AND active = 1', printerId)
  )
    return 0
  const waiter = value(
    o,
    'SELECT name FROM users WHERE restaurant_id = ? AND id = ?',
    order.assignedWaiterId,
  )
  const totals = orderTotals(order)
  const check = event.data.check_id
    ? (order.checks?.find((c) => c.id === event.data.check_id) ?? null)
    : null
  // The hub computes what is owed from the order: the event only says which check was requested.
  // The tip is voluntary: it uses the one chosen when requesting the pre-bill (the suggested one,
  // none or another).
  const subtotal = check ? Math.max(0, checkBalance(order, check.id) ?? 0) : totals.balance
  const tip = event.data.suggested_tip
  const suggested = check ? checkPendingTip(check, subtotal) : orderTip(order, subtotal, config)
  const preBill: PreBill = {
    restaurant: String(row?.name ?? ''),
    logo: config.pre_bill_header === 'logo' ? config.print_logo : null,
    target: targetOf(o, order),
    order: order.dayNumber,
    waiter: waiter ? String(waiter.name) : '',
    time: timeOf(o, event.received_at),
    guests: order.guests > 0 ? order.guests : null,
    lines: Object.values(order.items)
      .filter((i) => i.status !== 'voided' && i.quantity > i.voidedQuantity)
      .sort((a, b) => a.position - b.position)
      .map((i) => ({
        quantity: i.quantity - i.voidedQuantity,
        name: i.name,
        options: i.modifiers.map((m) => m.name),
        value: itemTotals(order, i).net,
      })),
    taxes: orderTaxes(order, config.rounding_mode).map((i) => ({
      name: taxName(i.type, i.rate),
      base: i.base,
      value: i.tax,
    })),
    total: totals.net,
    paid: totals.paid,
    check: check ? { name: check.name, amount: subtotal } : null,
    subtotal,
    tip,
    tipRate: tip === suggested ? config.suggested_tip : null,
  }
  o.db
    .prepare(
      `INSERT INTO print_jobs
         (id, restaurant_id, printer_id, type, event_id, ticket_id, content, created_at)
       VALUES (?, ?, ?, 'preBill', ?, 'preBill', ?, ?)
       ON CONFLICT DO NOTHING`,
    )
    .run(newId(), o.restaurantId, printerId, event.id, JSON.stringify(preBill), event.received_at)
  return 1
}

const timeOf = (o: TicketOptions, iso: string) =>
  new Intl.DateTimeFormat('es-CO', {
    hour: 'numeric',
    minute: '2-digit',
    timeZone: o.timeZone,
  }).format(new Date(iso))

/** Active printers that print that station. */
export function printersOf(o: TicketOptions, stationId: string): string[] {
  return o.db
    .prepare(
      `SELECT i.id FROM printers i, json_each(i.station_ids) e
       WHERE i.restaurant_id = ? AND i.active = 1 AND e.value = ?
       ORDER BY i.created_at, i.id`,
    )
    .all(o.restaurantId, stationId)
    .map((f) => String(f.id))
}

/**
 * The ticket an item went to the kitchen with. If the item was moved from another order
 * (`ItemsMoved` keeps its id), the send is in the source order: it searches the whole restaurant.
 * A line split off another (`ItemSplit`, to move one unit of several) went out as that one.
 */
function sentTicketOf(o: TicketOptions, orderId: string, itemId: string): SentTicket | undefined {
  for (const id of lineage(o, itemId)) {
    const fromOrder = sentTickets(o, orderId).find((e) => e.itemIds.includes(id))
    if (fromOrder) return fromOrder
    const rows = o.db
      .prepare(
        `SELECT e.data, e.assignments FROM events e
         WHERE e.restaurant_id = ? AND e.type = 'ItemsSent'
           AND EXISTS (SELECT 1 FROM json_each(e.data, '$.tickets') c, json_each(c.value, '$.item_ids') i
                       WHERE i.value = ?)
         ORDER BY e.sequence DESC LIMIT 1`,
      )
      .all(o.restaurantId, id)
    const found = fromRows(rows).find((e) => e.itemIds.includes(id))
    if (found) return found
  }
  return undefined
}

/** The line and the ones it was split off, newest first (`ItemSplit`). */
function lineage(o: TicketOptions, itemId: string): string[] {
  const ids = [itemId]
  // A split of a split is rare; the bound only guards against a malformed history.
  for (let i = 0; i < 20; i++) {
    const row = o.db
      .prepare(
        `SELECT json_extract(data, '$.item_id') AS id FROM events
         WHERE restaurant_id = ? AND type = 'ItemSplit' AND json_extract(data, '$.new_item_id') = ?
         LIMIT 1`,
      )
      .get(o.restaurantId, ids[ids.length - 1] as string)
    if (!row?.id || ids.includes(String(row.id))) break
    ids.push(String(row.id))
  }
  return ids
}

/**
 * The lines split off those (`ItemSplit`), at any depth, after they were sent: they went out on the
 * same ticket. A line split before sending (an unsent line split to move one unit) went out on its
 * own ticket (it has its own `ItemsSent`) and does not count, nor do the lines split off it.
 */
function splitOff(o: TicketOptions, itemIds: readonly string[]): string[] {
  const found: string[] = []
  let frontier = [...itemIds]
  for (let i = 0; i < 20 && frontier.length > 0; i++) {
    const next: string[] = []
    for (const id of frontier) {
      const rows = o.db
        .prepare(
          `SELECT json_extract(data, '$.new_item_id') AS id FROM events
           WHERE restaurant_id = ? AND type = 'ItemSplit' AND json_extract(data, '$.item_id') = ?`,
        )
        .all(o.restaurantId, id)
      for (const r of rows) {
        const child = String(r.id)
        if (!found.includes(child) && !itemIds.includes(child) && !sentOnItsOwn(o, child))
          next.push(child)
      }
    }
    found.push(...next)
    frontier = next
  }
  return found
}

/** Whether the line went to the kitchen in a send of its own (`ItemsSent` that names it). */
function sentOnItsOwn(o: TicketOptions, itemId: string): boolean {
  return !!o.db
    .prepare(
      `SELECT 1 FROM events e
       WHERE e.restaurant_id = ? AND e.type = 'ItemsSent'
         AND EXISTS (SELECT 1 FROM json_each(e.data, '$.tickets') c, json_each(c.value, '$.item_ids') i
                     WHERE i.value = ?)
       LIMIT 1`,
    )
    .get(o.restaurantId, itemId)
}

/** A ticket by its id, in any order of the restaurant. */
function globalSentTicket(o: TicketOptions, ticketId: string): SentTicket | undefined {
  const rows = o.db
    .prepare(
      `SELECT e.data, e.assignments FROM events e
       WHERE e.restaurant_id = ? AND e.type = 'ItemsSent'
         AND EXISTS (SELECT 1 FROM json_each(e.data, '$.tickets') c
                     WHERE json_extract(c.value, '$.ticket_id') = ?)
       LIMIT 1`,
    )
    .all(o.restaurantId, ticketId)
  return fromRows(rows).find((e) => e.ticketId === ticketId)
}

/**
 * The stations with something of the order still in the kitchen whose last ticket went out before
 * the last change of the order note: they do not have it. With its last ticket, whose number the
 * note goes out with.
 */
function stationsWithoutNote(o: TicketOptions, order: OrderState): Map<string, SentTicket> {
  const noteChanged = Number(
    o.db
      .prepare(
        `SELECT MAX(a.sequence) AS sequence FROM event_aggregates a
         JOIN events e ON e.restaurant_id = a.restaurant_id AND e.id = a.event_id
         WHERE a.restaurant_id = ? AND a.aggregate_id = ? AND e.type = 'OrderNoteChanged'`,
      )
      .get(o.restaurantId, order.id)?.sequence ?? 0,
  )
  // Each dish still in the kitchen with the ticket it went out with: also those brought from
  // another table, whose ticket is in the source order (a station may have only those).
  const last = new Map<string, SentTicket>()
  for (const e of sentTickets(o, order.id)) last.set(e.stationId, e)
  const stations = new Map<string, SentTicket>()
  for (const item of Object.values(order.items)) {
    if (!IN_KITCHEN.has(item.status)) continue
    const sent = sentTicketOf(o, order.id, item.id)
    if (!sent) continue
    // A ticket of another order never carried this order's note.
    const latest = last.get(sent.stationId) ?? { ...sent, sequence: 0 }
    if ((latest.sequence ?? 0) < noteChanged) stations.set(sent.stationId, latest)
  }
  return stations
}

/** The tickets sent for that order, with their number for the day. */
function sentTickets(o: TicketOptions, orderId: string): SentTicket[] {
  const rows = o.db
    .prepare(
      `SELECT e.data, e.assignments, a.sequence FROM event_aggregates a
       JOIN events e ON e.restaurant_id = a.restaurant_id AND e.id = a.event_id
       WHERE a.restaurant_id = ? AND a.aggregate_id = ? AND e.type = 'ItemsSent'
       ORDER BY a.sequence`,
    )
    .all(o.restaurantId, orderId)
  return fromRows(rows)
}

function fromRows(rows: readonly Row[]): SentTicket[] {
  return rows.flatMap((f) => {
    const data = JSON.parse(String(f.data)) as {
      tickets: { ticket_id: string; station_id: string; item_ids: string[] }[]
    }
    const numbers = (
      JSON.parse(String(f.assignments)) as { ticket_numbers?: Record<string, number> }
    ).ticket_numbers
    return data.tickets.map((c) => ({
      ticketId: c.ticket_id,
      stationId: c.station_id,
      itemIds: c.item_ids,
      number: numbers?.[c.ticket_id] ?? null,
      sequence: f.sequence === undefined ? null : Number(f.sequence),
    }))
  })
}

/** What still stands on a ticket (without what was voided). */
function currentItems(order: OrderState, ids: readonly string[]): TicketItem[] {
  return ids
    .map((id) => order.items[id])
    .filter((i): i is OrderItem => !!i && i.status !== 'voided' && i.quantity > i.voidedQuantity)
    .map((i) => ticketItem(i))
}

function ticketItem(i: OrderItem): TicketItem {
  return {
    quantity: i.quantity - i.voidedQuantity,
    name: i.name,
    course: i.course,
    options: i.modifiers.map((m) => m.name),
    notes: i.notes,
  }
}

const value = (o: TicketOptions, sql: string, ...params: string[]) =>
  o.db.prepare(sql).get(o.restaurantId, ...params)

/** «Mesa 5», «Mesa 5 + 6» (a group with merged tables), «Para llevar»… */
function targetOf(o: TicketOptions, order: OrderState): string {
  if (!order.tableId) return CHANNELS[order.channel] ?? 'Pedido'
  const name = (id: string) =>
    value(o, 'SELECT name FROM dining_tables WHERE restaurant_id = ? AND id = ?', id)?.name
  const main = name(order.tableId)
  const merged = (order.mergedTables ?? []).map(name).filter((n) => n !== undefined)
  return main === undefined ? 'Mesa' : `Mesa ${[main, ...merged].map(String).join(' + ')}`
}

/** Only those items of the order. */
function pickItems(order: OrderState, ids: readonly string[]): OrderState['items'] {
  return Object.fromEntries(Object.entries(order.items).filter(([id]) => ids.includes(id)))
}

function ticketData(
  o: TicketOptions,
  event: OrderEvent,
  order: OrderState,
  type: TicketType,
  sent: SentTicket,
  items: TicketItem[],
): Ticket {
  const station = value(
    o,
    'SELECT name FROM stations WHERE restaurant_id = ? AND id = ?',
    sent.stationId,
  )
  const waiter = value(
    o,
    'SELECT name FROM users WHERE restaurant_id = ? AND id = ?',
    order.assignedWaiterId,
  )
  const target = targetOf(o, order)
  return {
    type,
    station: station ? String(station.name) : 'Estación',
    number: sent.number,
    target,
    // With a table (as `targetOf` prints it), the table and the ticket number say it all; without
    // one, the order number names the customer.
    order: order.tableId ? null : order.dayNumber,
    waiter: waiter ? String(waiter.name) : '',
    time: timeOf(o, event.received_at),
    items,
    heldCourses: type === 'new' ? order.heldCourses.filter((c) => hasCourse(order, c)) : [],
    // On a void or a change, the order note is a distraction: it already went out with the
    // original ticket.
    orderNote: type === 'new' || type === 'reprint' || type === 'note' ? order.notes : null,
  }
}

/** Whether the order has something from that course still held. */
const hasCourse = (order: OrderState, course: string) =>
  Object.values(order.items).some((i) => i.course === course && i.status === 'held')
