import type { KeyboardEvent, ReactNode } from 'react'
import { Icon } from './icons'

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
  detail,
  label,
  disabled = false,
  describedBy,
  radio = false,
  children,
}: {
  selected: boolean
  onChoose: () => void
  /** Pill (filters, categories) or card (options with a price). */
  shape?: 'pastilla' | 'card'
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
    'inline-flex shrink-0 items-center gap-2 border-2 font-semibold transition focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-focus'
  const color = selected
    ? 'border-action-strong bg-action-strong text-white'
    : 'border-border bg-surface text-foreground'
  const size =
    shape === 'pastilla'
      ? 'min-h-12 min-w-12 rounded-full px-4'
      : 'min-h-14 w-full rounded-xl px-3 py-2 text-left'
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
