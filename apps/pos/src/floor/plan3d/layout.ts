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
 * A label's measures: the least it takes with its number and icon, the two widths its lines can
 * have, and the height of its first line and of each one after.
 */
export const LABEL = { short: 60, narrow: 100, width: 116, head: 34, line: 19 }

/** What separates two labels side by side, in px: it also leaves each its line for the time. */
const AIR = 2

/** Up to here a name goes at full size; a longer one, smaller and in two lines (`TableTags`). */
export const LONG_NAME = 7

/** About what a text takes in the app's font at 14 px, a little over. */
const textWidth = (text: string) =>
  [...text].reduce(
    (w, c) => w + (c === ' ' ? 4 : /[MWmw@%]/.test(c) ? 13 : /[A-ZÁÉÍÓÚÑ]/.test(c) ? 10 : 8),
    0,
  )

/**
 * The width of a label's first line: a table's name is always read whole, because its end is often
 * what tells it from the next one («Terraza 10» and «Terraza 11»). A long one breaks where its two
 * lines are the most even.
 */
export function nameWidth(name: string): number {
  // The icon, the gap and the edges.
  const rest = 38
  if (name.length <= LONG_NAME)
    return Math.max(LABEL.short, Math.ceil(rest + (textWidth(name) * 20) / 14))
  const breaks = [...name.matchAll(/ /g)].map((m) => m.index)
  const half = Math.ceil(name.length / 2) + 1
  const lines = breaks.length
    ? breaks.map((at) => Math.max(textWidth(name.slice(0, at)), textWidth(name.slice(at + 1))))
    : [textWidth(name.slice(0, half)), textWidth(name.slice(-half))].sort((a, b) => b - a)
  const widest = breaks.length ? Math.min(...lines) : (lines[0] as number)
  return Math.max(LABEL.short, Math.ceil(rest + widest))
}

/** The smallest target a finger hits (brief §5, rule 3), grown around its center. */
export function tappable(r: Rect, min = 48): Rect {
  const width = Math.max(min, r.width)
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
 * The boxes of tables that are apart on the plan but touch as seen in perspective, made smaller
 * around their centers until they do not: that much of each table is its button. Tables put one on
 * top of the other on the plan itself are left alone.
 */
export function untangled<T extends Rect>(rects: ReadonlyMap<string, T>): Map<string, T> {
  const all = [...rects].map(([id, r]) => ({
    id,
    r,
    x: r.left + r.width / 2,
    y: r.top + r.height / 2,
    width: r.width,
    height: r.height,
  }))
  for (const [i, a] of all.entries())
    for (const b of all.slice(i + 1)) {
      const across = (2 * Math.abs(a.x - b.x)) / (a.width + b.width)
      const along = (2 * Math.abs(a.y - b.y)) / (a.height + b.height)
      const part = Math.max(across, along)
      if (part >= 1 || part < 0.5) continue
      const side = across >= along ? 'width' : 'height'
      a[side] *= part
      b[side] *= part
    }
  return new Map(
    all.map(({ id, r, x, y, width, height }) => [
      id,
      { ...r, left: x - width / 2, top: y - height / 2, width, height },
    ]),
  )
}

/**
 * How much wider than its container the plan must be drawn for every table to keep its own 48 px
 * target and its name and icon in sight: 1 if they already fit. A plan that needs more scrolls
 * sideways instead of covering one table with another, however much it takes. Tables that already
 * touch on the plan itself are not counted. `first` is the width of each one's first line.
 */
export function roomyScale(rects: readonly (Rect & { first?: number })[]): number {
  // Two boxes growing with the plan, but never under a minimum, stop touching on this axis at:
  const apart = (d: number, a: number, b: number, minA: number, minB: number) =>
    d * 2 < a + b - 1e-6
      ? Number.POSITIVE_INFINITY
      : Math.max((minA + minB) / (2 * d), minA / (2 * d - b), minB / (2 * d - a))
  let scale = 1
  for (let i = 0; i < rects.length; i++)
    for (let j = i + 1; j < rects.length; j++) {
      const [a, b] = [rects[i] as Rect & { first?: number }, rects[j] as Rect & { first?: number }]
      const dx = Math.abs(a.left + a.width / 2 - b.left - b.width / 2)
      const dy = Math.abs(a.top + a.height / 2 - b.top - b.height / 2)
      const needed = Math.min(
        apart(dx, a.width, b.width, (a.first ?? LABEL.short) + AIR, (b.first ?? LABEL.short) + AIR),
        apart(dy, a.height, b.height, 48, 48),
      )
      if (Number.isFinite(needed)) scale = Math.max(scale, needed)
    }
  return scale
}

export interface LabelRoom {
  /** How many lines fit under the name. */
  lines: number
  /** And how wide the label can be, in px. */
  width: number
}

/**
 * How much each table's label can hold without touching another one. All start with only their
 * first line and grow one line at a time, so neighbors share the room between them; the ones with
 * nothing to say (`wants` 0: a free table) leave it to the rest. It may go past its own table top,
 * never past the drawing.
 */
export function labelRooms(
  tables: ReadonlyMap<string, { rect: Rect; first: number; wants: number }>,
  drawing: { width: number; height: number },
): Map<string, LabelRoom> {
  const all = [...tables].map(([id, t]) => ({
    ...t,
    id,
    x: t.rect.left + t.rect.width / 2,
    y: t.rect.top + t.rect.height / 2,
    lines: 0,
    width: t.first,
  }))
  type One = (typeof all)[number]
  const inside = (at: number, half: number, size: number) => at >= half && at + half <= size
  const fits = (one: One, lines: number, width: number) =>
    inside(one.x, width / 2, drawing.width) &&
    inside(one.y, (LABEL.head + lines * LABEL.line) / 2, drawing.height) &&
    all.every(
      (o) =>
        o === one ||
        Math.abs(o.x - one.x) >= (o.width + width) / 2 + 1 ||
        Math.abs(o.y - one.y) >= LABEL.head + ((o.lines + lines) * LABEL.line) / 2 + 1,
    )
  const most = Math.max(0, ...all.map((t) => t.wants))
  for (let line = 1; line <= most; line++)
    for (const t of all) {
      if (t.wants < line || t.lines !== line - 1) continue
      // On a phone there is often no more width than the name's: one short line still fits.
      const widths = line === 1 ? [LABEL.narrow, t.first] : [t.width]
      const width = widths.map((w) => Math.max(w, t.first)).find((w) => fits(t, line, w))
      if (width === undefined || (line > 1 && width < LABEL.narrow)) continue
      t.lines = line
      t.width = width
    }
  for (const t of all)
    if (t.lines > 0 && t.width < LABEL.width && fits(t, t.lines, LABEL.width)) t.width = LABEL.width
  return new Map(all.map((t) => [t.id, { lines: t.lines, width: t.width }]))
}

/** The nearest table goes on top; all of them, over the drawing. */
export function stacking(rects: ReadonlyMap<string, { depth: number }>): Map<string, number> {
  const farFirst = [...rects].sort(([, a], [, b]) => b.depth - a.depth)
  return new Map(farFirst.map(([id], i) => [id, i + 1]))
}
