import { type FormEvent, type ReactNode, type Ref, useEffect, useRef, useState } from 'react'
import { Button } from '../ui/Button'
import { fieldClass } from '../ui/field'
import { Icon } from '../ui/icons'
import { Logo } from '../ui/Logo'
import { newPasswordProblem, PASSWORD_HINT } from '../ui/password'
import { useTheme } from '../ui/theme'
import { type Me, type PanelApi, PanelError, type PanelRestaurant, waitInWords } from './api'
import {
  preferredRestaurant,
  rememberChosen,
  rememberedRestaurant,
  rememberedRestaurantId,
} from './restaurant'

// «Entrar» to the owner's panel (docs/PANEL.md, ADR-019): the email and password of the Faro
// account, the same at the register. No restaurant is typed: an account with several chooses one
// after signing in (the last one is remembered on this phone). A temporary password is changed
// right here. Only whoever has «Entrar desde fuera del local» gets in; the cloud says the same for
// any failure, so nobody can find out which accounts exist.

/** Said after any failed attempt, the same for all: it reveals nothing. */
export const PERMISSION_HINT =
  '¿Olvidaste tu contraseña? Pídele a quien administra el personal una contraseña temporal. Para entrar aquí, tu rol necesita el permiso «Entrar desde fuera del local».'

type Step =
  | { step: 'credentials' }
  | { step: 'new-password' }
  | { step: 'choose'; me: Me; restaurants: PanelRestaurant[] }

const messageOf = (e: unknown) => (e instanceof Error ? e.message : 'Algo falló. Intenta de nuevo.')

export function PanelSignIn({
  api,
  notice,
  onSignedIn,
}: {
  api: Pick<PanelApi, 'signIn' | 'switchRestaurant'>
  /** Why the panel is here again (the session closed), if that was the case. */
  notice: string | null
  onSignedIn: (me: Me) => void
}) {
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [step, setStep] = useState<Step>({ step: 'credentials' })

  useEffect(() => {
    document.title = 'Entrar · Faro'
  }, [])

  /** The account opened a restaurant: it goes on, to the remembered one, or asks which one. */
  const signedIn = async (me: Me) => {
    const restaurants = me.account?.restaurants ?? []
    if (restaurants.length <= 1) return done(me)
    const preferred = preferredRestaurant(restaurants, {
      id: rememberedRestaurantId(),
      slug: rememberedRestaurant(),
    })
    if (!preferred) return setStep({ step: 'choose', me, restaurants })
    if (preferred.id === me.restaurant.id) return done(me)
    // The remembered one is not the cloud's first: it is opened; if that fails, the person chooses.
    try {
      done(await api.switchRestaurant(preferred.id))
    } catch {
      setStep({ step: 'choose', me, restaurants })
    }
  }
  const done = (me: Me) => {
    const chosen = me.account?.restaurants.find((r) => r.id === me.restaurant.id)
    rememberChosen(
      chosen ?? { id: me.restaurant.id, name: me.restaurant.name, slug: me.restaurant.slug },
    )
    onSignedIn(me)
  }
  const restaurantId = rememberedRestaurantId() ?? undefined

  return (
    <Page>
      {step.step === 'credentials' && (
        <Credentials
          notice={notice}
          email={email}
          password={password}
          onEmail={setEmail}
          onPassword={setPassword}
          onSend={async () => {
            try {
              await signedIn(
                await api.signIn({
                  email: email.trim(),
                  password,
                  ...(restaurantId ? { restaurant_id: restaurantId } : {}),
                }),
              )
            } catch (e) {
              if (e instanceof PanelError && e.kind === 'must_change') {
                setStep({ step: 'new-password' })
                return
              }
              throw e
            }
          }}
        />
      )}
      {step.step === 'new-password' && (
        <NewPassword
          temporary={password}
          onBack={() => {
            setPassword('')
            setStep({ step: 'credentials' })
          }}
          onSend={async (fresh) =>
            signedIn(
              await api.signIn({
                email: email.trim(),
                password,
                new_password: fresh,
                ...(restaurantId ? { restaurant_id: restaurantId } : {}),
              }),
            )
          }
        />
      )}
      {step.step === 'choose' && (
        <Card title="¿A qué restaurante entras?">
          <p className="text-muted">Tu cuenta de Faro está en varios restaurantes.</p>
          <RestaurantChoice
            restaurants={step.restaurants}
            current={null}
            onChoose={async (r) =>
              done(r.id === step.me.restaurant.id ? step.me : await api.switchRestaurant(r.id))
            }
          />
        </Card>
      )}
    </Page>
  )
}

function Page({ children }: { children: ReactNode }) {
  const { dark, select } = useTheme()
  return (
    <div className="flex min-h-dvh flex-col">
      <header className="flex items-center justify-between px-4 pt-4 sm:px-6">
        <Logo />
        <Button
          variant="ghost"
          icon={dark ? 'sun' : 'moon'}
          aria-label="Modo oscuro"
          aria-pressed={dark}
          onClick={() => select(dark ? 'light' : 'dark')}
        />
      </header>
      <main className="flex flex-1 items-start justify-center px-4 py-6 sm:items-center">
        {children}
      </main>
    </div>
  )
}

function Card({
  title,
  titleRef,
  children,
}: {
  title: string
  titleRef?: Ref<HTMLHeadingElement>
  children: ReactNode
}) {
  return (
    <section
      aria-labelledby="panel-sign-in-title"
      className="flex w-full max-w-md flex-col gap-4 rounded-3xl border border-divider bg-surface p-5 shadow-float sm:p-8"
    >
      <h1
        id="panel-sign-in-title"
        ref={titleRef}
        tabIndex={-1}
        className="font-heading text-2xl font-bold tracking-tight outline-none"
      >
        {title}
      </h1>
      {children}
    </section>
  )
}

/** The wait the cloud asks after failed attempts, counted down. */
function useCountdown(waitMs: number, attempt: number) {
  const [remaining, setRemaining] = useState(0)
  // biome-ignore lint/correctness/useExhaustiveDependencies: `attempt` restarts the wait anyway
  useEffect(() => {
    setRemaining(waitMs)
    if (waitMs <= 0) return
    const end = Date.now() + waitMs
    const clock = setInterval(() => {
      const left = Math.max(0, end - Date.now())
      setRemaining(left)
      if (left === 0) clearInterval(clock)
    }, 250)
    return () => clearInterval(clock)
  }, [waitMs, attempt])
  return remaining
}

function Credentials({
  notice,
  email,
  password,
  onEmail,
  onPassword,
  onSend,
}: {
  notice: string | null
  email: string
  password: string
  onEmail: (v: string) => void
  onPassword: (v: string) => void
  onSend: () => Promise<void>
}) {
  const [visible, setVisible] = useState(false)
  const [error, setError] = useState<{ text: string; rateLimited: boolean } | null>(null)
  const [missing, setMissing] = useState<string | null>(null)
  const [taken, setTaken] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [waitMs, setWaitMs] = useState(0)
  const remaining = useCountdown(waitMs, attempt)
  const passwordField = useRef<HTMLInputElement>(null)
  const title = useRef<HTMLHeadingElement>(null)

  // Back here because the session closed: focus goes to the title, and the notice is read next.
  useEffect(() => {
    if (notice) title.current?.focus()
  }, [notice])

  const blocked = taken || remaining > 0
  const send = async (e: FormEvent) => {
    e.preventDefault()
    if (blocked) return
    const lacking = !email.trim() ? 'Escribe tu correo' : !password ? 'Escribe tu contraseña' : null
    setMissing(lacking)
    if (lacking) return
    setTaken(true)
    setError(null)
    try {
      await onSend()
    } catch (e) {
      setError({
        text: messageOf(e),
        rateLimited: e instanceof PanelError && e.kind === 'rate_limited',
      })
      setWaitMs(e instanceof PanelError ? e.waitMs : 0)
      setAttempt((i) => i + 1)
      setTaken(false)
      // The password stays (it can be shown to check it); the field is ready to fix it.
      passwordField.current?.focus()
    }
  }

  const message = taken
    ? 'Comprobando…'
    : (missing ??
      (error ? (remaining > 0 && error.rateLimited ? 'Demasiados intentos.' : error.text) : ''))

  return (
    <Card title="Tu restaurante desde cualquier lugar" titleRef={title}>
      <p className="-mt-3 text-muted">Entra con el correo y la contraseña de tu cuenta de Faro.</p>
      {notice && (
        <p
          role="status"
          className="flex items-center gap-2 rounded-xl bg-progress-soft p-3 text-progress-text"
        >
          <Icon name="clock" className="shrink-0" />
          {notice}
        </p>
      )}
      <form onSubmit={send} noValidate className="flex flex-col gap-4">
        <label className="flex flex-col gap-1">
          <span className="font-semibold">Correo</span>
          <input
            className={fieldClass}
            type="email"
            inputMode="email"
            value={email}
            onChange={(e) => onEmail(e.target.value)}
            autoComplete="username"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            maxLength={254}
          />
        </label>
        <div className="flex flex-col gap-1">
          <label htmlFor="panel-password" className="font-semibold">
            Contraseña
          </label>
          <div className="flex gap-2">
            <input
              id="panel-password"
              ref={passwordField}
              className={fieldClass}
              type={visible ? 'text' : 'password'}
              value={password}
              onChange={(e) => onPassword(e.target.value)}
              autoComplete="current-password"
              autoCapitalize="off"
              autoCorrect="off"
              spellCheck={false}
              enterKeyHint="go"
              maxLength={200}
            />
            <Button
              aria-pressed={visible}
              aria-controls="panel-password"
              onClick={() => setVisible(!visible)}
            >
              {visible ? 'Ocultar' : 'Mostrar'}
            </Button>
          </div>
        </div>
        {/* Only the message change is announced, not every second of the countdown. */}
        <div className="flex flex-col gap-1 text-center">
          <p key={attempt} className="min-h-6 text-alert-text" role="alert">
            {message}
          </p>
          {remaining > 0 && (
            <p className="figures text-muted" aria-hidden="true">
              {waitInWords(remaining)}
            </p>
          )}
          {error && !taken && <p className="text-sm text-muted">{PERMISSION_HINT}</p>}
        </div>
        <Button type="submit" variant="main" large disabled={blocked}>
          {taken ? 'Entrando…' : 'Entrar'}
        </Button>
      </form>
    </Card>
  )
}

/** «Pon tu contraseña nueva»: the temporary one was right, and the new one goes with the sign-in. */
export function NewPassword({
  temporary,
  onSend,
  onBack,
}: {
  temporary: string
  onSend: (password: string) => Promise<void>
  onBack: () => void
}) {
  const [password, setPassword] = useState('')
  const [again, setAgain] = useState('')
  const [problem, setProblem] = useState<string | null>(null)
  const [attempt, setAttempt] = useState(0)
  const [taken, setTaken] = useState(false)
  const title = useRef<HTMLHeadingElement>(null)
  useEffect(() => {
    title.current?.focus()
  }, [])

  const send = async (e: FormEvent) => {
    e.preventDefault()
    if (taken) return
    const wrong =
      newPasswordProblem(password, again) ??
      (password === temporary ? 'Escoge una distinta de la temporal.' : null)
    setProblem(wrong)
    setAttempt((n) => n + 1)
    if (wrong) return
    setTaken(true)
    try {
      await onSend(password)
    } catch (x) {
      setProblem(messageOf(x))
      setTaken(false)
    }
  }

  return (
    <Card title="Pon tu contraseña nueva" titleRef={title}>
      <p className="-mt-3 text-muted">
        Entraste con una contraseña temporal. Escoge la tuya: sirve en el panel, en la caja y para
        instalar un PC de caja.
      </p>
      <form onSubmit={send} noValidate className="flex flex-col gap-4">
        <label className="flex flex-col gap-1">
          <span className="font-semibold">Contraseña nueva</span>
          <span id="panel-new-password-hint" className="text-sm text-muted">
            {PASSWORD_HINT}
          </span>
          <input
            className={fieldClass}
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete="new-password"
            aria-describedby="panel-new-password-hint panel-new-password-message"
            aria-invalid={problem !== null || undefined}
            maxLength={200}
          />
        </label>
        <label className="flex flex-col gap-1">
          <span className="font-semibold">Repítela</span>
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
        <p
          id="panel-new-password-message"
          key={attempt}
          className="min-h-6 text-center text-alert-text"
          role="alert"
        >
          {taken ? 'Guardando…' : (problem ?? '')}
        </p>
        <Button type="submit" variant="main" large disabled={taken}>
          {taken ? 'Entrando…' : 'Guardar y entrar'}
        </Button>
        <Button variant="ghost" onClick={onBack}>
          Volver
        </Button>
      </form>
    </Card>
  )
}

/** The account's restaurants, one button each; the open one is marked. */
export function RestaurantChoice({
  restaurants,
  current,
  onChoose,
}: {
  restaurants: readonly PanelRestaurant[]
  /** The restaurant open now, if any. */
  current: string | null
  onChoose: (restaurant: PanelRestaurant) => Promise<void>
}) {
  const [taken, setTaken] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  return (
    <div className="flex flex-col gap-2">
      <ul className="flex flex-col gap-2">
        {restaurants.map((r) => (
          <li key={r.id}>
            <button
              type="button"
              disabled={taken !== null}
              aria-current={r.id === current ? 'true' : undefined}
              onClick={async () => {
                setTaken(r.id)
                setError(null)
                try {
                  await onChoose(r)
                } catch (e) {
                  setError(messageOf(e))
                }
                setTaken(null)
              }}
              className={`flex min-h-14 w-full items-center justify-between gap-3 rounded-xl border px-4 py-2 text-left font-semibold transition-colors focus-visible:outline-3 focus-visible:outline-focus disabled:opacity-60 ${
                r.id === current
                  ? 'border-action-strong bg-action-soft text-action-text'
                  : 'border-border bg-surface hover:bg-surface-2'
              }`}
            >
              <span className="min-w-0 truncate">{r.name}</span>
              <span className="shrink-0 text-sm font-normal text-muted">
                {taken === r.id ? 'Abriendo…' : r.id === current ? 'Abierto' : ''}
              </span>
            </button>
          </li>
        ))}
      </ul>
      <p className="min-h-6 text-alert-text" role="alert">
        {error ?? ''}
      </p>
    </div>
  )
}
