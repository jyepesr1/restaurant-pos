import { type FormEvent, type ReactNode, type Ref, useEffect, useRef, useState } from 'react'
import { Button } from '../ui/Button'
import { fieldClass } from '../ui/field'
import { Icon } from '../ui/icons'
import { Logo } from '../ui/Logo'
import {
  FORGOT_PASSWORD,
  newPasswordProblem,
  PASSWORD_HINT,
  REPEAT_LABEL,
  SHOW_PASSWORD,
} from '../ui/password'
import { useTheme } from '../ui/theme'
import { type Me, type PanelApi, PanelError, type PanelRestaurant, waitInWords } from './api'
import {
  cleanSlug,
  preferredRestaurant,
  rememberChosen,
  rememberedRestaurant,
  rememberedRestaurantId,
  rememberRestaurant,
} from './restaurant'

// «Entrar» to the owner's panel (docs/PANEL.md, ADR-019): the email and password of the Faro
// account, the same at the register. No restaurant is typed: an account with several chooses one
// after signing in (the last one is remembered on this phone). A temporary password is changed
// right here. Only whoever has «Entrar desde fuera del local» gets in; the cloud says the same for
// any failure, so nobody can find out which accounts exist. During the transition, whoever still
// has a username from before signs in with the restaurant and that username (a secondary option).

/**
 * Said after a refused attempt (wrong email or password, or no permission), the same for all: it
 * reveals nothing. Not after a failure of the connection: that one has its own message.
 */
export const PERMISSION_HINT = `${FORGOT_PASSWORD} Para entrar aquí, tu rol necesita el permiso «Entrar desde fuera del local».`

/** The secondary option of the transition (review 1.15, Codex #6). */
export const LEGACY_LINK = 'Entrar con restaurante y usuario (de antes)'
export const ACCOUNT_LINK = 'Entrar con mi correo de Faro'

type Step =
  | { step: 'credentials' }
  | { step: 'legacy' }
  | { step: 'new-password' }
  | { step: 'choose'; me: Me; restaurants: PanelRestaurant[] }

const messageOf = (e: unknown) => (e instanceof Error ? e.message : 'Algo falló. Intenta de nuevo.')

/** A failed attempt, as it is announced once (review 1.15, UX 8): with the wait, if there is one. */
export interface Failure {
  text: string
  /** The cloud refused the email or the password (not the connection, not a wait). */
  refused: boolean
  rateLimited: boolean
  waitMs: number
}

export function failureOf(e: unknown): Failure {
  const panel = e instanceof PanelError ? e : null
  return {
    text: messageOf(e),
    refused: panel?.kind === 'unauthorized',
    rateLimited: panel?.kind === 'rate_limited',
    waitMs: panel?.waitMs ?? 0,
  }
}

/** What the alert says: the 429 already names the wait; a refusal with a wait adds it. */
export function failureMessage(f: Failure): string {
  if (f.rateLimited || f.waitMs <= 0) return f.text
  return `${f.text}. ${waitInWords(f.waitMs)} y vuelve a intentar.`
}

export function PanelSignIn({
  api,
  notice,
  onSignedIn,
}: {
  api: Pick<PanelApi, 'signIn' | 'switchRestaurant' | 'signInWithUsername'>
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
          onLegacy={() => setStep({ step: 'legacy' })}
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
      {step.step === 'legacy' && (
        <LegacyCredentials
          notice={notice}
          onAccount={() => setStep({ step: 'credentials' })}
          onSend={async (restaurant, username, typed) => {
            const slug = cleanSlug(restaurant)
            const me = await api.signInWithUsername({ restaurant: slug, username, password: typed })
            // What was typed is remembered if it still leads to this restaurant (its name, usually).
            rememberRestaurant(
              cleanSlug(restaurant.trim()) === me.restaurant.slug
                ? restaurant.trim()
                : me.restaurant.slug,
            )
            onSignedIn(me)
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

/**
 * The password with «Mostrar contraseña»: a fixed name, and `aria-pressed` says whether it shows
 * (review 1.15, UX 7).
 */
export function PasswordInput({
  id,
  value,
  onChange,
  inputRef,
}: {
  id: string
  value: string
  onChange: (v: string) => void
  inputRef?: Ref<HTMLInputElement>
}) {
  const [visible, setVisible] = useState(false)
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="font-semibold">
        Contraseña
      </label>
      <div className="flex gap-2">
        <input
          id={id}
          ref={inputRef}
          className={fieldClass}
          type={visible ? 'text' : 'password'}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          autoComplete="current-password"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          enterKeyHint="go"
          maxLength={200}
        />
        <Button aria-pressed={visible} aria-controls={id} onClick={() => setVisible(!visible)}>
          {SHOW_PASSWORD}
        </Button>
      </div>
    </div>
  )
}

/** One attempt at a time, its failure announced once, and the wait the cloud asks. */
function useAttempt(send: () => Promise<void>, onFailed: () => void) {
  const [failure, setFailure] = useState<Failure | null>(null)
  const [taken, setTaken] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const remaining = useCountdown(failure?.waitMs ?? 0, attempt)
  const blocked = taken || remaining > 0
  const run = async () => {
    if (blocked) return
    setTaken(true)
    setFailure(null)
    try {
      await send()
    } catch (e) {
      setFailure(failureOf(e))
      setAttempt((i) => i + 1)
      setTaken(false)
      onFailed()
    }
  }
  return { failure, taken, attempt, remaining, blocked, run }
}

/** The alert (said once), the visual countdown and, after a refusal only, the hint. */
function Outcome({
  attempt,
  message,
  remaining,
  hint,
}: {
  attempt: number
  message: string
  remaining: number
  hint: boolean
}) {
  return (
    <div className="flex flex-col gap-1 text-center">
      <p key={attempt} className="min-h-6 text-alert-text" role="alert">
        {message}
      </p>
      {remaining > 0 && (
        <p className="figures text-muted" aria-hidden="true">
          {waitInWords(remaining)}
        </p>
      )}
      {hint && <p className="text-sm text-muted">{PERMISSION_HINT}</p>}
    </div>
  )
}

function Notice({ notice }: { notice: string | null }) {
  if (!notice) return null
  return (
    <p
      role="status"
      className="flex items-center gap-2 rounded-xl bg-progress-soft p-3 text-progress-text"
    >
      <Icon name="clock" className="shrink-0" />
      {notice}
    </p>
  )
}

function Credentials({
  notice,
  email,
  password,
  onEmail,
  onPassword,
  onLegacy,
  onSend,
}: {
  notice: string | null
  email: string
  password: string
  onEmail: (v: string) => void
  onPassword: (v: string) => void
  onLegacy: () => void
  onSend: () => Promise<void>
}) {
  const [missing, setMissing] = useState<string | null>(null)
  const passwordField = useRef<HTMLInputElement>(null)
  const title = useRef<HTMLHeadingElement>(null)
  // The password stays (it can be shown to check it); the field is ready to fix it.
  const a = useAttempt(onSend, () => passwordField.current?.focus())

  // Back here because the session closed: focus goes to the title, and the notice is read next.
  useEffect(() => {
    if (notice) title.current?.focus()
  }, [notice])

  const send = (e: FormEvent) => {
    e.preventDefault()
    if (a.blocked) return
    const lacking = !email.trim() ? 'Escribe tu correo' : !password ? 'Escribe tu contraseña' : null
    setMissing(lacking)
    if (lacking) return
    void a.run()
  }

  const message = a.taken
    ? 'Comprobando…'
    : (missing ?? (a.failure ? failureMessage(a.failure) : ''))

  return (
    <Card title="Tu restaurante desde cualquier lugar" titleRef={title}>
      <p className="-mt-3 text-muted">Entra con el correo y la contraseña de tu cuenta de Faro.</p>
      <Notice notice={notice} />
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
        <PasswordInput
          id="panel-password"
          value={password}
          onChange={onPassword}
          inputRef={passwordField}
        />
        <Outcome
          attempt={a.attempt}
          message={message}
          remaining={a.remaining}
          hint={!a.taken && a.failure?.refused === true}
        />
        <Button type="submit" variant="main" large disabled={a.blocked}>
          {a.taken ? 'Entrando…' : 'Entrar'}
        </Button>
      </form>
      <Button variant="ghost" onClick={onLegacy}>
        {LEGACY_LINK}
      </Button>
    </Card>
  )
}

/**
 * The sign-in of before (docs/PANEL.md): restaurant, username and password, while someone of the
 * restaurant still has no Faro account. The restaurant is typed by its name: it becomes the slug.
 */
export function LegacyCredentials({
  notice,
  onAccount,
  onSend,
}: {
  notice: string | null
  onAccount: () => void
  onSend: (restaurant: string, username: string, password: string) => Promise<void>
}) {
  const [restaurant, setRestaurant] = useState(rememberedRestaurant)
  const [user, setUser] = useState('')
  const [password, setPassword] = useState('')
  const [missing, setMissing] = useState<string | null>(null)
  const passwordField = useRef<HTMLInputElement>(null)
  const title = useRef<HTMLHeadingElement>(null)
  const a = useAttempt(
    () => onSend(restaurant, user.trim(), password),
    () => passwordField.current?.focus(),
  )
  useEffect(() => {
    title.current?.focus()
  }, [])

  const send = (e: FormEvent) => {
    e.preventDefault()
    if (a.blocked) return
    const lacking = !cleanSlug(restaurant)
      ? 'Escribe el nombre del restaurante'
      : !user.trim()
        ? 'Escribe tu usuario'
        : !password
          ? 'Escribe tu contraseña'
          : null
    setMissing(lacking)
    if (lacking) return
    void a.run()
  }
  const message = a.taken
    ? 'Comprobando…'
    : (missing ?? (a.failure ? failureMessage(a.failure) : ''))

  return (
    <Card title="Entrar con tu usuario de antes" titleRef={title}>
      <p className="-mt-3 text-muted">
        Mientras alguien de tu restaurante no tenga correo, puedes entrar con el restaurante, el
        usuario y la contraseña de antes.
      </p>
      <Notice notice={notice} />
      <form onSubmit={send} noValidate className="flex flex-col gap-4">
        <div className="flex flex-col gap-1">
          <label className="flex flex-col gap-1">
            <span className="font-semibold">Restaurante</span>
            <input
              className={fieldClass}
              value={restaurant}
              onChange={(e) => setRestaurant(e.target.value)}
              placeholder="Ej.: La Spritzzería"
              autoComplete="organization"
              autoCorrect="off"
              spellCheck={false}
              maxLength={60}
              aria-describedby="panel-restaurant-help"
            />
          </label>
          <p id="panel-restaurant-help" className="text-sm text-muted">
            El nombre de tu restaurante, como lo ves en la caja.
          </p>
        </div>
        <label className="flex flex-col gap-1">
          <span className="font-semibold">Usuario</span>
          <input
            className={fieldClass}
            value={user}
            onChange={(e) => setUser(e.target.value)}
            autoComplete="username"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            maxLength={40}
          />
        </label>
        <PasswordInput
          id="panel-legacy-password"
          value={password}
          onChange={setPassword}
          inputRef={passwordField}
        />
        <Outcome
          attempt={a.attempt}
          message={message}
          remaining={a.remaining}
          hint={!a.taken && a.failure?.refused === true}
        />
        <Button type="submit" variant="main" large disabled={a.blocked}>
          {a.taken ? 'Entrando…' : 'Entrar'}
        </Button>
      </form>
      <Button variant="ghost" onClick={onAccount}>
        {ACCOUNT_LINK}
      </Button>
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
