import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { bounds } from '../../floor/floor-plan'
import { type FloorPlace, kitchenLate, STATUSES, type TableSummary } from '../../floor/TablesView'
import { Button } from '../../ui/Button'
import { Icon } from '../../ui/icons'
import { useTheme } from '../../ui/theme'
import type { RoomScene, TableLook, View } from './scene'
import { TableTags } from './TableTags'

// The plan in 3D (mockup). The 2D plan (`fallback`) shows from the first moment and stays if the
// device cannot draw in 3D: Three.js comes in a file of its own, loaded afterwards.

type Table = FloorPlace['tables'][number]

const ZOOMS = [1, 1.5, 2.2]
/** A quarter turn: seen from a corner, the 48 px targets of neighboring tables would overlap. */
const STEP = Math.PI / 2
const SIDE = Math.PI / 2
const calm = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches

/** The tables merged on this zone's plan, each with its main one. */
export function joinsOf(tables: readonly Table[], summaries: ReadonlyMap<string, TableSummary>) {
  return tables.flatMap((t) => {
    const group = summaries.get(t.id)?.orders.find((o) => o.status.mergedTables.includes(t.id))
    const main = tables.find((x) => x.id === group?.status.tableId)
    return main ? [[main.id, t.id] as const] : []
  })
}

export function Floor3D({
  place,
  zoneId,
  name,
  summaries,
  onTap,
  fallback,
  evenIfSlow = false,
}: {
  place: FloorPlace
  zoneId: string
  name: string
  summaries: ReadonlyMap<string, TableSummary>
  onTap: (t: Table) => void
  fallback: ReactNode
  /** To try it on a computer without a graphics chip. */
  evenIfSlow?: boolean
}) {
  const { dark } = useTheme()
  const frame = useRef<HTMLDivElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const scene = useRef<RoomScene | null>(null)
  const lastDraw = useRef(0)
  /** The first frame decides whether this device stays in 3D. */
  const measured = useRef(false)
  const [state, setState] = useState<'loading' | 'ready' | 'failed'>('loading')
  const [view, setView] = useState<View | null>(null)
  const [width, setWidth] = useState(0)
  const [turn, setTurn] = useState(0)
  const [zoom, setZoom] = useState(0)
  /** The angle on view right now: during a turn it goes from one step to the next. */
  const yaw = useRef(0)
  /** Whether this screen starts from the side: a wide room on an upright phone fits better. */
  const [sideways, setSideways] = useState(false)

  useEffect(() => {
    let gone = false
    let made: RoomScene | null = null
    const lost = () => setState('failed')
    const element = canvas.current
    import('./scene')
      .then(({ RoomScene }) => {
        if (gone || !element) return
        made = new RoomScene(element, { evenIfSlow })
        scene.current = made
        element.addEventListener('webglcontextlost', lost)
        setState('ready')
      })
      .catch(() => {
        if (!gone) setState('failed')
      })
    return () => {
      gone = true
      element?.removeEventListener('webglcontextlost', lost)
      made?.dispose()
      scene.current = null
    }
  }, [evenIfSlow])

  useEffect(() => {
    const el = frame.current
    if (!el) return
    const measure = () => setWidth(el.clientWidth)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  const room = useMemo(() => {
    const tables = place.tables.filter((t) => t.zoneId === zoneId)
    const elements = place.elements.filter((e) => e.zoneId === zoneId)
    const looks = new Map<string, TableLook>()
    for (const t of tables) {
      const summary = summaries.get(t.id)
      if (!summary) continue
      looks.set(t.id, {
        summary,
        tone: STATUSES[summary.status].tone,
        ring: kitchenLate(summary)
          ? summary.delay === 'very_late'
            ? 'warning'
            : 'progress'
          : null,
      })
    }
    return {
      tables,
      elements,
      box: bounds([...tables, ...elements], elements.some((e) => e.type === 'wall') ? 6 : 55),
      looks,
      joins: joinsOf(tables, summaries),
      dark,
    }
  }, [place, zoneId, summaries, dark])

  const paint = useCallback(() => {
    const s = scene.current
    if (!s || width === 0) return
    const k = ZOOMS[zoom] ?? 1
    // On a wide screen the whole room is seen at once; on a phone it takes the width.
    const tallest = Math.max(320, window.innerHeight * 0.74)
    const start = performance.now()
    // The angle is the phone's or the computer's by its screen, not by how close it looks.
    const next = s.view(room, { width, height: tallest }, yaw.current, k)
    s.draw(room, window.devicePixelRatio)
    if (!measured.current) {
      measured.current = true
      if (!evenIfSlow && s.tooSlow()) {
        setState('failed')
        return
      }
    }
    lastDraw.current = performance.now() - start
    setView(next)
    const el = canvas.current
    if (el) {
      // For measuring the mockup: how much a frame costs.
      el.dataset.ms = lastDraw.current.toFixed(1)
      el.dataset.calls = String(s.stats.calls)
      el.dataset.triangles = String(s.stats.triangles)
    }
  }, [room, width, zoom, evenIfSlow])

  useEffect(() => {
    const s = scene.current
    if (state !== 'ready' || !s || width === 0) return
    const size = { width, height: Math.max(320, window.innerHeight * 0.74) }
    // Seen from the front unless from the side much less is left out of the screen.
    const side = width < 600 && s.view(room, size, 0).width > 1.15 * s.view(room, size, SIDE).width
    setSideways(side)
  }, [state, room, width])

  const target = turn * STEP + (sideways ? SIDE : 0)
  useEffect(() => {
    if (state !== 'ready') return
    const from = yaw.current
    // Turning is animated only if the device keeps up and the person did not ask for less motion.
    if (from === target || calm() || lastDraw.current > 24) {
      yaw.current = target
      paint()
      return
    }
    const start = performance.now()
    let request = 0
    const step = (now: number) => {
      const t = Math.min(1, Math.max(0, (now - start) / 320))
      yaw.current = t === 1 ? target : from + (target - from) * (1 - (1 - t) ** 3)
      paint()
      if (t < 1) request = requestAnimationFrame(step)
    }
    request = requestAnimationFrame(step)
    return () => cancelAnimationFrame(request)
  }, [state, target, paint])

  // Getting closer keeps what was in the middle.
  const closer = (next: number) => {
    const el = frame.current
    const k = (ZOOMS[next] ?? 1) / (ZOOMS[zoom] ?? 1)
    const middle = el && {
      x: (el.scrollLeft + el.clientWidth / 2) * k,
      y: (el.scrollTop + el.clientHeight / 2) * k,
    }
    setZoom(next)
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        if (el && middle) el.scrollTo(middle.x - el.clientWidth / 2, middle.y - el.clientHeight / 2)
      }),
    )
  }

  const texts = room.elements.filter((e) => e.type === 'text')
  const ready = state === 'ready' && view !== null
  return (
    <div className="flex flex-col gap-2">
      {!ready && fallback}
      <div
        ref={frame}
        className={`relative overflow-auto rounded-xl border border-divider bg-surface ${ready ? '' : 'h-0 border-0'}`}
        style={ready && zoom > 0 ? { height: 'min(74vh, 640px)' } : undefined}
      >
        <section
          aria-label={`Plano en 3D de ${name}`}
          className="relative isolate mx-auto"
          style={view ? { width: view.width, height: view.height } : undefined}
        >
          <div aria-hidden="true" className="size-full">
            <canvas ref={canvas} className="block size-full" />
          </div>
          {ready &&
            texts.map((e) => {
              const p = view.texts.get(e.id)
              return (
                p && (
                  <span
                    key={e.id}
                    aria-hidden="true"
                    className="pointer-events-none absolute -translate-x-1/2 -translate-y-1/2 rounded-md bg-surface/80 px-1.5 text-sm font-medium text-foreground"
                    style={{ left: p.x, top: p.y }}
                  >
                    {e.text}
                  </span>
                )
              )
            })}
          {ready && (
            <TableTags
              tables={room.tables}
              summaries={summaries}
              rects={view.rects}
              onTap={onTap}
            />
          )}
        </section>
      </div>
      {ready && (
        <div className="flex flex-wrap items-center gap-2">
          <Button icon="undo" aria-label="Girar a la izquierda" onClick={() => setTurn(turn - 1)} />
          <Button aria-label="Girar a la derecha" onClick={() => setTurn(turn + 1)}>
            <Icon name="undo" className="-scale-x-100" />
          </Button>
          <Button
            icon="minus"
            aria-label="Alejar"
            disabled={zoom === 0}
            onClick={() => closer(zoom - 1)}
          />
          <Button
            icon="more"
            aria-label="Acercar"
            disabled={zoom === ZOOMS.length - 1}
            onClick={() => closer(zoom + 1)}
          />
          {(turn % 4 !== 0 || zoom > 0) && (
            <Button
              onClick={() => {
                // The short way back to the front.
                setTurn(Math.round(turn / 4) * 4)
                closer(0)
              }}
            >
              Vista inicial
            </Button>
          )}
        </div>
      )}
      {state === 'failed' && (
        <p className="text-sm text-muted">
          Este equipo no puede dibujar el plano en 3D: se muestra el plano de siempre.
        </p>
      )}
    </div>
  )
}
