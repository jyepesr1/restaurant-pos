import {
  newId,
  type OrderItem,
  type OrderState,
  orderTotals,
  pendingChanges,
  pricePerUnit,
} from '@pos/core'
import type { Catalog } from '@pos/sync'
import { pesos } from '../ui/format'
import { navigate } from '../ui/route'
import type { useNotify } from '../ui/toasts'
import { floor } from './context'
import { isRefusal, NotConfirmedError, reasonInWords, type Session } from './engine'
import { type MoveSelection, theTable } from './OrderActions'
import {
  asksForOptions,
  type CatalogProduct,
  type Course,
  copyOf,
  courseName,
  courseTickets,
  itemData,
  joinChecks,
  linesToTakeFrom,
  matchingLine,
  movedFrom,
  ticketsByStation,
  unitsToSend,
} from './order'
import {
  type Channel,
  changesText,
  MARK_DONE,
  MAX_PER_LINE,
  type MarkType,
  unitsOf,
} from './order-entry-helpers'
import {
  currentItems,
  occupiesTable,
  type TableMark,
  unsentChangeCount,
  type VisibleOrder,
} from './projection'
import type { RemoteAsk } from './RemoteAuthorization'
import { UnappliedError } from './unapplied'

// What the order screen does (OrderEntry.tsx): every tap that writes an event, in the order it was
// made (each one is saved here before it shows, and goes to the hub when there is a connection).

type Table = Catalog['tables'][number]
type Setter<T> = (value: T | ((current: T) => T)) => void

/** What the commands read from the screen: its order, its choices and how to change them. */
export interface OrderCommandsContext {
  catalog: Catalog
  session: Session | null
  permissions: readonly string[]
  online: boolean
  notify: ReturnType<typeof useNotify>
  /** The orders on this device; `null` while they are read. */
  orders: VisibleOrder[] | null
  order: VisibleOrder | null
  selectedId: string | null
  tableId: string | null
  table: Table | undefined
  channel: Channel
  initialGuests: number
  guest: number | null
  course: Course | null
  coursesEnabled: boolean
  markingSoldOut: boolean
  soldOut: (p: CatalogProduct) => boolean
  /** Who has this table when the lock by waiter keeps it from this person (ADR-011). */
  lockedBy: string | null
  lockText: string
  staffName: (id: string) => string
  /** The order opened here: consecutive taps go to the same one even if it was not reread yet. */
  opened: { current: string | null }
  /** Taps are saved one after another, in the order they were made. */
  queue: { current: Promise<void> }
  setInitialGuests: Setter<number>
  setGuest: Setter<number | null>
  setAction: (action: null) => void
  setVoiding: (itemId: null) => void
  setEditing: (itemId: null) => void
  setViewOrder: (open: boolean) => void
  setSoldOutTarget: (p: CatalogProduct | null) => void
  setSelectedProduct: (p: CatalogProduct | null) => void
  /** Asks which line «−» takes one from. */
  setTakingFrom: (from: { product: CatalogProduct; orderId: string } | null) => void
}

export function orderCommands(ctx: OrderCommandsContext) {
  const {
    catalog,
    session,
    permissions,
    online,
    notify,
    orders,
    order,
    selectedId,
    tableId,
    table,
    channel,
    initialGuests,
    guest,
    course,
    coursesEnabled,
    markingSoldOut,
    soldOut,
    lockedBy,
    lockText,
    staffName,
    opened,
    queue,
    setInitialGuests,
    setGuest,
    setAction,
    setVoiding,
    setEditing,
    setViewOrder,
    setSoldOutTarget,
    setSelectedProduct,
    setTakingFrom,
  } = ctx

  const inOrder = (job: () => Promise<void>, takesOrder = true) => {
    if (takesOrder && lockedBy) {
      notify.error(lockText)
      return
    }
    queue.current = queue.current.then(job).catch((e) => {
      console.error(e)
      notify.error(e instanceof Error ? e.message : 'No se pudo guardar')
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
  const increment = (itemId: string, delta: number) => inOrder(() => incrementNow(itemId, delta))

  /** The same, already in the queue. */
  const incrementNow = async (itemId: string, delta: number) => {
    const line = await savedLine(itemId)
    if (!line) {
      notify.error('Esa línea ya se envió o ya no está')
      return
    }
    const quantity = line.item.quantity + delta
    if (quantity <= 0) {
      await removeNow(line.status, line.item)
      return
    }
    if (quantity > MAX_PER_LINE) {
      notify.error(`Una línea lleva hasta ${MAX_PER_LINE}`)
      return
    }
    await floor.record('ItemChanged', line.status.id, { item_id: itemId, quantity })
  }

  /**
   * «−» on the menu: one fewer of that product. The line is looked up in the queue, over what the
   * tap before it saved; if it can be more than one, the person chooses which.
   */
  const takeOne = (p: CatalogProduct) =>
    inOrder(async () => {
      const status = await savedOrder()
      const lines = linesToTakeFrom(status, p.id, guest)
      const [only] = lines
      if (status && lines.length > 1) setTakingFrom({ product: p, orderId: status.id })
      else if (only) await incrementNow(only.id, -1)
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
          notify.error(`Una línea lleva hasta ${MAX_PER_LINE}`)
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
        notify.error('Esa línea ya se envió o ya no está')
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
        notify.error('Este pedido ya se cerró: la nota no se guardó')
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
    notify.error(text, {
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
  const cancelOrder = (d: { reason: string; pin: string | null; empty?: boolean }) =>
    withoutBlockingQueue(async () => {
      const status = await savedOrder()
      if (!status) throw new Error('El pedido cambió: ciérralo y ábrelo de nuevo')
      if (Object.values(status.payments).some((p) => !p.voided))
        throw new Error('Este pedido ya tiene pagos: primero hay que anularlos en caja')
      if (d.empty) {
        if (Object.keys(status.items).length > 0) throw new Error(reasonInWords('order_not_empty'))
        // The lock by waiter covers it; whoever may cancel any order is not held by it.
        if (lockedBy && !permissions.includes('cancel_order')) throw new Error(lockText)
        const name = catalog?.tables.find((m) => m.id === status.tableId)?.name
        const what = status.tableId ? `la mesa ${name ?? ''}`.trim() : 'el pedido'
        try {
          await floor.recordConfirmed('OrderCanceled', status.id, {}, { reason: d.reason })
        } catch (e) {
          // Without the network it is saved, as any other: the hub decides when it is back.
          if (!(e instanceof NotConfirmedError)) throw e
          setAction(null)
          const dismiss = notify(
            `Guardado: ${what} se ${status.tableId ? 'libera' : 'cancela'} cuando la caja conteste. No lo repitas.`,
          )
          // Refused then: said, if the app is still open. One saved without applying it already has
          // its own notice (somebody closed or canceled it before).
          void e.later?.().catch((late) => {
            if (!isRefusal(late)) return
            dismiss()
            if (late instanceof UnappliedError) return
            notify.error(
              `${status.tableId ? `No se liberó ${what}` : 'No se canceló el pedido'}. ${(late as Error).message}`,
            )
          })
          navigate('/')
          return
        }
      } else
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
      notify(d.empty && status.tableId ? 'Liberaste la mesa' : 'Cancelaste el pedido')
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
      // Asked before opening anything there: with a payment set aside the hub refuses the move. If it
      // cannot say it, the hub decides, and the table left open without products is told.
      if (online)
        for (const id of destination ? [status.id, destination.id] : [status.id]) {
          const money = await floor.orderMoney(id).catch(() => null)
          if (money?.stopped) throw new Error(reasonInWords('money_held'))
        }
      const name = catalog?.tables.find((m) => m.id === targetTable)?.name
      let target = destination?.id
      /** What was opened there and got nothing: it is said, and whoever wants to frees it. */
      const leftOpen = async () => {
        const left = destination || !target ? null : await floor.sync?.order(target)
        return left?.status === 'open' && Object.keys(left.items).length === 0
          ? ` La mesa ${name ?? ''} quedó abierta sin productos: para liberarla, ábrela y en el pedido toca «Mesa y pedido» → «Liberar la mesa».`
          : ''
      }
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
          `El pedido cambió mientras tanto: ciérralo, ábrelo de nuevo y vuelve a moverlo.${await leftOpen()}`,
        )
      // The waiter is told it moved only once the register accepted it (review, closing of phase 1).
      try {
        await floor.recordConfirmed(
          'ItemsMoved',
          status.id,
          { target_order_id: target, items: items.map(movedFrom) },
          { related: [target] },
        )
      } catch (e) {
        if (e instanceof NotConfirmedError) {
          // Refused once the network is back: said then, if the app is still open.
          void e.later?.().catch(async (late) => {
            if (isRefusal(late))
              notify.error(
                `Los productos no pasaron a la mesa ${name ?? ''}. ${late.message}${await leftOpen()}`,
              )
          })
          throw new Error(
            `La caja no confirmó a tiempo el paso a la mesa ${name ?? ''}. Quedó guardado en este celular y se hace solo cuando la caja conteste: no lo repitas.`,
          )
        }
        const left = isRefusal(e) ? await leftOpen() : ''
        throw left ? new Error(`${(e as Error).message}${left}`) : e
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
        notify.error(`La persona ${inUse} tiene cosas: pásalas a otra antes de quitarla`)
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
          notify.error('No hay a dónde enviar: la carta no tiene cocina ni barra')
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
    } else if (soldOut(p)) notify.error(`${p.name} está agotado`)
    else if (asksForOptions(p)) setSelectedProduct(p)
    else add(p, null, {})
  }

  /** Marks a free table dirty, clean or reserved; Deshacer puts the mark back as it was. */
  const markTable = (
    table: Table,
    before: TableMark | null,
    type: MarkType,
    note: string | null,
  ) => {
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
  }

  /** Delivered by mistake: the dish goes back to «Pedidos en cocina». */
  const returnToKitchen = (id: string, name: string) =>
    inOrder(async () => {
      const status = await savedOrder()
      if (!status) return
      await floor.record('ItemReturnedToQueue', status.id, { item_ids: [id] })
      notify(`${name} volvió a cocina: sale otra vez en «Pedidos en cocina»`)
    }, false)

  return {
    increment,
    takeOne,
    add,
    remove,
    changeItem,
    changeOrderNote,
    joinOrders,
    voidItem,
    voidRemotely,
    assignWaiter,
    assignRemotely,
    cancelRemotely,
    cancelOrder,
    changeSentNote,
    moveTo,
    moveToTable,
    mergeTables,
    duplicateSelected,
    changeGuests,
    send,
    hold,
    fire,
    serve,
    toggleSoldOut,
    tapProduct,
    markTable,
    returnToKitchen,
  }
}
