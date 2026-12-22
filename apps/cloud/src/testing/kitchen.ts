import { newId, type OrderEvent, type OrderEventType } from '@pos/core'
import { event, itemCopy } from '../../../../packages/core/src/testing/factory'
import { ingredientData, initial, inventoryWorld, KG, recipeData } from './inventory'
import type { TestHub, World } from './world'

// A restaurant that sells with its inventory on, for the tests of task 2.3: the register PC's
// events with their numbers and times, uploaded as the hub does, and what is left of each thing.

type Data<T extends OrderEventType> = Extract<OrderEvent, { type: T }>['data']

/** A register PC's events: numbered one after another, at the world's time or at another one. */
export class Register {
  readonly events: OrderEvent[] = []
  private readonly m: World
  readonly hub: TestHub
  private sequence: number

  constructor(m: World, hub: TestHub, from = 1) {
    this.m = m
    this.hub = hub
    this.sequence = from
  }

  add<T extends OrderEventType>(
    order: string,
    type: T,
    data: Data<T>,
    extras: Partial<OrderEvent> = {},
  ): OrderEvent {
    const now = this.m.clock.now.toISOString()
    const e = {
      ...event(
        order,
        type,
        data as never,
        {
          hub_estimated_time: now,
          received_at: now,
          business_day: now.slice(0, 10),
          ...extras,
        } as Partial<OrderEvent>,
      ),
      sequence: this.sequence++,
    } as OrderEvent
    this.events.push(e)
    return e
  }

  /** Opens an order; at the table given, or for takeout with its number. */
  open(table: string | null = newId(), number = 7): string {
    const id = newId()
    this.add(
      id,
      'OrderOpened',
      table
        ? { channel: 'dine_in', table_id: table, guests: 2 }
        : { channel: 'takeout', table_id: null, guests: 1 },
      { assignments: { day_number: number } } as Partial<OrderEvent>,
    )
    return id
  }

  order(order: string, product: string, fields: Partial<Data<'ItemAdded'>> = {}): string {
    const copy = itemCopy({ product_id: product, name: 'Pizza', ...fields })
    this.add(order, 'ItemAdded', copy)
    return copy.item_id
  }

  send(order: string, items: string[], station = newId(), extras: Partial<OrderEvent> = {}) {
    return this.add(
      order,
      'ItemsSent',
      { tickets: [{ ticket_id: newId(), station_id: station, item_ids: items }] },
      extras,
    )
  }

  void(order: string, item: string, quantity = 1, already_prepared = false) {
    return this.add(
      order,
      'ItemVoided',
      { item_id: item, quantity, already_prepared, ticket_id: null },
      { reason: 'El cliente cambió' },
    )
  }

  change(order: string, item: string, options: string[]) {
    return this.add(order, 'ItemModifiedAfterSend', {
      item_id: item,
      ticket_id: newId(),
      modifiers: options.map((modifier_id) => ({ modifier_id, name: 'Opción', extra_price: 0 })),
    })
  }

  /** A whole order: opened, one line and sent. */
  sold(product: string, fields: Partial<Data<'ItemAdded'>> = {}, station?: string) {
    const order = this.open()
    const item = this.order(order, product, fields)
    this.send(order, [item], station)
    return { order, item }
  }

  /** Uploads those events, or everything since the last time, as the hub does. */
  private uploaded = 0
  async upload(events?: readonly OrderEvent[]) {
    const batch = events ?? this.events.slice(this.uploaded)
    if (!events) this.uploaded = this.events.length
    const r = await this.m.request('POST', '/v1/events', { events: batch }, this.hub.credential)
    const body = (await r.json()) as { results: { status: string }[]; last_sequence: number }
    return { status: r.status, body }
  }
}

/** Flour and cheese in the shelf, and the pizza of docs/DINERO.md without its sauce. */
export async function kitchenWorld(
  m: World,
  o: { hub?: TestHub; flour?: number | null; cheese?: number | null } = {},
) {
  const w = await inventoryWorld(m, o.hub ? { hub: o.hub } : {})
  const [flour, cheese] = [ingredientData('Harina'), ingredientData('Queso')]
  for (const i of [flour, cheese]) await w.edit('inventory.ingredient', i)
  const line = (id: string, quantity: number, waste = 0) => ({
    type: 'ingredient',
    id,
    unit: 'g',
    quantity,
    waste,
  })
  const recipe = {
    ...recipeData(w.ids.product, []),
    items: [line(flour.id, 250_000), line(cheese.id, 120_000, 1000)],
  }
  await w.edit('inventory.recipe', recipe)
  const warehouse = (await w.read()).records.find(
    (r) => r.entity === 'warehouses' && r.location_id === w.hub.hub.locationId,
  )?.id as string
  if (o.flour !== null) await w.move(initial(warehouse, flour.id, o.flour ?? 10 * KG, 4400))
  if (o.cheese !== null) await w.move(initial(warehouse, cheese.id, o.cheese ?? 5 * KG, 28_000))
  /** What there is of each one in a warehouse, in thousandths. */
  const left = async (where = warehouse) => {
    const { balances } = await w.read()
    const of = (id: string) =>
      balances.find((b) => b.warehouse_id === where && b.ingredient_id === id)?.quantity ?? 0
    return { flour: of(flour.id), cheese: of(cheese.id) }
  }
  return {
    ...w,
    flour: flour.id,
    cheese: cheese.id,
    pizza: w.ids.product,
    recipe,
    line,
    warehouse,
    left,
    register: new Register(m, w.hub),
  }
}

/** A minute later, or as many as said. */
export const later = (m: World, minutes = 1) => {
  m.clock.now = new Date(m.clock.now.getTime() + minutes * 60_000)
}

/** Each stock is the sum of its movements and its last one's result. */
export async function ledgerMatches(m: World): Promise<boolean> {
  const { rows } = await m.db.query<{ ok: boolean }>(
    `SELECT coalesce(bool_and(b.quantity = s.quantity AND b.value = s.value
       AND b.quantity = l.quantity_after AND b.value = l.value_after AND b.sequence = l.sequence), true)
       AND (SELECT count(*) FROM stock_balances)
         = (SELECT count(DISTINCT (restaurant_id, warehouse_id, ingredient_id)) FROM stock_movements) AS ok
     FROM stock_balances b
     JOIN LATERAL (SELECT sum(quantity) AS quantity, sum(value) AS value, max(sequence) AS last
       FROM stock_movements m WHERE m.restaurant_id = b.restaurant_id
         AND m.warehouse_id = b.warehouse_id AND m.ingredient_id = b.ingredient_id) s ON true
     JOIN stock_movements l ON l.restaurant_id = b.restaurant_id AND l.sequence = s.last`,
  )
  return rows[0]?.ok === true
}
