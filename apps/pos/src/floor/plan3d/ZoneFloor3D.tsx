import {
  type ComponentProps,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react'
import { Button } from '../../ui/Button'
import { Icon } from '../../ui/icons'
import { Group } from '../../ui/Options'
import { useTheme } from '../../ui/theme'
import {
  type FloorPlace,
  type FloorViewKind,
  type TableSummary,
  ZoneFloorPlan,
} from '../TablesView'
import {
  cannotDraw3D,
  type Drawing,
  giveBack,
  giveUp3D,
  makeDrawing,
  takeKept,
  watchCannotDraw3D,
} from './kept'
import { type RoomInput, roomOf } from './room'
import type { View } from './scene'
import { TableTags } from './TableTags'

// A zone's plan in 3D (ADR-025): for the waiter's «Salón», the owner's panel and the editor's
// preview. The 2D plan shows from the first moment and stays if the device cannot draw in 3D.
// The drawing is only decoration: the tables are real buttons over it (`TableTags`).

type Table = FloorPlace['tables'][number]

const ZOOMS = [1, 1.5, 2.2]
/** A quarter turn: seen from a corner, the 48 px targets of neighboring tables would overlap. */
const STEP = Math.PI / 2
const PHONE_WIDTH = 600
/** After the 3D plan takes the 2D one's place, a tap already on its way hits nothing. */
const SWAP_MS = 350
const calm = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches

/** How each zone was being looked at: coming back from an order finds it the same. */
const lastLooks = new Map<string, { turn: number; zoom: number; left: number; top: number }>()

export const useCannotDraw3D = () =>
  useSyncExternalStore(watchCannotDraw3D, cannotDraw3D, () => false)

/**
 * How the floor is seen until the person chooses: on a phone the list, which says everything at a
 * glance; on a wider screen the plan in 3D, or in 2D if this device turns out not to draw it.
 */
export function useUsualFloorView(): FloorViewKind {
  const unable = useCannotDraw3D()
  const [wide] = useState(() => typeof window === 'undefined' || window.innerWidth >= 768)
  return !wide ? 'list' : unable ? 'floorPlan' : '3d'
}

interface Props {
  catalog: FloorPlace
  zoneId: string
  name: string
  summaries: Map<string, TableSummary>
  onTap: (t: Table) => void
  /** To try it on a computer without a graphics chip (mockup). */
  evenIfSlow?: boolean
}

export function ZoneFloor3D(props: Props) {
  // Each zone keeps its own angle and zoom.
  return <Zone key={props.zoneId} {...props} />
}

/** The same object while what it says does not change: only a real change draws the room again. */
function useSame<T>(value: T): T {
  const kept = useRef({ value, text: '' })
  const text = JSON.stringify(value)
  if (kept.current.text !== text) kept.current = { value, text }
  return kept.current.value
}

function Zone({ catalog, zoneId, name, summaries, onTap, evenIfSlow = false }: Props) {
  const { dark } = useTheme()
  const unable = useCannotDraw3D()
  const frame = useRef<HTMLDivElement>(null)
  const [drawing, setDrawing] = useState<Drawing | null>(null)
  const [missing, setMissing] = useState(false)
  /** «Intentar de nuevo»: each one asks for the file again. */
  const [attempt, setAttempt] = useState(0)
  const [view, setView] = useState<View | null>(null)
  const [size, setSize] = useState({ width: 0, height: 0 })
  const [turn, setTurn] = useState(() => lastLooks.get(zoneId)?.turn ?? 0)
  const [zoom, setZoom] = useState(() => lastLooks.get(zoneId)?.zoom ?? 0)
  /** The angle on view right now: during a turn it goes from one step to the next. */
  const yaw = useRef<number | null>(null)
  const lastDraw = useRef(0)
  const swappedAt = useRef<number | null>(null)
  const room = useSame<RoomInput>(roomOf(catalog, zoneId, summaries, dark))

  // The scene of the previous screen, or a new one; when the system takes the graphics chip away
  // (a phone does it to an app in the background), another one.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `attempt` is what asks for it again
  useLayoutEffect(() => {
    let gone = false
    let mine: Drawing | null = null
    let losses: number[] = []
    const lost = () => {
      if (!mine) return
      mine.canvas.removeEventListener('webglcontextlost', lost)
      mine.scene.dispose()
      mine.canvas.remove()
      mine = null
      setDrawing(null)
      setView(null)
      losses = [...losses.filter((at) => at > Date.now() - 60_000), Date.now()]
      if (losses.length > 3) giveUp3D()
      else if (document.hidden)
        document.addEventListener('visibilitychange', () => void make(), { once: true })
      else void make()
    }
    const use = (d: Drawing) => {
      mine = d
      d.canvas.addEventListener('webglcontextlost', lost)
      setDrawing(d)
    }
    const make = async () => {
      if (gone || cannotDraw3D()) return
      try {
        const made = await makeDrawing(evenIfSlow)
        if (!made) return
        if (gone) giveBack(made)
        else {
          swappedAt.current = performance.now()
          use(made)
        }
      } catch {
        // The file did not arrive (the hub was restarting, or the app was updated meanwhile).
        if (!gone) setMissing(true)
      }
    }
    const kept = cannotDraw3D() ? null : takeKept()
    if (kept) use(kept)
    else void make()
    return () => {
      gone = true
      if (!mine) return
      mine.canvas.removeEventListener('webglcontextlost', lost)
      giveBack(mine)
    }
  }, [evenIfSlow, attempt])

  useLayoutEffect(() => {
    const el = frame.current
    if (!el) return
    const measure = () =>
      setSize((before) => {
        const width = el.clientWidth
        // On a wide screen the whole room is seen at once; on a phone it takes the width.
        const height = Math.max(320, window.innerHeight * 0.74)
        // A phone's address bar comes and goes while scrolling: that does not draw it again.
        return before.width === width && Math.abs(before.height - height) < 90
          ? before
          : { width, height }
      })
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    window.addEventListener('resize', measure)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', measure)
    }
  }, [])

  const paint = useCallback(
    (d: Drawing) => {
      const start = performance.now()
      const next = d.scene.view(room, size, yaw.current ?? 0, ZOOMS[zoom])
      d.scene.draw(room, window.devicePixelRatio)
      if (!d.timed) {
        d.timed = true
        if (!evenIfSlow && d.scene.tooSlow()) {
          giveUp3D()
          return
        }
      }
      lastDraw.current = performance.now() - start
      setView(next)
    },
    [room, size, zoom, evenIfSlow],
  )

  useLayoutEffect(() => {
    if (!drawing || unable || size.width === 0) return
    // Seen from the front, unless on a phone much less is left out of the screen from the side.
    const wide = (angle: number) => drawing.scene.view(room, size, angle).width
    const sideways = size.width < PHONE_WIDTH && wide(0) > 1.15 * wide(STEP)
    const target = (turn + (sideways ? 1 : 0)) * STEP
    const from = yaw.current
    // Turning is animated only if the device keeps up and nobody asked for less motion.
    if (from === null || from === target || calm() || lastDraw.current > 24) {
      yaw.current = target
      paint(drawing)
      return
    }
    const start = performance.now()
    let request = 0
    const step = (now: number) => {
      const t = Math.min(1, Math.max(0, (now - start) / 320))
      yaw.current = t === 1 ? target : from + (target - from) * (1 - (1 - t) ** 3)
      paint(drawing)
      if (t < 1) request = requestAnimationFrame(step)
    }
    request = requestAnimationFrame(step)
    return () => cancelAnimationFrame(request)
  }, [drawing, unable, room, size, turn, paint])

  const ready = drawing !== null && view !== null && !unable
  // Coming back finds it where it was; leaving keeps where it is.
  const look = useRef({ turn, zoom })
  look.current = { turn, zoom }
  useLayoutEffect(() => {
    const el = frame.current
    if (!ready || !el) return
    const last = lastLooks.get(zoneId)
    if (last) el.scrollTo(last.left, last.top)
    return () => {
      lastLooks.set(zoneId, { ...look.current, left: el.scrollLeft, top: el.scrollTop })
    }
  }, [ready, zoneId])

  // Getting closer keeps what was in the middle.
  const middle = useRef<{ x: number; y: number } | null>(null)
  const closer = (next: number) => {
    const el = frame.current
    if (el && view)
      middle.current = {
        x: (el.scrollLeft + el.clientWidth / 2) / view.width,
        y: (el.scrollTop + el.clientHeight / 2) / view.height,
      }
    setZoom(next)
  }
  useEffect(() => {
    const el = frame.current
    const m = middle.current
    if (!el || !m || !view) return
    middle.current = null
    el.scrollTo(m.x * view.width - el.clientWidth / 2, m.y * view.height - el.clientHeight / 2)
  }, [view])

  const canvas = drawing?.canvas
  const host = useCallback(
    (el: HTMLDivElement | null) => {
      if (el && canvas) el.append(canvas)
    },
    [canvas],
  )
  const tap = (t: Table) => {
    if (swappedAt.current !== null && performance.now() - swappedAt.current < SWAP_MS) return
    onTap(t)
  }

  return (
    <div className="flex flex-col gap-2">
      {!ready && (
        <ZoneFloorPlan
          catalog={catalog}
          zoneId={zoneId}
          name={name}
          summaries={summaries}
          onTap={onTap}
        />
      )}
      <div
        ref={frame}
        className={
          ready ? 'relative overflow-auto rounded-xl border border-divider bg-surface' : 'h-0'
        }
        style={ready && zoom > 0 ? { height: 'min(74vh, 640px)' } : undefined}
      >
        {ready && (
          <section
            aria-label={`Plano en 3D de ${name}`}
            className="relative isolate mx-auto"
            style={{ width: view.width, height: view.height }}
          >
            <div ref={host} aria-hidden="true" className="size-full" />
            {room.elements
              .filter((e) => e.type === 'text')
              .map((e) => {
                const p = view.texts.get(e.id)
                return (
                  p && (
                    <span
                      key={e.id}
                      className="pointer-events-none absolute -translate-x-1/2 -translate-y-1/2 rounded-md bg-surface/80 px-1.5 text-sm font-medium text-foreground"
                      style={{ left: p.x, top: p.y }}
                    >
                      {e.text}
                    </span>
                  )
                )
              })}
            <TableTags
              tables={room.tables}
              summaries={summaries}
              rects={view.rects}
              drawing={view}
              onTap={tap}
            />
          </section>
        )}
      </div>
      {ready && (
        <div className="flex flex-wrap items-center gap-2">
          <Group label="Girar el plano" className="flex items-center gap-2">
            <span aria-hidden="true" className="text-sm font-medium text-muted">
              Girar
            </span>
            <Button
              icon="turn"
              aria-label="Girar a la izquierda"
              onClick={() => setTurn(turn - 1)}
            />
            <Button aria-label="Girar a la derecha" onClick={() => setTurn(turn + 1)}>
              <Icon name="turn" className="-scale-x-100" />
            </Button>
          </Group>
          <Group label="Acercar el plano" className="ml-2 flex items-center gap-2">
            <span aria-hidden="true" className="text-sm font-medium text-muted">
              Acercar
            </span>
            <SoftButton
              icon="minus"
              aria-label="Alejar"
              off={zoom === 0}
              onClick={() => closer(zoom - 1)}
            />
            <SoftButton
              icon="more"
              aria-label="Acercar"
              off={zoom === ZOOMS.length - 1}
              onClick={() => closer(zoom + 1)}
            />
          </Group>
          <SoftButton
            off={turn % 4 === 0 && zoom === 0}
            onClick={() => {
              // The short way back to the front.
              setTurn(Math.round(turn / 4) * 4)
              closer(0)
            }}
          >
            Vista inicial
          </SoftButton>
          {view.width > size.width + 8 && (
            <span className="text-sm text-muted">Desliza el plano para ver el resto.</span>
          )}
        </div>
      )}
      {unable && (
        <p className="text-sm text-muted">
          Este equipo no puede dibujar el plano en 3D: se muestra el plano de siempre.
        </p>
      )}
      {missing && !unable && (
        <div className="flex flex-wrap items-center gap-3">
          <p className="text-sm text-muted">
            No se pudo cargar el plano en 3D: se muestra el plano de siempre.
          </p>
          {/* After an update the file has another name: only the page, read again, knows it. */}
          {attempt > 0 ? (
            <Button onClick={() => window.location.reload()}>Recargar la página</Button>
          ) : (
            <Button
              onClick={() => {
                setMissing(false)
                setAttempt(attempt + 1)
              }}
            >
              Intentar de nuevo
            </Button>
          )}
        </div>
      )}
    </div>
  )
}

/** A button that does nothing right now, without taking the keyboard's focus away from it. */
function SoftButton({
  off,
  onClick,
  ...props
}: Omit<ComponentProps<typeof Button>, 'onClick'> & { off: boolean; onClick: () => void }) {
  return (
    <Button
      {...props}
      aria-disabled={off}
      className={off ? 'opacity-45' : ''}
      onClick={() => !off && onClick()}
    />
  )
}
