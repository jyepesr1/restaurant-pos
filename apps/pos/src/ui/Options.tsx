import type { KeyboardEvent, ReactNode } from 'react'
import { Icon, type IconName } from './icons'

// Options chosen by tapping (category, payment method, who an item is for). The chosen one shows
// by its color and also by the ✓ and the border: never by color alone (brief §5, rule 11).
// By default each option is a toggle button (`aria-pressed`), as the screens that filter use them.
// A group where exactly one is chosen («Rol», «Cómo entra») is a `radiogroup` of `radio` options:
// `<Group single>` with `<Option radio>`, and the arrows move between them.

const NEXT: Record<string, number> = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }

/** In a single-choice group, the arrows go to the next or previous option and choose it. */
export function moveInRadioGroup(e: KeyboardEvent<HTMLElement>) {
  const step = NEXT[e.key]
  if (step === undefined) return
  const radios = [
    ...e.currentTarget.querySelectorAll<HTMLElement>('[role="radio"]:not([disabled])'),
  ]
  const at = radios.indexOf(document.activeElement as HTMLElement)
  if (at < 0 || radios.length === 0) return
  e.preventDefault()
  const next = radios[(at + step + radios.length) % radios.length]
  next?.focus()
  next?.click()
}

/** A group of options with its name for the screen reader; `single`: exactly one is chosen. */
export function Group({
  label,
  single = false,
  className = '',
  children,
}: {
  label: string
  single?: boolean
  className?: string
  children: ReactNode
}) {
  if (single)
    return (
      <div
        role="radiogroup"
        aria-label={label}
        onKeyDown={moveInRadioGroup}
        className={`min-w-0 ${className}`}
      >
        {children}
      </div>
    )
  return (
    <fieldset className={`m-0 min-w-0 border-0 p-0 ${className}`}>
      <legend className="sr-only">{label}</legend>
      {children}
    </fieldset>
  )
}

export function Option({
  selected,
  onChoose,
  shape = 'pastilla',
  icon,
  detail,
  label,
  disabled = false,
  describedBy,
  radio = false,
  children,
}: {
  selected: boolean
  onChoose: () => void
  /** Pill (filters), card (options with a price) or tile (an icon over its name: how it is paid). */
  shape?: 'pastilla' | 'card' | 'tile'
  /** Only in a tile. */
  icon?: IconName
  detail?: string
  /** Name for the screen reader if the visible text is not enough. */
  label?: string
  /** Shown but not available; `describedBy` points to the text that says why. */
  disabled?: boolean
  describedBy?: string
  /** One of a `<Group single>`: a radio (`aria-checked`) instead of a toggle (`aria-pressed`). */
  radio?: boolean
  children: ReactNode
}) {
  const base =
    'inline-flex shrink-0 items-center gap-2 border font-medium transition focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-focus'
  const color = selected
    ? 'border-action-strong bg-action-soft text-action-text ring-1 ring-action-strong ring-inset'
    : 'border-line bg-surface text-foreground hover:bg-surface-2'
  const size =
    shape === 'pastilla'
      ? 'min-h-12 min-w-12 justify-center rounded-lg px-4'
      : 'min-h-14 w-full rounded-lg px-3 py-2 text-left'
  if (shape === 'tile')
    return (
      <button
        type="button"
        {...(radio ? { role: 'radio', 'aria-checked': selected } : { 'aria-pressed': selected })}
        aria-label={label}
        aria-describedby={describedBy}
        disabled={disabled}
        onClick={onChoose}
        className={`${base} ${color} relative min-h-20 min-w-0 flex-col justify-center gap-1.5 rounded-lg px-1.5 py-2.5 text-center text-sm disabled:border-dashed disabled:opacity-45`}
      >
        {selected && <Icon name="check" className="absolute top-1.5 right-1.5 size-4" />}
        {icon && <Icon name={icon} className="size-6" />}
        <span className="flex max-w-full flex-col leading-tight">
          <span className="break-words hyphens-auto">{children}</span>
          {detail && <span className="figures font-normal text-muted">{detail}</span>}
        </span>
      </button>
    )
  return (
    <button
      type="button"
      {...(radio ? { role: 'radio', 'aria-checked': selected } : { 'aria-pressed': selected })}
      aria-label={label}
      aria-describedby={describedBy}
      disabled={disabled}
      onClick={onChoose}
      className={`${base} ${color} ${size} disabled:border-dashed disabled:opacity-45`}
    >
      {selected && <Icon name="check" />}
      <span className="flex flex-1 flex-col">
        <span>{children}</span>
        {detail && <span className="figures text-sm font-normal">{detail}</span>}
      </span>
    </button>
  )
}

/**
 * A filter that reads as a text tab with its count («Pizzas 12»), underlined when chosen: the menu's
 * categories. Still a toggle for the screen reader (`aria-pressed`), as it filters the same list.
 */
export function TabOption({
  selected,
  onChoose,
  count,
  children,
}: {
  selected: boolean
  onChoose: () => void
  count?: number
  children: ReactNode
}) {
  return (
    <button
      type="button"
      aria-pressed={selected}
      onClick={onChoose}
      className={`${tabClass(selected)} -mb-px`}
    >
      {children}
      {count !== undefined && <TabCount selected={selected}>{count}</TabCount>}
    </button>
  )
}

/** The look of a text tab, shared with `Tabs`: the chosen one by its color, weight and underline. */
export const tabClass = (selected: boolean) =>
  `inline-flex min-h-12 min-w-12 shrink-0 items-center justify-center gap-2 border-b-2 px-3 whitespace-nowrap transition-colors focus-visible:outline-3 focus-visible:-outline-offset-3 focus-visible:outline-focus ${
    selected
      ? 'border-action-strong font-semibold text-action-text'
      : 'border-transparent font-medium text-foreground hover:border-line'
  }`

export function TabCount({ selected, children }: { selected: boolean; children: ReactNode }) {
  return (
    <span className={`figures text-sm font-normal ${selected ? 'text-action-text' : 'text-muted'}`}>
      {children}
    </span>
  )
}
