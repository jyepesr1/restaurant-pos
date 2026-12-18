import { type FormEvent, useEffect, useId, useRef, useState } from 'react'
import { Button } from '../ui/Button'
import { fieldClass } from '../ui/field'
import { Logo } from '../ui/Logo'
import { newPasswordProblem, PASSWORD_HINT, REPEAT_LABEL } from '../ui/password'
import { ApiError } from './api'
import { floor, useFloor } from './context'
import type { Snapshot } from './engine'
import { FloorFrame } from './FloorFrame'

// My account (ADR-019): one's own password is the Faro account's, the same at the register, in the
// panel and when installing a register PC. The cloud is its source, so changing it needs internet;
// the hub says why not when there is none. Whoever signs in with a temporary password puts their
// own first («Pon tu contraseña nueva»): with internet the hub allows nothing else until then;
// without it they can go on and are asked again when it comes back. Whoever's email already had a
// Faro account links it with that password («Ligar mi cuenta») or goes on with the temporary one.

const messageOf = (e: unknown) =>
  e instanceof Error ? e.message : 'No se pudo cambiar la contraseña. Intenta de nuevo.'

/** Why the password cannot be changed now, if it is known beforehand; null if it can be tried. */
export function whyNotNow(
  status: Pick<Snapshot, 'connection' | 'cloud' | 'simulatingOffline'> &
    Partial<Pick<Snapshot, 'session'>>,
): string | null {
  const local = status.session?.withUsername === true
  if (status.simulatingOffline || status.connection !== 'connected')
    return local
      ? 'No hay conexión con el PC de caja. Cambiar la contraseña necesita la caja.'
      : 'No hay conexión con el PC de caja. Cambiar la contraseña necesita la caja y su internet.'
  // A username from before: its password lives on the register PC and changes there, without
  // internet (as before ADR-019).
  if (local) return null
  switch (status.cloud?.state) {
    case 'offline':
      return 'El PC de caja no tiene internet ahora. Tu contraseña es la de tu cuenta de Faro y se cambia en la nube: vuelve a intentar cuando haya conexión.'
    case 'revoked':
      return 'La nube no acepta este PC de caja, así que tu contraseña no se puede cambiar desde aquí. Cámbiala desde el panel en la web o avisa al administrador.'
    default:
      return null
  }
}

/** The form: the current password (unless it is at hand), the new one and its repetition. */
export function PasswordForm({
  askCurrent,
  action,
  blocked = false,
  onSend,
  onOffline,
  localOnly = false,
}: {
  askCurrent: boolean
  action: string
  /** Nothing to try (no connection): the button stays off. */
  blocked?: boolean
  onSend: (password: string, current: string | undefined) => Promise<void>
  /** The hub said there is no internet (it is not a mistake in what was typed). */
  onOffline?: (message: string) => void
  /** A password of this PC alone (a username from before), not the Faro account's. */
  localOnly?: boolean
}) {
  const [current, setCurrent] = useState('')
  const [password, setPassword] = useState('')
  const [again, setAgain] = useState('')
  const [problem, setProblem] = useState<string | null>(null)
  const [attempt, setAttempt] = useState(0)
  const [taken, setTaken] = useState(false)
  const first = useRef<HTMLInputElement>(null)
  const hint = useId()
  const message = useId()

  const send = async (e: FormEvent) => {
    e.preventDefault()
    if (taken || blocked) return
    const wrong =
      askCurrent && !current ? 'Escribe tu contraseña actual.' : newPasswordProblem(password, again)
    setProblem(wrong)
    setAttempt((n) => n + 1)
    if (wrong) return
    setTaken(true)
    try {
      await onSend(password, askCurrent ? current : undefined)
    } catch (x) {
      setTaken(false)
      if (x instanceof ApiError && x.code === 'offline' && onOffline) {
        setProblem(null)
        onOffline(x.message)
        return
      }
      setProblem(messageOf(x))
      // A wrong current password is typed again; the new one stays.
      if (
        x instanceof ApiError &&
        (x.code === 'invalid_credentials' || x.code === 'needs_confirmation')
      ) {
        setCurrent('')
        first.current?.focus()
      }
    }
  }

  return (
    <form className="flex flex-col gap-4" onSubmit={send} noValidate>
      {askCurrent && (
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
      )}
      <label className="flex flex-col gap-1">
        <span className="font-semibold">Contraseña nueva</span>
        <span id={hint} className="text-sm text-muted">
          {localOnly
            ? `${PASSWORD_HINT} Sirve en este PC de caja.`
            : `${PASSWORD_HINT} Sirve en la caja, en el panel y para instalar un PC de caja.`}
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
      <Button type="submit" variant="main" large disabled={taken || blocked}>
        {taken ? 'Guardando…' : action}
      </Button>
    </form>
  )
}

/**
 * «Pon tu contraseña nueva»: right after signing in with a temporary password, before anything
 * else. Without internet the temporary one keeps working and it is asked again later (ADR-019).
 */
export function NewPassword() {
  const { session } = useFloor()
  if (session?.needsConfirmation) return <ConfirmAccount />
  return <ChooseNewPassword />
}

function ChooseNewPassword() {
  const { session, catalog } = useFloor()
  const [offline, setOffline] = useState<string | null>(null)
  const [taken, setTaken] = useState(false)
  const title = useRef<HTMLHeadingElement>(null)
  useEffect(() => {
    document.title = `Pon tu contraseña nueva · ${catalog?.restaurant.name ?? 'Faro'}`
    title.current?.focus()
  }, [catalog?.restaurant.name])
  const later = async () => {
    setTaken(true)
    await floor.postponePasswordChange().catch(() => setTaken(false))
  }
  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col justify-center gap-6 p-4">
      <Logo name={catalog?.restaurant.name} brand={catalog?.restaurant.brand} />
      <section
        aria-labelledby="title-new-password"
        className="flex flex-col gap-4 rounded-3xl border border-divider bg-surface p-5 shadow-float sm:p-8"
      >
        <h1
          id="title-new-password"
          ref={title}
          tabIndex={-1}
          className="font-heading text-2xl font-bold tracking-tight outline-none"
        >
          Pon tu contraseña nueva
        </h1>
        <p className="text-muted">
          {`${session?.user.name ? `${session.user.name}, entraste` : 'Entraste'} con una contraseña temporal. Escoge la tuya: es la de tu cuenta de Faro.`}
        </p>
        {offline ? (
          <div className="flex flex-col gap-3">
            <p role="status" className="rounded-xl bg-progress-soft p-3 text-progress-text">
              {offline}
            </p>
            <p>
              Puedes seguir con la contraseña temporal en este PC de caja. Te la pedimos de nuevo la
              próxima vez que entres.
            </p>
            <Button variant="main" large disabled={taken} onClick={() => void later()}>
              Seguir con la temporal
            </Button>
            <Button onClick={() => setOffline(null)}>Intentar de nuevo</Button>
          </div>
        ) : (
          <PasswordForm
            askCurrent={!floor.temporaryAtHand}
            action="Guardar y entrar"
            onSend={(password, current) => floor.changePassword(password, current)}
            onOffline={setOffline}
          />
        )}
        <Button variant="ghost" icon="exit" onClick={() => void floor.exit()}>
          Salir
        </Button>
      </section>
    </main>
  )
}

/** «Mi cuenta → Cambiar contraseña». */
export function Account() {
  const status = useFloor()
  const [done, setDone] = useState(false)
  const [offline, setOffline] = useState<string | null>(null)
  const why = whyNotNow(status)
  const notice = offline ?? why
  // Without the register PC or its internet there is nothing to try (review 1.15, UX 14).
  return (
    <FloorFrame title="Mi cuenta" back="/">
      <div className="mx-auto flex w-full max-w-md flex-col gap-4 p-4">
        <section className="flex flex-col gap-1 rounded-2xl border border-divider bg-surface p-4">
          <p className="font-semibold">{status.session?.user.name}</p>
          <p className="text-muted">
            {status.session?.withUsername
              ? 'Entras con un usuario de antes: tu contraseña está en este PC de caja y se cambia aquí, también sin internet. Cuando te pongan correo, entrarás con tu cuenta de Faro.'
              : 'Tu contraseña es la de tu cuenta de Faro: la misma en la caja, en el panel y para instalar un PC de caja. Al cambiarla aquí cambia en todas partes.'}
          </p>
        </section>
        <h2 className="text-xl font-semibold">Cambiar contraseña</h2>
        <p className="text-sm text-muted">{SHARED_EMAIL}</p>
        {notice && (
          <p role="status" className="rounded-xl bg-progress-soft p-3 text-progress-text">
            {notice}
          </p>
        )}
        {done ? (
          <div className="flex flex-col gap-3">
            <p role="status" className="rounded-xl bg-free-soft p-3 text-free-text">
              Listo: desde ahora entras con tu contraseña nueva, aquí y en el panel.
            </p>
            <Button onClick={() => setDone(false)}>Cambiarla otra vez</Button>
          </div>
        ) : (
          <PasswordForm
            askCurrent
            action="Cambiar contraseña"
            blocked={why !== null}
            localOnly={status.session?.withUsername === true}
            onSend={async (password, current) => {
              await floor.changePassword(password, current)
              setOffline(null)
              setDone(true)
            }}
            onOffline={setOffline}
          />
        )}
      </div>
    </FloorFrame>
  )
}

/** With a shared register email, changing it changes it for everyone (review 1.15, UX 12). */
export const SHARED_EMAIL =
  'Si este correo lo usan varias personas, como el correo de la caja, la contraseña nueva cambia para todas: avísales.'

/** «Tu correo ya tiene cuenta de Faro»: link it with its password, or go on with the temporary one. */
export const CONFIRM_TEXT =
  'Tu correo ya tiene cuenta de Faro. Escribe la contraseña que usas en Faro para ligarla: desde entonces es la que sirve aquí. Si no la tienes a mano, sigue con la contraseña temporal en este PC.'

/**
 * Whoever's email already had a Faro account came in with the temporary password of this PC
 * (ADR-019): only their Faro password links it. Meanwhile they can go on with the temporary one.
 */
export function ConfirmAccount() {
  const { session, catalog } = useFloor()
  const [password, setPassword] = useState('')
  const [problem, setProblem] = useState<string | null>(null)
  const [attempt, setAttempt] = useState(0)
  const [taken, setTaken] = useState(false)
  const title = useRef<HTMLHeadingElement>(null)
  const field = useRef<HTMLInputElement>(null)
  const message = useId()
  useEffect(() => {
    document.title = `Liga tu cuenta de Faro · ${catalog?.restaurant.name ?? 'Faro'}`
    title.current?.focus()
  }, [catalog?.restaurant.name])
  const send = async (e: FormEvent) => {
    e.preventDefault()
    if (taken) return
    setAttempt((n) => n + 1)
    if (!password) return setProblem('Escribe la contraseña que usas en Faro.')
    setProblem(null)
    setTaken(true)
    try {
      await floor.confirmAccount(password)
    } catch (x) {
      setTaken(false)
      setProblem(messageOf(x))
      setPassword('')
      field.current?.focus()
    }
  }
  const later = async () => {
    setTaken(true)
    await floor.postponePasswordChange().catch(() => setTaken(false))
  }
  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col justify-center gap-6 p-4">
      <Logo name={catalog?.restaurant.name} brand={catalog?.restaurant.brand} />
      <section
        aria-labelledby="title-confirm-account"
        className="flex flex-col gap-4 rounded-3xl border border-divider bg-surface p-5 shadow-float sm:p-8"
      >
        <h1
          id="title-confirm-account"
          ref={title}
          tabIndex={-1}
          className="font-heading text-2xl font-bold tracking-tight outline-none"
        >
          Liga tu cuenta de Faro
        </h1>
        <p className="text-muted">
          {session?.user.name ? `${session.user.name}: ${CONFIRM_TEXT}` : CONFIRM_TEXT}
        </p>
        <form className="flex flex-col gap-4" onSubmit={send} noValidate>
          <label className="flex flex-col gap-1">
            <span className="font-semibold">Tu contraseña de Faro</span>
            <input
              ref={field}
              className={fieldClass}
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete="current-password"
              aria-describedby={message}
              aria-invalid={problem !== null || undefined}
              enterKeyHint="go"
              maxLength={200}
            />
          </label>
          <p id={message} key={attempt} className="min-h-6 text-alert-text" role="alert">
            {taken ? '' : (problem ?? '')}
          </p>
          <Button type="submit" variant="main" large disabled={taken}>
            {taken ? 'Ligando…' : 'Ligar mi cuenta'}
          </Button>
        </form>
        <Button disabled={taken} onClick={() => void later()}>
          Seguir con la temporal en este PC
        </Button>
        <Button variant="ghost" icon="exit" onClick={() => void floor.exit()}>
          Salir
        </Button>
      </section>
    </main>
  )
}
