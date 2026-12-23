import type { Catalog } from '@pos/sync'
import { minutes, pesos } from '../ui/format'
import { Icon, type IconName } from '../ui/icons'
import { Label, SOFT_TONES, STRONG_TONES, type Tone } from '../ui/Label'
import { Group } from '../ui/Options'
import { Canvas, ElementShape, placement, Seats, useScale } from './FloorPlanCanvas'
import { bounds } from './floor-plan'
import { CHANNELS } from './order'
import {
  type DemoTableStatus,
  occupiesTable,
  type TableMark,
  tableStatus,
  type VisibleOrder,
} from './projection'
import { type Delay, delay, type KitchenTicket } from './tickets'

// The floor plan's pieces that do not depend on the device's engine (task 1.11c-2): the waiter's
// «Salón» (`Tables.tsx`) and the owner's panel (`panel/PanelFloor.tsx`) draw the same tables, with
// the same colors and texts. Each one brings its orders and decides what a tap does.

/** What the plan needs of the catalog: the hub's whole catalog, or the plan the cloud sends. */
export type FloorPlace = Pick<Catalog, 'zones' | 'tables' | 'elements' | 'staff'>

/** What the plan says of a table: its orders' status or, when free, dirty or reserved. */
export type ShownStatus = DemoTableStatus | 'dirty' | 'reserved'

export const STATUSES: Record<ShownStatus, { tone: Tone; icon: IconName; text: string }> = {
  free: { tone: 'free', icon: 'circle', text: 'Libre' },
  open: { tone: 'neutral', icon: 'seat', text: 'Sin productos' },
  dirty: { tone: 'neutral', icon: 'broom', text: 'Sucia' },
  reserved: { tone: 'action', icon: 'calendar', text: 'Reservada' },
  taking: { tone: 'progress', icon: 'pencil', text: 'Tomando pedido' },
  ready: { tone: 'free', icon: 'serve', text: 'Listo para llevar' },
  check: { tone: 'action', icon: 'receipt', text: 'Pidió la cuenta' },
  in_kitchen: { tone: 'progress', icon: 'fire', text: 'En preparación' },
  served: { tone: 'neutral', icon: 'check', text: 'Servida' },
}

/** Table border and seat color, by the tone of its status (full classes). */
const BORDER: Record<Tone, string> = {
  free: 'border-free-strong/45',
  progress: 'border-progress-strong/45',
  warning: 'border-alert-strong/45',
  action: 'border-action-strong/45',
  neutral: 'border-neutral-strong/45',
}
const SEAT: Record<Tone, string> = {
  free: 'bg-free-strong/55',
  progress: 'bg-progress-strong/70',
  warning: 'bg-alert-strong/70',
  action: 'bg-action-strong/60',
  neutral: 'bg-neutral-strong/55',
}
/** The halo and the strip that join on the plan the tables of the same order (task 1.5). */
const UNION: Record<Tone, string> = {
  free: 'text-free-strong',
  progress: 'text-progress-strong',
  warning: 'text-alert-strong',
  action: 'text-action-strong',
  neutral: 'text-neutral-strong',
}
export const DOT: Record<Tone, string> = {
  free: 'bg-free-strong',
  progress: 'bg-progress-strong',
  warning: 'bg-alert-strong',
  action: 'bg-action-strong',
  neutral: 'bg-neutral-strong',
}

type Table = Catalog['tables'][number]

/** The delay on the plan (same thresholds as the kitchen): a thick ring and a text. */
export const DELAY_RING: Record<Delay, string> = {
  on_time: '',
  late: 'ring-4 ring-progress-strong',
  very_late: 'ring-4 ring-alert-strong',
}
export const DELAY_TEXT: Record<Delay, string> = {
  on_time: '',
  late: 'Demorada',
  very_late: 'Muy demorada',
}

/** What is said about a table: status, time since it was opened, total and who is serving it. */
export interface TableSummary {
  status: ShownStatus
  orders: VisibleOrder[]
  total: number
  minutes: number | null
  waiter: string | null
  pendingConfirmation: boolean
  /** On the main table of a group of merged tables (task 1.5), the other ones: «5, 6». */
  mergedWith: string | null
  /** On a table merged into another, the main one: the group's time and total show there. */
  mergedIntoTable: string | null
  /** Diners of its orders (the cards show them). */
  guests: number | null
  /**
   * How late what it has in the kitchen is, by its oldest ticket (kitchen thresholds). The floor
   * app computes it with its tickets (and `kitchenMinutes`); the owner's panel sets it afterwards
   * from its own data (task 1.11c-3, `withDelays`), without minutes.
   */
  delay: Delay
  /** Minutes the oldest ticket has been in the kitchen. */
  kitchenMinutes: number | null
  /** A reserved table's note: who and when. */
  reservationNote: string | null
  /** Zones of the tables merged with this one that are not this one's: the strip says where. */
  otherZones: string[]
}

/** What the plan adds besides the orders: dirty and reserved tables and the kitchen's delay. */
export interface FloorExtras {
  marks?: ReadonlyMap<string, TableMark>
  tickets?: readonly KitchenTicket[]
  timers?: { yellow: number; red: number }
  /** The hub's clock: the tickets' times are the hub's (as in «Pedidos en cocina»). */
  hubNow?: number
}

/** «Demora» on a table, with text and not only color (the kitchen's thresholds). */
export const TABLE_DELAYS: Record<Exclude<Delay, 'on_time'>, string> = {
  late: 'Cocina demorada',
  very_late: 'Cocina muy demorada',
}

/**
 * Whether a table is marked as late in the owner's panel (task 1.11c-3): the delay without the
 * kitchen's minutes. The floor app, which has them, marks it with `kitchenLate`.
 */
export const lateOf = (r: TableSummary) =>
  r.delay !== 'on_time' && !r.mergedIntoTable && r.kitchenMinutes === null ? r.delay : null

/** Whether the floor app marks a table as late (a ring and the minutes, closing of phase 1). */
export const kitchenLate = (r: TableSummary) =>
  r.delay !== 'on_time' && !r.mergedIntoTable && r.kitchenMinutes !== null

export function summarize(
  orders: VisibleOrder[],
  staff: Catalog['staff'],
  now: number,
  extras: FloorExtras = {},
  mark: TableMark | null = null,
): TableSummary {
  const first = orders[0]
  const status = tableStatus(orders)
  const ids = new Set(orders.map((p) => p.status.id))
  const oldest = extras.tickets?.find((c) => ids.has(c.order.status.id))
  const guests = orders.reduce((s, p) => s + p.status.guests, 0)
  return {
    status: status === 'free' && mark ? (mark.kind === 'dirty' ? 'dirty' : 'reserved') : status,
    orders,
    total: orders.reduce((s, p) => s + p.total, 0),
    minutes: first ? Math.max(0, (now - Date.parse(first.status.openedAt)) / 60_000) : null,
    waiter: first
      ? (staff.find((u) => u.id === first.status.assignedWaiterId)?.name ?? null)
      : null,
    pendingConfirmation: orders.some((p) => p.pendingConfirmation),
    mergedWith: null,
    mergedIntoTable: null,
    guests: orders.length > 0 && guests > 0 ? guests : null,
    delay:
      oldest && extras.timers
        ? delay(oldest.sentAt, extras.hubNow ?? now, extras.timers)
        : 'on_time',
    kitchenMinutes: oldest
      ? Math.max(0, ((extras.hubNow ?? now) - Date.parse(oldest.sentAt)) / 60_000)
      : null,
    reservationNote: status === 'free' && mark?.kind === 'reserved' ? mark.note : null,
    otherZones: [],
  }
}

export const isFree = (r: TableSummary) => ['free', 'dirty', 'reserved'].includes(r.status)

export const describeTable = (table: Table, r: TableSummary) =>
  [
    `Mesa ${table.name}`,
    STATUSES[r.status].text,
    r.reservationNote ?? '',
    kitchenLate(r) ? DELAY_TEXT[r.delay] : '',
    r.guests && !r.mergedIntoTable ? `${r.guests} ${r.guests === 1 ? 'persona' : 'personas'}` : '',
    !isFree(r) && !r.mergedIntoTable && r.minutes !== null ? minutes(r.minutes) : '',
    !isFree(r) && r.status !== 'open' && !r.mergedIntoTable ? pesos(r.total) : '',
    r.mergedIntoTable ? '' : (r.waiter ?? ''),
    r.orders.length > 1 ? `${r.orders.length} pedidos` : '',
    r.mergedWith ? `unida con ${r.mergedWith}` : '',
    r.mergedIntoTable ? `unida a la mesa ${r.mergedIntoTable}` : '',
    r.otherZones.length > 0 ? `unida con mesas de ${r.otherZones.join(' y ')}` : '',
    r.pendingConfirmation ? 'sin confirmar' : '',
    lateOf(r) ? TABLE_DELAYS[lateOf(r) as Exclude<Delay, 'on_time'>].toLowerCase() : '',
  ]
    .filter(Boolean)
    .join(', ')

/**
 * What each table of the plan says, by its id: its orders (a group of merged tables takes all of
 * them), status, time, total and waiter.
 */
export function tableSummaries(
  catalog: FloorPlace,
  orders: readonly VisibleOrder[],
  now: number,
  extras: FloorExtras = {},
): Map<string, TableSummary> {
  const byTable = new Map<string, VisibleOrder[]>()
  // A group of merged tables (task 1.5) takes all of them: each one shows the same order. One left
  // empty no longer takes its table: neither its waiter nor its time are the table's.
  for (const p of orders.filter((o) => occupiesTable(o.status)))
    for (const m of p.status.tableId ? [p.status.tableId, ...p.status.mergedTables] : [])
      byTable.set(m, [...(byTable.get(m) ?? []), p])
  // A table of the group in another zone is not visible on this plan: it is named with its zone.
  const nameFrom = (from: Table) => (id: string) => {
    const table = catalog.tables.find((m) => m.id === id)
    if (!table) return '?'
    const zone = catalog.zones.find((z) => z.id === table.zoneId)
    return table.zoneId === from.zoneId || !zone ? table.name : `${table.name} (${zone.name})`
  }
  return new Map(
    (catalog.tables ?? []).map((m) => {
      const name = nameFrom(m)
      const r = summarize(
        byTable.get(m.id) ?? [],
        catalog.staff,
        now,
        extras,
        extras.marks?.get(m.id) ?? null,
      )
      const group = r.orders.find((p) => p.status.mergedTables.length > 0)?.status
      const main = group?.tableId === m.id
      const partners = group?.tableId ? [group.tableId, ...group.mergedTables] : []
      const otherZones = [
        ...new Set(
          partners
            .map((id) => catalog.tables.find((x) => x.id === id)?.zoneId)
            .filter((z): z is string => !!z && z !== m.zoneId),
        ),
      ].map((z) => catalog.zones.find((x) => x.id === z)?.name ?? '?')
      return [
        m.id,
        {
          ...r,
          mergedWith: group && main ? group.mergedTables.map(name).join(', ') : null,
          mergedIntoTable: group?.tableId && !main ? name(group.tableId) : null,
          otherZones,
        },
      ]
    }),
  )
}

export const CHANNEL_ICON: Record<keyof typeof CHANNELS, IconName> = {
  takeout: 'bag',
  delivery: 'motorcycle',
  bar: 'glass',
}

/** Title of an order: its table or its channel, with the day's number. */
export function orderName(catalog: Pick<Catalog, 'tables'>, p: VisibleOrder): string {
  if (p.status.tableId) {
    const names = [p.status.tableId, ...p.status.mergedTables].map(
      (id) => catalog.tables.find((m) => m.id === id)?.name ?? '?',
    )
    return `Mesa ${names.join(' + ')}`
  }
  const channel = CHANNELS[p.status.channel as keyof typeof CHANNELS] ?? 'Pedido'
  return p.status.dayNumber ? `${channel} #${p.status.dayNumber}` : channel
}

export type FloorViewKind = '3d' | 'floorPlan' | 'list'
const FLOOR_VIEWS: Record<FloorViewKind, { icon: IconName; text: string }> = {
  '3d': { icon: 'box', text: '3D' },
  floorPlan: { icon: 'floorPlan', text: 'Plano' },
  list: { icon: 'list', text: 'Lista' },
}
export const isFloorView = (v: string | null): v is FloorViewKind =>
  v !== null && Object.hasOwn(FLOOR_VIEWS, v)

/** «3D», «Plano» or «Lista»: the same control in the floor app and in the owner's panel. */
export function FloorViewSwitch({
  view,
  onView,
}: {
  view: FloorViewKind
  onView: (v: FloorViewKind) => void
}) {
  return (
    <Group label="Ver el salón como" className="flex rounded-lg bg-surface-2 p-1">
      {(Object.keys(FLOOR_VIEWS) as FloorViewKind[]).map((v) => (
        <button
          key={v}
          type="button"
          aria-pressed={view === v}
          onClick={() => onView(v)}
          className={`flex min-h-12 items-center gap-2 rounded-lg px-3 font-semibold transition-colors focus-visible:outline-3 focus-visible:outline-focus ${
            view === v ? 'bg-surface text-foreground ring-1 ring-line' : 'text-muted'
          }`}
        >
          <Icon name={FLOOR_VIEWS[v].icon} className="size-4" />
          {FLOOR_VIEWS[v].text}
        </button>
      ))}
    </Group>
  )
}

export function ZoneFloorPlan({
  catalog,
  zoneId,
  name,
  summaries,
  onTap,
}: {
  catalog: FloorPlace
  zoneId: string
  name: string
  summaries: Map<string, TableSummary>
  onTap: (m: Table) => void
}) {
  const tables = catalog.tables.filter((m) => m.zoneId === zoneId)
  const elements = catalog.elements.filter((e) => e.zoneId === zoneId)
  const box = bounds([...tables, ...elements])
  const { ref, scale } = useScale(box)
  const center = (m: Table) => {
    const e = placement(m, box, scale)
    return { x: Number(e.left) + Number(e.width) / 2, y: Number(e.top) + Number(e.height) / 2 }
  }
  // The tables of a group carry a halo of their color underneath, and each merged one a strip to
  // its main table; if the strip would cross another table, only the halos and the text remain.
  const groupOf = (m: Table) =>
    summaries
      .get(m.id)
      ?.orders.find((p) => p.status.tableId === m.id || p.status.mergedTables.includes(m.id))
      ?.status
  const inGroup = tables.filter((m) => (groupOf(m)?.mergedTables.length ?? 0) > 0)
  const merges = inGroup.flatMap((m) => {
    const main = tables.find((x) => x.id === groupOf(m)?.tableId)
    if (!main || main.id === m.id) return []
    const [src, a] = [center(main), center(m)]
    const crosses = tables.some(
      (x) => x.id !== m.id && x.id !== main.id && crossesBox(src, a, placement(x, box, scale)),
    )
    return crosses ? [] : [{ id: m.id, src, a }]
  })
  const thickness = Math.max(8, 20 * scale)
  const tone = (m: Table) => UNION[STATUSES[(summaries.get(m.id) as TableSummary).status].tone]
  return (
    <Canvas box={box} scale={scale} containerRef={ref} label={`Plano de ${name}`}>
      {inGroup.length > 0 && (
        <svg aria-hidden="true" className="pointer-events-none absolute inset-0 size-full">
          {merges.map((u) => {
            const m = inGroup.find((x) => x.id === u.id) as Table
            return (
              <line
                key={u.id}
                x1={u.src.x}
                y1={u.src.y}
                x2={u.a.x}
                y2={u.a.y}
                stroke="currentColor"
                strokeWidth={thickness}
                strokeLinecap="round"
                className={tone(m)}
              />
            )
          })}
          {inGroup.map((m) => {
            const e = placement(m, box, scale)
            const [x, y, w, h] = [e.left, e.top, e.width, e.height].map(Number) as [
              number,
              number,
              number,
              number,
            ]
            const halo = thickness / 2
            return (
              <rect
                key={m.id}
                x={x - halo}
                y={y - halo}
                width={w + 2 * halo}
                height={h + 2 * halo}
                rx={m.shape === 'round' ? (Math.min(w, h) + 2 * halo) / 2 : 16 + halo}
                fill="currentColor"
                transform={
                  m.rotation ? `rotate(${m.rotation} ${x + w / 2} ${y + h / 2})` : undefined
                }
                className={tone(m)}
              />
            )
          })}
        </svg>
      )}
      {elements.map((e) => (
        <div key={e.id} style={placement(e, box, scale)} aria-hidden="true">
          <ElementShape type={e.type} text={e.text} scale={scale} />
        </div>
      ))}
      {tables.map((m) => (
        <TableOnFloorPlan
          key={m.id}
          table={m}
          r={summaries.get(m.id) as TableSummary}
          style={placement(m, box, scale)}
          scale={scale}
          onTap={() => onTap(m)}
        />
      ))}
    </Canvas>
  )
}

/** Whether the segment from `src` to `a` goes through a table's box (not counting its rotation). */
export function crossesBox(
  src: { x: number; y: number },
  a: { x: number; y: number },
  box: React.CSSProperties,
): boolean {
  const [x0, y0] = [Number(box.left), Number(box.top)]
  const [x1, y1] = [x0 + Number(box.width), y0 + Number(box.height)]
  // Liang-Barsky: clips the segment against the box; if anything remains, it crosses it.
  const [dx, dy] = [a.x - src.x, a.y - src.y]
  let [t0, t1] = [0, 1]
  for (const [p, q] of [
    [-dx, src.x - x0],
    [dx, x1 - src.x],
    [-dy, src.y - y0],
    [dy, y1 - src.y],
  ] as const) {
    if (p === 0) {
      if (q < 0) return false
    } else {
      const t = q / p
      if (p < 0) t0 = Math.max(t0, t)
      else t1 = Math.min(t1, t)
      if (t0 > t1) return false
    }
  }
  return true
}

/** Someone has it but there is nothing on it: a dashed edge, so it is not taken for a gray one. */
const tableClass = (r: TableSummary) =>
  r.status === 'open'
    ? 'border-2 border-dashed border-neutral-strong bg-surface text-neutral-text'
    : `${BORDER[STATUSES[r.status].tone]} ${SOFT_TONES[STATUSES[r.status].tone]}`

/** The dot of the legend, drawn as the table is. */
export const legendDot = (status: ShownStatus) =>
  status === 'open' ? 'border-2 border-dashed border-neutral-strong' : DOT[STATUSES[status].tone]

/** How many tables have a late kitchen, with the mark each level has: at the end of the legend. */
export function DelayLegend({ summaries }: { summaries: readonly (TableSummary | undefined)[] }) {
  return (['late', 'very_late'] as const).map((level) => {
    const count = summaries.filter((r) => r?.delay === level && !r.mergedIntoTable).length
    return (
      count > 0 && (
        <li key={level} className="flex items-center gap-2">
          <Icon
            name={level === 'very_late' ? 'warning' : 'clock'}
            className={`size-4 ${level === 'very_late' ? 'text-alert-text' : 'text-progress-text'}`}
          />
          <span className="font-medium">{TABLE_DELAYS[level]}</span>
          <span className="figures text-muted">{count}</span>
        </li>
      )
    )
  })
}

const seatClass = (r: TableSummary) => SEAT[STATUSES[r.status].tone]

function TableOnFloorPlan({
  table,
  r,
  style,
  scale,
  onTap,
}: {
  table: Table
  r: TableSummary
  style: React.CSSProperties
  scale: number
  onTap: () => void
}) {
  const v = STATUSES[r.status]
  // A small table on screen only fits the number and the icon; the list says the rest.
  const side = Math.min(table.width, table.height) * scale
  const detail = side >= 80
  const withWaiter = side >= 110
  // Make it tappable with a finger: at least 48 px, growing around its center.
  const grow = (size: number, start: number) => {
    const extra = Math.max(0, 48 - size)
    return { start: start - extra / 2, size: size + extra }
  }
  const width = grow(Number(style.width), Number(style.left))
  const height = grow(Number(style.height), Number(style.top))
  const tappable = {
    ...style,
    left: width.start,
    width: width.size,
    top: height.start,
    height: height.size,
  }
  const late = kitchenLate(r)
  return (
    <>
      <div style={style} aria-hidden="true" className="pointer-events-none">
        <Seats
          shape={table.shape}
          width={Number(style.width)}
          height={Number(style.height)}
          places={table.capacity}
          cssClass={seatClass(r)}
        />
      </div>
      <button
        type="button"
        onClick={onTap}
        aria-label={`${describeTable(table, r)}, ${table.capacity} ${table.capacity === 1 ? 'puesto' : 'puestos'}`}
        style={tappable}
        className={`flex items-center justify-center border-2 p-1 transition active:scale-95 focus-visible:outline-3 focus-visible:outline-focus ${
          table.shape === 'round' ? 'rounded-full' : 'rounded-xl'
        } ${tableClass(r)} ${late ? DELAY_RING[r.delay] : ''}`}
      >
        {/* The content does not rotate with the table: it always reads upright. */}
        <span
          className="flex flex-col items-center text-center leading-tight"
          style={table.rotation ? { transform: `rotate(${-table.rotation}deg)` } : undefined}
        >
          <span className="flex items-center gap-1">
            <span className="text-xl font-semibold">{table.name}</span>
            <Icon
              name={r.pendingConfirmation ? 'clock' : late ? 'warning' : v.icon}
              className="size-4"
            />
          </span>
          {detail && (r.status === 'dirty' || r.status === 'reserved') && (
            <span className="max-w-full truncate text-sm font-semibold">
              {r.reservationNote ?? v.text}
            </span>
          )}
          {detail && r.mergedWith && (
            <span className="max-w-full truncate text-sm font-semibold">{`+ ${r.mergedWith}`}</span>
          )}
          {detail && r.mergedIntoTable && (
            <span className="max-w-full truncate text-sm font-semibold">{`con la ${r.mergedIntoTable}`}</span>
          )}
          {detail && late && (
            <span className="max-w-full truncate text-sm font-semibold tracking-tighter">
              {DELAY_TEXT[r.delay]}
            </span>
          )}
          {detail && !isFree(r) && !r.mergedIntoTable && (
            <span className="figures text-sm">
              {r.minutes !== null && minutes(r.minutes)}
              {r.guests !== null && (
                <span className="ml-1 inline-flex items-center gap-0.5">
                  <Icon name="people" className="size-3.5" />
                  {r.guests}
                </span>
              )}
              {/* «Sin productos» only where it fits; smaller, the dashed edge and the icon say it. */}
              {(r.status !== 'open' || withWaiter) && (
                <span className="block whitespace-nowrap">
                  {r.status === 'open' ? v.text : pesos(r.total)}
                </span>
              )}
            </span>
          )}
          {withWaiter && r.waiter && !r.mergedIntoTable && (
            <span className="max-w-full truncate text-sm">{r.waiter}</span>
          )}
        </span>
        {lateOf(r) && (
          // In a corner, over the border: amber or red with its icon (and its text when it fits);
          // upright like the rest of the content. The button is absolute, so it is the anchor.
          <span
            style={table.rotation ? { transform: `rotate(${-table.rotation}deg)` } : undefined}
            className={`absolute -top-3 -right-3 flex items-center gap-1 rounded-full px-2 py-0.5 text-sm font-semibold ${
              lateOf(r) === 'very_late' ? STRONG_TONES.warning : STRONG_TONES.progress
            }`}
          >
            {/* As in the kitchen: the clock when late, the warning when very late. */}
            <Icon name={lateOf(r) === 'very_late' ? 'warning' : 'clock'} className="size-4" />
            {detail && 'Demora'}
          </span>
        )}
      </button>
      {/* A merged table of another zone is not on this plan: a strip under it says which. */}
      {r.otherZones.length > 0 && (
        <span
          aria-hidden="true"
          className={`pointer-events-none absolute flex items-center justify-center gap-1 truncate rounded-full px-2 text-sm font-bold text-white ${DOT[v.tone]}`}
          style={{
            left: Number(style.left),
            top: Number(style.top) + Number(style.height) + 6,
            minWidth: Math.max(Number(style.width), 64),
            height: 20,
          }}
        >
          <Icon name="table" className="size-3" />
          {`con ${r.otherZones.join(' y ')}`}
        </span>
      )}
    </>
  )
}

export function TableInList({
  table,
  r,
  onTap,
}: {
  table: Table
  r: TableSummary
  onTap: () => void
}) {
  const v = STATUSES[r.status]
  const takenPath = !isFree(r)
  const late = kitchenLate(r)
  return (
    <button
      type="button"
      onClick={onTap}
      aria-label={describeTable(table, r)}
      className={`flex min-h-18 w-full items-center gap-3 rounded-xl border border-divider bg-surface px-3 py-2 text-left transition-colors hover:border-border focus-visible:outline-3 focus-visible:outline-focus ${late ? DELAY_RING[r.delay] : ''}`}
    >
      <span
        className={`flex size-12 shrink-0 items-center justify-center rounded-lg text-xl font-semibold ${tableClass(r)}`}
      >
        {table.name}
      </span>
      <span className="flex-1">
        <span className="flex flex-wrap gap-1">
          <Label tone={v.tone} icon={r.pendingConfirmation ? 'clock' : v.icon}>
            {r.pendingConfirmation ? `${v.text} · sin confirmar` : v.text}
          </Label>
          {lateOf(r) && (
            <Label
              tone={lateOf(r) === 'very_late' ? 'warning' : 'progress'}
              icon={lateOf(r) === 'very_late' ? 'warning' : 'clock'}
            >
              {TABLE_DELAYS[lateOf(r) as Exclude<Delay, 'on_time'>]}
            </Label>
          )}
          {late && (
            <Label tone={r.delay === 'very_late' ? 'warning' : 'progress'} icon="warning">
              {`${DELAY_TEXT[r.delay]}${r.kitchenMinutes !== null ? ` · ${minutes(r.kitchenMinutes)}` : ''}`}
            </Label>
          )}
        </span>
        {r.reservationNote && (
          <span className="mt-1 block text-sm text-muted">{r.reservationNote}</span>
        )}
        {takenPath && (
          <span className="mt-1 block text-sm text-muted">
            {[
              r.mergedIntoTable ? null : r.waiter,
              r.minutes !== null && !r.mergedIntoTable ? minutes(r.minutes) : null,
              r.guests !== null && !r.mergedIntoTable
                ? `${r.guests} ${r.guests === 1 ? 'persona' : 'personas'}`
                : null,
              r.orders.length > 1 ? `${r.orders.length} pedidos` : null,
              r.mergedWith ? `Unida con ${r.mergedWith}` : null,
              r.mergedIntoTable ? `Unida a la mesa ${r.mergedIntoTable}` : null,
            ]
              .filter(Boolean)
              .join(' · ')}
          </span>
        )}
      </span>
      {takenPath && r.status !== 'open' && !r.mergedIntoTable && (
        <span className="figures font-semibold">{pesos(r.total)}</span>
      )}
    </button>
  )
}
