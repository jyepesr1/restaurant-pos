import { itemTotals, type OrderItem } from '@pos/core'
import { Button } from '../ui/Button'
import { pesos } from '../ui/format'
import { Icon } from '../ui/icons'
import { COURSES, type Course } from './order'
import { guestName, IN_KITCHEN, MAX_PER_LINE, STATUS_TEXT, unitsOf } from './order-entry-helpers'
import { currentItems, type VisibleOrder } from './projection'

// The order as the waiter sees it (OrderEntry.tsx): its people, the table and order actions, the
// note, and each line by course with what is still to send, hold, fire or deliver.

export function Ticket({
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
      {/* The order's own controls, in a band of their own with bordered controls: they must not read as
          one more product of the list below (owner, 10-nov-2026). */}
      <fieldset
        aria-label="Datos del pedido"
        className="flex min-w-0 flex-col gap-2 border-b border-divider p-4"
      >
        {/* Outside dine-in, people are not counted. */}
        {dineIn && (
          <div className="flex min-h-12 items-center gap-2 rounded-lg border border-line bg-surface pl-3">
            <Icon name="people" className="size-5 shrink-0" />
            <span className="flex-1 font-medium">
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
            className="flex flex-col rounded-lg border border-dashed border-line bg-surface px-3 py-2 text-left hover:bg-surface-2 focus-visible:outline-3 focus-visible:outline-focus"
          >
            <span className="text-sm text-muted">Nota del pedido</span>
            <span className="font-semibold">{notes}</span>
            {noteWaiting && <UnsentChange />}
          </button>
        )}
      </fieldset>
      <p className="px-4 pt-4 pb-1 font-semibold">Productos</p>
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
          <span className="font-semibold">Total</span>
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
    <li className="flex min-h-14 flex-wrap items-center gap-1 pr-2">
      <button
        type="button"
        onClick={onTap}
        className="flex min-h-14 min-w-0 flex-1 basis-56 items-start gap-2 px-4 py-2 text-left hover:bg-surface-2 focus-visible:outline-3 focus-visible:outline-focus"
      >
        <span className="figures w-7 shrink-0 text-muted">{`${i.quantity - i.voidedQuantity}x`}</span>
        <span className="min-w-0 flex-1 break-words">
          <span className="font-medium">{i.name}</span>
          {i.modifiers.length > 0 && (
            <span className="block text-sm font-semibold text-progress-text">
              {i.modifiers.map((m) => m.name).join(' · ')}
            </span>
          )}
          {i.notes && <span className="block text-sm font-semibold">«{i.notes}»</span>}
          {changeWaiting && <UnsentChange />}
          <span className="flex flex-wrap items-center gap-x-2 text-sm text-muted">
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
            {unsent && !i.notes && (
              <span className="flex items-center gap-1 whitespace-nowrap text-action-text">
                <Icon name="pencil" className="size-4" />
                Nota
              </span>
            )}
          </span>
        </span>
        <span className="figures font-semibold">{pesos(itemTotals(order.status, i).net)}</span>
      </button>
      {unsent && (
        <>
          <Button
            variant="ghost"
            icon="minus"
            className="px-0"
            aria-label={i.quantity === 1 ? `Quitar ${i.name}` : `Uno menos de ${i.name}`}
            onClick={() => onIncrement(-1)}
          />
          <Button
            variant="ghost"
            icon="more"
            className="px-0"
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

/** Bordered control of the order's band: it reads as a button, not as a product row. */
const CONTROL =
  'flex min-h-12 w-full rounded-lg border border-line bg-surface px-3 py-2 text-left hover:bg-surface-2 focus-visible:outline-3 focus-visible:outline-focus'

/** A change made after the send that waits for «Enviar» (amber: still being ordered). */
function UnsentChange() {
  return (
    <span className="flex items-center gap-1 text-sm font-semibold text-progress-text">
      <Icon name="clock" className="size-4 shrink-0" />
      Cambio sin enviar
    </span>
  )
}
