import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { createPortal } from 'react-dom'
import { Icon, type IconName } from './icons'
import { topPanel, watchPanels } from './SidePanel'

// Notices with "Deshacer" (brief §5, rule 5): what is neither destructive nor about money does not
// ask for confirmation; it is done at once and can be undone for a few seconds. Up to three show
// at a time, each with its Deshacer: removing two items in a row does not lose the first one. While
// the finger, the mouse or the focus is on a notice, its time does not run.
//
// `notify` says what was done (✓). `notify.error` says that what was asked did not happen: red, with
// the warning icon, and the screen reader interrupts to read it. It stays longer (it says what to do
// next) and what is done meanwhile does not push it out.

export const TOAST_DURATION_MS = 5000
export const ERROR_DURATION_MS = 10_000
const MAXIMUM = { done: 3, error: 2 }

/**
 * What a notice can lead to besides «Deshacer»: «Ver descuentos» takes you where to fix it, «Abrir»
 * the order that is ready.
 */
export interface ToastAction {
  label: string
  icon?: IconName
  run: () => void
}

interface Toast {
  id: number
  tone: 'done' | 'error'
  text: string
  undo?: () => void
  action?: ToastAction
  /** The panel that was open when it came out: its «Deshacer» is of that panel. */
  panel: object | null
}

/** Shows it; what it returns takes it away before its time, if what it can undo is gone. */
export interface Notify {
  /** It was done. */
  (text: string, undo?: () => void, action?: ToastAction): () => void
  /** It was not done: it failed, or it cannot be done now. */
  error: (text: string, action?: ToastAction) => () => void
}

const ToastContext = createContext<Notify | null>(null)

/** `notify("Quitaste Aperol Spritz", () => addItBack())`. */
export function useNotify(): Notify {
  const notify = useContext(ToastContext)
  if (!notify) throw new Error('useNotify necesita <ToastProvider> más arriba')
  return notify
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const [alerts, setAlerts] = useState<Toast[]>([])
  const next = useRef(0)
  const [top, setTop] = useState(topPanel)
  useEffect(() => watchPanels(setTop), [])

  const remove = useCallback((id: number) => setAlerts((a) => a.filter((x) => x.id !== id)), [])
  const notify = useMemo<Notify>(() => {
    const show = (data: Omit<Toast, 'id' | 'panel'>) => {
      const toast = { ...data, panel: topPanel() }
      next.current += 1
      const id = next.current
      setAlerts((a) => {
        const same = [...a.filter((x) => x.tone === toast.tone), { ...toast, id }]
        const kept = same.slice(-MAXIMUM[toast.tone])
        return [...a.filter((x) => x.tone !== toast.tone), ...kept]
      })
      return () => remove(id)
    }
    return Object.assign(
      (text: string, undo?: () => void, action?: ToastAction) =>
        show({ tone: 'done', text, undo, action }),
      { error: (text: string, action?: ToastAction) => show({ tone: 'error', text, action }) },
    )
  }, [remove])
  const cards = (tone: Toast['tone']) =>
    alerts
      .filter((a) => a.tone === tone)
      .map((a) => <ToastCard key={a.id} alert={a} top={top} onFinish={() => remove(a.id)} />)

  // On the phone, above the bottom bar (Pedido · Enviar), also when it has two rows: it never
  // covers it. On tablet and register, at the bottom left, next to the sidebar: far from the order
  // panel and its Enviar, on the right.
  // Errors are out of the polite region: each one is an alert, and inside it would be read twice.
  const notices = (
    <div className="pointer-events-none fixed inset-x-0 bottom-(--toast-bottom) z-50 flex flex-col items-center gap-2 px-4 md:right-auto md:bottom-4 md:left-24 md:items-start md:px-0 lg:left-72">
      <div aria-live="polite" className="flex w-full flex-col items-center gap-2 md:items-start">
        {cards('done')}
      </div>
      {cards('error')}
    </div>
  )

  return (
    <ToastContext.Provider value={notify}>
      {children}
      {/* Outside #root: an open side panel makes it inert, and a charge that fails with the panel
          open would not be read aloud. */}
      {typeof document === 'undefined' ? notices : createPortal(notices, document.body)}
    </ToastContext.Provider>
  )
}

/**
 * With a panel open (`top`), a notice is read but what acts behind it waits: a button that leads to
 * another screen would leave the panel without asking about what was not saved, and only the
 * «Deshacer» of something done in that same panel is of that panel.
 */
function ToastCard({
  alert,
  top,
  onFinish,
}: {
  alert: Toast
  top: object | null
  onFinish: () => void
}) {
  const [paused, setPaused] = useState(false)
  const failed = alert.tone === 'error'
  const duration = failed ? ERROR_DURATION_MS : TOAST_DURATION_MS
  const remaining = useRef(duration)
  const finish = useRef(onFinish)
  finish.current = onFinish

  useEffect(() => {
    if (paused) return
    const start = Date.now()
    const t = setTimeout(() => finish.current(), remaining.current)
    return () => {
      clearTimeout(t)
      remaining.current -= Date.now() - start
    }
  }, [paused])

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: it only pauses the timer; not a control
    <div
      role={failed ? 'alert' : undefined}
      className={`pointer-events-auto relative flex w-full max-w-md items-center gap-3 overflow-hidden rounded-xl py-2 pr-2 pl-4 shadow-xl ${failed ? 'bg-alert-strong text-white' : 'bg-neutral-text text-surface'}`}
      onPointerEnter={() => setPaused(true)}
      onPointerLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={() => setPaused(false)}
    >
      <Icon name={failed ? 'warning' : 'check'} className="shrink-0" />
      <span className="flex-1">{alert.text}</span>
      {alert.action && !top && (
        <button
          type="button"
          className="inline-flex min-h-12 items-center gap-2 rounded-lg px-3 font-semibold hover:bg-white/10 focus-visible:outline-3 focus-visible:outline-current"
          onClick={() => {
            alert.action?.run()
            onFinish()
          }}
        >
          {alert.action.icon && <Icon name={alert.action.icon} />}
          {alert.action.label}
        </button>
      )}
      {alert.undo && (!top || alert.panel === top) && (
        <button
          type="button"
          className="inline-flex min-h-12 items-center gap-2 rounded-lg px-3 font-semibold hover:bg-white/10 focus-visible:outline-3 focus-visible:outline-current"
          onClick={() => {
            alert.undo?.()
            onFinish()
          }}
        >
          <Icon name="undo" />
          Deshacer
        </button>
      )}
      <span
        className={`notice-timer absolute bottom-0 left-0 h-1 ${failed ? 'bg-white/60' : 'bg-action-strong'}`}
        style={{
          animationDuration: `${duration}ms`,
          animationPlayState: paused ? 'paused' : 'running',
        }}
      />
    </div>
  )
}
