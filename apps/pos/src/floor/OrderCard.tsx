import type { Catalog } from '@pos/sync'
import { minutes, pesos } from '../ui/format'
import { Label, SOFT_TONES, type Tone } from '../ui/Label'
import { navigate } from '../ui/route'
import { currentItems, tableStatus, type VisibleOrder } from './projection'
import { orderName, STATUSES } from './TablesView'

// An open order as a card with the faint color of its status, its table, its products, how long
// ago it was opened and the status in a solid pill. «Salón» and the register's order screen draw
// the same one.

const EDGE: Record<Tone, string> = {
  free: 'border-free-strong/25',
  progress: 'border-progress-strong/25',
  warning: 'border-alert-strong/25',
  action: 'border-action-strong/25',
  neutral: 'border-neutral-strong/25',
}

/** The orders worth a card, newest first: with something in them, or without a table. */
export const openOrdersOf = (orders: readonly VisibleOrder[]) =>
  orders
    .filter((p) => currentItems(p.status).length > 0 || p.status.tableId === null)
    .sort((a, b) => Date.parse(b.status.openedAt) - Date.parse(a.status.openedAt))

export const goToOrder = (p: VisibleOrder) =>
  navigate(
    p.status.tableId
      ? `/order?table=${p.status.tableId}&order=${p.status.id}`
      : `/order?order=${p.status.id}`,
  )

export function OrderCard({
  catalog,
  order: p,
  now,
  current = false,
}: {
  catalog: Catalog
  order: VisibleOrder
  now: number
  /** It is the order open on this screen. */
  current?: boolean
}) {
  const v = STATUSES[tableStatus([p])]
  const items = currentItems(p.status).reduce((s, i) => s + i.quantity - i.voidedQuantity, 0)
  const waiter = catalog.staff.find((u) => u.id === p.status.assignedWaiterId)?.name
  const from = Math.max(0, (now - Date.parse(p.status.openedAt)) / 60_000)
  return (
    <button
      type="button"
      aria-current={current ? 'true' : undefined}
      onClick={() => goToOrder(p)}
      className={`flex h-full w-full flex-col gap-2 rounded-xl border p-3.5 text-left transition active:scale-[0.98] focus-visible:outline-3 focus-visible:outline-focus ${SOFT_TONES[v.tone]} ${
        current ? 'border-action-strong ring-1 ring-action-strong ring-inset' : EDGE[v.tone]
      }`}
    >
      <span className="flex w-full items-baseline justify-between gap-2">
        <span className="truncate font-semibold">{orderName(catalog, p)}</span>
        <span className="figures font-semibold">{pesos(p.total)}</span>
      </span>
      <span className="w-full truncate text-sm">
        {[`${items} ${items === 1 ? 'producto' : 'productos'}`, waiter].filter(Boolean).join(' · ')}
      </span>
      <span className="mt-auto flex w-full flex-wrap items-center justify-between gap-2">
        <span className="figures text-sm">{minutes(from)}</span>
        <Label tone={v.tone} icon={p.pendingConfirmation ? 'clock' : v.icon} main>
          {p.pendingConfirmation ? `${v.text} · sin confirmar` : v.text}
        </Label>
      </span>
    </button>
  )
}
