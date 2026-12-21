import type { KeyboardEvent, ReactNode } from 'react'
import { Icon } from './icons'

// Tabs that change what a screen shows («Productos · Grupos de opciones · Categorías», «Personas ·
// Roles»), marked as tabs for the screen reader (review of 1.11b): a `tablist` of `tab`s with
// `aria-selected`, and the content in a `tabpanel` named by its tab. The arrows, Home and End move
// between them and choose (automatic activation). They look like the pills of `Option`: the chosen
// one shows by its color, its ✓ and its border, never by color alone (brief §5, rule 11).

const STEP: Record<string, number> = { ArrowRight: 1, ArrowLeft: -1 }

export interface TabItem<T extends string> {
  key: T
  name: ReactNode
}

const tabId = (base: string, key: string) => `${base}-tab-${key}`
const panelId = (base: string) => `${base}-panel`

export function Tabs<T extends string>({
  label,
  tabs,
  selected,
  onSelect,
  idBase,
  className = '',
}: {
  label: string
  tabs: readonly TabItem<T>[]
  selected: T
  onSelect: (key: T) => void
  /** A unique base (`useId`) shared with its `TabPanel`. */
  idBase: string
  className?: string
}) {
  const move = (e: KeyboardEvent<HTMLDivElement>) => {
    // With a modifier the keys are the browser's or the system's (Alt+← is «atrás»).
    if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return
    const at = tabs.findIndex((t) => t.key === selected)
    const next =
      e.key === 'Home'
        ? 0
        : e.key === 'End'
          ? tabs.length - 1
          : STEP[e.key] === undefined
            ? null
            : (at + (STEP[e.key] ?? 0) + tabs.length) % tabs.length
    if (next === null || at < 0) return
    e.preventDefault()
    const key = tabs[next]?.key
    if (key === undefined) return
    onSelect(key)
    e.currentTarget.querySelectorAll<HTMLElement>('[role="tab"]')[next]?.focus()
  }
  return (
    <div role="tablist" aria-label={label} onKeyDown={move} className={`min-w-0 ${className}`}>
      {tabs.map((t) => {
        const on = t.key === selected
        return (
          <button
            key={t.key}
            type="button"
            role="tab"
            id={tabId(idBase, t.key)}
            aria-selected={on}
            aria-controls={on ? panelId(idBase) : undefined}
            tabIndex={on ? 0 : -1}
            onClick={() => onSelect(t.key)}
            className={`inline-flex min-h-12 min-w-12 shrink-0 items-center gap-2 rounded-full border-2 px-4 font-semibold transition focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-focus ${
              on
                ? 'border-action-strong bg-action-strong text-white'
                : 'border-border bg-surface text-foreground'
            }`}
          >
            {on && <Icon name="check" />}
            {t.name}
          </button>
        )
      })}
    </div>
  )
}

/** What the chosen tab shows, named by it. */
export function TabPanel({
  idBase,
  selected,
  className,
  children,
}: {
  idBase: string
  selected: string
  className?: string
  children: ReactNode
}) {
  return (
    <div
      role="tabpanel"
      id={panelId(idBase)}
      aria-labelledby={tabId(idBase, selected)}
      className={className}
    >
      {children}
    </div>
  )
}
