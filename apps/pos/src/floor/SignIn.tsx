import { type FormEvent, useEffect, useRef, useState } from 'react'
import { Button } from '../ui/Button'
import { fieldClass } from '../ui/field'
import { Icon } from '../ui/icons'
import { PinPad } from '../ui/PinPad'
import { FORGOT_PASSWORD } from '../ui/password'
import { ApiError } from './api'
import { floor, useFloor } from './context'
import type { SignInData } from './engine'
import { FloorFrame } from './FloorFrame'

// Sign in (ADR-013, ADR-019). From any browser on the network, without pairing it: waiters and
// supervisors with their PIN; administration, register and reports with the email and password of
// their Faro account (the same in the panel). While someone from before still has no email, the
// hub accepts their username: what is typed without «@» goes as a username, and the hub decides.
// A connection to the hub is needed to sign in, not to work afterwards.

// The field style lives in the design system; it is re-exported here for the screens that import it.
export { fieldClass }

type Mode = 'pin' | 'password'

/** How this device signed in last time: next time it opens the same way. */
const MODE_KEY = 'pos:sign-in-with'
function rememberedMode(): Mode | null {
  try {
    const m = localStorage.getItem(MODE_KEY)
    return m === 'pin' || m === 'password' ? m : null
  } catch {
    return null
  }
}
function rememberMode(m: Mode) {
  try {
    localStorage.setItem(MODE_KEY, m)
  } catch {
    // Without storage it just does not remember it.
  }
}

export function SignIn() {
  const { device, sessionClosedBy, catalog } = useFloor()
  // Like last time on this device; if there is none, password on the register and PIN on a phone.
  const [mode, setMode] = useState<Mode>(
    () => rememberedMode() ?? (device?.type === 'register' ? 'password' : 'pin'),
  )
  const [error, setError] = useState<string | null>(null)
  const [attempt, setAttempt] = useState(0)
  const [waitMs, setWaitMs] = useState(0)
  const [taken, setTaken] = useState(false)
  /** The last failure was an email and password: the hub may be bringing a new one from Faro. */
  const [emailFailed, setEmailFailed] = useState(false)

  const tryAction = async (data: SignInData) => {
    setTaken(true)
    try {
      await floor.signIn(data)
      rememberMode(typeof data === 'string' ? 'pin' : 'password')
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Algo falló. Intenta de nuevo.')
      setWaitMs(e instanceof ApiError ? e.waitMs : 0)
      setEmailFailed(
        typeof data !== 'string' &&
          'email' in data &&
          e instanceof ApiError &&
          e.code === 'invalid_credentials',
      )
      setAttempt((i) => i + 1)
      setTaken(false)
    }
  }
  const changeMode = (m: Mode) => {
    setMode(m)
    setError(null)
    setWaitMs(0)
  }

  const dueToInactivity = sessionClosedBy === 'inactivity'
  const fromPanel = sessionClosedBy === 'remote'
  return (
    <FloorFrame title={catalog?.restaurant.name ?? device?.name ?? 'Entrar'}>
      <div className="mx-3 my-4 flex max-w-md sm:mx-auto flex-col gap-6 rounded-3xl border border-divider bg-surface p-5 shadow-float sm:my-10 sm:p-8">
        {fromPanel && (
          // Closed by someone else, not by this person: it must be read before anything else.
          <p
            role="alert"
            className="flex items-start gap-2 rounded-xl bg-alert-soft p-3 text-alert-text"
          >
            <Icon name="warning" className="mt-0.5 size-5 shrink-0" />
            <span>{REMOTE_CLOSE}</span>
          </p>
        )}
        {mode === 'pin' ? (
          <>
            <PinPad
              title={
                dueToInactivity
                  ? 'Se cerró tu sesión por no usarla un rato. Escribe tu PIN'
                  : 'Escribe tu PIN'
              }
              error={error}
              attempt={attempt}
              waitMs={waitMs}
              taken={taken}
              onComplete={(pin) => void tryAction(pin)}
            />
            <Button variant="ghost" onClick={() => changeMode('password')}>
              Caja, administración o reportes: entrar con correo
            </Button>
          </>
        ) : (
          <>
            <WithPassword
              title={dueToInactivity ? 'Se cerró tu sesión por no usarla un rato' : 'Entrar'}
              error={error}
              attempt={attempt}
              waitMs={waitMs}
              taken={taken}
              onSend={(who, password) => void tryAction(signInData(who, password))}
            />
            <Button variant="ghost" onClick={() => changeMode('pin')}>
              Mesero o supervisor: entrar con PIN
            </Button>
            {emailFailed && <p className="text-sm text-muted">{RECENT_CHANGE}</p>}
            <p className="text-sm text-muted">{FORGOT}</p>
          </>
        )}
      </div>
    </FloorFrame>
  )
}

/** The session was closed from the owner's panel, or the person was blocked (task 1.11d). */
export const REMOTE_CLOSE =
  'Se cerró tu sesión desde la administración. Si no puedes entrar, pregunta en caja.'

/** What to do when the password is forgotten (ADR-019): the same text everywhere. */
export const FORGOT = FORGOT_PASSWORD

/**
 * After a wrong email or password: the hub asks the cloud in the background whether the password
 * changed in Faro, and the next try gets in with it (ADR-019).
 */
export const RECENT_CHANGE =
  '¿Cambiaste tu contraseña hace poco, por ejemplo en el panel? Vuelve a intentar en unos segundos: la caja la trae de Faro.'

/** «Demasiados intentos. Espera 8 s.»: said once, at the failure, with the wait it asks for. */
export const tooManyAttempts = (waitMs: number) =>
  `Demasiados intentos. Espera ${Math.max(1, Math.ceil(waitMs / 1000))} s.`

/** With «@» it is the email of the Faro account; without it, a username from before ADR-019. */
export function signInData(who: string, password: string): SignInData {
  const typed = who.trim()
  return typed.includes('@') ? { email: typed, password } : { user: typed, password }
}

function WithPassword({
  title,
  error,
  attempt,
  waitMs,
  taken,
  onSend,
}: {
  title: string
  error: string | null
  attempt: number
  waitMs: number
  taken: boolean
  onSend: (who: string, password: string) => void
}) {
  const [user, setUser] = useState('')
  const [password, setPassword] = useState('')
  const [remaining, setRemaining] = useState(0)
  const passwordField = useRef<HTMLInputElement>(null)
  const [missing, setMissing] = useState<string | null>(null)

  // biome-ignore lint/correctness/useExhaustiveDependencies: `attempt` restarts the wait anyway
  useEffect(() => {
    setRemaining(waitMs)
    if (waitMs <= 0) return
    const end = Date.now() + waitMs
    const clock = setInterval(() => {
      const hasRemaining = Math.max(0, end - Date.now())
      setRemaining(hasRemaining)
      if (hasRemaining === 0) clearInterval(clock)
    }, 250)
    return () => clearInterval(clock)
  }, [waitMs, attempt])

  // After an error the password is typed again; the user is kept.
  useEffect(() => {
    if (attempt === 0) return
    setPassword('')
    passwordField.current?.focus()
  }, [attempt])

  const blocked = taken || remaining > 0
  const send = (e: FormEvent) => {
    e.preventDefault()
    if (blocked) return
    if (!user.trim() || !password) {
      setMissing(!user.trim() ? 'Escribe tu correo' : 'Escribe tu contraseña')
      return
    }
    setMissing(null)
    onSend(user, password)
  }

  return (
    // `noValidate`: a username from before has no «@» and still goes to the hub.
    <form
      className="flex flex-col gap-4"
      onSubmit={send}
      aria-labelledby="title-sign-in"
      noValidate
    >
      <h2 id="title-sign-in" className="text-center text-xl font-semibold">
        {title}
      </h2>
      <label className="flex flex-col gap-1">
        <span className="font-semibold">Correo</span>
        <input
          className={fieldClass}
          type="email"
          inputMode="email"
          value={user}
          onChange={(e) => setUser(e.target.value)}
          autoComplete="username"
          // biome-ignore lint/a11y/noAutofocus: it is the only thing to do on this screen
          autoFocus
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          maxLength={254}
          aria-describedby="sign-in-username-hint"
        />
        {/* Only while it looks like a username: once there is an «@», nothing to explain. */}
        <span id="sign-in-username-hint" className="min-h-5 text-sm text-muted">
          {user.trim() && !user.includes('@')
            ? 'Sin «@» entras con tu usuario de antes. Si ya tienes correo en Faro, escríbelo completo.'
            : ''}
        </span>
      </label>
      <label className="flex flex-col gap-1">
        <span className="font-semibold">Contraseña</span>
        <input
          className={fieldClass}
          ref={passwordField}
          type="password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          autoComplete="current-password"
          enterKeyHint="go"
          maxLength={200}
        />
      </label>
      {/* Announced once, with the wait, when it fails; the countdown below is only visual. */}
      <p key={attempt} className="min-h-6 text-center text-alert-text" role="alert">
        {remaining > 0
          ? tooManyAttempts(waitMs)
          : taken
            ? 'Comprobando…'
            : (missing ?? error ?? '')}
      </p>
      {remaining > 0 && (
        <p className="figures text-center text-muted" aria-hidden="true">
          {`Espera ${Math.ceil(remaining / 1000)} s`}
        </p>
      )}
      <Button type="submit" variant="main" large disabled={blocked}>
        {taken ? 'Entrando…' : 'Entrar'}
      </Button>
    </form>
  )
}
