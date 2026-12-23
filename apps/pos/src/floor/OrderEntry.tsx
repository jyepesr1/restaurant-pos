import type { OrderItem } from '@pos/core'
import { type RefObject, useEffect, useRef, useState } from 'react'
import { Button } from '../ui/Button'
import { fieldClass } from '../ui/field'
import { pesos } from '../ui/format'
import { Icon } from '../ui/icons'
import { useNow } from '../ui/now'
import { Group, Option, TabOption } from '../ui/Options'
import { navigate, useRoute } from '../ui/route'
import { ScrollRow } from '../ui/ScrollRow'
import { SidePanel } from '../ui/SidePanel'
import { search } from '../ui/search'
import { useNotify } from '../ui/toasts'
import { categoryIcon } from './category-icon'
import { useFloor, useLocalView } from './context'
import { FloorFrame } from './FloorFrame'
import {
  CancelPanel,
  ChangeTablePanel,
  JoinOrdersPanel,
  MergeTablesPanel,
  MovePanel,
  OrderActionsPanel,
  VoidPanel,
  WaiterPanel,
} from './OrderActions'
import { OrderCard, openOrdersOf } from './OrderCard'
import {
  OrderNotePanel,
  PanelItem,
  ProductPanel,
  SoldOutPanel,
  TakeOnePanel,
} from './OrderLinePanels'
import { ProductGrid, SelectFor } from './OrderMenu'
import { Ticket } from './OrderTicket'
import {
  type CatalogProduct,
  CHANNELS,
  COURSES,
  type Course,
  courseName,
  linesToTakeFrom,
  showsCheck,
  unitsToSend,
} from './order'
import { orderCommands } from './order-entry-commands'
import {
  type Channel,
  changesText,
  FAVORITES,
  IN_KITCHEN,
  joinOptionsFor,
  MORE_ORDERS,
  occupiedTables,
  unitsOf,
} from './order-entry-helpers'
import { currentItems, occupiesTable, soldOutKey, unsentChangeCount } from './projection'
import { TableMarkBar } from './TableMarkBar'

// The quick notes' rule lives with the other pure parts; it is still imported from here.
export { toggleQuickNote } from './order-entry-helpers'

// Order entry (brief §4.2 and §5, rule 2): tap products and "Enviar". Every tap is an event
// saved here before it is shown; it is sent to the hub when there is a connection.
// - Who it is for (the table or person 1, 2…) and which course what gets added goes in: chosen
//   at the top and it applies to what comes next. The same product again adds to its line.
// - A course can be held and fired later (the starter goes now; the main, when asked for).
// - Sold-out items (86) show on every device instantly; whoever has permission marks them here.
// The table becomes occupied when the first product is added, not when it is opened.

// The screen is split by what each part does:
// - order-entry-commands.ts: every tap that writes an event;
// - order-entry-helpers.ts: constants, words and the lists computed from the orders;
// - OrderMenu.tsx: who and which course, and the product cards;
// - OrderTicket.tsx: the order with its lines; OrderLinePanels.tsx: the side panels;
// - TableMarkBar.tsx: dirty and reserved for a free table.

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
  // «−» on a product with several unsent lines: which one it takes from.
  const [takingFrom, setTakingFrom] = useState<{
    product: CatalogProduct
    orderId: string
  } | null>(null)
  // The question is about one order: going to another (also with «atrás») closes it.
  const orderInAddress = params.get('order')
  // biome-ignore lint/correctness/useExhaustiveDependencies: it runs when the order changes
  useEffect(() => setTakingFrom(null), [orderInAddress])
  const [soldOutTarget, setSoldOutTarget] = useState<CatalogProduct | null>(null)
  const now = useNow()
  // The search is at the top at the register and above the menu elsewhere: one is on screen.
  const topSearch = useRef<HTMLInputElement>(null)
  const menuSearch = useRef<HTMLInputElement>(null)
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
      const top = topSearch.current
      ;(top && top.offsetParent !== null ? top : menuSearch.current)?.focus()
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

  // Someone opened it and ordered nothing, or the hub refused to move products to it.
  const isEmpty = !!order && Object.keys(order.status.items).length === 0

  const {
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
  } = orderCommands({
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
  })

  // ── Table and order (task 1.5) ────────────────────────────────────────
  const occupiedIds = occupiedTables(catalog, orders ?? [], order)
  const joinOptions = joinOptionsFor(catalog, orders ?? [], order)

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
  // With nothing left to send, the phone's big button fires what waits or delivers what is in the
  // kitchen; the check then goes above it.
  const canFire = toSend === 0 && firstHeld !== null
  const canDeliver = toSend === 0 && !canFire && canServe && inKitchen.length > 0
  const checkAbove = withCheck && (canFire || canDeliver)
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

  const searchBox = (field: RefObject<HTMLInputElement | null>) => (
    <label className="relative block">
      <span className="sr-only">Buscar en la carta</span>
      <Icon name="search" className="absolute top-1/2 left-3 -translate-y-1/2 text-muted" />
      <input
        ref={field}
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
        placeholder="Buscar en la carta"
        autoComplete="off"
        autoCorrect="off"
        autoCapitalize="off"
        spellCheck={false}
        className={`${fieldClass} pl-10 placeholder:text-muted`}
      />
    </label>
  )
  const openOrders = openOrdersOf(orders ?? [])

  return (
    <FloorFrame title={title} back="/" search={searchBox(topSearch)}>
      <div className={`flex md:pb-0 ${checkAbove ? 'pb-40' : 'pb-24'}`}>
        <div className="min-w-0 flex-1 p-3 md:p-5">
          {/* Register: the other open orders, one tap away. */}
          {openOrders.length > 0 && (
            <section aria-labelledby="title-open" className="mb-6 hidden lg:block">
              <div className="mb-3 flex items-baseline gap-2">
                <h2 id="title-open" className="text-lg font-semibold">
                  Pedidos abiertos
                </h2>
                <span className="figures text-sm text-muted">{openOrders.length}</span>
              </div>
              <ScrollRow className="-mx-3">
                <ul className="flex gap-3">
                  {openOrders.map((p) => (
                    <li key={p.status.id} className="w-64 shrink-0">
                      <OrderCard
                        catalog={catalog}
                        order={p}
                        now={now}
                        current={p.status.id === selectedId}
                      />
                    </li>
                  ))}
                </ul>
              </ScrollRow>
            </section>
          )}
          <section aria-labelledby="title-menu">
            {table && !order && (
              <TableMarkBar
                tableId={table.id}
                mark={view?.tableMarks.get(table.id) ?? null}
                onMark={(type, note) =>
                  markTable(table, view?.tableMarks.get(table.id) ?? null, type, note)
                }
              />
            )}
            {lockedBy && (
              <p
                role="status"
                className="mb-3 flex items-start gap-2 rounded-lg border border-alert-strong bg-alert-soft p-3 font-semibold text-alert-text"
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

            <div className="flex items-center gap-2">
              <h2 id="title-menu" className="mr-auto hidden text-lg font-semibold lg:block">
                Carta
              </h2>
              <div className="min-w-0 flex-1 lg:hidden">{searchBox(menuSearch)}</div>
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
              <p className="mt-2 rounded-lg bg-alert-soft p-3 text-alert-text" role="status">
                Toca un producto para marcarlo agotado o disponible. Se ve al instante en todos los
                equipos. Toca «Listo» al terminar.
              </p>
            )}

            {!searchQuery.trim() && (
              <ScrollRow className="-mx-3 mt-2">
                <Group label="Categorías" className="flex w-max min-w-full border-b border-divider">
                  {favorites.length > 0 && (
                    <TabOption
                      selected={currentCategory === FAVORITES}
                      onChoose={() => setCategory(FAVORITES)}
                      count={favorites.length}
                    >
                      Favoritos
                    </TabOption>
                  )}
                  {moreOrders.length > 0 && (
                    <TabOption
                      selected={currentCategory === MORE_ORDERS}
                      onChoose={() => setCategory(MORE_ORDERS)}
                      count={moreOrders.length}
                    >
                      Lo más pedido
                    </TabOption>
                  )}
                  {catalog.categories.map((c) => (
                    <TabOption
                      key={c.id}
                      selected={c.id === currentCategory}
                      onChoose={() => setCategory(c.id)}
                      count={c.products.length}
                    >
                      {c.name}
                    </TabOption>
                  ))}
                </Group>
              </ScrollRow>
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
            <ProductGrid
              list={list}
              searchQuery={searchQuery}
              disabled={orders === null}
              marking={markingSoldOut}
              quantityInOrder={quantityInOrder}
              soldOut={soldOut}
              iconOfProduct={iconOfProduct}
              tapProduct={tapProduct}
              takeOne={takeOne}
            />
          </section>
        </div>

        {/* Tablet and register: the order always in view. */}
        <aside className="sticky top-(--header-height) hidden h-[calc(100dvh-var(--header-height))] w-80 shrink-0 flex-col overflow-hidden border-l border-divider bg-surface md:flex lg:w-96">
          <div className="flex flex-col px-4 pt-4">
            <h2 className="text-lg font-semibold">{title}</h2>
            {order?.status.dayNumber && (
              <span className="figures text-sm text-muted">{`Pedido #${order.status.dayNumber}`}</span>
            )}
          </div>
          {ticket}
          <div className="border-t border-divider p-4">{ticketFooter}</div>
        </aside>
      </div>

      {/* Phone: fixed bar at the bottom, within thumb reach. */}
      <div
        data-tall-bar={checkAbove || undefined}
        className="fixed inset-x-0 bottom-0 z-20 flex flex-col gap-2 border-t border-divider bg-sidebar p-3 shadow-float md:hidden"
      >
        {/* Delivering or firing takes the big button: the check goes on its own row, so it does
            not need opening the order (owner, 22-dec-2026). */}
        {checkAbove && checkButton}
        <div className="grid grid-cols-2 gap-2">
          <Button
            variant="secondary"
            large
            onClick={() => setViewOrder(true)}
            className="flex-col px-3! gap-0! text-base! leading-tight"
          >
            <span>{`Pedido (${order ? currentItems(order.status).reduce((n, i) => n + i.quantity - i.voidedQuantity, 0) : 0})`}</span>
            <span className="figures font-bold">{pesos(order?.total ?? 0)}</span>
          </Button>
          {/* With everything sent, the thumb delivers what is in the kitchen at once (ADR-015). */}
          <div>
            {canFire ? (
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
            ) : canDeliver ? (
              <Button
                variant="success"
                large
                icon="serve"
                className="w-full px-3!"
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
      </div>

      <SidePanel
        opened={viewOrder}
        title={`Pedido · ${title}`}
        onClose={() => setViewOrder(false)}
        footer={ticketFooter}
      >
        {/* The order brings its own padding. */}
        <div className="-m-5">{ticket}</div>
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

      <TakeOnePanel
        product={order && takingFrom?.orderId === order.status.id ? takingFrom.product : null}
        lines={
          order && takingFrom ? linesToTakeFrom(order.status, takingFrom.product.id, guest) : []
        }
        onClose={() => setTakingFrom(null)}
        onTake={(id) => {
          increment(id, -1)
          setTakingFrom(null)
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
          empty={isEmpty}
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
          withTable={!!order.status.tableId}
          empty={isEmpty}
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
                  returnToKitchen(id, name)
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
