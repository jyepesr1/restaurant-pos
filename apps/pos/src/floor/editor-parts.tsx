import { type ReactNode, useEffect, useId, useRef, useState } from 'react'
import { Button } from '../ui/Button'
import { fieldClass } from '../ui/field'
import { Label } from '../ui/Label'
import { readPesos } from './drafts'

// What the editors of the menu and of the inventory share: the rows of a list, the fields and the
// footer of a sheet, and asking before throwing changes away.

export function Row({
  title,
  detail,
  trailing,
  mark,
  archived,
  onTap,
}: {
  title: string
  detail?: string
  trailing?: string
  /** A label for what needs a look («Bajo el mínimo»). */
  mark?: ReactNode
  archived: boolean
  onTap: () => void
}) {
  return (
    <li>
      <button
        type="button"
        onClick={onTap}
        className="flex min-h-14 w-full items-center gap-3 border-b border-divider px-3 py-2 text-left hover:bg-surface-2 focus-visible:outline-3 focus-visible:outline-focus"
      >
        <span className="flex-1">
          <span className="font-semibold">{title}</span>
          {detail && <span className="block text-sm text-muted">{detail}</span>}
        </span>
        {mark}
        {archived && <Label tone="neutral">Archivado</Label>}
        {trailing && <span className="figures whitespace-nowrap">{trailing}</span>}
      </button>
    </li>
  )
}

export function Field({ label: labelText, children }: { label: string; children: ReactNode }) {
  return (
    // biome-ignore lint/a11y/noLabelWithoutControl: the control comes in `children`
    <label className="mb-4 flex flex-col gap-1">
      <span className="font-semibold">{labelText}</span>
      {children}
    </label>
  )
}

/** Amount in pesos: accepts "40.900" or "40900" and shows it with dots when leaving the field. */
export function PesosField({
  value,
  onChange,
  onValidate,
  label: labelText,
  disabled,
}: {
  value: number
  onChange: (pesos: number) => void
  /** Tells whether the input is a valid amount: with a mistyped one it cannot be saved. */
  onValidate: (valid: boolean) => void
  label: string
  disabled?: boolean
}) {
  const format = (n: number) => n.toLocaleString('es-CO')
  const [text, setText] = useState(format(value))
  const id = useId()
  const valid = readPesos(text) !== null
  return (
    <span className="flex flex-col gap-1">
      <input
        aria-label={labelText}
        aria-invalid={!valid}
        aria-describedby={valid ? undefined : id}
        inputMode="numeric"
        disabled={disabled}
        value={text}
        onFocus={(e) => e.currentTarget.select()}
        onChange={(e) => {
          setText(e.target.value)
          const n = readPesos(e.target.value)
          onValidate(n !== null)
          if (n !== null) onChange(n)
        }}
        onBlur={() => {
          const n = readPesos(text)
          if (n !== null) setText(format(n))
        }}
        className={`${fieldClass} figures text-right ${valid ? '' : 'border-alert-strong'}`}
      />
      {!valid && (
        <span id={id} className="text-sm text-alert-text">
          Escribe el valor en pesos, sin centavos
        </span>
      )}
    </span>
  )
}

/** Panel footer: save (says what is missing or the hub's error) or, when trying to close with
 * changes, confirm they are discarded. */
export function SaveFooter({
  locked = false,
  issues,
  noChanges,
  error,
  onSave,
  confirmingClose,
  onContinue,
  onDiscard,
}: {
  /** No internet: it does not save (the reason is shown above). */
  locked?: boolean
  issues: string[]
  noChanges: boolean
  error: string | null
  onSave: () => Promise<void>
  confirmingClose: boolean
  onContinue: () => void
  onDiscard: () => void
}) {
  const [saving, setSaving] = useState(false)
  const run = async () => {
    if (locked || saving || issues.length > 0 || noChanges) return
    setSaving(true)
    await onSave()
    setSaving(false)
  }
  // Enter in a field of the panel saves, like the button (closing of phase 1); not in a text area
  // (a new line) nor on a button (it does its own thing).
  const runRef = useRef(run)
  runRef.current = run
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null
      if (e.key !== 'Enter' || e.isComposing || !(t instanceof HTMLInputElement)) return
      if (['checkbox', 'radio', 'file', 'button', 'submit'].includes(t.type)) return
      if (!t.closest('[role="dialog"]')) return
      e.preventDefault()
      void runRef.current()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
  if (confirmingClose)
    return (
      <div className="flex flex-col gap-2">
        <p className="font-semibold" role="alert">
          Tienes cambios sin guardar.
        </p>
        <div className="flex gap-2">
          <Button variant="secondary" large className="flex-1" onClick={onDiscard}>
            Descartar
          </Button>
          {/* Focus goes to the safe option. */}
          <Button variant="main" large className="flex-1" autoFocus onClick={onContinue}>
            Seguir editando
          </Button>
        </div>
      </div>
    )
  return (
    <div className="flex flex-col gap-2">
      {error ? (
        <p className="min-h-6 text-alert-text" role="alert">
          {error}
        </p>
      ) : (
        <p className="min-h-6 text-alert-text" aria-live="polite">
          {issues[0] ?? ''}
        </p>
      )}
      <Button
        variant="main"
        large
        className="w-full"
        disabled={locked || saving || issues.length > 0 || noChanges}
        onClick={() => void run()}
      >
        {saving ? 'Guardando…' : noChanges ? 'Sin cambios' : 'Guardar'}
      </Button>
    </div>
  )
}

/** What the panels share: mistyped prices and the confirmation when closing with changes. */
export function usePanel(noChanges: boolean, onClose: () => void) {
  const [invalidPrices, setInvalidPrices] = useState<ReadonlySet<string>>(new Set())
  const [confirming, setConfirming] = useState(false)
  const validate = (key: string) => (valid: boolean) =>
    setInvalidPrices((m) => {
      const fresh = new Set(m)
      if (valid) fresh.delete(key)
      else fresh.add(key)
      return fresh
    })
  return {
    badPrice: invalidPrices.size > 0 ? ['Hay un precio mal escrito'] : [],
    validate,
    confirming,
    close: () => (noChanges ? onClose() : setConfirming(true)),
    proceed: () => setConfirming(false),
  }
}
