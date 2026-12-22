import type { KeyboardEvent, ReactNode } from 'react'
import { tabClass } from './Options'
import { ScrollRow } from './ScrollRow'

// Tabs that change what a screen shows («Productos · Grupos de opciones · Categorías», «Personas ·
// Roles»), marked as tabs for the screen reader (review of 1.11b): a `tablist` of `tab`s with
// `aria-selected`, and the content in a `tabpanel` named by its tab. The arrows, Home and End move
// between them and choose (automatic activation). They are text tabs: the chosen one shows by its
// color, its weight and its underline, never by color alone (brief §5, rule 11).

const STEP: Record<string, number> = { ArrowRight: 1, ArrowLeft: -1 }

export interface TabItem<T extends string> {
  key: T
  name: ReactNode
}

const tabId = (base: string, key: string) => `${base}-tab-${key}`
const panelId = (base: string) => `${base}-panel`

/** The chosen tab stays in sight when the row scrolls (a phone); only the row moves, not the page. */
const showChosen = (tab: HTMLElement | null) => {
  const row = tab?.closest<HTMLElement>('[role="tablist"]')?.parentElement
  if (!tab || !row) return
  const t = tab.getBoundingClientRect()
  const r = row.getBoundingClientRect()
  if (t.left < r.left) row.scrollLeft -= r.left - t.left + 40
  else if (t.right > r.right) row.scrollLeft += t.right - r.right + 40
}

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
    <div className={`min-w-0 ${className}`}>
      {/* One line that scrolls sideways, with an arrow, when the tabs do not fit (a phone). */}
      <ScrollRow className="-mx-3">
        <div
          role="tablist"
          aria-label={label}
          onKeyDown={move}
          className="flex w-max min-w-full gap-1 border-b border-divider"
        >
          {tabs.map((t) => {
            const on = t.key === selected
            return (
              <button
                key={t.key}
                ref={on ? showChosen : undefined}
                type="button"
                role="tab"
                id={tabId(idBase, t.key)}
                aria-selected={on}
                aria-controls={on ? panelId(idBase) : undefined}
                tabIndex={on ? 0 : -1}
                onClick={() => onSelect(t.key)}
                className={`${tabClass(on)} -mb-px`}
              >
                {t.name}
              </button>
            )
          })}
        </div>
      </ScrollRow>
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
