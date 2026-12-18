import { type FormEvent, useId, useRef, useState } from 'react'
import { Button } from '../ui/Button'
import { fieldClass } from '../ui/field'
import { newPasswordProblem, PASSWORD_HINT, REPEAT_LABEL } from '../ui/password'
import { PanelError } from './api'

// «Mi cuenta → Cambiar contraseña» in the owner's panel (ADR-019, review 1.15 Codex #11): the
// password of the Faro account, the same at the register and to install a register PC. Only for
// whoever signed in with their Faro account; the cloud ends every other session of the account and
// gives this one a new one, and the register PCs download the new password.

const messageOf = (e: unknown) =>
  e instanceof Error ? e.message : 'No se pudo cambiar la contraseña. Intenta de nuevo.'

/** What the panel says once the password changed. */
export const PASSWORD_CHANGED =
  'Listo: desde ahora entras con tu contraseña nueva, aquí, en la caja y para instalar un PC de caja.'

export function PanelPasswordForm({
  email,
  onSend,
}: {
  email: string
  /** Changes it in the cloud; fails with the cloud's message. */
  onSend: (current: string, password: string) => Promise<void>
}) {
  const [current, setCurrent] = useState('')
  const [password, setPassword] = useState('')
  const [again, setAgain] = useState('')
  const [problem, setProblem] = useState<string | null>(null)
  const [attempt, setAttempt] = useState(0)
  const [taken, setTaken] = useState(false)
  const [done, setDone] = useState(false)
  const first = useRef<HTMLInputElement>(null)
  const hint = useId()
  const message = useId()

  const send = async (e: FormEvent) => {
    e.preventDefault()
    if (taken) return
    const wrong = !current
      ? 'Escribe tu contraseña actual.'
      : (newPasswordProblem(password, again) ??
        (password === current ? 'Escoge una distinta de la actual.' : null))
    setProblem(wrong)
    setAttempt((n) => n + 1)
    if (wrong) return
    setTaken(true)
    try {
      await onSend(current, password)
      setDone(true)
      setCurrent('')
      setPassword('')
      setAgain('')
    } catch (x) {
      setProblem(messageOf(x))
      // A wrong current password is typed again; the new one stays.
      if (x instanceof PanelError && x.status === 401) {
        setCurrent('')
        first.current?.focus()
      }
    }
    setTaken(false)
  }

  if (done)
    return (
      <div className="flex flex-col gap-3">
        <p role="status" className="rounded-xl bg-free-soft p-3 text-free-text">
          {PASSWORD_CHANGED}
        </p>
        <Button onClick={() => setDone(false)}>Cambiarla otra vez</Button>
      </div>
    )
  return (
    <form className="flex flex-col gap-4" onSubmit={send} noValidate>
      <p className="text-muted">
        {`Tu cuenta de Faro: ${email}. La contraseña es la misma en el panel, en la caja y para instalar un PC de caja; al cambiarla aquí cambia en todas partes. Si este correo lo usan varias personas, avísales.`}
      </p>
      <label className="flex flex-col gap-1">
        <span className="font-semibold">Contraseña actual</span>
        <input
          ref={first}
          className={fieldClass}
          type="password"
          value={current}
          onChange={(e) => setCurrent(e.target.value)}
          autoComplete="current-password"
          maxLength={200}
        />
      </label>
      <label className="flex flex-col gap-1">
        <span className="font-semibold">Contraseña nueva</span>
        <span id={hint} className="text-sm text-muted">
          {PASSWORD_HINT}
        </span>
        <input
          className={fieldClass}
          type="password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          autoComplete="new-password"
          aria-describedby={`${hint} ${message}`}
          aria-invalid={problem !== null || undefined}
          maxLength={200}
        />
      </label>
      <label className="flex flex-col gap-1">
        <span className="font-semibold">{REPEAT_LABEL}</span>
        <input
          className={fieldClass}
          type="password"
          value={again}
          onChange={(e) => setAgain(e.target.value)}
          autoComplete="new-password"
          enterKeyHint="go"
          maxLength={200}
        />
      </label>
      <p id={message} key={attempt} className="min-h-6 text-alert-text" role="alert">
        {taken ? '' : (problem ?? '')}
      </p>
      <Button type="submit" variant="main" large disabled={taken}>
        {taken ? 'Guardando…' : 'Cambiar contraseña'}
      </Button>
    </form>
  )
}
