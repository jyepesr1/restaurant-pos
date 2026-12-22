import {
  hasCurrentPayments,
  itemDiscount,
  joinOrderNotes,
  type NewEvent,
  newId,
  type OrderItem,
  type OrderState,
  pendingChangeCount,
  pendingChanges,
  priceWithExtras,
} from '@pos/core'
import type { Catalog } from '@pos/sync'
import type { Floor } from './engine'
import { currentItems } from './projection'

// What is stored when taking an order, built from the catalog. The item carries a copy of the
// current name, price and tax (docs/MODELO_DATOS.md): if the menu changes afterwards, the order
// does not change.

export type CatalogProduct = Catalog['categories'][number]['products'][number]
export type CatalogGroup = CatalogProduct['groups'][number]
export type CatalogOption = CatalogGroup['options'][number]

type ItemData = Extract<NewEvent, { type: 'ItemAdded' }>['data']
type SendData = Extract<NewEvent, { type: 'ItemsSent' }>['data']

/** The group's options that are selected; an id that is not from the group does not count. */
const selectedOf = (g: CatalogGroup, selectedIds: Record<string, string[]>) =>
  g.options.filter((o) => selectedIds[g.id]?.includes(o.id))

/** Whether the product requires choosing something before adding it (size or a required group). */
export const asksForOptions = (p: CatalogProduct) => p.variants.length > 0 || p.groups.length > 0

/**
 * What is left to choose, in lowercase for "Elige …". The variant is required if the product
 * has any; each group asks for between its minimum and its maximum.
 */
export function missingSelection(
  p: CatalogProduct,
  variantId: string | null,
  selectedIds: Record<string, string[]>,
): string[] {
  return [
    ...(p.variants.length > 0 && !p.variants.some((v) => v.id === variantId) ? ['tamaño'] : []),
    ...p.groups
      .filter((g) => selectedOf(g, selectedIds).length < g.minimum)
      .map((g) => g.name.toLowerCase()),
  ]
}

export function itemData(
  catalog: Catalog,
  p: CatalogProduct,
  variantId: string | null,
  selectedIds: Record<string, string[]>,
  /** For whom, in which course, how many and the note for the kitchen. */
  extras: {
    quantity?: number
    guest?: number | null
    course?: Course | null
    notes?: string
  } = {},
): ItemData {
  const missing = missingSelection(p, variantId, selectedIds)
  if (missing.length > 0) throw new Error(`Falta elegir: ${missing.join(', ')}`)
  const variant = p.variants.find((v) => v.id === variantId) ?? null
  const modifiers = p.groups.flatMap((g) => {
    const groupSelected = selectedOf(g, selectedIds)
    // Trimming silently would charge differently from what the panel showed: better not to save.
    if (groupSelected.length > g.maximum)
      throw new Error(`En ${g.name.toLowerCase()} se eligen máximo ${g.maximum}`)
    return groupSelected.map((o) => ({
      modifier_id: o.id,
      name: o.name,
      extra_price: o.extraPrice,
    }))
  })
  return {
    item_id: newId(),
    product_id: p.id,
    variant_id: variant?.id ?? null,
    name: variant ? `${p.name} · ${variant.name}` : p.name,
    unit_price: variant?.price ?? p.price,
    tax_type: p.tax.type,
    rate: p.tax.type === 'exempt' ? 0 : p.tax.rate,
    quantity: extras.quantity ?? 1,
    guest: extras.guest ?? null,
    course: extras.course ?? null,
    modifiers,
    notes: extras.notes?.trim() || null,
    catalog_version: catalog.version,
    price_channel_id: null,
  }
}

/**
 * Price of one unit with what has been chosen so far (variant + extras), the same the saved
 * item will carry: the "Agregar" button shows it.
 */
export function selectedPrice(
  p: CatalogProduct,
  variantId: string | null,
  selectedIds: Record<string, string[]>,
): number {
  const base = p.variants.find((v) => v.id === variantId)?.price ?? p.price
  return priceWithExtras(
    base,
    p.groups.flatMap((g) => selectedOf(g, selectedIds).map((o) => o.extraPrice)),
  )
}

/** The data to add a removed item again, identical but with a new id. */
export function copyOf(item: OrderItem, catalogVersion: number): ItemData {
  return {
    item_id: newId(),
    product_id: item.productId,
    variant_id: item.variantId,
    name: item.name,
    unit_price: item.unitPrice,
    tax_type: item.taxType,
    rate: item.rate,
    quantity: item.quantity,
    guest: item.guest,
    course: item.course,
    modifiers: item.modifiers.map((m) => ({
      modifier_id: m.modifierId,
      name: m.name,
      extra_price: m.extraPrice,
    })),
    notes: item.notes,
    catalog_version: catalogVersion,
    price_channel_id: null,
  }
}

/** Items still to be sent to the kitchen or bar. */
export const pendingSend = (status: OrderState) =>
  currentItems(status).filter((i) => i.status === 'pending')

/** Units to send (3 Aperol are 3, not 1 line): what «Enviar» and the notice say. */
export const unitsToSend = (status: OrderState) =>
  pendingSend(status).reduce((n, i) => n + i.quantity - i.voidedQuantity, 0)

/**
 * «Cuenta» on the order: at a table, once something has gone to the kitchen (before that the
 * waiter is still taking the order); takeout, delivery and bar usually pay first, so from the
 * first product. Also with a payment already made, and at a table of a restaurant without
 * stations, where nothing is ever sent.
 */
export const showsCheck = (status: OrderState, canSend = true) => {
  const items = currentItems(status)
  if (items.length === 0) return false
  if (status.channel !== 'dine_in' || !canSend || Object.keys(status.payments).length > 0)
    return true
  return items.some((i) => i.status !== 'pending' && i.status !== 'held')
}

/**
 * One ticket per station with what is left to send. The station is the one of the product's
 * category; if it has none, the restaurant's first one. Without stations there is nowhere to send.
 */
export function ticketsByStation(catalog: Catalog, status: OrderState): SendData | null {
  const stationOf = new Map(
    catalog.categories.flatMap((c) => c.products.map((p) => [p.id, c.stationId] as const)),
  )
  const defaultValue = catalog.stations[0]?.id ?? null
  const groups = new Map<string, string[]>()
  for (const item of pendingSend(status)) {
    const station = stationOf.get(item.productId) ?? defaultValue
    if (!station) return null
    groups.set(station, [...(groups.get(station) ?? []), item.id])
  }
  if (groups.size === 0) return null
  return {
    tickets: [...groups].map(([station_id, item_ids]) => ({
      ticket_id: newId(),
      station_id,
      item_ids,
    })),
  }
}

export type Course = 'starter' | 'main' | 'dessert'
export const COURSES: { course: Course | null; name: string }[] = [
  { course: null, name: 'Sin curso' },
  { course: 'starter', name: 'Entrada' },
  { course: 'main', name: 'Fuerte' },
  { course: 'dessert', name: 'Postre' },
]

/**
 * The unsent lines that «−» on the menu can mean: those of whoever is being ordered for (as «+»
 * adds to theirs) or, if they have none, everyone's. With more than one, the person chooses: a
 * small one and a large one do not cost the same.
 */
export function linesToTakeFrom(
  status: OrderState | null,
  productId: string,
  guest: number | null,
): OrderItem[] {
  if (!status) return []
  const unsent = currentItems(status).filter(
    (i) => i.productId === productId && (i.status === 'pending' || i.status === 'held'),
  )
  const own = unsent.filter((i) => i.guest === guest)
  return own.length > 0 ? own : unsent
}

/**
 * An unsent line identical to what is about to be added: the same product again adds to that line
 * instead of opening another. Identical means same product, size, person, course, no note and with
 * **the same copied price** (price, tax and each option with its extra price): if the menu
 * changed between taps, it goes on another line with its price (docs/DINERO.md#precio-copiado).
 * It does not add to a line with a discount nor in a split order: the reducer would not allow it.
 */
export function matchingLine(status: OrderState | null, d: ItemData): OrderItem | null {
  if (!status || d.notes || status.checks) return null
  const options = (mods: { id: string; price: number }[]) =>
    mods
      .map((m) => `${m.id}:${m.price}`)
      .sort()
      .join()
  const wantedOptions = options(
    d.modifiers.map((m) => ({ id: m.modifier_id, price: m.extra_price })),
  )
  return (
    currentItems(status).find(
      (i) =>
        (i.status === 'pending' || i.status === 'held') &&
        i.voidedQuantity === 0 &&
        !i.notes &&
        i.productId === d.product_id &&
        i.variantId === d.variant_id &&
        i.guest === d.guest &&
        i.course === d.course &&
        i.unitPrice === d.unit_price &&
        i.taxType === d.tax_type &&
        i.rate === d.rate &&
        itemDiscount(status, i.id) === 0 &&
        options(i.modifiers.map((m) => ({ id: m.modifierId, price: m.extraPrice }))) ===
          wantedOptions,
    ) ?? null
  )
}

/** Tickets with only one course's items (when firing it), by station. */
export function courseTickets(
  catalog: Catalog,
  status: OrderState,
  course: Course,
): SendData | null {
  const courseOnly = {
    ...status,
    items: Object.fromEntries(Object.entries(status.items).filter(([, i]) => i.course === course)),
  }
  return ticketsByStation(catalog, courseOnly)
}

/** Orders without a table: takeout, delivery or bar. */
export const CHANNELS = {
  takeout: 'Para llevar',
  delivery: 'Domicilio',
  bar: 'Barra',
} as const

/** "la entrada", "el fuerte": for the notices. */
const COURSE_NAMES: Record<Course, string> = {
  starter: 'la entrada',
  main: 'el fuerte',
  dessert: 'el postre',
}
export const courseName = (c: Course) => COURSE_NAMES[c]

/**
 * Void and cancellation reasons (task 1.5, owner's decision). Another one can always be
 * written.
 */
export const VOID_REASONS = [
  'Error del mesero',
  'El cliente cambió',
  'Demora',
  'Producto dañado o mal hecho',
] as const

type MovedData = Extract<NewEvent, { type: 'ItemsMoved' }>['data']['items'][number]

/**
 * An item as it is moved to another order: the exact copy, its status, what was voided and who
 * added it (the reducer compares it with the real item, docs/MODELO_DATOS.md).
 */
export function movedFrom(i: OrderItem): MovedData {
  const { catalog_version: _v, price_channel_id: _c, ...copy } = copyOf(i, 0)
  return {
    item: { ...copy, item_id: i.id },
    status: i.status as MovedData['status'],
    voided_quantity: i.voidedQuantity,
    added_by: i.addedBy,
  }
}

// ── Joining two checks (owner, 10-nov-2026) ───────────────────────────

/** What the hub takes for an order note (`OrderNoteChanged`, `OrdersMerged`). */
const NOTE_MAX = 500

/** The most lines `OrdersMerged` carries (its schema). */
const MERGE_MAX_ITEMS = 200

/** «Mesa 5», or «Mesa 5 + 6» for a group of merged tables: how the waiter names the order. */
export function tableLabel(catalog: Pick<Catalog, 'tables'>, order: OrderState): string {
  const names = [order.tableId, ...order.mergedTables]
    .map((id) => catalog.tables.find((m) => m.id === id)?.name)
    .filter(Boolean)
  if (names.length > 0) return `Mesa ${names.join(' + ')}`
  // A table the plan no longer has is still a table.
  return order.tableId ? 'Mesa sin nombre' : 'Pedido sin mesa'
}

/**
 * Why the order of `label` cannot be joined into `target`, in words; null if it can. The same
 * rules as the reducer (`OrdersMerged`), told before confirming and naming the table. Changes
 * waiting for «Enviar» there do not stop it: the join sends them first (owner, 10-nov-2026).
 */
export function whyNotJoin(target: OrderState, source: OrderState, label: string): string | null {
  const other = label.toLowerCase()
  if (target.status !== 'open') return 'Esta cuenta ya está cerrada'
  if (source.status !== 'open') return `La cuenta de la ${other} ya está cerrada`
  if (target.checks) return 'Esta cuenta está dividida: primero deshaz la división en la cuenta'
  if (source.checks)
    return `La cuenta de la ${other} está dividida: primero deshaz la división en su cuenta`
  if (hasCurrentPayments(source))
    return `La ${other} ya tiene pagos: cóbrala aparte en caja, o anula el pago allá`
  if (Object.keys(source.discounts).length > 0)
    return `La ${other} tiene descuentos: primero quítalos en caja`
  if (Object.keys(source.items).length > MERGE_MAX_ITEMS)
    return `La ${other} tiene demasiados productos para juntarla: pásalos con «Mover productos»`
  if ((joinOrderNotes(target.notes, source.notes, label)?.length ?? 0) > NOTE_MAX)
    return `Las dos notas juntas son muy largas: acorta la de esta mesa o la de la ${other}`
  return null
}

type MergeData = Extract<NewEvent, { type: 'OrdersMerged' }>['data']

/**
 * The merge of `source` into `target`: a copy of each of its lines, also those voided entirely
 * (the sales keep their gross and their void), its people, and the two notes joined, so the
 * source's one is not lost.
 */
export function mergeData(target: OrderState, source: OrderState, label: string): MergeData {
  return {
    source_order_id: source.id,
    items: Object.values(source.items)
      .sort((a, b) => a.position - b.position)
      .map((i) => ({ ...movedFrom(i), status: i.status })),
    order_note: joinOrderNotes(target.notes, source.notes, label),
    source_guests: source.guests,
  }
}

/**
 * «Juntar con otra mesa»: the check of `sourceId` joins `targetId`. Changes waiting there for
 * «Enviar» go to the kitchen first, as its «Enviar» would (owner, 10-nov-2026): the reducer does
 * not join what the kitchen has not seen. Each step waits for the hub, which may still refuse it
 * (someone charged it meanwhile). Returns the joined table's name, «Mesa 5». `waitMs` is the
 * hub's time to confirm each step (tests shorten it).
 */
export async function joinChecks(
  floor: Pick<Floor, 'recordConfirmed' | 'sync'>,
  catalog: Pick<Catalog, 'tables'>,
  targetId: string,
  sourceId: string,
  waitMs?: number,
): Promise<string> {
  /** Both checks as this device has them now, and what would stop the join. */
  const read = async () => {
    const target = (await floor.sync?.order(targetId)) ?? null
    const source = (await floor.sync?.order(sourceId)) ?? null
    if (!target || !source) throw new Error('El pedido cambió: ciérralo y ábrelo de nuevo')
    const label = tableLabel(catalog, source)
    const block = whyNotJoin(target, source, label)
    if (block) throw new Error(block)
    return { target, source, label }
  }
  let now = await read()
  const sent = pendingChangeCount(now.source) > 0
  if (sent) {
    const pending = pendingChanges(now.source)
    try {
      await floor.recordConfirmed(
        'ChangesSent',
        now.source.id,
        { item_ids: pending.itemIds, order_note: pending.note },
        {},
        waitMs,
      )
    } catch (e) {
      // Another phone sent them just before: the hub refuses it (`nothing_to_send`) or saves it
      // unapplied. Nothing waits any more, which is what was wanted. By name: both errors live in
      // modules that import this one (`engine.ts` through `unapplied.ts`).
      const already =
        e instanceof Error &&
        (e.name === 'UnappliedError' ||
          (e.name === 'RejectedError' && (e as { reason?: string }).reason === 'nothing_to_send'))
      if (!already) throw e
    }
    // The wait may be long: what either check has now is what goes (a note, a payment).
    now = await read()
  }
  try {
    await floor.recordConfirmed(
      'OrdersMerged',
      now.target.id,
      mergeData(now.target, now.source, now.label),
      { related: [now.source.id] },
      waitMs,
    )
  } catch (e) {
    // The hub did not answer in 10 s: the join is saved on this phone and shows «sin confirmar».
    // Said in words, so the waiter does not repeat it (by name: the error lives in `engine.ts`).
    if (e instanceof Error && e.name === 'NotConfirmedError')
      throw new Error(
        `La caja no confirmó a tiempo la unión con la ${now.label.toLowerCase()}. Quedó guardada en este celular («sin confirmar») y se hace sola cuando la caja conteste: no la repitas. Si la caja no la acepta, las dos cuentas vuelven a verse separadas.`,
      )
    if (!sent) throw e
    const why = e instanceof Error ? e.message : ''
    throw new Error(
      `Los cambios de la ${now.label.toLowerCase()} ya salieron a cocina, pero no se pudo juntar: ${why}`,
    )
  }
  return now.label
}
