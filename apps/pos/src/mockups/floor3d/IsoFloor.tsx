import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react'
import { bounds } from '../../floor/floor-plan'
import { type FloorPlace, STATUSES, type TableSummary } from '../../floor/TablesView'
import type { Tone } from '../../ui/Label'
import { gapAround, type Rect, roomyScale, seatsOf, tappable } from './layout'
import { TableTags } from './TableTags'

// The alternative without WebGL (mockup): the same room in isometric SVG. Boxes with three shaded
// faces, sorted from back to front. No library and no download, but no light, shadows or
// perspective either, and the diamond leaves a good part of the screen empty.

type Table = FloorPlace['tables'][number]
type Element = FloorPlace['elements'][number]

const COS = Math.cos(Math.PI / 6)
const SIN = 0.5
const project = (x: number, y: number, z: number) => ({
  x: (x - y) * COS,
  y: (x + y) * SIN - z,
})
const FILL: Record<Tone, string> = {
  free: 'var(--free-strong)',
  progress: 'var(--progress-strong)',
  warning: 'var(--alert-strong)',
  action: 'var(--action-strong)',
  neutral: 'var(--neutral-strong)',
}

interface Prism {
  key: string
  x: number
  y: number
  w: number
  d: number
  z: number
  h: number
  color: string
  /** Position in the back-to-front order. */
  order: number
}

const path = (points: { x: number; y: number }[]) =>
  `M${points.map((p) => `${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join('L')}Z`

function Prism3({ p }: { p: Prism }): ReactNode {
  const [x1, y1, z1] = [p.x + p.w, p.y + p.d, p.z + p.h]
  return (
    <>
      <path
        d={path([
          project(p.x, p.y, z1),
          project(x1, p.y, z1),
          project(x1, y1, z1),
          project(p.x, y1, z1),
        ])}
        fill={p.color}
      />
      <path
        d={path([
          project(p.x, y1, z1),
          project(x1, y1, z1),
          project(x1, y1, p.z),
          project(p.x, y1, p.z),
        ])}
        fill={`color-mix(in srgb, ${p.color} 82%, black)`}
      />
      <path
        d={path([
          project(x1, p.y, z1),
          project(x1, y1, z1),
          project(x1, y1, p.z),
          project(x1, p.y, p.z),
        ])}
        fill={`color-mix(in srgb, ${p.color} 66%, black)`}
      />
    </>
  )
}

export function IsoFloor({
  place,
  zoneId,
  name,
  summaries,
  onTap,
}: {
  place: FloorPlace
  zoneId: string
  name: string
  summaries: ReadonlyMap<string, TableSummary>
  onTap: (t: Table) => void
}) {
  const frame = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(0)
  useEffect(() => {
    const el = frame.current
    if (!el) return
    const measure = () => setWidth(el.clientWidth)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  const { tables, prisms, box } = useMemo(() => {
    const tables = place.tables.filter((t) => t.zoneId === zoneId)
    const elements = place.elements.filter((e) => e.zoneId === zoneId)
    const prisms: Prism[] = []
    const add = (key: string, g: Omit<Prism, 'key' | 'order'>) =>
      prisms.push({ key, ...g, order: g.x + g.w / 2 + g.y + g.d / 2 + g.z / 100 })
    const height: Record<Element['type'], [number, string]> = {
      wall: [45, 'var(--line)'],
      door: [6, 'var(--border)'],
      plant: [90, 'var(--free-strong)'],
      bar: [100, 'var(--border)'],
      text: [0, 'none'],
    }
    for (const e of elements)
      if (e.type !== 'text')
        add(e.id, {
          x: e.x,
          y: e.y,
          w: e.width,
          d: e.height,
          z: 0,
          h: height[e.type][0],
          color: height[e.type][1],
        })
    for (const t of tables) {
      const tone = FILL[STATUSES[summaries.get(t.id)?.status ?? 'free'].tone]
      const [cx, cy] = [t.x + t.width / 2, t.y + t.height / 2]
      const top = t.shape === 'bar' ? 105 : 75
      add(`${t.id}-leg`, { x: cx - 6, y: cy - 6, w: 12, d: 12, z: 0, h: top - 6, color: tone })
      add(`${t.id}-top`, {
        x: t.x,
        y: t.y,
        w: t.width,
        d: t.height,
        z: top - 6,
        h: 6,
        color: `color-mix(in srgb, ${tone} 30%, var(--surface))`,
      })
      const out = Math.max(15, Math.min(34, gapAround(t, tables) / 2 - 2))
      seatsOf(t, out - 18).forEach((s, i) => {
        add(`${t.id}-seat-${i}`, {
          x: cx + s.x - 17,
          y: cy + s.y - 17,
          w: 34,
          d: 34,
          z: 0,
          h: 45,
          color: tone,
        })
      })
    }
    prisms.sort((a, b) => a.order - b.order)
    return { tables, prisms, box: bounds([...tables, ...elements], 40) }
  }, [place, zoneId, summaries])

  const corners = [
    project(box.x, box.y, 0),
    project(box.x + box.width, box.y, 0),
    project(box.x + box.width, box.y + box.height, 0),
    project(box.x, box.y + box.height, 0),
  ]
  const x0 = Math.min(...corners.map((c) => c.x))
  const y0 = Math.min(...corners.map((c) => c.y)) - 60
  const w = Math.max(...corners.map((c) => c.x)) - x0
  const h = Math.max(...corners.map((c) => c.y)) - y0 + 10
  const rectsAt = (scale: number) =>
    new Map(
      tables.map((t) => {
        const z = t.shape === 'bar' ? 105 : 75
        const c = project(t.x + t.width / 2, t.y + t.height / 2, z)
        // The button takes the middle of the diamond: its corners belong to the neighbors.
        const side = Math.min(t.width, t.height) * scale
        const rect: Rect = {
          left: (c.x - x0) * scale - side * 0.55,
          top: (c.y - y0) * scale - side * 0.4,
          width: side * 1.1,
          height: side * 0.8,
        }
        return [t.id, { ...rect, depth: 50 - (t.x + t.y) / 100 }] as const
      }),
    )
  const fitted = width > 0 ? Math.min(width / w, Math.max(320, window.innerHeight * 0.74) / h) : 0
  const scale = fitted * (fitted > 0 ? roomyScale([...rectsAt(fitted).values()]) : 1)
  const rects = new Map(
    [...rectsAt(scale)].map(([id, r]) => [id, { ...tappable(r), depth: r.depth }] as const),
  )
  return (
    <div ref={frame} className="overflow-auto rounded-xl border border-divider bg-surface">
      {scale > 0 && (
        <section
          aria-label={`Plano isométrico de ${name}`}
          className="relative isolate mx-auto"
          style={{ width: w * scale, height: h * scale }}
        >
          <svg aria-hidden="true" viewBox={`${x0} ${y0} ${w} ${h}`} className="block size-full">
            <path d={path(corners)} fill="var(--surface-2)" stroke="var(--divider)" />
            {prisms.map((p) => (
              <Prism3 key={p.key} p={p} />
            ))}
          </svg>
          <TableTags tables={tables} summaries={summaries} rects={rects} onTap={onTap} />
        </section>
      )}
    </div>
  )
}
