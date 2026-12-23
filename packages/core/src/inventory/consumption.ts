import type { Channel } from '../events/common'
import type { OrderEvent, OrderEventType } from '../events/order'
import {
  addFractions,
  type Fraction,
  reduceFraction,
  roundSigned,
  toInteger,
} from '../money/arithmetic'
import { applyEvent } from '../order/apply'
import type { ItemStatus, OrderItem, OrderState } from '../order/state'
import { grossQuantity, type Recipe, type RecipeItem, type RecipeTarget } from './costs'
import { THOUSANDTHS } from './quantities'

// What an order takes from the stock (task 2.3, ADR-022, docs/DINERO.md#consumo-devolución-y-merma-de-un-pedido):
// its events, replayed with the same reducer as everywhere, give the movements they should have.
// It is always the whole answer, never «one more»: whoever stores it compares it with what is
// already stored, so an event that comes twice, late or out of order changes nothing or just the
// difference.

/**
 * The events that take from the stock or put back; the rest only say how the order was. The last
 * two only do it with a line that was charged without being sent, when the order is open again.
 */
export const STOCK_EVENTS: readonly OrderEventType[] = [
  'ItemsSent',
  'OrderClosed',
  'ItemModifiedAfterSend',
  'ItemVoided',
  'OrderCanceled',
  'ItemChanged',
  'ItemRemoved',
]

// ── What a dish takes ──────────────────────────────────────────────────────────────────────────

/** What something takes of each ingredient, exact, in thousandths. */
type Uses = ReadonlyMap<string, Fraction>

const times = (a: Fraction, b: Fraction): Fraction => reduceFraction({ n: a.n * b.n, d: a.d * b.d })

function add(to: Map<string, Fraction>, uses: Uses, factor?: Fraction) {
  for (const [id, quantity] of uses) {
    const more = factor ? times(quantity, factor) : quantity
    const before = to.get(id)
    to.set(id, before ? addFractions(before, more) : more)
  }
}

export interface OrderedDish {
  productId: string
  variantId: string | null
  /** Its options; one chosen twice comes twice. */
  modifierIds: readonly string[]
}

/** The recipes in use at some moment. */
export class RecipeBook {
  private readonly byId = new Map<string, Recipe>()
  private readonly byTarget = new Map<string, Recipe>()
  private readonly subRecipes = new Map<string, Uses>()
  private readonly open = new Set<string>()
  private readonly dishes = new Map<string, Uses>()

  constructor(recipes: readonly Recipe[]) {
    for (const r of recipes) {
      if (r.target === 'sub_recipe') this.byId.set(r.id, r)
      else if (r.targetId) this.byTarget.set(`${r.target}:${r.targetId}`, r)
    }
  }

  private of(target: RecipeTarget, id: string | null): Recipe | undefined {
    return id === null ? undefined : this.byTarget.get(`${target}:${id}`)
  }

  /** What each thousandth the recipe makes takes. */
  private perThousandth(recipe: Recipe): Uses {
    const out = new Map<string, Fraction>()
    const share = { n: 1n, d: BigInt(recipe.yield) }
    for (const item of recipe.items) {
      const taken = times(grossQuantity(item), share)
      if (item.type === 'ingredient') add(out, new Map([[item.id, taken]]))
      else add(out, this.subRecipe(item), taken)
    }
    return out
  }

  private subRecipe({ id }: Pick<RecipeItem, 'id'>): Uses {
    const known = this.subRecipes.get(id)
    if (known) return known
    const recipe = this.byId.get(id)
    // Editing refuses loops and missing sub-recipes; if one were stored, it takes nothing.
    if (!recipe || this.open.has(id)) return new Map()
    this.open.add(id)
    const out = this.perThousandth(recipe)
    this.open.delete(id)
    this.subRecipes.set(id, out)
    return out
  }

  /** What one unit takes: its size's recipe or else its product's, and its options'. */
  dish({ productId, variantId, modifierIds }: OrderedDish): Uses {
    const key = [productId, variantId, ...[...modifierIds].sort()].join(':')
    const known = this.dishes.get(key)
    if (known) return known
    const recipes = [
      this.of('variant', variantId) ?? this.of('product', productId),
      ...modifierIds.map((id) => this.of('modifier', id)),
    ]
    const total = new Map<string, Fraction>()
    for (const recipe of recipes)
      if (recipe) add(total, this.perThousandth(recipe), { n: BigInt(THOUSANDTHS), d: 1n })
    // Only after adding everything: an option that takes away more than there is leaves it at
    // zero, it never puts back.
    const out = new Map([...total].filter(([, q]) => q.n > 0n))
    this.dishes.set(key, out)
    return out
  }
}

// ── When it happened ───────────────────────────────────────────────────────────────────────────

/** The hub's window for a device's estimated time (`timeForDay` in @pos/sync). */
const BEFORE_MAX_MS = 12 * 60 * 60 * 1000
const AFTER_MAX_MS = 60 * 1000

/**
 * When something was done, for the inventory: the device's time as the hub corrected it, if it is
 * reasonable, or else when the hub got it (the same rule as the business day); and never later
 * than when the cloud stored it (ADR-021: no clock is ahead of the cloud's).
 */
export function stockTime(
  event: Pick<OrderEvent, 'hub_estimated_time' | 'received_at'>,
  savedAt: string,
): string {
  const estimated = Date.parse(event.hub_estimated_time)
  const received = Date.parse(event.received_at)
  const late = received - estimated
  const at = late <= BEFORE_MAX_MS && late >= -AFTER_MAX_MS ? estimated : received
  const saved = Date.parse(savedAt)
  return new Date(Math.min(at, saved)).toISOString()
}

// ── What an order's events do ──────────────────────────────────────────────────────────────────

/** An event as the cloud stored it. */
export interface StoredEvent {
  event: OrderEvent
  savedAt: string
}

/** A movement the events of an order should have. */
export interface OrderMovement {
  type: 'consumption' | 'return' | 'waste'
  eventId: string
  orderId: string
  itemId: string
  warehouseId: string
  ingredientId: string
  /** Thousandths, with its sign. */
  quantity: number
  at: string
  userId: string
  reason: string | null
  /** The dish as it was ordered, and of how many units it is. */
  dish: string
  units: number
  tableId: string | null
  channel: Channel
  orderNumber: number | null
  /** What took the line in the first place. */
  taken: TakenLine
}

/** Where a line is taken from: the event that did it, to find it again. */
export interface TakenLine {
  eventId: string
  itemId: string
  productId: string
  /** The station it was sent to, or null: it was charged without being sent to any. */
  stationId: string | null
  at: string
}

export interface ConsumptionContext {
  /** What was sent, or charged without sending it, before this moment neither takes nor puts back. */
  enabledAt: string
  /** Told of each event that took nothing for being before `enabledAt`. */
  onEarlier?: (event: StoredEvent) => void
  /**
   * How many units of that line that event took in an earlier time with the inventory on, before it
   * was turned off and on. What was taken is not taken again.
   */
  takenEarlier?: (eventId: string, itemId: string) => number
  recipesAt: (at: string) => RecipeBook
  /** The warehouse of a line, or null if the location has none. */
  warehouseFor: (line: TakenLine) => string | null
}

/** The location has no warehouse to take from: it cannot be recorded yet. */
export class NoWarehouseError extends Error {
  constructor() {
    super('The location has no warehouse in use')
  }
}

/** What a line really took, which is what comes back or is wasted later. */
interface Line {
  taken: TakenLine
  warehouseId: string
  recipes: RecipeBook
  /** What one unit takes with its options as they are now. */
  exact: Uses
  /** Whole thousandths taken for the units it has left. */
  used: Map<string, number>
}

/**
 * Units of a line sent or charged before the inventory was on: closing their order again is not a
 * sale. The rest of its units, if it has more now, are new.
 */
interface EarlierUnits {
  /** Taken from the stock back then: never again, and nothing of them comes back. */
  taken: number
  /** Never taken: if they are sent now, the kitchen makes them now. */
  untaken: number
  /** The never taken ones, and those of them voided after being sent: they have to be told. */
  missing: number
  /** The events that left them out. */
  told: StoredEvent[]
}

const isUnsent = (status: ItemStatus) => status === 'pending' || status === 'held'
const live = (item: OrderItem) => item.quantity - item.voidedQuantity
/** Takes so many units out of the earlier ones: the last that came are the first to go. */
function splitEarlier(from: EarlierUnits, units: number) {
  const untaken = Math.min(units, from.untaken)
  const taken = Math.min(units - untaken, from.taken)
  from.untaken -= untaken
  from.taken -= taken
  return { taken, untaken }
}
const dishOf = (item: OrderItem): OrderedDish => ({
  productId: item.productId,
  variantId: item.variantId,
  modifierIds: item.modifiers.map((m) => m.modifierId),
})
const forUnits = (exact: Fraction, units: number) =>
  toInteger(roundSigned(exact.n * BigInt(units), exact.d))
const sameFraction = (a: Fraction | undefined, b: Fraction | undefined) =>
  a?.n === b?.n && a?.d === b?.d

/** Takes `units` of the `of` a line has left out of what it used: all of them take all of it. */
function takeOut(line: Line, units: number, of: number): Map<string, number> {
  const out = new Map<string, number>()
  for (const [id, used] of line.used) {
    const left = toInteger(roundSigned(BigInt(used) * BigInt(of - units), BigInt(of)))
    line.used.set(id, left)
    if (used !== left) out.set(id, used - left)
  }
  return out
}

/**
 * Whether a dish in the kitchen was already made, when its order is canceled or an option is taken
 * out of it: the event does not say it, so it is what «Anular» proposes for a dish in that state.
 */
const wasMade = (status: ItemStatus) => status === 'ready' || status === 'served'

/**
 * The movements the events of some orders should have. `events` must be every event of every order
 * they touch (dishes move between orders), in the order they happened; what is missing is as if it
 * had not happened yet.
 */
export function orderMovements(
  events: readonly StoredEvent[],
  context: ConsumptionContext,
): OrderMovement[] {
  const orders = new Map<string, OrderState | null>()
  /** Lines taken with the inventory on, by item: the id stays when the dish moves. */
  const lines = new Map<string, Line>()
  const earlier = new Map<string, EarlierUnits>()
  const earlierOf = (item: OrderItem) => {
    const known = earlier.get(item.id)
    if (known) return known
    const fresh: EarlierUnits = { taken: 0, untaken: 0, missing: 0, told: [] }
    earlier.set(item.id, fresh)
    return fresh
  }
  /** The line each one was divided from in the first place. */
  const origins = new Map<string, string>()
  const originOf = (item: OrderItem) => origins.get(item.id) ?? item.id
  /** The units of a line that count: all of them but the ones charged before it was on. */
  const counted = (item: OrderItem) => {
    const e = earlier.get(item.id)
    return live(item) - (e ? e.taken + e.untaken : 0)
  }
  const enabledAt = Date.parse(context.enabledAt)
  const out: OrderMovement[] = []

  events.forEach((entry, i) => {
    const { event: stored, savedAt } = entry
    // Its place in the list: two register PCs of a location may have used the same number.
    const event: OrderEvent = { ...stored, sequence: i + 1 }
    const before = orders.get(event.aggregate_id) ?? null
    let applied = false
    for (const id of new Set([event.aggregate_id, ...event.related, ...(event.affects ?? [])])) {
      const was = orders.get(id) ?? null
      const { status, issue } = applyEvent(was, event)
      orders.set(id, status)
      if (id === event.aggregate_id)
        applied = status !== was && (!issue || issue.type === 'items_omitted')
    }
    const after = orders.get(event.aggregate_id)
    if (!applied || !before || !after) return

    const at = stockTime(event, savedAt)
    const record = (
      type: OrderMovement['type'],
      item: OrderItem,
      units: number,
      line: Line,
      ingredientId: string,
      quantity: number,
    ) =>
      out.push({
        type,
        eventId: event.id,
        orderId: event.aggregate_id,
        itemId: item.id,
        warehouseId: line.warehouseId,
        ingredientId,
        quantity,
        at,
        userId: event.user_id,
        reason: event.reason,
        dish: item.name,
        units,
        tableId: before.tableId,
        channel: before.channel,
        orderNumber: before.dayNumber,
        taken: line.taken,
      })
    /**
     * What a line does not use any more: back to the shelf, or wasted if the dish was made. It
     * already went out when it was sent, so then it only stops being a sale: the two together, so
     * the stock ends as it was and each type adds up to what really happened.
     */
    const giveBack = (
      item: OrderItem,
      units: number,
      line: Line,
      ingredientId: string,
      quantity: number,
      made: boolean,
    ) => {
      if (made) {
        record('consumption', item, units, line, ingredientId, quantity)
        record('waste', item, units, line, ingredientId, -quantity)
      } else record('return', item, units, line, ingredientId, quantity)
    }
    /**
     * Leaves a line with what its units take now of those ingredients: records the difference, as
     * of `moved` units.
     */
    const settle = (
      item: OrderItem,
      line: Line,
      moved: number,
      exact: Uses,
      ingredients: Iterable<string>,
      made = false,
    ) => {
      const units = counted(item)
      for (const id of [...new Set(ingredients)].sort()) {
        const used = line.used.get(id) ?? 0
        const now = exact.get(id)
        const target = now ? forUnits(now, units) : 0
        line.used.set(id, target)
        if (target > used) record('consumption', item, moved, line, id, used - target)
        else if (target < used) giveBack(item, moved, line, id, used - target, made)
      }
    }
    /** Takes a line for the first time: once, whether it is sent or charged first. */
    const take = (item: OrderItem, stationId: string | null) => {
      const taken = {
        eventId: event.id,
        itemId: item.id,
        productId: item.productId,
        stationId,
        at,
      }
      // Also with no recipe: an option added later may have one.
      const warehouseId = context.warehouseFor(taken)
      if (warehouseId === null) throw new NoWarehouseError()
      const recipes = context.recipesAt(at)
      const exact = recipes.dish(dishOf(item))
      const line: Line = { taken, warehouseId, recipes, exact, used: new Map() }
      lines.set(item.id, line)
      settle(item, line, counted(item), exact, exact.keys())
    }
    /**
     * Marks those units as taken back then: the ones that count or else the ones left out. Returns
     * how many the line does not have.
     */
    const credit = (item: OrderItem, units: number): number => {
      const e = earlierOf(item)
      const own = Math.min(units, Math.max(0, counted(item)))
      const rest = Math.min(units - own, e.untaken)
      const found = Math.min(units - own, e.missing)
      e.taken += own + rest
      e.untaken -= rest
      e.missing -= found
      return units - own - found
    }
    /**
     * What this event took in an earlier time, unit by unit. If a line has fewer than it took, it was
     * divided since by something that arrived late: the rest are of its other parts.
     */
    const creditEarlier = (items: readonly OrderItem[]) => {
      const spare = new Map<string, number>()
      for (const item of items) {
        const units = context.takenEarlier?.(event.id, item.id) ?? 0
        if (units > 0)
          spare.set(originOf(item), (spare.get(originOf(item)) ?? 0) + credit(item, units))
      }
      for (const item of items) {
        const units = spare.get(originOf(item)) ?? 0
        if (units > 0) spare.set(originOf(item), credit(item, units))
      }
    }
    /** What is sold before the inventory was on and nobody took: it is left out, and told. */
    const leaveOut = (items: Iterable<OrderItem>) => {
      for (const item of items) {
        const units = lines.has(item.id) ? 0 : Math.max(0, counted(item))
        if (units === 0 && !earlier.get(item.id)?.untaken) continue
        const e = earlierOf(item)
        e.untaken += units
        e.missing += units
        e.told.push(entry)
      }
    }
    /** Units that will not be sold: first the ones that count. */
    const drop = (item: OrderItem, units: number, made: boolean) => {
      const own = counted(item)
      const mine = Math.min(units, own)
      const e = earlier.get(item.id)
      if (e) {
        const { untaken } = splitEarlier(e, units - mine)
        // Never sent, nobody made them: nothing is missing.
        if (isUnsent(item.status)) e.missing -= untaken
      }
      const line = lines.get(item.id)
      if (!line || mine === 0) return
      for (const [id, quantity] of takeOut(line, mine, own))
        giveBack(item, mine, line, id, quantity, made)
    }

    switch (event.type) {
      case 'ItemsSent': {
        // In two tickets, it is one dish; and only what this event did send, if it was not taken
        // already when the order was charged.
        const sent = new Map<OrderItem, string>()
        for (const ticket of event.data.tickets)
          for (const itemId of ticket.item_ids) {
            const item = before.items[itemId]
            if (item?.status !== 'pending' || sent.has(item)) continue
            if (!lines.has(itemId) || earlier.get(itemId)?.untaken)
              sent.set(item, ticket.station_id)
          }
        creditEarlier(Object.values(before.items))
        if (Date.parse(at) < enabledAt) {
          leaveOut(sent.keys())
          return
        }
        for (const [item, stationId] of sent) {
          const before = counted(item)
          const e = earlier.get(item.id)
          // Charged before it was on and never taken: they are made now.
          if (e) {
            e.missing -= e.untaken
            e.untaken = 0
          }
          const line = lines.get(item.id)
          if (line) settle(item, line, counted(item) - before, line.exact, line.exact.keys())
          else if (counted(item) > 0) take(item, stationId)
        }
        return
      }
      case 'OrderClosed': {
        creditEarlier(Object.values(before.items))
        const unsent = Object.values(before.items).filter(
          (i) => isUnsent(i.status) && !lines.has(i.id) && counted(i) > 0,
        )
        if (Date.parse(at) < enabledAt) leaveOut(unsent)
        else for (const item of unsent) take(item, null)
        return
      }
      case 'ItemChanged': {
        const [was, item] = [before, after].map((o) => o.items[event.data.item_id])
        if (!was || !item || event.data.quantity === undefined) return
        const units = counted(was)
        const e = earlier.get(item.id)
        if (e && counted(item) < 0) e.missing -= splitEarlier(e, -counted(item)).untaken
        creditEarlier([item])
        const line = lines.get(item.id)
        if (line && counted(item) !== units)
          settle(item, line, Math.abs(counted(item) - units), line.exact, line.exact.keys())
        return
      }
      case 'ItemRemoved': {
        const item = before.items[event.data.item_id]
        if (item) drop(item, live(item), false)
        return
      }
      case 'ItemModifiedAfterSend': {
        const item = after.items[event.data.item_id]
        const line = lines.get(event.data.item_id)
        if (!item || !line || event.data.modifiers === undefined) return
        const exact = line.recipes.dish(dishOf(item))
        const changed = [...line.exact.keys(), ...exact.keys()].filter(
          (id) => !sameFraction(exact.get(id), line.exact.get(id)),
        )
        line.exact = exact
        settle(item, line, counted(item), exact, changed, wasMade(item.status))
        return
      }
      case 'ItemVoided': {
        const item = before.items[event.data.item_id]
        if (item) drop(item, event.data.quantity, event.data.already_prepared)
        return
      }
      case 'OrderCanceled':
        for (const item of Object.values(before.items)) drop(item, live(item), wasMade(item.status))
        return
      case 'ItemSplit': {
        const { item_id, new_item_id, quantity } = event.data
        const item = before.items[item_id]
        const line = lines.get(item_id)
        if (!item) return
        const own = counted(item)
        const mine = Math.min(quantity, own)
        const e = earlier.get(item_id)
        origins.set(new_item_id, originOf(item))
        if (e) {
          const part = splitEarlier(e, quantity - mine)
          e.missing -= part.untaken
          earlier.set(new_item_id, { ...part, missing: part.untaken, told: [...e.told] })
        }
        if (line)
          lines.set(new_item_id, {
            ...line,
            used: mine > 0 ? takeOut(line, mine, own) : new Map(),
          })
        return
      }
    }
  })
  const left = new Set([...earlier.values()].flatMap((e) => (e.missing > 0 ? e.told : [])))
  for (const entry of events) if (left.has(entry)) context.onEarlier?.(entry)
  return out
}
