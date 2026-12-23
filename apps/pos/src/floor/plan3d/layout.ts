import type { FloorPlace } from '../TablesView'

// Pure geometry of the 3D plan (ADR-025): where the seats go, how much room each table has around it
// and what fits in its label. Centimeters, in the table's own axes (origin at its center).

type Table = FloorPlace['tables'][number]

/** Half the size of the box that holds a table turned around its center. */
export function halfBox(t: Pick<Table, 'width' | 'height' | 'rotation' | 'shape'>) {
  if (t.shape === 'round') return { x: t.width / 2, y: t.height / 2 }
  const a = (t.rotation * Math.PI) / 180
  const [cos, sin] = [Math.abs(Math.cos(a)), Math.abs(Math.sin(a))]
  return {
    x: (t.width * cos + t.height * sin) / 2,
    y: (t.width * sin + t.height * cos) / 2,
  }
}

/** The free gap to the nearest table: on a tight plan the chairs go further under the table. */
export function gapAround(table: Table, tables: readonly Table[]): number {
  const [a, ax, ay] = [
    halfBox(table),
    table.x + table.width / 2,
    table.y + table.height / 2,
  ] as const
  let gap = Number.POSITIVE_INFINITY
  for (const other of tables) {
    if (other.id === table.id) continue
    const b = halfBox(other)
    const dx = Math.abs(ax - other.x - other.width / 2) - a.x - b.x
    const dy = Math.abs(ay - other.y - other.height / 2) - a.y - b.y
    gap = Math.min(gap, Math.max(dx, dy))
  }
  return Math.max(0, gap)
}

export interface Seat {
  x: number
  y: number
  /** Unit vector from the table outwards: the chair's back looks that way. */
  outX: number
  outY: number
  /** The chair's width: it shrinks if there are many on one side. */
  width: number
}

const CHAIR = 42

/**
 * The seats around a table by its shape and capacity, with the same rule as the 2D plan (`Seats`):
 * in a circle if round, along the long sides and one at each end if they fit, and in front if it
 * is a bar spot. `offset` is how far from the edge the center of the chair sits.
 */
export function seatsOf(
  t: Pick<Table, 'shape' | 'width' | 'height' | 'capacity'>,
  offset: number,
): Seat[] {
  const n = t.capacity
  if (n <= 0) return []
  if (t.shape === 'round') {
    const radius = Math.max(t.width, t.height) / 2 + offset
    const width = Math.min(CHAIR, ((2 * Math.PI * radius) / n) * 0.8)
    return Array.from({ length: n }, (_, i) => {
      const a = -Math.PI / 2 + (2 * Math.PI * i) / n
      const [outX, outY] = [Math.cos(a), Math.sin(a)]
      return { x: radius * outX, y: radius * outY, outX, outY, width }
    })
  }
  if (t.shape === 'bar')
    return Array.from({ length: n }, (_, i) => ({
      x: (t.width * (i + 0.5)) / n - t.width / 2,
      y: t.height / 2 + offset,
      outX: 0,
      outY: 1,
      width: Math.min(CHAIR, (t.width / n) * 0.8),
    }))
  const horizontal = t.width >= t.height
  const [side, head] = horizontal ? [t.width, t.height] : [t.height, t.width]
  const ends = n >= 6 && head >= 60 ? 2 : 0
  const above = Math.ceil((n - ends) / 2)
  const row = (count: number, sign: number): Seat[] =>
    Array.from({ length: count }, (_, i) => {
      const a = (side * (i + 0.5)) / count - side / 2
      const b = sign * (head / 2 + offset)
      const width = Math.min(CHAIR, (side / count) * 0.85)
      return horizontal
        ? { x: a, y: b, outX: 0, outY: sign, width }
        : { x: b, y: a, outX: sign, outY: 0, width }
    })
  const end = (sign: number): Seat => {
    const a = sign * (side / 2 + offset)
    return horizontal
      ? { x: a, y: 0, outX: sign, outY: 0, width: CHAIR }
      : { x: 0, y: a, outX: 0, outY: sign, width: CHAIR }
  }
  return [...row(above, -1), ...row(n - ends - above, 1), ...(ends ? [end(-1), end(1)] : [])]
}

export interface Rect {
  left: number
  top: number
  width: number
  height: number
}

/**
 * A label's measures: its width with only its number and icon, with the time and the total, and
 * with any text; and the height of its first line and of each one after.
 */
export const LABEL = { short: 60, narrow: 90, width: 116, head: 34, line: 19 }

/** The smallest target a finger hits (brief §5, rule 3), grown around its center. */
export function tappable(r: Rect, min = 48, minWidth = min): Rect {
  const width = Math.max(minWidth, r.width)
  const height = Math.max(min, r.height)
  return {
    left: r.left - (width - r.width) / 2,
    top: r.top - (height - r.height) / 2,
    width,
    height,
  }
}

export const overlap = (a: Rect, b: Rect, slack = 1) =>
  a.left + slack < b.left + b.width &&
  b.left + slack < a.left + a.width &&
  a.top + slack < b.top + b.height &&
  b.top + slack < a.top + a.height

/**
 * How much wider than its container the plan must be drawn for every table to keep its own 48 px
 * target and its number and icon in sight: 1 if they already fit. A plan that needs more scrolls
 * sideways instead of covering one table with another. Tables that already touch on the plan
 * itself are not counted.
 */
export function roomyScale(rects: readonly Rect[], max = 3): number {
  const pairs: [Rect, Rect][] = []
  for (let i = 0; i < rects.length; i++)
    for (let j = i + 1; j < rects.length; j++) {
      const [a, b] = [rects[i] as Rect, rects[j] as Rect]
      if (!overlap(a, b)) pairs.push([a, b])
    }
  const grown = (r: Rect, s: number) =>
    tappable(
      { left: r.left * s, top: r.top * s, width: r.width * s, height: r.height * s },
      48,
      LABEL.short,
    )
  let scale = 1
  while (scale < max && pairs.some(([a, b]) => overlap(grown(a, scale), grown(b, scale))))
    scale += 0.05
  return Math.min(max, scale)
}

/**
 * How much each table's label can hold without touching another one: how many lines and how wide.
 * It may go past its own table top, never over the neighbor's label. With no lines, only the
 * number and the icon remain.
 */
export function labelRoom(
  rect: Rect,
  others: Iterable<Rect>,
  max = 4,
): { lines: number; width: number } {
  const all = [...others].filter((o) => o !== rect)
  const [x, y] = [rect.left + rect.width / 2, rect.top + rect.height / 2]
  const linesAt = (width: number) => {
    let free = Number.POSITIVE_INFINITY
    for (const o of all)
      if (Math.abs(o.left + o.width / 2 - x) < width + 2)
        free = Math.min(free, Math.abs(o.top + o.height / 2 - y) - 1)
    return Math.max(0, Math.min(max, Math.floor((free - LABEL.head) / LABEL.line)))
  }
  const [wide, narrow] = [linesAt(LABEL.width), linesAt(LABEL.narrow)]
  return narrow > wide
    ? { lines: narrow, width: LABEL.narrow }
    : { lines: wide, width: LABEL.width }
}
