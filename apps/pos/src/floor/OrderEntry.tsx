import {
  DEFAULT_QUICK_NOTES,
  itemTotals,
  newId,
  type OrderItem,
  type OrderState,
  orderTotals,
  pendingChanges,
  pricePerUnit,
} from '@pos/core'
import { type ReactNode, useEffect, useRef, useState } from 'react'
import { Button } from '../ui/Button'
import { pesos } from '../ui/format'
import { Icon, type IconName } from '../ui/icons'
import { Group, Option } from '../ui/Options'
import { navigate, useRoute } from '../ui/route'
import { SidePanel } from '../ui/SidePanel'
import { search } from '../ui/search'
import { useNotify } from '../ui/toasts'
import { categoryIcon } from './category-icon'
import { floor, useFloor, useLocalView } from './context'
import { NotConfirmedError } from './engine'
import { FloorFrame } from './FloorFrame'
import {
  CancelPanel,
  ChangeTablePanel,
  type JoinOption,
  JoinOrdersPanel,
  MergeTablesPanel,
  MovePanel,
  type MoveSelection,
  OrderActionsPanel,
  theTable,
  VoidPanel,
  WaiterPanel,
} from './OrderActions'
import {
  asksForOptions,
  type CatalogProduct,
  CHANNELS,
  COURSES,
  type Course,
  copyOf,
  courseName,
  courseTickets,
  itemData,
  joinChecks,
  matchingLine,
  missingSelection,
  movedFrom,
  selectedPrice,
  showsCheck,
  tableLabel,
  ticketsByStation,
  unitsToSend,
  whyNotJoin,
} from './order'
import {
  currentItems,
  occupiesTable,
  soldOutKey,
  type TableMark,
  unsentChangeCount,
  type VisibleOrder,
} from './projection'
import type { RemoteAsk } from './RemoteAuthorization'
import { Confirm } from './Staff'

// Order entry (brief §4.2 and §5, rule 2): tap products and "Enviar". Every tap is an event
// saved here before it is shown; it is sent to the hub when there is a connection.
// - Who it is for (the table or person 1, 2…) and which course what gets added goes in: chosen
//   at the top and it applies to what comes next. The same product again adds to its line.
// - A course can be held and fired later (the starter goes now; the main, when asked for).
// - Sold-out items (86) show on every device instantly; whoever has permission marks them here.
// The table becomes occupied when the first product is added, not when it is opened.

/** Units (not lines) of some items: 2 Aperol on one line are 2. */
const unitsOf = (items: readonly OrderItem[]) =>
  items.reduce((n, i) => n + i.quantity - i.voidedQuantity, 0)

/** What is in the kitchen and the waiter can mark as delivered (ADR-015). */
const IN_KITCHEN = new Set(['sent', 'in_preparation', 'ready'])

const STATUS_TEXT: Record<string, string> = {
  pending: 'sin enviar',
  held: 'retenido',
  sent: 'en cocina',
  in_preparation: 'en preparación',
  ready: 'listo para llevar',
  served: 'entregado',
}

type Channel = 'dine_in' | keyof typeof CHANNELS
/** The most a line can hold from the screen (the schema allows up to 999). */
const MAX_PER_LINE = 99

const FAVORITES = '__favorites'
const MORE_ORDERS = '__more'
const MAX_RESULTS = 40

export function OrderEntry() {
  const { params } = useRoute()
  const { catalog, session, connection } = useFloor()
  const online = connection === 'connected'
  const view = useLocalView()
  const orders = view?.orders ?? null
  const soldOutIds = view?.soldOutIds ?? new Set<string>()
  const notify = useNotify()
  const tableId = params.get('table')
  const newChannel = (params.get('channel') as Channel | null) ?? (tableId ? 'dine_in' : null)
  const table = tableId ? catalog?.tables.find((m) => m.id === tableId) : undefined
  const [searchQuery, setSearchQuery] = useState('')
  const [category, setCategory] = useState<string | null>(null)
  const [selectedProduct, setSelectedProduct] = useState<CatalogProduct | null>(null)
  const [editing, setEditing] = useState<string | null>(null)
  const [viewOrder, setViewOrder] = useState(false)
  const [guest, setGuest] = useState<number | null>(null)
  const [course, setCourse] = useState<Course | null>(null)
  const [initialGuests, setInitialGuests] = useState(0)
  const [markingSoldOut, setMarkingSoldOut] = useState(false)
  const [soldOutTarget, setSoldOutTarget] = useState<CatalogProduct | null>(null)
  const searchField = useRef<HTMLInputElement>(null)
  // The order opened here: consecutive taps go to the same one even if it has not been reread yet.
  const opened = useRef<string | null>(null)
  // Taps are saved one after another, in the order they were made.
  const queue = useRef<Promise<void>>(Promise.resolve())
  const canMarkSoldOut = session?.permissions.includes('mark_product_sold_out') ?? false
  const canServe = session?.permissions.includes('mark_preparation') ?? false
  // Courses are rarely used in Colombia: they only show if the restaurant turns them on.
  const coursesEnabled = catalog?.restaurant.coursesEnabled ?? false
  const [editingNote, setEditingNote] = useState(false)
  // Table and order (task 1.5): which panel is open, and which item is being voided.
  const [action, setAction] = useState<
    'menu' | 'move' | 'table' | 'merge' | 'join' | 'waiter' | 'cancel' | null
  >(null)
  const [voiding, setVoiding] = useState<string | null>(null)
  const permissions = session?.permissions ?? []
  const staffName = (id: string) =>
    catalog?.staff.find((u) => u.id === id)?.name ?? 'el otro mesero'
  // On the phone the order is a panel: a panel opened from it (a line, the note, the actions) takes
  // its place instead of stacking on top, and the order comes back when that one closes.
  const backToOrder = useRef(false)
  const nested = editing !== null || editingNote || action !== null || voiding !== null
  const fromOrder = (open: () => void) => () => {
    if (viewOrder) {
      backToOrder.current = true
      setViewOrder(false)
    }
    open()
  }
  useEffect(() => {
    if (nested || !backToOrder.current) return
    backToOrder.current = false
    setViewOrder(true)
  }, [nested])

  // "/" goes to the search (register shortcut, brief §5, rule 8).
  useEffect(() => {
    const onKeystroke = (e: KeyboardEvent) => {
      if (e.key !== '/' || (e.target as HTMLElement).closest('input, textarea')) return
      e.preventDefault()
      searchField.current?.focus()
    }
    window.addEventListener('keydown', onKeystroke)
    return () => window.removeEventListener('keydown', onKeystroke)
  }, [])

  if (!catalog || (tableId && !table) || (!tableId && !newChannel && !params.get('order'))) {
    return (
      <FloorFrame title="Pedido" back="/">
        <p className="p-6 text-muted">Esta mesa o este pedido no existe.</p>
      </FloorFrame>
    )
  }

  // The order: the chosen one, the one opened here or the table's first one.
  // An order left empty after moving everything away no longer takes its table (review, closing
  // of phase 1): the table is free for anyone, also with the lock by waiter.
  const candidates = (orders ?? []).filter((p) =>
    tableId
      ? (p.status.tableId === tableId || p.status.mergedTables.includes(tableId)) &&
        occupiesTable(p.status)
      : p.status.id === params.get('order'),
  )
  const selectedId =
    params.get('order') ?? opened.current ?? (tableId ? candidates[0]?.status.id : null) ?? null
  const order = (orders ?? []).find((p) => p.status.id === selectedId) ?? null
  const channel: Channel = order?.status.channel ?? newChannel ?? 'dine_in'
  const guests = order?.status.guests ?? initialGuests
  const merged = (order?.status.mergedTables ?? [])
    .map((id) => catalog?.tables.find((m) => m.id === id)?.name)
    .filter(Boolean)
  const title = table
    ? `Mesa ${[table.name, ...merged].join(' + ')}`
    : `${channel === 'dine_in' ? 'Pedido' : CHANNELS[channel]}${order?.status.dayNumber ? ` #${order.status.dayNumber}` : ''}`
  const products = catalog.categories.flatMap((c) => c.products)
  // Its category (or else where it goes out, kitchen or bar) gives its icon when it has no photo.
  const iconOfProduct = new Map(
    catalog.categories.flatMap((c) => {
      const icon = categoryIcon(
        c.name,
        catalog.stations.find((e) => e.id === c.stationId)?.name ?? '',
      )
      return c.products.map((p) => [p.id, icon] as const)
    }),
  )
  const soldOut = (p: CatalogProduct) => soldOutIds.has(soldOutKey(p.id))

  // The table lock by waiter (ADR-011): someone else's table is seen, not changed. Serving, voiding
  // and canceling are not part of it (the hub stops the same events).
  const owner = order
    ? (catalog.staff.find((u) => u.id === order.status.assignedWaiterId)?.name ?? 'otro mesero')
    : null
  const lockedBy =
    catalog.restaurant.tableLockByWaiter &&
    order &&
    session &&
    order.status.assignedWaiterId !== session.user.id &&
    !permissions.includes('reassign_table')
      ? owner
      : null
  const lockText = lockedBy
    ? `Esta mesa es de ${lockedBy}: solo ${lockedBy} la cambia. Si la vas a atender tú, pídele a caja que te la pase.`
    : ''

  const inOrder = (job: () => Promise<void>, takesOrder = true) => {
    if (takesOrder && lockedBy) {
      notify(lockText)
      return
    }
    queue.current = queue.current.then(job).catch((e) => {
      console.error(e)
      notify(e instanceof Error ? e.message : 'No se pudo guardar')
    })
  }
  /**
   * Like `inOrder`, but the failure goes back to whoever asked for it (a panel that shows it next
   * to the button: a wrong PIN, no connection) instead of a notice.
   */
  const inOrderWithError = (job: () => Promise<void>): Promise<void> => {
    if (lockedBy) return Promise.reject(new Error(lockText))
    const done = queue.current.then(job)
    queue.current = done.catch(() => {})
    return done
  }
  /**
   * For what waits on the hub (the supervisor's PIN, up to 8 s): it goes after what is already in
   * the queue, but without holding back products added in the meantime.
   */
  const withoutBlockingQueue = async (job: () => Promise<void>): Promise<void> => {
    await queue.current
    await job()
  }
  /** The saved order (not the one from the last screen): an earlier tap may have changed it. */
  const savedOrder = async () => {
    const id = selectedId ?? opened.current
    return id ? ((await floor.sync?.order(id)) ?? null) : null
  }
  /** The order that what gets added goes to; if it does not exist yet, it is opened. */
  const ensureOrder = async () => {
    const id = selectedId ?? opened.current
    if (id) return id
    const fresh = newId()
    await floor.record('OrderOpened', fresh, {
      channel,
      table_id: tableId ?? null,
      guests: initialGuests,
    })
    // Only after saving it: if it failed, the next tap tries again.
    opened.current = fresh
    // An order without a table is tracked by its id (the table does not identify it).
    if (!tableId) navigate(`/order?order=${fresh}`)
    return fresh
  }
  /** The line as saved, if it has not been sent yet. */
  const savedLine = async (itemId: string) => {
    const status = await savedOrder()
    const item = status?.items[itemId]
    return status && item && (item.status === 'pending' || item.status === 'held')
      ? { status, item }
      : null
  }
  /**
   * The data to re-add an item as it is now (another `item_id`), with the catalog version it
   * was added with: the price was that menu's price.
   */
  const currentCopy = async (item: OrderItem) => {
    // The line knows the menu version it was added with: no need to look for its event.
    if (item.catalogVersion !== undefined)
      return {
        ...copyOf(item, item.catalogVersion),
        quantity: item.quantity - item.voidedQuantity,
      }
    const original = (await floor.sync?.locals())?.find(
      (l) => l.event.type === 'ItemAdded' && l.event.data.item_id === item.id,
    )?.event
    return original?.type === 'ItemAdded'
      ? {
          ...original.data,
          item_id: newId(),
          quantity: item.quantity - item.voidedQuantity,
          guest: item.guest,
          course: item.course,
          notes: item.notes,
        }
      : copyOf(item, catalog.version)
  }

  /**
   * Adds or subtracts units on an unsent line, starting from what is saved (two taps in a row
   * count as two). No notice: the number changes in view and «−» corrects it (owner's
   * decision: the notice got in the way of taking orders). At 0, it is removed with Deshacer.
   */
  const increment = (itemId: string, delta: number) =>
    inOrder(async () => {
      const line = await savedLine(itemId)
      if (!line) {
        notify('Esa línea ya se envió o ya no está')
        return
      }
      const quantity = line.item.quantity + delta
      if (quantity <= 0) {
        await removeNow(line.status, line.item)
        return
      }
      if (quantity > MAX_PER_LINE) {
        notify(`Una línea lleva hasta ${MAX_PER_LINE}`)
        return
      }
      await floor.record('ItemChanged', line.status.id, { item_id: itemId, quantity })
    })

  const add = (
    p: CatalogProduct,
    variantId: string | null,
    selectedIds: Record<string, string[]>,
    extras: { quantity?: number; notes?: string } = {},
  ) =>
    inOrder(async () => {
      // Before opening the order: if something is still to be chosen, no empty order is left
      // on the table.
      const data = itemData(catalog, p, variantId, selectedIds, {
        ...extras,
        guest,
        course: coursesEnabled ? course : null,
      })
      const id = await ensureOrder()
      const equal = matchingLine(await savedOrder(), data)
      if (equal) {
        const quantity = Math.min(MAX_PER_LINE, equal.quantity + data.quantity)
        const summed = quantity - equal.quantity
        if (summed === 0) {
          notify(`Una línea lleva hasta ${MAX_PER_LINE}`)
          return
        }
        await floor.record('ItemChanged', id, { item_id: equal.id, quantity })
        return
      }
      await floor.record('ItemAdded', id, data)
    })

  /** Removes the line (already in the queue) and leaves Deshacer, which re-adds it as it was. */
  const removeNow = async (status: OrderState, item: OrderItem) => {
    const copy = await currentCopy(item)
    await floor.record('ItemRemoved', status.id, { item_id: item.id })
    notify(`Quitaste ${item.name}`, () =>
      inOrder(() => floor.record('ItemAdded', status.id, copy).then(() => {})),
    )
  }
  const remove = (itemId: string) =>
    inOrder(async () => {
      const line = await savedLine(itemId)
      if (line) await removeNow(line.status, line.item)
    })

  /** Changes who it is for, the course or the note of an unsent line. */
  const changeItem = (
    itemId: string,
    change: { guest?: number | null; course?: Course | null; notes?: string | null },
  ) =>
    inOrder(async () => {
      const line = await savedLine(itemId)
      if (!line) {
        notify('Esa línea ya se envió o ya no está')
        return
      }
      await floor.record('ItemChanged', line.status.id, { item_id: itemId, ...change })
    })

  /** The whole order's note («alérgico al maní»): it goes on every ticket and to the kitchen. */
  const changeOrderNote = (notes: string | null) =>
    inOrder(async () => {
      const before = await savedOrder()
      // Without a change nothing is written, and no empty order is opened on a free table.
      if ((before?.notes ?? null) === notes) return
      if (before && before.status !== 'open') {
        notify('Este pedido ya se cerró: la nota no se guardó')
        return
      }
      const id = await ensureOrder()
      await floor.record('OrderNoteChanged', id, { notes })
      // With dishes in the kitchen it waits for «Enviar»: the waiter must know it did not go out.
      if ((await savedOrder())?.unsentNote)
        notify(
          notes === null
            ? 'Nota quitada: la cocina se entera al tocar «Enviar»'
            : 'Nota guardada: sale a cocina al tocar «Enviar»',
        )
    })

  // ── Table and order (task 1.5) ────────────────────────────────────────

  /**
   * Tables taken by the other open orders (their table and the merged ones), to pick where to move.
   * One left empty after moving everything elsewhere no longer takes its own table (as in the hub).
   */
  const occupiedIds = new Map<string, string>()
  for (const p of orders ?? []) {
    if (!p.status.tableId || p.status.id === order?.status.id || !occupiesTable(p.status)) continue
    const waiter = catalog?.staff.find((u) => u.id === p.status.assignedWaiterId)?.name
    for (const m of [p.status.tableId, ...p.status.mergedTables])
      occupiedIds.set(m, waiter ?? 'ocupada')
  }

  /**
   * The other occupied tables whose check can be joined into this one (owner, 10-nov-2026), with
   * why not when the reducer would refuse it.
   */
  const joinOptions: JoinOption[] = []
  for (const p of orders ?? []) {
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

  /** Join another table's check into this one (`joinChecks`): its table becomes free. */
  const joinOrders = (sourceId: string) =>
    withoutBlockingQueue(async () => {
      if (lockedBy) throw new Error(lockText)
      const status = await savedOrder()
      if (!status) throw new Error('El pedido cambió: ciérralo y ábrelo de nuevo')
      const label = theTable(await joinChecks(floor, catalog, status.id, sourceId))
      setAction(null)
      // An order discount stays on what it had (DINERO.md#descuentos): it is reapplied in the check.
      if (Object.values(status.discounts).some((d) => d.scope === 'order'))
        notify(`Juntaste ${label}: el descuento de la cuenta no cubre lo que llegó`, undefined, {
          label: 'Ver descuentos',
          run: () => navigate(`/check?order=${status.id}&discounts=1`),
        })
      else notify(`Juntaste ${label} con esta cuenta: ${label} quedó libre`)
    })

  /**
   * What has a discount cannot be voided, moved or joined (DINERO.md#descuentos): the notice leads
   * to the check, where the discounts are removed.
   */
  const discountsFirst = (orderId: string, text: string) =>
    notify(text, undefined, {
      label: 'Ver descuentos',
      run: () => navigate(`/check?order=${orderId}&discounts=1`),
    })

  /** Void what was sent, with a reason; without the permission the cashier authorizes it by PIN. */
  const voidItem = (
    itemId: string,
    d: { quantity: number; reason: string; alreadyPrepared: boolean; pin: string | null },
  ) =>
    withoutBlockingQueue(async () => {
      const status = await savedOrder()
      const item = status?.items[itemId]
      if (!status || !item) throw new Error('El pedido cambió: ciérralo y ábrelo de nuevo')
      if (Object.values(status.discounts).some((x) => (x.amounts[item.id] ?? 0) > 0)) {
        setVoiding(null)
        discountsFirst(status.id, `${item.name} tiene descuento: primero quítalo en la cuenta`)
        return
      }
      await floor.record(
        'ItemVoided',
        status.id,
        {
          item_id: item.id,
          quantity: d.quantity,
          already_prepared: d.alreadyPrepared,
          ticket_id: newId(),
        },
        {
          reason: d.reason,
          ...(d.pin ? { authorizes: { pin: d.pin, permission: 'void_sent_item' } } : {}),
        },
      )
      setVoiding(null)
      setEditing(null)
      notify(
        online
          ? `Anulaste ${d.quantity} ${item.name}`
          : `Anulado aquí: llega a cocina cuando vuelva la conexión`,
      )
    })

  /**
   * The same void asked from the panel (task 1.11d): the event is built now and saved only once
   * someone with «Autorizar a distancia» approves it.
   */
  const voidRemotely =
    (itemId: string) =>
    (d: { quantity: number; reason: string; alreadyPrepared: boolean }): RemoteAsk => ({
      follower: floor,
      ask: async () => {
        const status = await savedOrder()
        const item = status?.items[itemId]
        if (!status || !item) throw new Error('El pedido cambió: ciérralo y ábrelo de nuevo')
        return floor.requestRemoteAuthorization(
          'ItemVoided',
          status.id,
          {
            item_id: item.id,
            quantity: d.quantity,
            already_prepared: d.alreadyPrepared,
            ticket_id: newId(),
          },
          { reason: d.reason },
        )
      },
      onApproved: (r) =>
        withoutBlockingQueue(async () => {
          await floor.recordRemotelyAuthorized(r.id, r.authorizationId as string)
          setVoiding(null)
          setEditing(null)
          notify(`Anulaste ${d.quantity}: lo autorizó ${r.decidedBy ?? 'el panel'}`)
        }),
    })

  /** Pass the table to another waiter; without the permission, the supervisor's PIN. */
  const assignWaiter = (d: { waiterId: string; pin: string | null }) =>
    withoutBlockingQueue(async () => {
      const status = await savedOrder()
      if (!status) throw new Error('El pedido cambió: ciérralo y ábrelo de nuevo')
      await floor.recordConfirmed(
        'WaiterAssigned',
        status.id,
        { waiter_id: d.waiterId },
        d.pin ? { authorizes: { pin: d.pin, permission: 'reassign_table' } } : {},
      )
      setAction(null)
      notify(`Ahora la atiende ${staffName(d.waiterId)}`)
    })

  /** The same, asked from the panel (task 1.11d). */
  const assignRemotely = (d: { waiterId: string }): RemoteAsk => ({
    follower: floor,
    ask: async () => {
      const status = await savedOrder()
      if (!status) throw new Error('El pedido cambió: ciérralo y ábrelo de nuevo')
      return floor.requestRemoteAuthorization('WaiterAssigned', status.id, {
        waiter_id: d.waiterId,
      })
    },
    onApproved: (r) =>
      withoutBlockingQueue(async () => {
        await floor.recordRemotelyAuthorizedConfirmed(r.id, r.authorizationId as string)
        setAction(null)
        notify(
          `Ahora la atiende ${staffName(d.waiterId)}: lo autorizó ${r.decidedBy ?? 'el panel'}`,
        )
      }),
  })

  /** Cancel asked from the panel (task 1.11d). */
  const cancelRemotely = (d: { reason: string }): RemoteAsk => ({
    follower: floor,
    ask: async () => {
      const status = await savedOrder()
      if (!status) throw new Error('El pedido cambió: ciérralo y ábrelo de nuevo')
      if (Object.values(status.payments).some((p) => !p.voided))
        throw new Error('Este pedido ya tiene pagos: primero hay que anularlos en caja')
      return floor.requestRemoteAuthorization('OrderCanceled', status.id, {}, { reason: d.reason })
    },
    onApproved: (r) =>
      withoutBlockingQueue(async () => {
        await floor.recordRemotelyAuthorized(r.id, r.authorizationId as string)
        setAction(null)
        notify(`Cancelaste el pedido: lo autorizó ${r.decidedBy ?? 'el panel'}`)
        navigate('/')
      }),
  })

  /** Cancel the whole order; the table becomes free and the kitchen gets the void. */
  const cancelOrder = (d: { reason: string; pin: string | null }) =>
    withoutBlockingQueue(async () => {
      const status = await savedOrder()
      if (!status) throw new Error('El pedido cambió: ciérralo y ábrelo de nuevo')
      if (Object.values(status.payments).some((p) => !p.voided))
        throw new Error('Este pedido ya tiene pagos: primero hay que anularlos en caja')
      await floor.record(
        'OrderCanceled',
        status.id,
        {},
        {
          reason: d.reason,
          ...(d.pin ? { authorizes: { pin: d.pin, permission: 'cancel_order' } } : {}),
        },
      )
      setAction(null)
      notify('Cancelaste el pedido')
      navigate('/')
    })

  /** The note of a dish already sent: it waits for «Enviar», which takes it out as «CAMBIO». */
  const changeSentNote = (itemId: string, notes: string | null) =>
    inOrder(async () => {
      const status = await savedOrder()
      const item = status?.items[itemId]
      if (!status || !item || item.notes === notes) return
      await floor.record('ItemModifiedAfterSend', status.id, {
        item_id: item.id,
        ticket_id: newId(),
        notes,
      })
      notify(`Cambio de ${item.name} guardado: sale a cocina al tocar «Enviar»`)
    })

  /**
   * Move products to another table: to the order it has, or to a new one if it is free. Some units
   * of a line of several: the line is split here first (`ItemSplit`) and the new one moves whole.
   */
  const moveTo = (selection: MoveSelection[], targetTable: string) =>
    inOrderWithError(async () => {
      const status = await savedOrder()
      if (!status) return
      const chosen = selection
        .map((x) => ({ item: status.items[x.itemId], units: x.units }))
        .filter((x): x is { item: OrderItem; units: number } => !!x.item)
      if (chosen.length === 0) throw new Error('El pedido cambió: ciérralo y ábrelo de nuevo')
      // What the hub would reject is warned about before opening anything on the other table.
      if (status.checks) throw new Error('La cuenta está dividida: primero deshaz la división')
      if (
        chosen.some((x) =>
          Object.values(status.discounts).some((d) => d.amounts[x.item.id] !== undefined),
        )
      ) {
        setAction(null)
        discountsFirst(status.id, 'Algo tiene descuento: primero quítalo en la cuenta')
        return
      }
      const partial = chosen.filter((x) => x.units < x.item.quantity - x.item.voidedQuantity)
      if (partial.some((x) => status.unsentChanges.includes(x.item.id)))
        throw new Error('Esa línea tiene un cambio sin enviar: toca «Enviar» y luego muévela')
      // What stays here cannot be less than what was already paid here (the hub would refuse it).
      const totals = orderTotals(status)
      const leaving = chosen.reduce((a, x) => a + x.units * pricePerUnit(x.item), 0)
      if (totals.paid > 0 && totals.net - leaving < totals.paid)
        throw new Error(
          `Esta mesa ya tiene un abono de ${pesos(totals.paid)}: lo que queda sería menos. Mueve menos productos, o cobra o anula el abono en caja primero.`,
        )
      const destination = (orders ?? []).find(
        (p) =>
          p.status.id !== status.id &&
          occupiesTable(p.status) &&
          (p.status.tableId === targetTable || p.status.mergedTables.includes(targetTable)),
      )?.status
      // With the lock by waiter, someone else's table does not take products either.
      if (
        destination &&
        catalog.restaurant.tableLockByWaiter &&
        session &&
        destination.assignedWaiterId !== session.user.id &&
        !permissions.includes('reassign_table')
      ) {
        const who = catalog.staff.find((u) => u.id === destination.assignedWaiterId)?.name
        throw new Error(
          `Esa mesa es de ${who ?? 'otro mesero'}: solo ${who ?? 'ese mesero'} la cambia. Pídele a caja que te la pase.`,
        )
      }
      let target = destination?.id
      if (!target) {
        target = newId()
        await floor.record('OrderOpened', target, {
          channel: 'dine_in',
          table_id: targetTable,
          guests: 0,
        })
      }
      const ids: string[] = []
      for (const x of chosen) {
        if (x.units >= x.item.quantity - x.item.voidedQuantity) {
          ids.push(x.item.id)
          continue
        }
        const unit = newId()
        await floor.record('ItemSplit', status.id, {
          item_id: x.item.id,
          new_item_id: unit,
          quantity: x.units,
        })
        ids.push(unit)
      }
      const split = await savedOrder()
      const items = ids.map((id) => split?.items[id]).filter((i): i is OrderItem => !!i)
      // A split the reducer refused (a discount arrived meanwhile) is not moved: said, not hidden.
      if (items.length < ids.length)
        throw new Error(
          'El pedido cambió mientras tanto: ciérralo, ábrelo de nuevo y vuelve a moverlo',
        )
      const name = catalog?.tables.find((m) => m.id === targetTable)?.name
      // The waiter is told it moved only once the register accepted it (review, closing of phase 1).
      try {
        await floor.recordConfirmed(
          'ItemsMoved',
          status.id,
          { target_order_id: target, items: items.map(movedFrom) },
          { related: [target] },
        )
      } catch (e) {
        if (e instanceof NotConfirmedError)
          throw new Error(
            `La caja no confirmó a tiempo el paso a la mesa ${name ?? ''}. Quedó guardado en este celular y se hace solo cuando la caja conteste: no lo repitas.`,
          )
        throw e
      }
      setAction(null)
      const after = await savedOrder()
      // Everything went: this table is free now (the order stays empty and does not take it). Said
      // in words, and the waiter goes where the products are.
      if (after && currentItems(after).length === 0) {
        notify(
          `Pasaste todo a la mesa ${name ?? ''}: ${table ? `la mesa ${table.name}` : 'esta mesa'} quedó libre`,
        )
        navigate(`/order?table=${targetTable}&order=${target}`)
        return
      }
      notify(`Pasaste ${unitsOf(items)} a la mesa ${name ?? ''}`)
    })

  /** The whole order is moved to another free table. */
  const moveToTable = (targetTable: string) =>
    inOrderWithError(async () => {
      const status = await savedOrder()
      if (!status) throw new Error('El pedido cambió: ciérralo y ábrelo de nuevo')
      await floor.record('OrderMovedTable', status.id, { target_table_id: targetTable })
      setAction(null)
      navigate(`/order?table=${targetTable}&order=${status.id}`)
    })

  /** Merge free tables into this order's table, or release them. */
  const mergeTables = (add: string[], remove: string[]) =>
    inOrderWithError(async () => {
      const id = await ensureOrder()
      if (add.length > 0) await floor.record('TablesMerged', id, { table_ids: add })
      if (remove.length > 0) await floor.record('TablesSeparated', id, { table_ids: remove })
      setAction(null)
    })

  const duplicateSelected = (itemId: string) =>
    inOrder(async () => {
      const status = await savedOrder()
      const item = status?.items[itemId]
      if (!status || !item) return
      await floor.record('ItemAdded', status.id, await currentCopy(item))
    })

  /** One person more or fewer, over what is saved; never below the highest person with items. */
  const changeGuests = (delta: number) => {
    if (!order) {
      setInitialGuests((n) => Math.max(0, Math.min(200, n + delta)))
      return
    }
    inOrder(async () => {
      const status = await savedOrder()
      if (!status) return
      const inUse = Math.max(0, ...currentItems(status).map((i) => i.guest ?? 0))
      const n = status.guests + delta
      if (n < inUse) {
        notify(`La persona ${inUse} tiene cosas: pásalas a otra antes de quitarla`)
        return
      }
      if (n < 0 || n > 200) return
      if (guest !== null && guest > n) setGuest(null)
      await floor.record('GuestsChanged', status.id, { guests: n })
    })
  }

  // Without a connection it stays saved here, but the kitchen does not have it yet: don't say
  // "Enviado".
  const notifySent = (howMany: number, what = 'a cocina y barra') =>
    notify(
      floor.snapshot().connection === 'connected'
        ? `Enviado ${what} (${howMany})`
        : `Guardado (${howMany}): llega a cocina cuando vuelva la conexión`,
    )

  /**
   * Send what is pending (held items wait until their course is fired) and, after it, the notes
   * and changes made since the first send: they waited so several go out together (owner,
   * 10-nov-2026). New items first: the station that gets them already has the order note.
   */
  const send = () =>
    inOrder(async () => {
      const status = await savedOrder()
      if (!status) return
      const howMany = unitsToSend(status)
      const changes = unsentChangeCount(status)
      if (howMany === 0 && changes === 0) return
      if (howMany > 0) {
        const data = ticketsByStation(catalog, status)
        if (!data) {
          notify('No hay a dónde enviar: la carta no tiene cocina ni barra')
          return
        }
        await floor.record('ItemsSent', status.id, data)
      }
      if (changes > 0) {
        const pending = pendingChanges(status)
        await floor.record('ChangesSent', status.id, {
          item_ids: pending.itemIds,
          order_note: pending.note,
        })
      }
      navigator.vibrate?.(60)
      const what = [
        ...(howMany > 0 ? [`${howMany} ${howMany === 1 ? 'producto' : 'productos'}`] : []),
        ...(changes > 0 ? [changesText(changes)] : []),
      ].join(' y ')
      notify(
        floor.snapshot().connection === 'connected'
          ? `Enviado a cocina y barra: ${what}`
          : `Guardado (${what}): llega a cocina cuando vuelva la conexión`,
      )
      setViewOrder(false)
      navigate('/')
    })

  const hold = (c: Course) =>
    inOrder(async () => {
      const status = await savedOrder()
      if (!status) return
      await floor.record('CourseHeld', status.id, { course: c })
      const text = courseName(c)
      notify(`${text[0]?.toUpperCase()}${text.slice(1)} espera: márchalo cuando lo pidan`)
    })
  /** Fire: the course stops waiting and goes to the kitchen at once. */
  const fire = (c: Course) =>
    inOrder(async () => {
      const status = await savedOrder()
      if (!status) return
      await floor.record('CourseFired', status.id, { course: c })
      const now = await savedOrder()
      const data = now ? courseTickets(catalog, now, c) : null
      if (now && data) {
        await floor.record('ItemsSent', now.id, data)
        // As with «Enviar»: a short vibration and no sound (owner, closing of phase 1).
        navigator.vibrate?.(60)
        notifySent(
          data.tickets.reduce((s, x) => s + x.item_ids.length, 0),
          courseName(c),
        )
      }
    })

  /**
   * The waiter takes the dish to the table (ADR-015): it leaves «Pedidos en cocina». It can be
   * undone for a few seconds, in case they tapped the wrong one.
   */
  const serve = (ids: string[], what: string) =>
    inOrder(async () => {
      const status = await savedOrder()
      if (!status || ids.length === 0) return
      await floor.record('ItemServed', status.id, { item_ids: ids })
      notify(`Entregado: ${what}`, () =>
        inOrder(async () => {
          await floor.record('ItemReturnedToQueue', status.id, { item_ids: ids })
        }, false),
      )
    }, false)

  /** Marks the whole product or a variant as sold out or available (the bottle, not the glass). */
  const toggleSoldOut = (
    p: CatalogProduct,
    variantId: string | null,
    markSoldOut: boolean,
    undoable = true,
  ): void =>
    inOrder(async () => {
      await floor.record(markSoldOut ? 'ProductSoldOut' : 'ProductAvailable', p.id, {
        product_id: p.id,
        variant_id: variantId,
      })
      const variant = p.variants.find((v) => v.id === variantId)
      const name = variant ? `${p.name} (${variant.name})` : p.name
      const text = markSoldOut ? `${name}: agotado` : `${name} vuelve a estar disponible`
      if (undoable) notify(text, () => toggleSoldOut(p, variantId, !markSoldOut, false))
      else notify(text)
    }, false)

  const tapProduct = (p: CatalogProduct) => {
    if (markingSoldOut) {
      if (p.variants.length > 0) setSoldOutTarget(p)
      else toggleSoldOut(p, null, !soldOut(p))
    } else if (soldOut(p)) notify(`${p.name} está agotado`)
    else if (asksForOptions(p)) setSelectedProduct(p)
    else add(p, null, {})
  }

  const favorites = products.filter((p) => p.favorite)
  // The location's list from the hub (every device the same, also empty); only a hub from before
  // it gives no list, and then it is this device's count.
  const moreOrders = (
    Array.isArray(catalog.mostOrdered) ? catalog.mostOrdered : (view?.moreOrders ?? [])
  )
    .map((id) => products.find((p) => p.id === id))
    .filter((p): p is CatalogProduct => p !== undefined)
  const currentCategory =
    category ??
    (favorites.length > 0
      ? FAVORITES
      : moreOrders.length > 0
        ? MORE_ORDERS
        : catalog.categories[0]?.id)
  const list = searchQuery.trim()
    ? search(products, searchQuery, (p) => `${p.name} ${p.description ?? ''}`)
    : currentCategory === FAVORITES
      ? favorites
      : currentCategory === MORE_ORDERS
        ? moreOrders
        : (catalog.categories.find((c) => c.id === currentCategory)?.products ?? [])
  // Units to send now (held items wait until their course is fired).
  const quantityInOrder = (productId: string) =>
    order
      ? currentItems(order.status)
          .filter(
            (i) => i.productId === productId && (i.status === 'pending' || i.status === 'held'),
          )
          .reduce((s, i) => s + i.quantity, 0)
      : 0
  const unsentUnits = order ? unitsToSend(order.status) : 0
  // Notes and changes after the first send, waiting for «Enviar».
  const unsentChanges = order ? unsentChangeCount(order.status) : 0
  const toSend = unsentUnits + unsentChanges
  const editedItem = order && editing ? (order.status.items[editing] ?? null) : null

  const inKitchen = order ? currentItems(order.status).filter((i) => IN_KITCHEN.has(i.status)) : []
  // With courses, what waits: if nothing else is left to send, the phone's bar offers to fire the
  // first held course instead of a dead «Enviar» (closing of phase 1).
  const heldItems = order ? currentItems(order.status).filter((i) => i.status === 'held') : []
  const firstHeld =
    COURSES.map((c) => c.course).find(
      (c): c is Course => c !== null && heldItems.some((i) => i.course === c),
    ) ?? null
  const sendButton = (
    <Button
      variant="main"
      large
      icon="send"
      className="w-full"
      disabled={toSend === 0}
      onClick={send}
    >
      {/* Units and changes apart: «Enviar 3» on top and «+ 1 cambio» below, so it fits half the
          phone's bar and the waiter knows what goes. */}
      {unsentChanges === 0 ? (
        unsentUnits === 0 ? (
          'Enviar'
        ) : (
          `Enviar ${unsentUnits}`
        )
      ) : (
        <span className="flex flex-col items-start leading-tight">
          <span>{unsentUnits === 0 ? 'Enviar' : `Enviar ${unsentUnits}`}</span>
          <span className="text-sm font-semibold">
            {`${unsentUnits === 0 ? '' : '+ '}${changesText(unsentChanges)}`}
          </span>
        </span>
      )}
    </Button>
  )
  // The pre-bill, split and checkout (task 1.6), on their own screen.
  const withCheck = order !== null && showsCheck(order.status, catalog.stations.length > 0)
  const goToCheck = () => order && navigate(`/check?order=${order.status.id}`)
  const checkButton = (
    <Button variant="secondary" large icon="receipt" className="w-full" onClick={goToCheck}>
      Cuenta
    </Button>
  )
  const ticketFooter = withCheck ? (
    <div className="grid grid-cols-[2fr_3fr] gap-2">
      {checkButton}
      {sendButton}
    </div>
  ) : (
    sendButton
  )
  const ticket = (
    <Ticket
      order={order}
      guests={guests}
      dineIn={channel === 'dine_in'}
      onGuestsChange={changeGuests}
      onItemTap={(i) => fromOrder(() => setEditing(i.id))()}
      onIncrement={(i, delta) => increment(i.id, delta)}
      onHold={hold}
      onFire={fire}
      onServe={canServe ? serve : null}
      onEditNote={fromOrder(() => setEditingNote(true))}
      onActions={order || tableId ? fromOrder(() => setAction('menu')) : null}
    />
  )

  return (
    <FloorFrame title={title} back="/">
      <div className="mx-auto flex max-w-[96rem] gap-5 p-3 pb-28 md:p-5 md:pb-5">
        <section className="min-w-0 flex-1" aria-label="Carta">
          {table && !order && (
            <TableMarkBar
              tableId={table.id}
              mark={view?.tableMarks.get(table.id) ?? null}
              onMark={(type, note) => {
                const before = view?.tableMarks.get(table.id) ?? null
                const mark = (t: MarkType, n: string | null) =>
                  t === 'TableReserved'
                    ? floor.record(t, table.id, { table_id: table.id, note: n })
                    : floor.record(t, table.id, { table_id: table.id })
                // Deshacer puts the mark back as it was (brief §5, rule 5; UX review).
                const [back, backNote]: [MarkType, string | null] = before
                  ? before.kind === 'dirty'
                    ? ['TableMarkedDirty', null]
                    : ['TableReserved', before.note]
                  : type === 'TableReserved'
                    ? ['TableReservationCanceled', null]
                    : ['TableCleaned', null]
                inOrder(async () => {
                  await mark(type, note)
                  notify(MARK_DONE[type](table.name), () =>
                    inOrder(async () => {
                      await mark(back, backNote)
                    }, false),
                  )
                }, false)
              }}
            />
          )}
          {lockedBy && (
            <p
              role="status"
              className="mb-3 flex items-start gap-2 rounded-xl border-2 border-alert-strong bg-alert-soft p-3 font-semibold text-alert-text"
            >
              <Icon name="key" className="mt-0.5 size-5 shrink-0" />
              {lockText}
            </p>
          )}
          {tableId && candidates.length > 1 && (
            <Group label="Pedidos de la mesa" className="mb-3 flex flex-wrap gap-2">
              {candidates.map((p, i) => (
                <Option
                  key={p.status.id}
                  selected={p.status.id === selectedId}
                  onChoose={() => navigate(`/order?table=${tableId}&order=${p.status.id}`)}
                >
                  {`Pedido ${i + 1}`}
                </Option>
              ))}
            </Group>
          )}

          <div className="flex gap-2">
            <label className="relative min-w-0 flex-1">
              <span className="sr-only">Buscar en la carta</span>
              <Icon name="search" className="absolute top-1/2 left-3 -translate-y-1/2 text-muted" />
              <input
                ref={searchField}
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') setSearchQuery('')
                  // With a single match, Enter adds it (register shortcut).
                  if (e.key === 'Enter' && list.length === 1 && list[0]) {
                    tapProduct(list[0])
                    setSearchQuery('')
                  }
                }}
                placeholder="Buscar: «hamburgesa», «aperol»…"
                autoComplete="off"
                autoCorrect="off"
                autoCapitalize="off"
                spellCheck={false}
                className="min-h-12 w-full rounded-xl border border-divider bg-surface pr-3 pl-11 text-lg shadow-float placeholder:text-muted focus-visible:outline-3 focus-visible:outline-focus"
              />
            </label>
            {canMarkSoldOut && (
              <Button
                variant={markingSoldOut ? 'main' : 'secondary'}
                aria-pressed={markingSoldOut}
                onClick={() => setMarkingSoldOut(!markingSoldOut)}
              >
                {markingSoldOut ? 'Listo' : 'Marcar agotados'}
              </Button>
            )}
          </div>
          {markingSoldOut && (
            <p className="mt-2 rounded-xl bg-alert-soft p-3 text-alert-text" role="status">
              Toca un producto para marcarlo agotado o disponible. Se ve al instante en todos los
              equipos. Toca «Listo» al terminar.
            </p>
          )}

          {!searchQuery.trim() && (
            <Group label="Categorías" className="-mx-3 mt-3 flex gap-2 overflow-x-auto px-3 pb-1">
              {favorites.length > 0 && (
                <Option
                  selected={currentCategory === FAVORITES}
                  onChoose={() => setCategory(FAVORITES)}
                >
                  Favoritos
                </Option>
              )}
              {moreOrders.length > 0 && (
                <Option
                  selected={currentCategory === MORE_ORDERS}
                  onChoose={() => setCategory(MORE_ORDERS)}
                >
                  Lo más pedido
                </Option>
              )}
              {catalog.categories.map((c) => (
                <Option
                  key={c.id}
                  selected={c.id === currentCategory}
                  onChoose={() => setCategory(c.id)}
                >
                  {c.name}
                </Option>
              ))}
            </Group>
          )}

          <SelectFor
            guests={channel === 'dine_in' ? guests : 0}
            askGuestCount={channel === 'dine_in' && guests === 0}
            guest={guest}
            course={course}
            coursesEnabled={coursesEnabled}
            onChooseGuest={setGuest}
            onChooseCourse={setCourse}
            onGuestCount={(n) => changeGuests(n - guests)}
          />

          {orders === null && (
            <p className="mt-3 text-muted" role="status">
              Leyendo los pedidos de este equipo…
            </p>
          )}
          {/* The columns come from the menu's width, not the screen's: on a tablet the order
              panel takes space from it. */}
          <ul className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-[repeat(auto-fill,minmax(10rem,1fr))]">
            {list.slice(0, MAX_RESULTS).map((p) => {
              const quantity = quantityInOrder(p.id)
              const outOfStock = soldOut(p)
              return (
                <li key={p.id}>
                  <button
                    type="button"
                    // Until the orders are read it is unknown whether the table already has one.
                    disabled={orders === null}
                    aria-label={[
                      p.name,
                      outOfStock
                        ? 'agotado'
                        : p.variants.length > 0
                          ? `desde ${pesos(Math.min(...p.variants.map((v) => v.price)))}`
                          : pesos(p.price),
                      ...(quantity > 0 ? [`${quantity} en el pedido`] : []),
                    ].join(', ')}
                    onClick={() => tapProduct(p)}
                    className={`group flex h-full w-full flex-col overflow-hidden rounded-2xl border text-left transition active:scale-[0.98] focus-visible:outline-3 focus-visible:outline-focus ${
                      outOfStock
                        ? 'border-dashed border-alert-strong bg-alert-soft text-alert-text'
                        : quantity > 0
                          ? 'border-action-strong bg-surface shadow-float'
                          : 'border-divider bg-surface hover:border-border hover:shadow-float'
                    }`}
                  >
                    <span
                      className={`relative flex w-full items-center justify-center ${
                        p.photo
                          ? 'aspect-video bg-surface-2 sm:aspect-[4/3]'
                          : 'h-14 bg-surface-2/70 sm:h-20'
                      }`}
                    >
                      <PhotoOrIcon
                        photo={p.photo ?? null}
                        icon={iconOfProduct.get(p.id) ?? 'dish'}
                        off={outOfStock}
                      />
                      {quantity > 0 && (
                        <span className="figures absolute top-2 right-2 flex h-7 min-w-7 items-center justify-center rounded-full bg-action-strong px-2 text-sm font-bold text-white shadow-float">
                          {`×${quantity}`}
                        </span>
                      )}
                      {outOfStock && (
                        <span className="absolute top-2 left-2 rounded-full bg-alert-strong px-2.5 py-0.5 text-sm font-semibold text-white">
                          Agotado
                        </span>
                      )}
                    </span>
                    <span className="flex flex-1 flex-col gap-2 p-3">
                      <span
                        className={`line-clamp-2 font-semibold leading-snug ${outOfStock ? 'line-through' : ''}`}
                      >
                        {p.name}
                      </span>
                      <span className="mt-auto flex items-center justify-between gap-2">
                        <span className="figures text-lg font-bold">
                          {p.variants.length > 0
                            ? `desde ${pesos(Math.min(...p.variants.map((v) => v.price)))}`
                            : pesos(p.price)}
                        </span>
                        {!outOfStock &&
                          (asksForOptions(p) ? (
                            <span className="text-sm whitespace-nowrap text-muted">opciones ›</span>
                          ) : (
                            <span
                              aria-hidden="true"
                              className="flex size-8 shrink-0 items-center justify-center rounded-full bg-action-strong text-white transition group-hover:brightness-110"
                            >
                              <Icon name="more" className="size-5" />
                            </span>
                          ))}
                      </span>
                    </span>
                  </button>
                </li>
              )
            })}
            {list.length === 0 && (
              <li className="col-span-full p-6 text-center text-muted">
                {searchQuery.trim()
                  ? `No hay nada con «${searchQuery}».`
                  : 'No hay productos aquí.'}
              </li>
            )}
            {list.length > MAX_RESULTS && (
              <li className="col-span-full p-3 text-center text-muted">
                {`Hay ${list.length - MAX_RESULTS} más: escribe un poco más.`}
              </li>
            )}
          </ul>
        </section>

        {/* Tablet and register: the order always in view. */}
        <aside className="sticky top-21 hidden h-[calc(100dvh-6.5rem)] w-80 shrink-0 lg:w-96 flex-col overflow-hidden rounded-2xl border border-divider bg-surface shadow-float md:flex">
          <div className="flex items-center justify-between gap-2 border-b border-divider px-4 py-3">
            <h2 className="text-lg font-bold">{title}</h2>
            {order?.status.dayNumber && (
              <span className="figures text-sm text-muted">{`Pedido #${order.status.dayNumber}`}</span>
            )}
          </div>
          {ticket}
          <div className="border-t border-divider p-4">{ticketFooter}</div>
        </aside>
      </div>

      {/* Phone: fixed bar at the bottom, within thumb reach. */}
      <div className="fixed inset-x-0 bottom-0 z-20 flex gap-2 border-t border-divider bg-sidebar p-3 shadow-float md:hidden">
        <Button
          variant="secondary"
          large
          onClick={() => setViewOrder(true)}
          className="flex-1 flex-col gap-0! text-base! leading-tight"
        >
          <span>{`Pedido (${order ? currentItems(order.status).reduce((n, i) => n + i.quantity - i.voidedQuantity, 0) : 0})`}</span>
          <span className="figures font-heading text-lg">{pesos(order?.total ?? 0)}</span>
        </Button>
        {/* With everything sent, the thumb delivers what is in the kitchen at once (ADR-015). */}
        <div className="flex-1">
          {toSend === 0 && firstHeld ? (
            <Button
              variant="main"
              large
              icon="fire"
              className="w-full flex-col gap-0! leading-tight"
              onClick={() => fire(firstHeld)}
            >
              <span>{`Marchar ${courseName(firstHeld)}`}</span>
              <span className="text-sm font-semibold">
                {`${unitsOf(heldItems.filter((i) => i.course === firstHeld))} en espera`}
              </span>
            </Button>
          ) : toSend === 0 && canServe && inKitchen.length > 0 ? (
            <Button
              variant="success"
              large
              icon="serve"
              className="w-full"
              onClick={() =>
                serve(
                  inKitchen.map((i) => i.id),
                  `${unitsOf(inKitchen)} ${unitsOf(inKitchen) === 1 ? 'producto' : 'productos'}`,
                )
              }
            >
              {`Entregar ${unitsOf(inKitchen)}`}
            </Button>
          ) : toSend === 0 && withCheck ? (
            checkButton
          ) : (
            sendButton
          )}
        </div>
      </div>

      <SidePanel
        opened={viewOrder}
        title={`Pedido · ${title}`}
        onClose={() => setViewOrder(false)}
        footer={ticketFooter}
      >
        {ticket}
      </SidePanel>

      <ProductPanel
        product={selectedProduct}
        soldOutIds={soldOutIds}
        onClose={() => setSelectedProduct(null)}
        onAdd={(variantId, selectedIds, extras) => {
          if (selectedProduct) add(selectedProduct, variantId, selectedIds, extras)
          setSelectedProduct(null)
        }}
      />

      <SoldOutPanel
        product={soldOutTarget}
        soldOutIds={soldOutIds}
        onClose={() => setSoldOutTarget(null)}
        onChange={(variantId, markSoldOut) =>
          soldOutTarget && toggleSoldOut(soldOutTarget, variantId, markSoldOut)
        }
      />

      {editingNote && (
        <OrderNotePanel
          note={order?.status.notes ?? null}
          onClose={() => setEditingNote(false)}
          onSave={(note) => {
            changeOrderNote(note)
            setEditingNote(false)
          }}
        />
      )}

      {action === 'menu' && (
        <OrderActionsPanel
          withTable={order ? order.status.tableId !== null : !!tableId}
          withOrder={!!order}
          canJoin={joinOptions.length > 0}
          onClose={() => setAction(null)}
          onChoose={setAction}
        />
      )}
      {order && action === 'move' && (
        <MovePanel
          order={order}
          catalog={catalog}
          occupiedIds={occupiedIds}
          online={online}
          onClose={() => setAction(null)}
          onMove={moveTo}
        />
      )}
      {order?.status.tableId && action === 'table' && (
        <ChangeTablePanel
          online={online}
          catalog={catalog}
          occupiedIds={occupiedIds}
          current={[order.status.tableId, ...order.status.mergedTables]}
          onClose={() => setAction(null)}
          onChange={moveToTable}
        />
      )}
      {(order?.status.tableId ?? tableId) && action === 'merge' && (
        <MergeTablesPanel
          online={online}
          catalog={catalog}
          occupiedIds={occupiedIds}
          tableId={(order?.status.tableId ?? tableId) as string}
          merged={order?.status.mergedTables ?? []}
          onClose={() => setAction(null)}
          onSave={mergeTables}
        />
      )}
      {order && action === 'join' && (
        <JoinOrdersPanel
          online={online}
          here={title}
          options={joinOptions}
          orderDiscount={Object.values(order.status.discounts).some((d) => d.scope === 'order')}
          onClose={() => setAction(null)}
          onJoin={joinOrders}
          onSeeDiscounts={(id) => navigate(`/check?order=${id}&discounts=1`)}
        />
      )}
      {order && action === 'waiter' && (
        <WaiterPanel
          table={title}
          current={order.status.assignedWaiterId}
          staff={catalog.staff}
          withPermission={permissions.includes('reassign_table')}
          online={online}
          onClose={() => setAction(null)}
          onAssign={assignWaiter}
          remote={assignRemotely}
        />
      )}
      {order && action === 'cancel' && (
        <CancelPanel
          table={title}
          withPayments={Object.values(order.status.payments).some((p) => !p.voided)}
          withPermission={permissions.includes('cancel_order')}
          online={online}
          inKitchen={currentItems(order.status).filter((i) => IN_KITCHEN.has(i.status)).length}
          onClose={() => setAction(null)}
          onCancel={cancelOrder}
          remote={cancelRemotely}
        />
      )}
      {order && voiding && order.status.items[voiding] && (
        <VoidPanel
          item={order.status.items[voiding] as OrderItem}
          withPermission={permissions.includes('void_sent_item')}
          online={online}
          onClose={() => setVoiding(null)}
          onVoid={(d) => voidItem(voiding, d)}
          remote={voidRemotely(voiding)}
        />
      )}

      {order && editedItem && !voiding && (
        <PanelItem
          key={editedItem.id}
          item={editedItem}
          guests={guests}
          onClose={() => setEditing(null)}
          dineIn={channel === 'dine_in'}
          onChange={(change) => changeItem(editedItem.id, change)}
          onIncrement={(delta) => increment(editedItem.id, delta)}
          coursesEnabled={coursesEnabled}
          onVoid={() => setVoiding(editedItem.id)}
          onReturnToKitchen={
            canServe && editedItem.status === 'served'
              ? () => {
                  const id = editedItem.id
                  const name = editedItem.name
                  setEditing(null)
                  inOrder(async () => {
                    const status = await savedOrder()
                    if (!status) return
                    await floor.record('ItemReturnedToQueue', status.id, { item_ids: [id] })
                    notify(`${name} volvió a cocina: sale otra vez en «Pedidos en cocina»`)
                  }, false)
                }
              : null
          }
          onSentNoteChange={(notes) => changeSentNote(editedItem.id, notes)}
          onDuplicate={() => {
            duplicateSelected(editedItem.id)
            setEditing(null)
          }}
          onRemove={() => {
            remove(editedItem.id)
            setEditing(null)
          }}
        />
      )}
    </FloorFrame>
  )
}

/** The product photo; if it has none, or it does not load (the hub does not respond), its icon. */
function PhotoOrIcon({ photo, icon, off }: { photo: string | null; icon: IconName; off: boolean }) {
  const [broken, setBroken] = useState(false)
  if (photo && !broken)
    return (
      <img
        src={photo}
        alt=""
        loading="lazy"
        onError={() => setBroken(true)}
        className={`size-full object-cover ${off ? 'opacity-40 grayscale' : ''}`}
      />
    )
  return <Icon name={icon} className={`size-9 ${off ? 'text-alert-text' : 'text-muted'}`} />
}

/** Without a photo, the product shows an icon: a glass if it goes out at the bar, a dish if not. */

const guestName = (c: number | null) => (c === null ? 'Mesa' : `P${c}`)
const guestLabel = (c: number | null) => (c === null ? 'Mesa, para todos' : `P${c}, persona ${c}`)
const peopleFor = (guests: number) => [null, ...Array.from({ length: guests }, (_, i) => i + 1)]
/** What gets tapped most when seating a table; more than 6 is raised with + in the order. */
const QUICK_GUEST_COUNTS = [1, 2, 3, 4, 5, 6]
const MANY_GUEST_COUNTS = Array.from({ length: 14 }, (_, i) => i + 7)

/** Who it is for and which course what gets added goes in: it applies to what comes next. */
function SelectFor({
  guests,
  askGuestCount,
  guest,
  course,
  coursesEnabled,
  onChooseGuest,
  onChooseCourse,
  onGuestCount,
}: {
  guests: number
  askGuestCount: boolean
  guest: number | null
  course: Course | null
  coursesEnabled: boolean
  onChooseGuest: (c: number | null) => void
  onChooseCourse: (c: Course | null) => void
  onGuestCount: (n: number) => void
}) {
  // On the phone each row is a single line that scrolls; on wide screens everything fits.
  const row = '-mx-3 flex items-center gap-2 overflow-x-auto px-3 pb-1 md:flex-wrap'
  const [manyGuests, setManyGuests] = useState(false)
  return (
    <div className="mt-3 flex flex-col gap-2">
      {askGuestCount && (
        <Group label="Cuántas personas hay en la mesa" className={row}>
          <span className="shrink-0 font-semibold text-muted">¿Cuántas personas?</span>
          {(manyGuests ? MANY_GUEST_COUNTS : QUICK_GUEST_COUNTS).map((n) => (
            <Option key={n} selected={false} onChoose={() => onGuestCount(n)}>
              {String(n)}
            </Option>
          ))}
          {/* A long table: 7 to 20 with one more tap (closing of phase 1); beyond, with + above. */}
          <Option selected={manyGuests} onChoose={() => setManyGuests(!manyGuests)}>
            {manyGuests ? 'Menos' : 'Más de 6'}
          </Option>
        </Group>
      )}
      {guests > 0 && (
        <Group label="Para quién es lo que agregues" className={row}>
          <span className="shrink-0 font-semibold text-muted">Para</span>
          {peopleFor(guests).map((c) => (
            <Option
              key={c ?? 'table'}
              selected={guest === c}
              onChoose={() => onChooseGuest(c)}
              label={guestLabel(c)}
            >
              {guestName(c)}
            </Option>
          ))}
        </Group>
      )}
      {coursesEnabled && (
        <Group label="En qué curso va lo que agregues" className={row}>
          <span className="shrink-0 font-semibold text-muted">Curso</span>
          {COURSES.map((c) => (
            <Option
              key={c.course ?? 'ninguno'}
              selected={course === c.course}
              onChoose={() => onChooseCourse(c.course)}
            >
              {c.name}
            </Option>
          ))}
        </Group>
      )}
    </div>
  )
}

function Ticket({
  order,
  guests,
  dineIn,
  onGuestsChange,
  onItemTap,
  onIncrement,
  onHold,
  onFire,
  onServe,
  onEditNote,
  onActions,
}: {
  order: VisibleOrder | null
  guests: number
  dineIn: boolean
  /** One more person (1) or one fewer (-1). */
  onGuestsChange: (delta: number) => void
  onItemTap: (item: OrderItem) => void
  onIncrement: (item: OrderItem, delta: number) => void
  onHold: (course: Course) => void
  onFire: (course: Course) => void
  /** Without the mark permission, the deliver buttons are not shown. */
  onServe: ((ids: string[], what: string) => void) | null
  onEditNote: () => void
  /** Change table, merge, move and cancel; with no order yet, nothing. */
  onActions: (() => void) | null
}) {
  const items = order ? currentItems(order.status) : []
  const toServe = items.filter((i) => IN_KITCHEN.has(i.status))
  const byCourse = COURSES.map((c) => ({
    ...c,
    items: items.filter((i) => i.course === c.course),
  })).filter((c) => c.items.length > 0)
  const waitingCount = items.filter((i) => i.status === 'held').length
  const notes = order?.status.notes ?? null
  const noteWaiting = order?.status.unsentNote ?? false
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* The order's own controls, on a sunken band with bordered controls: they must not read as
          one more product of the list below (owner, 10-nov-2026). */}
      <fieldset
        aria-label="Datos del pedido"
        className="flex min-w-0 flex-col gap-2 border-b border-divider bg-surface-2 p-3"
      >
        {/* Outside dine-in, people are not counted. */}
        {dineIn && (
          <div className="flex min-h-12 items-center gap-2 rounded-xl border border-border bg-surface pl-3">
            <Icon name="people" className="size-5 shrink-0" />
            <span className="flex-1 font-semibold">
              {guests === 0
                ? 'Sin contar personas'
                : `${guests} ${guests === 1 ? 'persona' : 'personas'}`}
            </span>
            <Button
              variant="ghost"
              icon="minus"
              aria-label="Una persona menos"
              disabled={guests <= 0}
              onClick={() => onGuestsChange(-1)}
            />
            <Button
              variant="ghost"
              icon="more"
              aria-label="Una persona más"
              disabled={guests >= 200}
              onClick={() => onGuestsChange(1)}
            />
          </div>
        )}
        <div className={`grid gap-2 ${onActions ? 'grid-cols-2' : ''}`}>
          {onActions && (
            <button
              type="button"
              onClick={onActions}
              className={`${CONTROL} flex-col items-start justify-center`}
            >
              <span className="flex items-center gap-2 font-semibold">
                <Icon name="table" className="size-5 shrink-0" />
                Mesa y pedido
              </span>
              <span className="text-sm text-muted">Cambiar, unir, juntar, mover, cancelar</span>
            </button>
          )}
          <button
            type="button"
            onClick={onEditNote}
            className={`${CONTROL} items-center gap-2 font-semibold`}
          >
            <Icon name="pencil" className="size-5 shrink-0" />
            {notes ? 'Cambiar nota' : 'Nota del pedido'}
          </button>
        </div>
        {notes && (
          <button
            type="button"
            onClick={onEditNote}
            className="flex flex-col rounded-xl border border-dashed border-border bg-surface px-3 py-2 text-left hover:bg-surface-2 focus-visible:outline-3 focus-visible:outline-focus"
          >
            <span className="text-sm text-muted">Nota del pedido</span>
            <span className="font-semibold">{notes}</span>
            {noteWaiting && <UnsentChange />}
          </button>
        )}
      </fieldset>
      <p className="px-4 pt-3 pb-1 text-sm font-semibold text-muted">Productos</p>
      <div className="flex-1 overflow-y-auto">
        {items.length === 0 && (
          <p className="p-6 text-center text-muted">Toca un producto para agregarlo.</p>
        )}
        {order &&
          byCourse.map((c) => {
            const heldCourses = c.items.filter((i) => i.status === 'held').length
            const pendingList = c.items.filter((i) => i.status === 'pending').length
            return (
              <section key={c.course ?? 'ninguno'} aria-label={c.name}>
                {(byCourse.length > 1 || c.course !== null) && (
                  <div className="flex min-h-12 items-center justify-between gap-2 bg-surface-2/60 px-4">
                    <span className="font-semibold">
                      {c.name}
                      {heldCourses > 0 && (
                        <span className="font-normal text-progress-text"> · espera</span>
                      )}
                    </span>
                    {c.course !== null && heldCourses > 0 && (
                      <Button variant="main" onClick={() => onFire(c.course as Course)}>
                        {`Marchar ${heldCourses}`}
                      </Button>
                    )}
                    {c.course !== null && heldCourses === 0 && pendingList > 0 && (
                      <Button onClick={() => onHold(c.course as Course)}>Retener</Button>
                    )}
                  </div>
                )}
                <ul>
                  {c.items.map((i) => (
                    <TicketLine
                      key={i.id}
                      order={order}
                      item={i}
                      changeWaiting={order.status.unsentChanges.includes(i.id)}
                      onTap={() => onItemTap(i)}
                      onIncrement={(delta) => onIncrement(i, delta)}
                      onServe={
                        onServe && IN_KITCHEN.has(i.status) ? () => onServe([i.id], i.name) : null
                      }
                    />
                  ))}
                </ul>
              </section>
            )
          })}
      </div>
      {onServe && toServe.length > 1 && (
        <div className="border-t border-divider px-3 pt-3">
          <Button
            icon="serve"
            className="w-full"
            onClick={() =>
              onServe(
                toServe.map((i) => i.id),
                `${unitsOf(toServe)} productos`,
              )
            }
          >
            {`Todo entregado (${unitsOf(toServe)})`}
          </Button>
        </div>
      )}
      {waitingCount > 0 && (
        <p className="border-t border-divider px-3 pt-2 text-sm text-progress-text">
          {`${waitingCount} ${waitingCount === 1 ? 'espera' : 'esperan'} su curso: «Enviar» no ${waitingCount === 1 ? 'lo manda' : 'los manda'}; sale${waitingCount === 1 ? '' : 'n'} al tocar «Marchar».`}
        </p>
      )}
      <div className="flex flex-col gap-1 border-t border-divider px-4 py-3">
        <div className="flex justify-between text-sm text-muted">
          <span>Productos</span>
          <span className="figures">
            {items.reduce((total, i) => total + i.quantity - i.voidedQuantity, 0)}
          </span>
        </div>
        <div className="figures flex items-baseline justify-between">
          <span className="text-lg font-semibold">Total</span>
          <span className="text-2xl font-bold">{pesos(order?.total ?? 0)}</span>
        </div>
      </div>
    </div>
  )
}

function TicketLine({
  order,
  item: i,
  changeWaiting,
  onTap,
  onIncrement,
  onServe,
}: {
  order: VisibleOrder
  item: OrderItem
  /** Its note or options changed after the send and the kitchen does not have it yet. */
  changeWaiting: boolean
  onTap: () => void
  onIncrement: (delta: number) => void
  onServe: (() => void) | null
}) {
  const unsent = i.status === 'pending' || i.status === 'held'
  const pendingConfirmation = order.itemsToConfirm.has(i.id)
  return (
    // With «Entregar», the line wraps it below instead of squeezing the name into a narrow column.
    <li className="flex min-h-14 flex-wrap items-center gap-1 border-b border-divider pr-2">
      <button
        type="button"
        onClick={onTap}
        className="flex min-h-14 min-w-0 flex-1 basis-56 items-start gap-3 px-3 py-2 text-left hover:bg-surface-2 focus-visible:outline-3 focus-visible:outline-focus"
      >
        <span className="figures w-6 font-semibold">{i.quantity - i.voidedQuantity}</span>
        <span className="min-w-0 flex-1 break-words">
          <span className="font-semibold">{i.name}</span>
          {i.modifiers.length > 0 && (
            <span className="block text-sm font-semibold text-progress-text">
              {i.modifiers.map((m) => m.name).join(' · ')}
            </span>
          )}
          {i.notes && <span className="block text-sm font-semibold">«{i.notes}»</span>}
          {changeWaiting && <UnsentChange />}
          {unsent && !i.notes && (
            <span className="flex items-center gap-1 whitespace-nowrap text-sm text-action-text">
              <Icon name="pencil" className="size-4" />
              Toca para nota
            </span>
          )}
          <span className="flex flex-wrap items-center gap-1 text-sm text-muted">
            {[
              ...(i.guest === null ? [] : [guestName(i.guest)]),
              STATUS_TEXT[i.status] ?? i.status,
            ].join(' · ')}
            {pendingConfirmation && (
              <>
                {' · '}
                <Icon name="clock" className="size-4" />
                sin confirmar
              </>
            )}
          </span>
        </span>
        <span className="figures">{pesos(itemTotals(order.status, i).net)}</span>
      </button>
      {unsent && (
        <>
          <Button
            variant="ghost"
            icon="minus"
            aria-label={i.quantity === 1 ? `Quitar ${i.name}` : `Uno menos de ${i.name}`}
            onClick={() => onIncrement(-1)}
          />
          <Button
            variant="ghost"
            icon="more"
            aria-label={`Uno más de ${i.name}`}
            disabled={i.quantity >= MAX_PER_LINE}
            onClick={() => onIncrement(1)}
          />
        </>
      )}
      {onServe && (
        <Button
          variant={i.status === 'ready' ? 'success' : 'secondary'}
          icon="serve"
          aria-label={`Entregar: ${i.name}`}
          className="mb-2 ml-auto px-3 sm:mb-0"
          onClick={onServe}
        >
          Entregar
        </Button>
      )}
    </li>
  )
}

/** «1 cambio», «3 cambios». */
const changesText = (n: number) => `${n} ${n === 1 ? 'cambio' : 'cambios'}`

/** Bordered control of the order's band: it reads as a button, not as a product row. */
const CONTROL =
  'flex min-h-12 w-full rounded-xl border border-border bg-surface px-3 py-2 text-left hover:bg-surface-2 focus-visible:outline-3 focus-visible:outline-focus'

/** A change made after the send that waits for «Enviar» (amber: still being ordered). */
function UnsentChange() {
  return (
    <span className="flex items-center gap-1 text-sm font-semibold text-progress-text">
      <Icon name="clock" className="size-4 shrink-0" />
      Cambio sin enviar
    </span>
  )
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="mb-4 flex flex-col gap-2">
      <p className="font-semibold">{title}</p>
      {children}
    </div>
  )
}

function Quantity({
  value,
  onChange,
  minimum = 1,
}: {
  value: number
  onChange: (n: number) => void
  minimum?: number
}) {
  return (
    <div className="flex items-center gap-2">
      <Button
        icon="minus"
        aria-label="Uno menos"
        disabled={value <= minimum}
        onClick={() => onChange(value - 1)}
      />
      <output className="figures w-10 text-center text-xl font-semibold">{value}</output>
      <Button
        icon="more"
        aria-label="Uno más"
        disabled={value >= MAX_PER_LINE}
        onClick={() => onChange(value + 1)}
      />
    </div>
  )
}

const noteClass =
  'rounded-xl border border-border bg-surface px-3 py-2 text-lg focus-visible:outline-3 focus-visible:outline-focus'

/**
 * Size, options, quantity and note of a product. If there is only one thing to choose, tapping it
 * adds it right away.
 */
function ProductPanel({
  product,
  soldOutIds,
  onClose,
  onAdd,
}: {
  product: CatalogProduct | null
  soldOutIds: Set<string>
  onClose: () => void
  onAdd: (
    variantId: string | null,
    selectedIds: Record<string, string[]>,
    extras: { quantity: number; notes: string },
  ) => void
}) {
  const [variantId, setVariantId] = useState<string | null>(null)
  const [selectedIds, setSelectedIds] = useState<Record<string, string[]>>({})
  const [quantity, setQuantity] = useState(1)
  const [notes, setNotes] = useState('')
  const [openFor, setOpenFor] = useState<string | null>(null)

  // When opening with another product, everything starts from scratch.
  if (product && openFor !== product.id) {
    setOpenFor(product.id)
    setVariantId(null)
    setSelectedIds({})
    setQuantity(1)
    setNotes('')
  }
  if (!product) return null

  const [single, ...others] = product.groups
  const addsOnTap =
    (product.variants.length > 0 && !single) ||
    (product.variants.length === 0 &&
      others.length === 0 &&
      single?.minimum === 1 &&
      single.maximum === 1)
  const missingChoices = missingSelection(product, variantId, selectedIds)
  const price = selectedPrice(product, variantId, selectedIds)
  const soldOutVariant = (id: string) => soldOutIds.has(soldOutKey(product.id, id))

  const close = () => {
    setOpenFor(null)
    onClose()
  }
  const addWith = (v: string | null, e: Record<string, string[]>) => {
    setOpenFor(null)
    onAdd(v, e, { quantity, notes })
  }
  const tapOption = (groupId: string, maximum: number, optionId: string) => {
    const currentChecks = selectedIds[groupId] ?? []
    const nextSelection = currentChecks.includes(optionId)
      ? currentChecks.filter((o) => o !== optionId)
      : maximum === 1
        ? [optionId]
        : currentChecks.length < maximum
          ? [...currentChecks, optionId]
          : currentChecks
    const allRows = { ...selectedIds, [groupId]: nextSelection }
    if (addsOnTap) addWith(null, allRows)
    else setSelectedIds(allRows)
  }

  return (
    <SidePanel
      opened
      title={product.name}
      onClose={close}
      footer={
        <Button
          variant="main"
          large
          className="w-full"
          disabled={missingChoices.length > 0}
          onClick={() => addWith(variantId, selectedIds)}
        >
          {missingChoices.length > 0
            ? `Elige ${missingChoices[0]}`
            : `Agregar ${quantity > 1 ? `${quantity} · ` : '· '}${pesos(price * quantity)}`}
        </Button>
      }
    >
      {product.description && <p className="mb-4 text-muted">{product.description}</p>}
      {addsOnTap && (
        <p className="mb-3 text-muted">
          Toca una opción y queda agregada. Si quieres cantidad o nota, cámbialas antes.
        </p>
      )}
      {product.variants.length > 0 && (
        <Group label="Tamaño" className="mb-4 flex flex-col gap-2">
          <p className="font-semibold">Tamaño</p>
          {product.variants.map((v) =>
            soldOutVariant(v.id) ? (
              <p
                key={v.id}
                className="flex min-h-14 items-center rounded-xl border-2 border-dashed border-alert-strong px-3 text-alert-text"
              >
                {`${v.name} · agotado`}
              </p>
            ) : (
              <Option
                key={v.id}
                shape="card"
                selected={v.id === variantId}
                detail={pesos(v.price)}
                onChoose={() => (addsOnTap ? addWith(v.id, selectedIds) : setVariantId(v.id))}
              >
                {v.name}
              </Option>
            ),
          )}
        </Group>
      )}
      {product.groups.map((g) => (
        <Group key={g.id} label={g.name} className="mb-4 flex flex-col gap-2">
          <p className="font-semibold">
            {g.name}
            {g.minimum > 0 && <span className="font-normal text-muted"> (obligatorio)</span>}
            {g.maximum > 1 && (
              <span className="font-normal text-muted">{` · hasta ${g.maximum}`}</span>
            )}
          </p>
          {g.options.map((o) => (
            <Option
              key={o.id}
              shape="card"
              selected={selectedIds[g.id]?.includes(o.id) ?? false}
              detail={o.extraPrice > 0 ? `+ ${pesos(o.extraPrice)}` : undefined}
              onChoose={() => tapOption(g.id, g.maximum, o.id)}
            >
              {o.name}
            </Option>
          ))}
        </Group>
      ))}
      <Section title="Cantidad">
        <Quantity value={quantity} onChange={setQuantity} />
      </Section>
      <NoteField
        title="Nota para cocina (opcional)"
        value={notes}
        placeholder="Sin cebolla, salsa aparte…"
        onChange={setNotes}
      />
    </SidePanel>
  )
}

/** An order line: quantity, who it is for, course and note if not sent yet; duplicate or remove. */
function PanelItem({
  item,
  guests,
  dineIn,
  onClose,
  onChange,
  onIncrement,
  coursesEnabled,
  onVoid,
  onReturnToKitchen,
  onSentNoteChange,
  onDuplicate,
  onRemove,
}: {
  item: OrderItem
  guests: number
  dineIn: boolean
  coursesEnabled: boolean
  onClose: () => void
  onChange: (change: {
    guest?: number | null
    course?: Course | null
    notes?: string | null
  }) => void
  onIncrement: (delta: number) => void
  /** Already sent: void with a reason (and PIN if needed). */
  onVoid: () => void
  /**
   * Delivered by mistake, after the 5 s of «Deshacer»: back to the kitchen (`ItemReturnedToQueue`).
   * Only for whoever can mark it; null hides it.
   */
  onReturnToKitchen: (() => void) | null
  /** Already sent: change its note; it waits for «Enviar», which takes it out as «CAMBIO». */
  onSentNoteChange: (notes: string | null) => void
  onDuplicate: () => void
  onRemove: () => void
}) {
  const unsent = item.status === 'pending' || item.status === 'held'
  // Delivered or voided, the note no longer goes anywhere: it is not edited.
  const editable = unsent || (item.status !== 'served' && item.status !== 'voided')
  const [notes, setNotes] = useState(item.notes ?? '')
  const [confirmingExit, setConfirmingExit] = useState(false)
  const newNote = notes.trim() || null
  const dirty = editable && newNote !== item.notes
  /**
   * The note is saved with «Guardar», as the order note (owner, 10-nov-2026); picking a person or
   * a course, or duplicating, also keeps what was written. If it is for a single unit, it is
   * written that way in the note («1 sin hielo»): the owner prefers it to splitting the line.
   */
  const saveNote = () => {
    if (!dirty) return
    if (unsent) onChange({ notes: newNote })
    // Already in the kitchen: it waits for «Enviar», which takes it out as «CAMBIO».
    else onSentNoteChange(newNote)
  }
  const save = () => {
    saveNote()
    onClose()
  }
  // Closing with the X, Escape or outside asks first if something was written and not saved.
  // Escape (or the X) again while asking just closes the question.
  const close = () =>
    confirmingExit ? setConfirmingExit(false) : dirty ? setConfirmingExit(true) : onClose()
  // Who it is for and course are a single choice: tapping it closes the panel.
  const select = (change: { guest?: number | null; course?: Course | null }) => {
    saveNote()
    onChange(change)
    onClose()
  }
  return (
    <SidePanel
      opened
      title={item.name}
      onClose={close}
      footer={
        confirmingExit ? (
          <Confirm
            question="Hay cambios sin guardar. ¿Salir sin guardarlos?"
            yes="Salir sin guardar"
            taken={false}
            onConfirm={onClose}
            onCancel={() => setConfirmingExit(false)}
          />
        ) : (
          <div className="flex flex-col gap-2">
            {editable && (
              <Button variant="main" large className="w-full" onClick={save}>
                Guardar
              </Button>
            )}
            <div className="flex gap-2">
              <Button
                large
                className="flex-1"
                onClick={() => {
                  saveNote()
                  onDuplicate()
                }}
              >
                Duplicar
              </Button>
              {unsent && (
                <Button large className="flex-1" onClick={onRemove}>
                  Quitar
                </Button>
              )}
              {!unsent && item.status !== 'voided' && (
                <Button variant="danger" large className="flex-1" onClick={onVoid}>
                  Anular
                </Button>
              )}
            </div>
          </div>
        )
      }
    >
      {!unsent && item.status === 'served' && (
        <div className="flex flex-col gap-3">
          <p className="rounded-xl bg-neutral-soft p-3 text-neutral-text">
            Ya se entregó en la mesa. Si se marcó por error, vuelve a cocina; si hay que anularlo,
            toca «Anular».
          </p>
          {onReturnToKitchen && (
            <Button icon="undo" className="w-max" onClick={onReturnToKitchen}>
              Volver a cocina
            </Button>
          )}
        </div>
      )}
      {!unsent && item.status !== 'served' && (
        <div className="flex flex-col gap-4">
          <p className="rounded-xl bg-neutral-soft p-3 text-neutral-text">
            Ya salió a cocina. Al guardar un cambio en la nota, queda pendiente y sale como «CAMBIO»
            cuando toques «Enviar».
          </p>
          <NoteField title="Nota para cocina" value={notes} onChange={setNotes} />
        </div>
      )}
      {unsent && (
        <>
          <Section title="Cantidad">
            <Quantity value={item.quantity} onChange={(n) => onIncrement(n - item.quantity)} />
          </Section>
          {dineIn && guests > 0 && (
            <Group label="Para quién" className="mb-4 flex flex-wrap items-center gap-2">
              <p className="w-full font-semibold">Para quién</p>
              {peopleFor(guests).map((c) => (
                <Option
                  key={c ?? 'table'}
                  selected={item.guest === c}
                  onChoose={() => select({ guest: c })}
                  label={guestLabel(c)}
                >
                  {guestName(c)}
                </Option>
              ))}
            </Group>
          )}
          {coursesEnabled && (
            <Group label="Curso" className="mb-4 flex flex-wrap items-center gap-2">
              <p className="w-full font-semibold">Curso</p>
              {COURSES.map((c) => (
                <Option
                  key={c.course ?? 'ninguno'}
                  selected={item.course === c.course}
                  onChoose={() => select({ course: c.course })}
                >
                  {c.name}
                </Option>
              ))}
            </Group>
          )}
          <NoteField
            title="Nota para cocina"
            value={notes}
            placeholder={
              item.quantity - item.voidedQuantity > 1
                ? '1 sin hielo, salsa aparte…'
                : 'Sin hielo, salsa aparte…'
            }
            onChange={setNotes}
          />
        </>
      )}
    </SidePanel>
  )
}

type MarkType = 'TableMarkedDirty' | 'TableCleaned' | 'TableReserved' | 'TableReservationCanceled'

const MARK_DONE: Record<MarkType, (name: string) => string> = {
  TableMarkedDirty: (n) => `Mesa ${n}: sucia`,
  TableCleaned: (n) => `Mesa ${n}: limpia`,
  TableReserved: (n) => `Mesa ${n}: reservada`,
  TableReservationCanceled: (n) => `Mesa ${n}: sin reserva`,
}

/**
 * A free table can be marked dirty (a group just left) or reserved, with who and when (closing of
 * phase 1). Opening an order on it takes the mark off: someone sat.
 */
function TableMarkBar({
  tableId,
  mark,
  onMark,
}: {
  tableId: string
  mark: TableMark | null
  onMark: (type: MarkType, note: string | null) => void
}) {
  const [reserving, setReserving] = useState(false)
  const [note, setNote] = useState('')
  // A different table: the form starts again.
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset when the table changes
  useEffect(() => {
    setReserving(false)
    setNote('')
  }, [tableId])
  if (mark?.kind === 'dirty')
    return (
      <div className="mb-3 flex flex-wrap items-center gap-3 rounded-xl border-2 border-neutral-strong bg-neutral-soft p-3 text-neutral-text">
        <Icon name="broom" className="size-5 shrink-0" />
        <span className="flex-1 font-semibold">Esta mesa está sucia</span>
        <Button variant="main" icon="check" onClick={() => onMark('TableCleaned', null)}>
          Ya está limpia
        </Button>
      </div>
    )
  if (mark?.kind === 'reserved')
    return (
      <div className="mb-3 flex flex-wrap items-center gap-3 rounded-xl border-2 border-action-strong bg-action-soft p-3 text-action-text">
        <Icon name="calendar" className="size-5 shrink-0" />
        <span className="flex-1 font-semibold">
          {mark.note ? `Reservada: ${mark.note}` : 'Reservada'}
          <span className="block text-sm font-normal">
            Cuando lleguen, empieza el pedido: la reserva se quita sola.
          </span>
        </span>
        <Button onClick={() => onMark('TableReservationCanceled', null)}>Quitar reserva</Button>
      </div>
    )
  if (reserving)
    return (
      <form
        className="mb-3 flex flex-wrap items-end gap-2 rounded-xl border border-divider bg-surface p-3"
        onSubmit={(e) => {
          e.preventDefault()
          onMark('TableReserved', note.trim() || null)
          setReserving(false)
        }}
      >
        <label className="flex min-w-48 flex-1 flex-col gap-1">
          <span className="font-semibold">Para quién y a qué hora (opcional)</span>
          <input
            value={note}
            maxLength={100}
            placeholder="Ana, 8 p. m., 6 personas"
            onChange={(e) => setNote(e.target.value)}
            className={noteClass}
          />
        </label>
        <Button variant="main" type="submit" icon="calendar">
          Reservar
        </Button>
        <Button variant="ghost" onClick={() => setReserving(false)}>
          Volver
        </Button>
      </form>
    )
  return (
    <div className="mb-3 flex flex-wrap gap-2">
      <Button variant="ghost" icon="broom" onClick={() => onMark('TableMarkedDirty', null)}>
        Marcar sucia
      </Button>
      <Button variant="ghost" icon="calendar" onClick={() => setReserving(true)}>
        Reservar
      </Button>
    </div>
  )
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

const NOTE_MAX = 200

/**
 * The note of a line, with the restaurant's quick notes as buttons («Sin hielo»): one tap adds it,
 * another takes it out (closing of phase 1). The free text is still there.
 */
function NoteField({
  title,
  value,
  placeholder,
  onChange,
}: {
  title: string
  value: string
  placeholder?: string
  onChange: (text: string) => void
}) {
  const { catalog } = useFloor()
  const notify = useNotify()
  const quick = catalog?.restaurant.quickNotes ?? [...DEFAULT_QUICK_NOTES]
  const parts = value.split(',').map((x) => x.trim().toLocaleLowerCase('es'))
  return (
    <div className="flex flex-col gap-2">
      <label className="flex flex-col gap-1">
        <span className="font-semibold">{title}</span>
        <textarea
          rows={2}
          maxLength={NOTE_MAX}
          value={value}
          placeholder={placeholder}
          onChange={(e) => onChange(e.target.value)}
          className={noteClass}
        />
      </label>
      {quick.length > 0 && (
        <Group label="Notas rápidas" className="flex flex-wrap gap-2">
          {quick.map((n) => (
            <Option
              key={n}
              selected={parts.includes(n.toLocaleLowerCase('es'))}
              onChoose={() => {
                const next = toggleQuickNote(value, n)
                if (next === null)
                  notify(
                    `«${n}» no cabe: la nota llega hasta ${NOTE_MAX} letras. Acórtala primero.`,
                  )
                else onChange(next)
              }}
            >
              {n}
            </Option>
          ))}
        </Group>
      )}
    </div>
  )
}

/** The note for the whole order: allergies, celebrations, «todo junto». It goes on every ticket. */
function OrderNotePanel({
  note,
  onClose,
  onSave,
}: {
  note: string | null
  onClose: () => void
  onSave: (note: string | null) => void
}) {
  const [text, setText] = useState(note ?? '')
  const newNote = text.trim() || null
  return (
    <SidePanel
      opened
      title="Nota del pedido"
      onClose={onClose}
      footer={
        <Button variant="main" large className="w-full" onClick={() => onSave(newNote)}>
          {newNote === null && note !== null ? 'Quitar la nota' : 'Guardar'}
        </Button>
      }
    >
      <label className="flex flex-col gap-1">
        <span className="font-semibold">Para cocina y barra, en cada comanda</span>
        <textarea
          rows={3}
          maxLength={300}
          value={text}
          placeholder="Alérgico al maní, cumpleaños, todo junto…"
          // biome-ignore lint/a11y/noAutofocus: the panel opens only to write the note
          autoFocus
          // Editing a note already written goes on from its end, not before it.
          onFocus={(e) => e.currentTarget.setSelectionRange(text.length, text.length)}
          onChange={(e) => setText(e.target.value)}
          className={noteClass}
        />
      </label>
      <p className="mt-2 text-sm text-muted">
        Sale en cada comanda que envíes. Si ya hay platos en cocina, la nota nueva queda pendiente y
        sale en papel, a cada estación que tenga algo pendiente, cuando toques «Enviar».
      </p>
    </SidePanel>
  )
}

/** Sold out for a product with sizes: the whole product or just one (the bottle, not the glass). */
function SoldOutPanel({
  product,
  soldOutIds,
  onClose,
  onChange,
}: {
  product: CatalogProduct | null
  soldOutIds: Set<string>
  onClose: () => void
  onChange: (variantId: string | null, markSoldOut: boolean) => void
}) {
  if (!product) return null
  const everything = soldOutIds.has(soldOutKey(product.id))
  // With the whole product sold out, the sizes are not touched separately.
  const options = [
    { id: null, name: 'Todo el producto' },
    ...(everything ? [] : product.variants.map((v) => ({ id: v.id, name: v.name }))),
  ]
  return (
    <SidePanel opened title={`Agotar ${product.name}`} onClose={onClose}>
      <p className="mb-4 text-muted">
        Toca lo que se acabó; tócalo otra vez cuando vuelva a haber.
      </p>
      <Group label="Qué se acabó" className="flex flex-col gap-2">
        {options.map((o) => {
          const alreadySoldOut = soldOutIds.has(soldOutKey(product.id, o.id))
          return (
            <Option
              key={o.id ?? 'everything'}
              shape="card"
              selected={alreadySoldOut}
              detail={alreadySoldOut ? 'agotado' : 'disponible'}
              onChoose={() => onChange(o.id, !alreadySoldOut)}
            >
              {o.name}
            </Option>
          )
        })}
      </Group>
    </SidePanel>
  )
}
