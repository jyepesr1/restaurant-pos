import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import type { OrderEvent } from '../events/order'
import { newId } from '../id'
import { applyEvent } from '../order/apply'
import type { OrderState } from '../order/state'
import { event, itemCopy, TIME } from '../testing/factory'
import { shuffle } from '../testing/freeze'
import { actionArb, Service } from '../testing/simulator'
import {
  type ConsumptionContext,
  NoWarehouseError,
  type OrderMovement,
  orderMovements,
  RecipeBook,
  STOCK_EVENTS,
  stockTime,
} from './consumption'
import type { Recipe, RecipeItem, RecipeTarget } from './costs'
import { EMPTY_STOCK, enterStock, initialStock, moveStock, type Stock, unitCost } from './stock'

// The cases of docs/DINERO.md#consumo-devolución-y-merma-de-un-pedido (C1 to C30).

const KG = 1_000_000
const item = (id: string, units: number, waste = 0): RecipeItem => ({
  type: 'ingredient',
  id,
  quantity: Math.round(units * 1000),
  waste,
})
const recipe = (
  target: RecipeTarget,
  targetId: string | null,
  items: RecipeItem[],
  makes = 1,
  id = newId(),
): Recipe => ({ id, target, targetId, name: null, unit: null, yield: makes * 1000, items })

const PIZZA = newId()
const LARGE = newId()
const SALAD = newId()
const SALTED = newId()
const NO_CHEESE = newId()
const NO_CHEESE_AT_ALL = newId()
const EXTRA_CHEESE = newId()
const KITCHEN = newId()
const BAR = newId()

const sauce = recipe('sub_recipe', null, [item('tomato', 2500), item('oil', 100)], 2000, 'sauce')
const pizza = (flour = 250) =>
  recipe('product', PIZZA, [
    item('flour', flour),
    item('cheese', 120, 1000),
    { ...item('sauce', 80), type: 'sub_recipe' },
  ])
const RECIPES = [
  sauce,
  pizza(),
  recipe('variant', LARGE, [item('flour', 400)]),
  recipe('modifier', NO_CHEESE, [item('cheese', -120, 1000)]),
  recipe('modifier', NO_CHEESE_AT_ALL, [item('cheese', -200)]),
  recipe('modifier', EXTRA_CHEESE, [item('cheese', 50)]),
  { ...recipe('product', SALTED, []), yield: 10_000, items: [{ ...item('salt', 0), quantity: 4 }] },
]
const BOOK = new RecipeBook(RECIPES)
const EVERYTHING: ConsumptionContext = {
  enabledAt: '2020-01-01T00:00:00.000Z',
  recipesAt: () => BOOK,
  warehouseFor: (line) => `warehouse of ${line.stationId === BAR ? 'the bar' : 'the kitchen'}`,
}

const modifiers = (...ids: string[]) =>
  ids.map((modifier_id) => ({ modifier_id, name: 'Opción', extra_price: 0 }))
const opened = (id: string) =>
  event(id, 'OrderOpened', { channel: 'dine_in', table_id: newId(), guests: 2 })
const added = (id: string, fields: Parameters<typeof itemCopy>[0] = {}) =>
  event(id, 'ItemAdded', itemCopy({ product_id: PIZZA, name: 'Pizza', ...fields }))
const sent = (id: string, items: string[], station = KITCHEN, extras: Partial<OrderEvent> = {}) =>
  event(
    id,
    'ItemsSent',
    { tickets: [{ ticket_id: newId(), station_id: station, item_ids: items }] },
    extras,
  )
const voided = (id: string, item_id: string, quantity: number, already_prepared = false) =>
  event(
    id,
    'ItemVoided',
    { item_id, quantity, already_prepared, ticket_id: null },
    { reason: 'El cliente cambió' },
  )
const changed = (id: string, item_id: string, ...options: string[]) =>
  event(id, 'ItemModifiedAfterSend', {
    item_id,
    ticket_id: newId(),
    modifiers: modifiers(...options),
  })

const stored = (events: readonly OrderEvent[], savedAt = TIME) =>
  events.map((e) => ({ event: e, savedAt }))
const movementsOf = (events: readonly OrderEvent[], context: Partial<ConsumptionContext> = {}) =>
  orderMovements(stored(events), { ...EVERYTHING, ...context })
/** «consumption cheese -133333»: what each movement does. */
const short = (movements: readonly OrderMovement[]) =>
  movements.map((m) => `${m.type} ${m.ingredientId} ${m.quantity}`)
const totals = (movements: readonly OrderMovement[]) => {
  const out: Record<string, number> = {}
  for (const m of movements) out[m.ingredientId] = (out[m.ingredientId] ?? 0) + m.quantity
  return out
}

/** An order with one line already sent. */
function sentLine(fields: Parameters<typeof itemCopy>[0] = {}) {
  const id = newId()
  const item_id = newId()
  return {
    id,
    item: item_id,
    events: [opened(id), added(id, { item_id, ...fields }), sent(id, [item_id])] as OrderEvent[],
  }
}

const C1 = ['cheese -133333', 'flour -250000', 'oil -4000', 'tomato -100000']
const consumed = (list: string[]) => list.map((x) => `consumption ${x}`)

describe('what sending takes', () => {
  it('C1: a pizza takes its recipe, the sauce opened into its ingredients', () => {
    const o = sentLine()
    const all = movementsOf(o.events)
    expect(short(all)).toEqual(consumed(C1))
    expect(all[0]).toMatchObject({
      eventId: o.events[2]?.id,
      orderId: o.id,
      itemId: o.item,
      dish: 'Pizza',
      units: 1,
      at: TIME,
      userId: o.events[2]?.user_id,
      channel: 'dine_in',
      reason: null,
      warehouseId: 'warehouse of the kitchen',
    })
  })

  it('C2: a line is rounded once, not each unit', () => {
    expect(short(movementsOf(sentLine({ quantity: 3 }).events))).toContain(
      'consumption cheese -400000',
    )
  })

  it('C3: the size’s recipe replaces the product’s', () => {
    expect(short(movementsOf(sentLine({ variant_id: LARGE }).events))).toEqual([
      'consumption flour -400000',
    ])
    // A size without a recipe takes the product's.
    expect(short(movementsOf(sentLine({ variant_id: newId() }).events))).toEqual(consumed(C1))
  })

  it('C4 to C8: options add and take away, and nothing goes below zero', () => {
    const cheese = (fields: Parameters<typeof itemCopy>[0]) =>
      short(movementsOf(sentLine(fields).events)).filter((x) => x.includes('cheese'))
    expect(cheese({ modifiers: modifiers(EXTRA_CHEESE) })).toEqual(['consumption cheese -183333'])
    expect(cheese({ modifiers: modifiers(EXTRA_CHEESE, EXTRA_CHEESE) })).toEqual([
      'consumption cheese -233333',
    ])
    expect(cheese({ modifiers: modifiers(NO_CHEESE) })).toEqual([])
    expect(cheese({ modifiers: modifiers(NO_CHEESE_AT_ALL) })).toEqual([])
    expect(cheese({ modifiers: modifiers(NO_CHEESE, EXTRA_CHEESE) })).toEqual([
      'consumption cheese -50000',
    ])
    expect(cheese({ product_id: SALAD, modifiers: modifiers(EXTRA_CHEESE) })).toEqual([
      'consumption cheese -50000',
    ])
    expect(movementsOf(sentLine({ product_id: SALAD }).events)).toEqual([])
  })

  it('C20: less than half a thousandth is nothing; more units add up before rounding', () => {
    expect(movementsOf(sentLine({ product_id: SALTED }).events)).toEqual([])
    expect(short(movementsOf(sentLine({ product_id: SALTED, quantity: 3 }).events))).toEqual([
      'consumption salt -1',
    ])
  })

  it('each station takes from its warehouse, and a dish in two tickets counts once', () => {
    const id = newId()
    const [a, b] = [newId(), newId()]
    const all = movementsOf([
      opened(id),
      added(id, { item_id: a, variant_id: LARGE }),
      added(id, { item_id: b, variant_id: LARGE }),
      event(id, 'ItemsSent', {
        tickets: [
          { ticket_id: newId(), station_id: BAR, item_ids: [a] },
          { ticket_id: newId(), station_id: KITCHEN, item_ids: [a, b] },
        ],
      }),
    ])
    expect(all.map((m) => [m.itemId, m.warehouseId])).toEqual([
      [a, 'warehouse of the bar'],
      [b, 'warehouse of the kitchen'],
    ])
  })

  it('what is held waits, and what was already sent is not sent again', () => {
    const id = newId()
    const [a, b] = [newId(), newId()]
    const all = movementsOf([
      opened(id),
      added(id, { item_id: a, variant_id: LARGE }),
      added(id, { item_id: b, variant_id: LARGE, course: 'main' }),
      event(id, 'CourseHeld', { course: 'main' }),
      sent(id, [a, b]),
      event(id, 'CourseFired', { course: 'main' }),
      sent(id, [a, b]),
    ])
    expect(all.map((m) => m.itemId)).toEqual([a, b])
  })

  it('without a warehouse it cannot be recorded', () => {
    expect(() => movementsOf(sentLine().events, { warehouseFor: () => null })).toThrow(
      NoWarehouseError,
    )
  })
})

describe('voids', () => {
  it('C9: in parts, they put back exactly what it took', () => {
    const o = sentLine({ quantity: 3 })
    const all = movementsOf([...o.events, voided(o.id, o.item, 1), voided(o.id, o.item, 2)])
    expect(short(all).filter((x) => x.includes('return cheese'))).toEqual([
      'return cheese 133333',
      'return cheese 266667',
    ])
    expect(totals(all)).toEqual({ cheese: 0, flour: 0, oil: 0, tomato: 0 })
    expect(all.at(-1)).toMatchObject({ units: 2, reason: 'El cliente cambió' })
  })

  it('C10: what was made is waste instead of a sale; the stock does not change again', () => {
    const o = sentLine({ quantity: 3 })
    const void1 = voided(o.id, o.item, 1, true)
    const all = movementsOf([...o.events, void1])
    const mine = all.filter((m) => m.eventId === void1.id)
    expect(short(mine).slice(0, 2)).toEqual(['consumption cheese 133333', 'waste cheese -133333'])
    expect(totals(mine)).toEqual({ cheese: 0, flour: 0, oil: 0, tomato: 0 })
    expect(totals(all.filter((m) => m.type === 'consumption')).cheese).toBe(-266_667)
  })

  it('C13: what comes back is what it took, whatever the recipe says now', () => {
    const o = sentLine()
    const later = '2026-10-24T21:00:00.000Z'
    const recipesAt = (at: string) => (at < later ? BOOK : new RecipeBook([sauce, pizza(300)]))
    const all = orderMovements(
      [
        ...stored(o.events),
        {
          event: { ...voided(o.id, o.item, 1), hub_estimated_time: later, received_at: later },
          savedAt: later,
        },
      ],
      { ...EVERYTHING, recipesAt },
    )
    expect(short(all)).toContain('return flour 250000')
  })

  it('C15: canceling the order goes by how each dish was in the kitchen', () => {
    const id = newId()
    const [a, b, c, d] = [newId(), newId(), newId(), newId()]
    const all = movementsOf([
      opened(id),
      ...[a, b, c, d].map((item_id) => added(id, { item_id, variant_id: LARGE })),
      sent(id, [a, b, c]),
      event(id, 'ItemInPreparation', { item_ids: [c] }),
      event(id, 'ItemReady', { item_ids: [a] }),
      event(id, 'OrderCanceled', {}, { reason: 'Se fueron' }),
    ])
    expect(all.slice(3).map((m) => [m.itemId, m.type, m.quantity])).toEqual([
      [a, 'consumption', 400_000],
      [a, 'waste', -400_000],
      [b, 'return', 400_000],
      [c, 'return', 400_000],
    ])
  })
})

describe('changes after sending', () => {
  it('C11 and C12: only the difference, of what changed', () => {
    const without = sentLine({ quantity: 2 })
    expect(
      short(movementsOf([...without.events, changed(without.id, without.item, NO_CHEESE)])),
    ).toEqual([
      'consumption cheese -266667',
      'consumption flour -500000',
      'consumption oil -8000',
      'consumption tomato -200000',
      'return cheese 266667',
    ])
    const extra = sentLine({ quantity: 2 })
    const change = changed(extra.id, extra.item, EXTRA_CHEESE)
    expect(
      short(movementsOf([...extra.events, change]).filter((m) => m.eventId === change.id)),
    ).toEqual(['consumption cheese -100000'])
  })

  it('C26: what is taken out of a dish that was already made is waste; what is added is taken', () => {
    const o = sentLine({ quantity: 2 })
    const ready = event(o.id, 'ItemReady', { item_ids: [o.item] })
    const less = changed(o.id, o.item, NO_CHEESE)
    const mine = (events: OrderEvent[], id: string) =>
      short(movementsOf(events).filter((m) => m.eventId === id))
    const wasted = ['consumption cheese 266667', 'waste cheese -266667']
    expect(mine([...o.events, ready, less], less.id)).toEqual(wasted)
    const served = event(o.id, 'ItemServed', { item_ids: [o.item] })
    expect(mine([...o.events, ready, served, less], less.id)).toEqual(wasted)
    // The kitchen took it back: it is being made again.
    const again = event(o.id, 'ItemReturnedToQueue', { item_ids: [o.item] })
    expect(mine([...o.events, ready, again, less], less.id)).toEqual(['return cheese 266667'])
    const preparing = event(o.id, 'ItemInPreparation', { item_ids: [o.item] })
    expect(mine([...o.events, preparing, less], less.id)).toEqual(['return cheese 266667'])
    const extra = changed(o.id, o.item, EXTRA_CHEESE)
    expect(mine([...o.events, ready, extra], extra.id)).toEqual(['consumption cheese -100000'])
    // What was wasted does not come back when the dish is voided afterwards.
    const all = movementsOf([...o.events, ready, less, voided(o.id, o.item, 2)])
    expect(totals(all).cheese).toBe(-266_667)
  })

  it('C26: one pizza with 133,333 g of cheese, taken out when it is ready, and more', () => {
    const o = sentLine()
    const ready = event(o.id, 'ItemReady', { item_ids: [o.item] })
    const cheeseOf = (...events: OrderEvent[]) => {
      const out: Record<string, number> = {}
      for (const x of movementsOf([...o.events, ready, ...events]))
        if (x.ingredientId === 'cheese') out[x.type] = (out[x.type] ?? 0) + x.quantity
      return out
    }
    // Taken out and put back: one portion was wasted and another one was sold.
    expect(cheeseOf(changed(o.id, o.item, NO_CHEESE), changed(o.id, o.item))).toEqual({
      consumption: -133_333,
      waste: -133_333,
    })
    // And if the order is canceled then, nothing was sold: the two portions are waste.
    const canceled = event(o.id, 'OrderCanceled', {}, { reason: 'Se fueron' })
    expect(cheeseOf(changed(o.id, o.item, NO_CHEESE), changed(o.id, o.item), canceled)).toEqual({
      consumption: 0,
      waste: -266_666,
    })
  })

  it('a note, or the same options again, moves nothing', () => {
    const o = sentLine()
    const note = event(o.id, 'ItemModifiedAfterSend', {
      item_id: o.item,
      ticket_id: newId(),
      notes: 'Sin sal',
    })
    expect(movementsOf([...o.events, note, changed(o.id, o.item)])).toHaveLength(4)
  })

  it('an option can come to a dish without a recipe, and voiding it puts it back', () => {
    const o = sentLine({ product_id: SALAD })
    const all = movementsOf([
      ...o.events,
      changed(o.id, o.item, EXTRA_CHEESE),
      voided(o.id, o.item, 1),
    ])
    expect(short(all)).toEqual(['consumption cheese -50000', 'return cheese 50000'])
  })

  it('C14: dividing a line moves nothing; each part keeps its share', () => {
    const o = sentLine({ quantity: 3 })
    const part = newId()
    const split = event(o.id, 'ItemSplit', { item_id: o.item, new_item_id: part, quantity: 1 })
    const all = movementsOf([...o.events, split, voided(o.id, part, 1), voided(o.id, o.item, 2)])
    expect(all.some((m) => m.eventId === split.id)).toBe(false)
    expect(short(all).filter((x) => x.includes('return cheese'))).toEqual([
      'return cheese 133333',
      'return cheese 266667',
    ])
    expect(totals(all).cheese).toBe(0)
  })
})

describe('what is charged without being sent', () => {
  const closed = (id: string, extras: Partial<OrderEvent> = {}) =>
    event(id, 'OrderClosed', {}, extras)
  const reopened = (id: string) =>
    event(id, 'OrderReopened', {}, { reason: 'Faltaba algo por cobrar' })
  /** Two pizzas charged and never sent. */
  const charged = (extras: Partial<OrderEvent> = {}) => {
    const o = sentLine({ quantity: 2, unit_price: 0 })
    return { ...o, events: [...o.events.slice(0, 2), closed(o.id, extras)] as OrderEvent[] }
  }
  const TWO = { cheese: -266_667, flour: -500_000, oil: -8000, tomato: -200_000 }

  it('C21: it is taken when the order closes, at that hour and from its own station', () => {
    const o = charged()
    const asked: unknown[] = []
    const all = movementsOf(o.events, {
      warehouseFor: (line) => {
        asked.push(line)
        return 'the bar'
      },
    })
    expect(totals(all)).toEqual(TWO)
    expect(all.every((m) => m.type === 'consumption' && m.eventId === o.events[2]?.id)).toBe(true)
    expect(all.every((m) => m.warehouseId === 'the bar' && m.units === 2)).toBe(true)
    expect(asked).toEqual([
      { eventId: o.events[2]?.id, itemId: o.item, productId: PIZZA, stationId: null, at: TIME },
    ])
  })

  it('what is held is charged too, and what was sent is not taken again', () => {
    const o = sentLine({ unit_price: 0 })
    const held = newId()
    const all = movementsOf([
      ...o.events,
      added(o.id, { item_id: held, unit_price: 0, course: 'dessert' }),
      event(o.id, 'CourseHeld', { course: 'dessert' }),
      closed(o.id),
    ])
    expect(new Set(all.map((m) => m.itemId))).toEqual(new Set([o.item, held]))
    expect(totals(all).flour).toBe(-500_000)
  })

  it('C22: open again and sent, or closed again, it is not taken twice', () => {
    const o = charged()
    const once = short(movementsOf(o.events))
    const again = [...o.events, reopened(o.id), sent(o.id, [o.item])]
    // Not even if the recipe changed in between: it was taken with the one of when it was charged.
    let books = 0
    const recipesAt = () => (books++ === 0 ? BOOK : new RecipeBook([sauce, pizza(999)]))
    expect(short(movementsOf(again, { recipesAt }))).toEqual(once)
    expect(short(movementsOf([...again, closed(o.id)]))).toEqual(once)
    expect(short(movementsOf([...o.events, reopened(o.id), closed(o.id)]))).toEqual(once)
  })

  it('C23: open again, more or fewer units take or put back the difference', () => {
    const o = charged()
    const quantity = (n: number) => event(o.id, 'ItemChanged', { item_id: o.item, quantity: n })
    const more = movementsOf([...o.events, reopened(o.id), quantity(3)])
    expect(short(more.slice(4))).toEqual(consumed(C1))
    // Of how many units each movement is: the ones it moved, not all of the line's.
    expect(new Set(more.slice(4).map((m) => m.units))).toEqual(new Set([1]))
    const less = movementsOf([...o.events, reopened(o.id), quantity(3), quantity(1)])
    expect(new Set(less.slice(8).map((m) => m.type))).toEqual(new Set(['return']))
    expect(new Set(less.slice(8).map((m) => m.units))).toEqual(new Set([2]))
    expect(totals(less)).toEqual({
      cheese: -133_333,
      flour: -250_000,
      oil: -4000,
      tomato: -100_000,
    })
    // Before being charged, changing the quantity is only writing the order.
    expect(movementsOf([...o.events.slice(0, 2), quantity(3)])).toEqual([])
  })

  it('C24: open again and removed, canceled or voided after sending it, everything is back', () => {
    const o = charged()
    for (const end of [
      [event(o.id, 'ItemRemoved', { item_id: o.item })],
      [event(o.id, 'OrderCanceled', {}, { reason: 'Se fueron' })],
      [sent(o.id, [o.item]), voided(o.id, o.item, 1), voided(o.id, o.item, 1)],
    ]) {
      const all = movementsOf([...o.events, reopened(o.id), ...end])
      expect(totals(all)).toEqual({ cheese: 0, flour: 0, oil: 0, tomato: 0 })
      expect(all.some((m) => m.type === 'waste')).toBe(false)
    }
    const made = movementsOf([
      ...o.events,
      reopened(o.id),
      sent(o.id, [o.item]),
      voided(o.id, o.item, 2, true),
    ])
    expect(totals(made)).toEqual(TWO)
    expect(totals(made.filter((m) => m.type === 'waste'))).toEqual(TWO)
  })

  it('C25: charged before the inventory was on, closing it again takes nothing', () => {
    const at = (time: string) => ({ hub_estimated_time: time, received_at: time })
    const o = charged(at('2026-07-18T12:00:00.000Z'))
    const enabledAt = '2026-07-18T13:00:00.000Z'
    const saved = '2026-07-18T23:00:00.000Z'
    const after = at('2026-07-18T14:00:00.000Z')
    const run = (events: OrderEvent[]) => {
      const earlier: string[] = []
      const all = orderMovements(stored(events, saved), {
        ...EVERYTHING,
        enabledAt,
        onEarlier: (e) => earlier.push(e.event.type),
      })
      return { all, earlier }
    }
    const half = newId()
    const reopen = { ...reopened(o.id), ...after }
    const split = {
      ...event(o.id, 'ItemSplit', { item_id: o.item, new_item_id: half, quantity: 1 }),
      ...after,
    }
    expect(run([...o.events, reopen, split, closed(o.id, after)])).toEqual({
      all: [],
      earlier: ['OrderClosed'],
    })
    // Sent now, the kitchen does make it now.
    expect(totals(run([...o.events, reopen, sent(o.id, [o.item], KITCHEN, after)]).all)).toEqual(
      TWO,
    )
  })
})

describe('charged before the inventory was turned on (again)', () => {
  const at = (time: string) => ({ hub_estimated_time: time, received_at: time })
  const before = at('2026-07-18T12:00:00.000Z')
  const enabledAt = '2026-07-18T13:00:00.000Z'
  const after = at('2026-07-18T14:00:00.000Z')
  const own = <T extends OrderEvent>(e: T, extras: object) => ({ ...e, ...extras }) as T
  const reopen = (id: string, extras: object) =>
    own(event(id, 'OrderReopened', {}, { reason: 'Faltaba algo' }), extras)
  const close = (id: string, extras: object) => own(event(id, 'OrderClosed', {}), extras)
  const units = (id: string, item: string, quantity: number, extras: object) =>
    own(event(id, 'ItemChanged', { item_id: item, quantity }), extras)
  /** Two pizzas charged without sending them, before. */
  const start = () => {
    const o = sentLine({ quantity: 2, unit_price: 0 })
    const charge = close(o.id, before)
    return { ...o, charge, events: [...o.events.slice(0, 2), charge] as OrderEvent[] }
  }
  /** `recorded`: what an earlier time with it on did take, by event. */
  const flourOf = (events: OrderEvent[], recorded: string[] = []) => {
    const all = orderMovements(stored(events, '2026-07-18T23:00:00.000Z'), {
      ...EVERYTHING,
      enabledAt,
      takenEarlier: (eventId) => (recorded.includes(eventId) ? 2 : 0),
    }).filter((m) => m.ingredientId === 'flour')
    return all.map((m) => [m.type, m.quantity, m.units])
  }

  it('C27: what an earlier time took is not taken again, sent, closed or changed', () => {
    const o = start()
    const again = [...o.events, reopen(o.id, after)]
    const did = [o.charge.id]
    expect(flourOf([...again, sent(o.id, [o.item], KITCHEN, after)], did)).toEqual([])
    expect(flourOf([...again, close(o.id, after)], did)).toEqual([])
    expect(
      flourOf([...again, own(event(o.id, 'ItemRemoved', { item_id: o.item }), after)], did),
    ).toEqual([])
    // Each half of a divided line is as taken as the whole.
    const half = newId()
    const split = own(
      event(o.id, 'ItemSplit', { item_id: o.item, new_item_id: half, quantity: 1 }),
      after,
    )
    expect(flourOf([...again, split, sent(o.id, [o.item, half], KITCHEN, after)], did)).toEqual([])
    // Never taken (C25), sending it does take it.
    expect(flourOf([...again, sent(o.id, [o.item], KITCHEN, after)])).toEqual([
      ['consumption', -500_000, 2],
    ])
  })

  it('C27: nothing is missing if an earlier time took the line, whichever event did', () => {
    const o = start()
    const sending = sent(o.id, [o.item], KITCHEN, before)
    const reopening = reopen(o.id, before)
    const ordered = o.events.slice(0, 2)
    /** The events told as left out, when what took the line was `did`. */
    const told = (events: OrderEvent[], did: string | null) => {
      const earlier: string[] = []
      const all = orderMovements(stored(events, '2026-07-18T23:00:00.000Z'), {
        ...EVERYTHING,
        enabledAt,
        takenEarlier: (eventId, item) => (item === o.item && eventId === did ? 2 : 0),
        onEarlier: (e) => earlier.push(e.event.type),
      })
      expect(all).toEqual([])
      return earlier
    }
    // It was taken when it was charged; that it had been sent before arrives now.
    const late = [...ordered, sending, o.charge]
    expect(told(late, o.charge.id)).toEqual([])
    expect(told(late, null)).toEqual(['ItemsSent'])
    // And the other way around: it was sent after being charged, and the charge arrives now.
    const charged = [...ordered, o.charge, reopening, sending]
    expect(told(charged, sending.id)).toEqual([])
    expect(told(charged, null)).toEqual(['OrderClosed', 'ItemsSent'])
  })

  it('C29: a late charge of a divided line knows which half had been taken', () => {
    const o = start()
    const half = newId()
    const split = own(
      event(o.id, 'ItemSplit', { item_id: o.item, new_item_id: half, quantity: 1 }),
      before,
    )
    for (const [first, second] of [
      [o.item, half],
      [half, o.item],
    ] as const) {
      const sending = sent(o.id, [first], KITCHEN, before)
      const earlier: string[] = []
      const all = orderMovements(
        stored(
          [
            ...[...o.events, reopen(o.id, before), split, sending],
            sent(o.id, [second], KITCHEN, after),
          ],
          '2026-07-18T23:00:00.000Z',
        ),
        {
          ...EVERYTHING,
          enabledAt,
          takenEarlier: (eventId, item) => (eventId === sending.id && item === first ? 1 : 0),
          onEarlier: (e) => earlier.push(e.event.type),
        },
      ).filter((m) => m.ingredientId === 'flour')
      expect(all.map((m) => [m.itemId, m.quantity])).toEqual([[second, -250_000]])
      expect(earlier).toEqual([])
    }
  })

  it('C30: of 5 units sent before, 3 were not taken: they are told, also if they are voided', () => {
    const o = start()
    const sending = sent(o.id, [o.item], KITCHEN, before)
    const five = [...o.events, reopen(o.id, before), units(o.id, o.item, 5, before)]
    const told = (events: OrderEvent[]) => {
      const earlier: string[] = []
      const all = orderMovements(stored(events, '2026-07-18T23:00:00.000Z'), {
        ...EVERYTHING,
        enabledAt,
        takenEarlier: (eventId) => (eventId === o.charge.id ? 2 : 0),
        onEarlier: (e) => earlier.push(e.event.type),
      })
      expect(all).toEqual([])
      return earlier
    }
    expect(told([...five, sending])).toEqual(['ItemsSent'])
    expect(told([...five, sending, voided(o.id, o.item, 5)])).toEqual(['ItemsSent'])
    // Not sent yet, or taken out before: nobody made them.
    expect(told(five)).toEqual([])
    expect(told([...five, units(o.id, o.item, 2, before), sending])).toEqual([])
  })

  it('C28: from 2 to 5 units, only the 3 new ones are taken', () => {
    const o = start()
    const five = [...o.events, reopen(o.id, after), units(o.id, o.item, 5, after)]
    const three = ['consumption', -750_000, 3]
    for (const did of [[], [o.charge.id]]) {
      expect(flourOf(five, did)).toEqual([])
      expect(flourOf([...five, close(o.id, after)], did)).toEqual([three])
      // Closed again and again, once.
      const twice = [...five, close(o.id, after), reopen(o.id, after), close(o.id, after)]
      expect(flourOf(twice, did)).toEqual([three])
    }
    const sending = sent(o.id, [o.item], KITCHEN, after)
    expect(flourOf([...five, sending], [o.charge.id])).toEqual([three])
    expect(flourOf([...five, sending])).toEqual([['consumption', -1_250_000, 5]])
    // Charged and then sent: the 2 that nobody ever took are taken then.
    const closing = [...five, close(o.id, after), reopen(o.id, after)]
    expect(flourOf([...closing, sending])).toEqual([three, ['consumption', -500_000, 2]])
    expect(flourOf([...closing, sending], [o.charge.id])).toEqual([three])
  })

  it('C28: with fewer units, the new ones are the first to go', () => {
    const o = start()
    const did = [o.charge.id]
    const five = [
      ...o.events,
      reopen(o.id, after),
      units(o.id, o.item, 5, after),
      close(o.id, after),
      reopen(o.id, after),
    ]
    expect(flourOf([...five, units(o.id, o.item, 1, after)], did)).toEqual([
      ['consumption', -750_000, 3],
      ['return', 750_000, 3],
    ])
    const kitchen = [...five, sent(o.id, [o.item], KITCHEN, after)]
    expect(flourOf([...kitchen, own(voided(o.id, o.item, 4), after)], did)).toEqual([
      ['consumption', -750_000, 3],
      ['return', 750_000, 3],
    ])
    const half = newId()
    const split = own(
      event(o.id, 'ItemSplit', { item_id: o.item, new_item_id: half, quantity: 4 }),
      after,
    )
    const parts = [...kitchen, split]
    const [one, four] = [voided(o.id, o.item, 1), voided(o.id, half, 4)].map((e) => own(e, after))
    expect(flourOf([...parts, one as OrderEvent], did)).toHaveLength(1)
    expect(flourOf([...parts, four as OrderEvent], did)).toEqual([
      ['consumption', -750_000, 3],
      ['return', 750_000, 3],
    ])
    expect(
      flourOf(
        [...kitchen, own(event(o.id, 'OrderCanceled', {}, { reason: 'Se fueron' }), after)],
        did,
      ),
    ).toEqual([
      ['consumption', -750_000, 3],
      ['return', 750_000, 3],
    ])
  })
})

describe('what does not move the stock', () => {
  it('moving a dish: it is voided from its new order, from where it was taken', () => {
    const o = sentLine({ variant_id: LARGE })
    const target = newId()
    const copy = itemCopy({ item_id: o.item, product_id: PIZZA, variant_id: LARGE, name: 'Pizza' })
    const move = event(o.id, 'ItemsMoved', {
      target_order_id: target,
      items: [
        { item: copy, status: 'sent', voided_quantity: 0, added_by: o.events[1]?.user_id ?? '' },
      ],
    })
    const all = movementsOf([opened(target), ...o.events, move, voided(target, o.item, 1)])
    expect(all.map((m) => [m.orderId, m.type, m.quantity])).toEqual([
      [o.id, 'consumption', -400_000],
      [target, 'return', 400_000],
    ])
  })

  it('an event the register PC did not apply, or that does not apply', () => {
    const o = sentLine({ variant_id: LARGE })
    const first = voided(o.id, o.item, 1)
    const judged = { ...voided(o.id, o.item, 1), unapplied: true as const }
    expect(movementsOf([...o.events, judged])).toHaveLength(1)
    // The second void of the same dish, from before the hub marked them.
    expect(movementsOf([...o.events, first, voided(o.id, o.item, 1)])).toHaveLength(2)
  })

  it('a void before its send has arrived, and then with it', () => {
    const o = sentLine({ variant_id: LARGE })
    const last = voided(o.id, o.item, 1)
    expect(movementsOf([...o.events.slice(0, 2), last])).toEqual([])
    expect(totals(movementsOf([...o.events, last]))).toEqual({ flour: 0 })
  })

  it('C19: what was sent before the inventory was on, not even when it is voided or changed', () => {
    const o = sentLine({ quantity: 2 })
    const enabledAt = new Date(Date.parse(TIME) + 1).toISOString()
    const after = { hub_estimated_time: enabledAt, received_at: enabledAt }
    const events = [
      ...stored(o.events),
      ...stored(
        [
          changed(o.id, o.item, EXTRA_CHEESE),
          voided(o.id, o.item, 1),
          voided(o.id, o.item, 1, true),
        ].map((e) => ({ ...e, ...after })),
        enabledAt,
      ),
    ]
    expect(orderMovements(events, { ...EVERYTHING, enabledAt })).toEqual([])
    expect(orderMovements(events, { ...EVERYTHING, enabledAt: TIME })).not.toEqual([])
  })
})

describe('at what cost', () => {
  const flour = (stock: Stock, movements: readonly OrderMovement[]) =>
    movements
      .filter((m) => m.ingredientId === 'flour')
      .reduce((s, m) => moveStock(s, m.quantity).after, stock)

  it('C16: it can end below zero', () => {
    const start = initialStock(100_000, unitCost(4400, KG)).after
    expect(flour(start, movementsOf(sentLine().events))).toMatchObject({
      quantity: -150_000,
      value: -66_000,
    })
  })

  it('C17: with no known cost it is worth nothing yet', () => {
    expect(flour(EMPTY_STOCK, movementsOf(sentLine().events))).toEqual({
      quantity: -250_000,
      value: 0,
      average: null,
    })
  })

  it('C18: what comes back does at the average of now, which stays', () => {
    const o = sentLine()
    const [takes] = movementsOf(o.events).filter((m) => m.ingredientId === 'flour')
    const out = moveStock(initialStock(KG, unitCost(4400, KG)).after, takes?.quantity ?? 0)
    expect(out.value).toBe(-110_000)
    // 250 g at $6.000 the kilo: 750 g at $4.400 and 250 g at $6.000 are $4.800 the kilo.
    const bought = enterStock(out.after, 250_000, 150_000).after
    const back = moveStock(bought, 250_000)
    expect(back.value).toBe(120_000)
    expect(back.after.average).toEqual(unitCost(4800, KG))
  })
})

describe('when it happened', () => {
  const t = (hub_estimated_time: string, received_at: string, saved = '2026-10-24T23:00:00.000Z') =>
    stockTime({ hub_estimated_time, received_at }, saved)

  it('is the device’s corrected time if it is reasonable, or the register PC’s', () => {
    expect(t('2026-10-24T19:00:00.000Z', TIME)).toBe('2026-10-24T19:00:00.000Z')
    expect(t('2026-10-24T08:00:00.000Z', TIME)).toBe('2026-10-24T08:00:00.000Z')
    expect(t('2026-10-24T07:59:59.999Z', TIME)).toBe(TIME)
    expect(t('2026-10-24T20:01:00.000Z', TIME)).toBe('2026-10-24T20:01:00.000Z')
    expect(t('2026-10-24T20:01:00.001Z', TIME)).toBe(TIME)
    expect(t('nonsense', TIME)).toBe(TIME)
  })

  it('is never later than when the cloud stored it', () => {
    expect(t('2027-01-01T00:00:00.000Z', '2027-01-01T00:00:00.000Z')).toBe(
      '2026-10-24T23:00:00.000Z',
    )
  })
})

describe('recipes that should not be there', () => {
  it('a loop or a missing sub-recipe takes nothing, and does not hang', () => {
    const inner = (id: string): RecipeItem => ({ ...item(id, 100), type: 'sub_recipe' })
    const book = new RecipeBook([
      recipe('sub_recipe', null, [inner('b'), item('flour', 1)], 1, 'a'),
      recipe('sub_recipe', null, [inner('a')], 1, 'b'),
      recipe('product', PIZZA, [inner('a'), inner('gone')]),
    ])
    const uses = book.dish({ productId: PIZZA, variantId: null, modifierIds: [] })
    expect([...uses.keys()]).toEqual(['flour'])
  })
})

describe('for any service', () => {
  /** A recipe for each product and option the service made up, the same every time. */
  const bookFor = (log: readonly OrderEvent[]) => {
    const recipes = new Map<string, Recipe>()
    let n = 0
    const next = () => ++n
    const option = (id: string) =>
      recipes.set(
        id,
        recipe('modifier', id, [
          { ...item('cheese', 0), quantity: next() % 2 ? -70_001 : 33_333, waste: 700 },
        ]),
      )
    for (const e of log) {
      if (e.type === 'ItemAdded') {
        recipes.set(
          e.data.product_id,
          recipe(
            'product',
            e.data.product_id,
            [item('flour', 100 + next() / 7, 300), item('cheese', next() % 90, 1100)].filter(
              (x) => x.quantity > 0,
            ),
            3,
          ),
        )
        for (const m of e.data.modifiers) option(m.modifier_id)
      }
      if (e.type === 'ItemModifiedAfterSend')
        for (const m of e.data.modifiers ?? []) option(m.modifier_id)
    }
    return new RecipeBook([...recipes.values()])
  }

  /** The lines some charge found without sending: they count as sold too, also as they are divided. */
  const chargedUnsent = (log: readonly OrderEvent[]) => {
    const orders = new Map<string, OrderState | null>()
    const charged = new Set<string>()
    for (const e of log)
      for (const id of new Set([e.aggregate_id, ...e.related])) {
        const before = orders.get(id) ?? null
        const { status } = applyEvent(before, e)
        orders.set(id, status)
        if (status === before || id !== e.aggregate_id) continue
        if (e.type === 'OrderClosed')
          for (const i of Object.values(before?.items ?? {}))
            if (i.status === 'pending' || i.status === 'held') charged.add(i.id)
        if (e.type === 'ItemSplit' && charged.has(e.data.item_id)) charged.add(e.data.new_item_id)
      }
    return charged
  }

  it('what counts as sold is what is left alive, and nothing is lost on the way', () => {
    /** How many of each kind, and by which event, so the property is known to try them all. */
    const seen: Record<string, number> = {}
    fc.assert(
      fc.property(fc.array(actionArb, { minLength: 10, maxLength: 60, size: 'max' }), (actions) => {
        const service = new Service()
        for (const a of actions) service.step(a)
        const book = bookFor(service.log)
        const all = movementsOf(service.log, { recipesAt: () => book })
        const types = new Map(service.log.map((e) => [e.id, e.type]))
        for (const m of all)
          for (const key of [m.type, types.get(m.eventId) ?? '']) seen[key] = (seen[key] ?? 0) + 1
        // Each kind goes one way; the consumption that goes up is always half of a waste.
        all.forEach((m, i) => {
          if (m.type === 'return') expect(m.quantity).toBeGreaterThan(0)
          if (m.type === 'waste')
            expect(all[i - 1]).toMatchObject({ type: 'consumption', quantity: -m.quantity })
          if (m.type === 'consumption' && m.quantity > 0) expect(all[i + 1]?.type).toBe('waste')
          if (m.type !== 'consumption') return
          expect(Number.isSafeInteger(m.quantity) && m.quantity !== 0).toBe(true)
        })
        // What is not waste nor came back is what the orders still have, by their recipes.
        const expected: Record<string, number> = {}
        const charged = chargedUnsent(service.log)
        for (const status of service.statuses)
          if (status && status.status !== 'canceled')
            for (const i of Object.values(status.items)) {
              if (i.status === 'voided') continue
              if ((i.status === 'pending' || i.status === 'held') && !charged.has(i.id)) continue
              const uses = book.dish({
                productId: i.productId,
                variantId: i.variantId,
                modifierIds: i.modifiers.map((m) => m.modifierId),
              })
              for (const [id, f] of uses)
                expected[id] =
                  (expected[id] ?? 0) +
                  (Number(f.n) / Number(f.d)) * (i.quantity - i.voidedQuantity)
            }
        const sold = totals(all.filter((m) => m.type !== 'waste'))
        // Half a thousandth per rounding: each line, void and division makes one.
        for (const id of ['flour', 'cheese'])
          expect(Math.abs((sold[id] ?? 0) + (expected[id] ?? 0))).toBeLessThanOrEqual(
            actions.length,
          )
      }),
      { numRuns: 1500, seed: 20261222 },
    )
    // The last two only count after charging and opening again: the next property makes them.
    const kinds = ['consumption', 'return', 'waste', ...STOCK_EVENTS.slice(0, 5)]
    expect(kinds.filter((k) => (seen[k] ?? 0) < 20)).toEqual([])
  })

  it('charging and opening again, in any mix with sending, takes each unit once', () => {
    const step = fc.record({
      line: fc.nat(9),
      act: fc.constantFrom('charge', 'charge', 'send', 'units', 'split', 'void', 'remove'),
      units: fc.nat(9),
    })
    const seen: Record<string, number> = {}
    fc.assert(
      fc.property(fc.array(step, { minLength: 5, maxLength: 30, size: 'max' }), (steps) => {
        const id = newId()
        const first = newId()
        const events: OrderEvent[] = [
          opened(id),
          added(id, { item_id: first, quantity: 4, unit_price: 0 }),
        ]
        type Own = { id: string; units: number; sent: boolean; taken: boolean }
        const lines: Own[] = [{ id: first, units: 4, sent: false, taken: false }]
        for (const s of steps) {
          const line = lines[s.line % lines.length]
          if (!line || line.units === 0) continue
          const units = 1 + (s.units % line.units)
          if (s.act === 'charge') {
            events.push(
              event(id, 'OrderClosed', {}),
              event(id, 'OrderReopened', {}, { reason: 'Faltaba algo' }),
            )
            for (const l of lines) if (l.units > 0) l.taken = true
          } else if (s.act === 'send' && !line.sent) {
            events.push(sent(id, [line.id]))
            Object.assign(line, { sent: true, taken: true })
          } else if (s.act === 'units' && !line.sent) {
            line.units = 1 + s.units
            events.push(event(id, 'ItemChanged', { item_id: line.id, quantity: line.units }))
          } else if (s.act === 'remove' && !line.sent) {
            events.push(event(id, 'ItemRemoved', { item_id: line.id }))
            line.units = 0
          } else if (s.act === 'void' && line.sent) {
            events.push(voided(id, line.id, units))
            line.units -= units
          } else if (s.act === 'split' && units < line.units) {
            const part = { ...line, id: newId(), units }
            events.push(
              event(id, 'ItemSplit', { item_id: line.id, new_item_id: part.id, quantity: units }),
            )
            line.units -= units
            lines.push(part)
          }
        }
        const all = movementsOf(events)
        const types = new Map(events.map((e) => [e.id, e.type]))
        for (const m of all) {
          const type = types.get(m.eventId) ?? ''
          seen[type] = (seen[type] ?? 0) + 1
        }
        const units = lines.reduce((n, l) => n + (l.taken ? l.units : 0), 0)
        expect((totals(all).flour ?? 0) + units * 250_000).toBe(0)
        // With thirds in the recipe, each step can round by half a thousandth.
        expect(Math.abs((totals(all).cheese ?? 0) + (units * 400_000) / 3)).toBeLessThanOrEqual(
          steps.length,
        )
      }),
      { numRuns: 500, seed: 20261222 },
    )
    for (const kind of ['OrderClosed', 'ItemsSent', 'ItemChanged', 'ItemRemoved', 'ItemVoided'])
      expect([kind, (seen[kind] ?? 0) > 100]).toEqual([kind, true])
  })

  it('sending, dividing, changing and voiding everything unmade leaves the quantities as they were', () => {
    const step = fc.record({
      line: fc.nat(9),
      act: fc.constantFrom('void', 'split', 'change'),
      units: fc.nat(9),
    })
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 40 }),
        fc.array(step, { maxLength: 25 }),
        (quantity, steps) => {
          const o = sentLine({ quantity })
          const events = [...o.events]
          const lines = [{ id: o.item, units: quantity }]
          const options = [[], [NO_CHEESE], [EXTRA_CHEESE], [EXTRA_CHEESE, NO_CHEESE_AT_ALL]]
          for (const s of steps) {
            const line = lines[s.line % lines.length]
            if (!line || line.units === 0) continue
            if (s.act === 'change')
              events.push(
                changed(o.id, line.id, ...(options[s.units % options.length] ?? [])),
                event(o.id, 'ChangesSent', { item_ids: [line.id], order_note: false }),
              )
            else {
              const units = 1 + (s.units % line.units)
              if (s.act === 'split') {
                if (units === line.units) continue
                const part = newId()
                events.push(
                  event(o.id, 'ItemSplit', {
                    item_id: line.id,
                    new_item_id: part,
                    quantity: units,
                  }),
                )
                lines.push({ id: part, units })
              } else events.push(voided(o.id, line.id, units))
              line.units -= units
            }
          }
          for (const line of lines)
            if (line.units > 0) events.push(voided(o.id, line.id, line.units))
          const all = movementsOf(events)
          for (const total of Object.values(totals(all))) expect(total).toBe(0)
          // The same whatever the numbers they came with: only their place counts.
          const renumbered = events.map((e) => ({ ...e, sequence: 7 }))
          expect(movementsOf(renumbered)).toEqual(all)
        },
      ),
      { numRuns: 200, seed: 20261222 },
    )
  })

  it('a part of the events never fails, and all of them give the same as always', () => {
    const o = sentLine({ quantity: 3 })
    const events = [
      ...o.events,
      changed(o.id, o.item, EXTRA_CHEESE),
      voided(o.id, o.item, 1),
      voided(o.id, o.item, 2, true),
    ]
    for (let seed = 0; seed < 50; seed++) {
      const some = new Set(shuffle(events, seed).slice(0, seed % events.length))
      expect(() => movementsOf(events.filter((e) => some.has(e)))).not.toThrow()
    }
    expect(totals(movementsOf(events).filter((m) => m.type === 'waste')).cheese).toBe(-366_667)
  })
})
