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
import { LABEL, labelRoom, type Rect } from './layout'

// The tables of the 3D plan (ADR-025), as real buttons over the drawing: they are tapped,
// focused and read by the screen reader exactly like those of the 2D plan, and their text is never
// deformed by the perspective. The drawing underneath is only decoration.

type Table = FloorPlace['tables'][number]

export function TableTags({
  tables,
  summaries,
  rects,
  onTap,
}: {
  tables: readonly Table[]
  summaries: ReadonlyMap<string, TableSummary>
  rects: ReadonlyMap<string, Rect & { depth: number }>
  onTap: (t: Table) => void
}) {
  return (
    <>
      {tables.map((t) => {
        const rect = rects.get(t.id)
        const r = summaries.get(t.id)
        if (!rect || !r) return null
        return (
          <TableTag
            key={t.id}
            table={t}
            r={r}
            rect={rect}
            // A big table shows everything; a smaller one leaves the room behind in sight.
            {...labelRoom(rect, rects.values(), rect.height < 90 ? 3 : 4)}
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
  lines,
  width,
  onTap,
}: {
  table: Table
  r: TableSummary
  rect: Rect & { depth: number }
  /** How many lines fit under the number. */
  lines: number
  /** And how wide they can be, in px. */
  width: number
  onTap: () => void
}) {
  const v = STATUSES[r.status]
  // The floor app knows the kitchen's minutes and the panel does not: both mark it the same.
  const late = r.delay !== 'on_time' && !r.mergedIntoTable
  const { depth, ...style } = rect
  const busy = !isFree(r) && !r.mergedIntoTable
  const state = r.mergedIntoTable
    ? `con la ${r.mergedIntoTable}`
    : late
      ? DELAY_TEXT[r.delay]
      : (r.reservationNote ?? v.text)
  const time = (
    <span key="time" className="figures">
      {r.minutes !== null && minutes(r.minutes)}
      {/* Without room for both, the time: the figures sitting there say how many people. */}
      {r.guests !== null && (width > LABEL.narrow || (r.minutes ?? 0) < 60) && (
        <span className="ml-1.5 inline-flex items-center gap-0.5">
          <Icon name="people" className="size-3.5" />
          {r.guests}
        </span>
      )}
    </span>
  )
  // By importance: what does not fit is left out from the end (the list and the screen reader have
  // it all).
  const content = busy
    ? [
        // Its partner is not on this plan: nothing else in the drawing says so.
        r.otherZones.length > 0 && (
          <span key="zones" className="font-semibold">{`con ${r.otherZones.join(' y ')}`}</span>
        ),
        time,
        <span key="total" className="figures font-semibold">
          {r.status === 'open' ? v.text : pesos(r.total)}
        </span>,
        r.mergedWith && r.otherZones.length === 0 ? (
          <span key="merged" className="font-semibold">{`+ ${r.mergedWith}`}</span>
        ) : late ? (
          <span key="late" className="font-semibold">
            {state}
          </span>
        ) : null,
        r.waiter && <span key="waiter">{r.waiter}</span>,
      ].filter((line) => !!line)
    : r.status === 'free'
      ? []
      : [
          <span key="state" className="font-semibold">
            {state}
          </span>,
        ]
  return (
    <button
      type="button"
      onClick={onTap}
      aria-label={`${describeTable(table, r)}, ${table.capacity} ${table.capacity === 1 ? 'puesto' : 'puestos'}`}
      // The nearest table goes on top; the order of the keyboard is the plan's.
      style={{ ...style, zIndex: Math.round(1000 - depth * 10) }}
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
          <span className="text-xl font-semibold">{table.name}</span>
          <Icon name={r.pendingConfirmation ? 'clock' : late ? 'warning' : v.icon} />
        </span>
        {content.slice(0, lines).map((line) => (
          <span key={line.key} className="max-w-full truncate">
            {line}
          </span>
        ))}
      </span>
    </button>
  )
}
