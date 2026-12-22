import { type ReactNode, useEffect, useId, useRef } from 'react'
import { createPortal } from 'react-dom'
import { Button } from './Button'

// Side panel (brief §5, rule 2: modifiers go in a panel, not in cascading windows). On the phone
// it slides up from the bottom and is reachable with the thumb; on tablet and register it comes in
// from the right and keeps the order visible. It closes with Escape, the X or by tapping outside.
//
// It is truly modal: while open, the page behind is inert (it gets no focus or taps, the screen
// reader does not read it) and it does not scroll.

// A panel can sit on top of another (the order and, above it, an item): Escape closes only the
// top one, and the background is released when the last one closes.
const stack: object[] = []
const watchers = new Set<(top: object | null) => void>()
/** The panel on top, or null with none open. */
export const topPanel = (): object | null => stack.at(-1) ?? null
/** Tells each change of the panel on top; what it returns stops it. */
export function watchPanels(watcher: (top: object | null) => void) {
  watchers.add(watcher)
  return () => {
    watchers.delete(watcher)
  }
}
const tellWatchers = () => {
  for (const w of watchers) w(topPanel())
}
/** A second tap this soon after a panel opens was meant for the button that opened it. */
export const DOUBLE_TAP_MS = 500
let previousOverflow = ''

function lockBackground(panel: object) {
  stack.push(panel)
  tellWatchers()
  if (stack.length > 1) return
  document.getElementById('root')?.setAttribute('inert', '')
  previousOverflow = document.body.style.overflow
  document.body.style.overflow = 'hidden'
}

function releaseBackground(panel: object) {
  const i = stack.lastIndexOf(panel)
  if (i >= 0) stack.splice(i, 1)
  tellWatchers()
  if (stack.length > 0) return
  document.getElementById('root')?.removeAttribute('inert')
  document.body.style.overflow = previousOverflow
}

export function SidePanel({
  opened,
  title,
  onClose,
  footer,
  onlyWithButton = false,
  ignoreDoubleTap = false,
  descriptionId,
  locked,
  lockFields = true,
  lockFooter = true,
  children,
}: {
  opened: boolean
  title: string
  onClose: () => void
  /** Actions fixed at the bottom (e.g. "Agregar"). */
  footer?: ReactNode
  /**
   * No X, no Escape and no closing on outside tap: only with a footer button. For what must not
   * be lost, like a PIN that is shown only once.
   */
  onlyWithButton?: boolean
  /** The second tap of a double tap on what opened it does not close it (the charge). */
  ignoreDoubleTap?: boolean
  /** What the screen reader reads on open, besides the title. */
  descriptionId?: string
  /**
   * Why this editor cannot save now (e.g. no internet, task 1.11b): shown just above the footer
   * (in view next to the button that does not save), and every field and footer button is
   * disabled; the X still closes it.
   */
  locked?: ReactNode
  /**
   * Whether `locked` disables the fields and the footer. An editor with its own confirmations
   * (discard changes) or actions that work offline turns one off and disables what saves itself.
   */
  lockFields?: boolean
  lockFooter?: boolean
  children: ReactNode
}) {
  const id = useId()
  const panel = useRef<HTMLDivElement>(null)
  // Callers usually pass a new function on every render: if the effect depended on it, it would
  // run again on every keystroke and the field being typed in would lose focus.
  const close = useRef(onClose)
  close.current = onClose
  const openedAt = useRef(0)
  const onlyRef = useRef(onlyWithButton)
  onlyRef.current = onlyWithButton

  useEffect(() => {
    if (!opened) return
    const previous = document.activeElement as HTMLElement | null
    const panelToken = {}
    lockBackground(panelToken)
    openedAt.current = performance.now()
    panel.current?.focus()
    const onKeystroke = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && stack.at(-1) === panelToken && !onlyRef.current) close.current()
    }
    window.addEventListener('keydown', onKeystroke)
    return () => {
      window.removeEventListener('keydown', onKeystroke)
      releaseBackground(panelToken)
      previous?.focus()
    }
  }, [opened])

  const secondTap = () => ignoreDoubleTap && performance.now() - openedAt.current < DOUBLE_TAP_MS

  if (!opened) return null
  return createPortal(
    <div className="fixed inset-0 z-40">
      {/* Tapping the background closes it; the screen reader already has the panel's X. */}
      <button
        type="button"
        aria-hidden="true"
        tabIndex={-1}
        className="absolute inset-0 bg-black/40"
        onClick={() => {
          if (!onlyWithButton && !secondTap()) close.current()
        }}
      />
      <div
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-labelledby={id}
        aria-describedby={descriptionId}
        tabIndex={-1}
        className="absolute inset-x-0 bottom-0 flex max-h-[88dvh] flex-col rounded-t-2xl bg-surface shadow-2xl outline-none md:inset-y-0 md:right-0 md:left-auto md:max-h-none md:w-[26rem] md:rounded-none"
      >
        <div className="flex items-center justify-between gap-3 border-b border-divider p-3 pl-5">
          <h2 id={id} className="text-lg font-semibold">
            {title}
          </h2>
          {!onlyWithButton && (
            <Button
              variant="ghost"
              icon="close"
              aria-label="Cerrar"
              onClick={(e) => {
                // With a key (`detail` 0) it is never a second tap.
                if (e.detail === 0 || !secondTap()) close.current()
              }}
            />
          )}
        </div>
        <div className="flex-1 overflow-y-auto p-5">
          <fieldset disabled={Boolean(locked) && lockFields} className="m-0 min-w-0 border-0 p-0">
            {children}
          </fieldset>
        </div>
        {locked && <div className="border-t border-divider px-4 pt-3 [&>p]:mb-0">{locked}</div>}
        {footer && (
          <fieldset
            disabled={Boolean(locked) && lockFooter}
            className={`m-0 min-w-0 border-divider p-4 ${locked ? '' : 'border-t'}`}
          >
            {footer}
          </fieldset>
        )}
      </div>
    </div>,
    document.body,
  )
}
