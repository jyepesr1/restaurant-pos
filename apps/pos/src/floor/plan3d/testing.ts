import { vi } from 'vitest'
import { type FloorPlace, type TableSummary, tableSummaries } from '../TablesView'
import { LABEL, type LabelRoom, type Rect } from './layout'

// Test helpers of the 3D plan: rooms built from scratch and stand-ins for what a browser gives the
// scene (the graphics chip, a 2D canvas for the textures and the theme's CSS tokens).

export type PlanTable = FloorPlace['tables'][number]

export const planTable = (i: number, extra: Partial<PlanTable> = {}): PlanTable => ({
  id: `t${i}`,
  zoneId: 'z',
  name: String(i),
  shape: 'square',
  x: 0,
  y: 0,
  width: 80,
  height: 80,
  rotation: 0,
  capacity: 4,
  ...extra,
})

export const placeOf = (
  tables: PlanTable[],
  elements: FloorPlace['elements'] = [],
): FloorPlace => ({
  zones: [{ id: 'z', name: 'Salón', level: 1 }],
  tables,
  elements,
  staff: [{ id: 'w1', name: 'Mesero 1' }],
})

/** `count` tables on a grid, `gap` cm apart. */
export const grid = (count: number, columns: number, gap: number, extra = {}): PlanTable[] =>
  Array.from({ length: count }, (_, i) =>
    planTable(i + 1, {
      x: (i % columns) * (80 + gap),
      y: Math.floor(i / columns) * (80 + gap),
      ...extra,
    }),
  )

export const freeSummaries = (place: FloorPlace) => tableSummaries(place, [], 0)

export const summaryWith = (place: FloorPlace, id: string, extra: Partial<TableSummary>) => ({
  ...(freeSummaries(place).get(id) as TableSummary),
  ...extra,
})

/** Where a table's label is drawn: centered on its button (`TableTags`). */
export function labelRect(r: Rect, { lines, width }: LabelRoom): Rect {
  const height = LABEL.head + lines * LABEL.line
  return {
    left: r.left + r.width / 2 - width / 2,
    top: r.top + r.height / 2 - height / 2,
    width,
    height,
  }
}

export function stubBrowserForScene() {
  const ctx = new Proxy({}, { get: () => () => {}, set: () => true })
  vi.stubGlobal('document', {
    documentElement: {},
    createElement: () => ({ width: 0, height: 0, getContext: () => ctx, remove: () => {} }),
  })
  vi.stubGlobal('getComputedStyle', () => ({ getPropertyValue: () => '#888888' }))
}
