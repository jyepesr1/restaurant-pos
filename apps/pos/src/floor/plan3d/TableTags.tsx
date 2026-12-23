import { type ReactNode, useMemo } from 'react'
import { minutes, pesos } from '../../ui/format'
import { Icon } from '../../ui/icons'
import { EDGE_TONES, SOFT_TONES } from '../../ui/Label'
import {
  DELAY_TEXT,
  describeTable,
  type FloorPlace,
  isFree,
  STATUSES,
  type TableSummary,
} from '../TablesView'
import {
  LABEL,
  type LabelRoom,
  LONG_NAME,
  labelRooms,
  nameWidth,
  type Rect,
  stacking,
} from './layout'

// The tables of the 3D plan (ADR-025), as real buttons over the drawing: they are tapped,
// focused and read by the screen reader exactly like those of the 2D plan, and their text is never
// deformed by the perspective. The drawing underneath is only decoration.

type Table = FloorPlace['tables'][number]

/** A table's lines under its name, by importance. */
type Line = 'zones' | 'time' | 'late' | 'total' | 'merged' | 'waiter' | 'state'

/** «21 min» or «1:05 h», where «1 h 5 min» does not fit. */
const shortTime = (m: number) =>
  m < 60 ? minutes(m) : `${Math.floor(m / 60)}:${String(Math.floor(m % 60)).padStart(2, '0')} h`

/** Whether it is marked as late: the floor app knows the kitchen's minutes and the panel does not. */
const isLate = (r: TableSummary) => r.delay !== 'on_time' && !r.mergedIntoTable

/**
 * What the label says, the most important first: what does not fit is left out from the end (the
 * list and the screen reader have it all).
 */
function linesOf(r: TableSummary): Line[] {
  if (r.mergedIntoTable) return ['state']
  if (isFree(r)) return r.status === 'free' ? [] : ['state']
  const other = r.otherZones.length > 0
  return [
    // Its partner is not on this plan: nothing else in the drawing says so.
    other && 'zones',
    'time',
    isLate(r) && 'late',
    'total',
    r.mergedWith && !other && 'merged',
    r.waiter && 'waiter',
  ].filter((line) => !!line) as Line[]
}

export function TableTags({
  tables,
  summaries,
  rects,
  drawing,
  onTap,
}: {
  tables: readonly Table[]
  summaries: ReadonlyMap<string, TableSummary>
  rects: ReadonlyMap<string, Rect & { depth: number }>
  /** The size of the drawing they go over. */
  drawing: { width: number; height: number }
  onTap: (t: Table) => void
}) {
  const order = useMemo(() => stacking(rects), [rects])
  const rooms = useMemo(() => {
    const byId = new Map(tables.map((t) => [t.id, t]))
    return labelRooms(
      new Map(
        [...rects].map(([id, rect]) => {
          const r = summaries.get(id)
          return [
            id,
            {
              rect,
              first: nameWidth(byId.get(id)?.name ?? ''),
              // A big table shows everything; a smaller one leaves the room behind in sight.
              wants: r ? Math.min(linesOf(r).length, rect.height < 90 ? 3 : 4) : 0,
            },
          ]
        }),
      ),
      { width: drawing.width, height: drawing.height },
    )
  }, [tables, summaries, rects, drawing.width, drawing.height])
  return (
    <>
      {tables.map((t) => {
        const rect = rects.get(t.id)
        const r = summaries.get(t.id)
        const room = rooms.get(t.id)
        if (!rect || !r || !room) return null
        return (
          <TableTag
            key={t.id}
            table={t}
            r={r}
            rect={rect}
            zIndex={order.get(t.id) ?? 1}
            {...room}
            onTap={() => onTap(t)}
          />
        )
      })}
    </>
  )
}

function TableTag({
  table,
  r,
  rect,
  zIndex,
  lines,
  width,
  onTap,
}: LabelRoom & {
  table: Table
  r: TableSummary
  rect: Rect & { depth: number }
  zIndex: number
  onTap: () => void
}) {
  const v = STATUSES[r.status]
  const late = isLate(r)
  const { left, top, width: wide, height } = rect
  // As wide as its name only: the time in few letters, and the rest for the list.
  const short = lines > 0 && width < LABEL.narrow
  const all = linesOf(r)
  // A reservation's note does not fit there: its icon says it is reserved.
  const said =
    short && r.status === 'reserved'
      ? []
      : short && all.includes('time')
        ? (['time'] as const)
        : all.slice(0, lines)
  const state = r.mergedIntoTable
    ? `${short ? '+' : 'con la'} ${r.mergedIntoTable}`
    : (r.reservationNote ?? v.text)
  const content: Record<Line, ReactNode> = {
    zones: `con ${r.otherZones.join(' y ')}`,
    time: (
      <span className="figures">
        {r.minutes !== null && (short ? shortTime(r.minutes) : minutes(r.minutes))}
        {/* Without room for both, the time: the figures sitting there say how many people. */}
        {r.guests !== null && !short && (width >= LABEL.width || (r.minutes ?? 0) < 60) && (
          <span className="ml-1.5 inline-flex items-center gap-0.5">
            <Icon name="people" className="size-3.5" />
            {r.guests}
          </span>
        )}
      </span>
    ),
    late: r.delay === 'very_late' && width < LABEL.width ? 'Muy demor.' : DELAY_TEXT[r.delay],
    total: <span className="figures">{r.status === 'open' ? v.text : pesos(r.total)}</span>,
    merged: `+ ${r.mergedWith}`,
    waiter: r.waiter,
    state,
  }
  return (
    <button
      type="button"
      onClick={onTap}
      aria-label={`${describeTable(table, r)}, ${table.capacity} ${table.capacity === 1 ? 'puesto' : 'puestos'}`}
      // The nearest table goes on top; the order of the keyboard is the plan's.
      style={{ left, top, width: wide, height, zIndex }}
      className="group absolute flex items-center justify-center rounded-xl focus-visible:outline-3 focus-visible:outline-focus"
    >
      <span
        style={{ maxWidth: width }}
        className={`flex shrink-0 flex-col items-center rounded-lg border px-1.5 py-0.5 text-center text-sm leading-[19px] whitespace-nowrap shadow-float transition group-hover:scale-105 group-active:scale-95 ${
          // Someone has it but there is nothing on it: a dashed edge, as on the 2D plan.
          r.status === 'open'
            ? 'border-dashed border-neutral-strong bg-surface text-neutral-text'
            : `${SOFT_TONES[v.tone]} ${EDGE_TONES[v.tone]}`
        } ${
          late
            ? r.delay === 'very_late'
              ? 'ring-3 ring-alert-strong'
              : 'ring-3 ring-progress-strong'
            : ''
        }`}
      >
        <span className="flex items-center gap-1">
          {table.name.length > LONG_NAME ? (
            <span className="line-clamp-2 text-sm leading-[17px] font-semibold break-words whitespace-normal">
              {table.name}
            </span>
          ) : (
            <span className="text-xl font-semibold">{table.name}</span>
          )}
          <Icon
            className="shrink-0"
            name={r.pendingConfirmation ? 'clock' : late ? 'warning' : v.icon}
          />
        </span>
        {said.map((line) => (
          <span
            key={line}
            className={`max-w-full truncate ${line === 'time' || line === 'waiter' ? '' : 'font-semibold'}`}
          >
            {content[line]}
          </span>
        ))}
      </span>
    </button>
  )
}
