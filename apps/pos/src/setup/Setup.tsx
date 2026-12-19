import { type FormEvent, type ReactNode, useEffect, useRef, useState } from 'react'
import { Button } from '../ui/Button'
import { fieldClass } from '../ui/field'
import { Logo } from '../ui/Logo'
import { Group, Option } from '../ui/Options'
import { FORGOT_PASSWORD, newPasswordProblem, PASSWORD_HINT, REPEAT_LABEL } from '../ui/password'
import { asksForFaro, SupportLink } from '../ui/support'

// Installing a register PC from the cloud (task 1.12, ADR-018). A hub without a restaurant serves
// only this: the person signs in with their Faro account, chooses the restaurant and the location,
// and the hub downloads it. Then «Entrar» opens the usual sign-in.

interface SetupLocation {
  id: string
  name: string
  ready: boolean
  hub: { name: string; last_seen_at: string | null } | null
}
interface Place {
  id: string
  name: string
  locations: SetupLocation[]
}
interface Session {
  account: { email: string; name: string }
  must_change_password: boolean
  restaurants: Place[]
}
export interface SetupState {
  state: 'setup' | 'installed' | 'ready'
  local: boolean
  /** `sign_in`: it was cut while registering; it goes on after signing in again. */
  pending: { restaurant: string; sign_in: boolean } | null
  session: Session | null
}
interface Installed {
  restaurant: string
  location: string
  newRestaurant: boolean
  summary: { products: number; tables: number; people: number; printers: number } | null
  admin: { name: string; email: string } | null
  historyFrom: string | null
  printersDown: string[]
}

class SetupFailure extends Error {
  readonly code: string
  readonly data: Record<string, unknown>
  constructor(code: string, message: string, data: Record<string, unknown>) {
    super(message)
    this.code = code
    this.data = data
  }
}

async function post<T>(route: string, body: unknown = {}): Promise<T> {
  let response: Response
  try {
    response = await fetch(`/api/setup/${route}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
  } catch {
    throw new SetupFailure('offline', 'No se pudo hablar con el PC de caja. ¿Sigue prendido?', {})
  }
  const data = (await response.json().catch(() => ({}))) as Record<string, unknown>
  if (response.ok) return data as T
  throw new SetupFailure(
    String(data.error ?? 'error'),
    typeof data.message === 'string' ? data.message : 'Algo falló. Vuelve a intentar.',
    data,
  )
}

/** Whether the hub is waiting to be installed; null while it is not known or it does not say. */
export async function readSetup(timeoutMs = 3_000): Promise<SetupState | null> {
  try {
    const r = await fetch('/api/setup', {
      cache: 'no-store',
      signal: AbortSignal.timeout(timeoutMs),
    })
    if (!r.ok) return null
    return (await r.json()) as SetupState
  } catch {
    return null
  }
}

const when = (iso: string | null) =>
  iso ? new Date(iso).toLocaleString('es-CO', { dateStyle: 'medium', timeStyle: 'short' }) : 'nunca'

const dayName = (day: string) =>
  new Date(`${day}T12:00:00Z`).toLocaleDateString('es-CO', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  })

function Card({
  title,
  focus = true,
  children,
}: {
  title: string
  /** False when a field of the step takes the focus itself. */
  focus?: boolean
  children: ReactNode
}) {
  const heading = useRef<HTMLHeadingElement>(null)
  // Each step takes the focus to its title, so a screen reader says where the person is.
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new title is a new step
  useEffect(() => {
    if (focus) heading.current?.focus()
  }, [title, focus])
  return (
    <main className="min-h-dvh bg-background px-3 py-6 sm:py-12">
      <div className="mx-auto flex max-w-lg flex-col gap-6 rounded-3xl border border-divider bg-surface p-5 shadow-float sm:p-8">
        <Logo />
        <h1 ref={heading} tabIndex={-1} className="text-2xl font-semibold outline-none">
          {title}
        </h1>
        {children}
      </div>
    </main>
  )
}

function Message({ text }: { text: string | null }) {
  return (
    <>
      <p id="setup-message" className="min-h-6 text-alert-text" role="alert">
        {text ?? ''}
      </p>
      {asksForFaro(text) && <SetupSupport />}
    </>
  )
}

/** Faro's number, asked to this PC (which asks the cloud) only when a screen needs it. */
export async function readSupport(): Promise<string | null> {
  try {
    const r = await fetch('/api/setup/support', {
      cache: 'no-store',
      signal: AbortSignal.timeout(10_000),
    })
    if (!r.ok) return null
    const whatsapp = ((await r.json()) as { whatsapp?: unknown } | null)?.whatsapp
    return typeof whatsapp === 'string' ? whatsapp : null
  } catch {
    return null
  }
}

/** «Escribir a Faro por WhatsApp» once the number comes; nothing while Faro has not set one. */
function SetupSupport() {
  const [whatsapp, setWhatsapp] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    readSupport().then((n) => live && setWhatsapp(n))
    return () => {
      live = false
    }
  }, [])
  return <SupportLink whatsapp={whatsapp} />
}

export function Setup({ initial }: { initial: SetupState }) {
  const [session, setSession] = useState<Session | null>(initial.session)
  const [pending, setPending] = useState(initial.pending)
  const [installed, setInstalled] = useState<Installed | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const run = async <T,>(what: string, job: () => Promise<T>): Promise<T | null> => {
    setBusy(what)
    setError(null)
    try {
      return await job()
    } catch (e) {
      if (e instanceof SetupFailure && e.code === 'invalid_ticket') setSession(null)
      setError(e instanceof Error ? e.message : 'Algo falló. Vuelve a intentar.')
      if (e instanceof SetupFailure) throw e
      return null
    } finally {
      setBusy(null)
    }
  }

  if (!initial.local)
    return (
      <Card title="Este PC de caja todavía no está instalado">
        <p>
          Para instalarlo, abre Faro en el mismo PC de caja y entra con el correo de tu cuenta de
          Faro. Después, este equipo podrá entrar.
        </p>
      </Card>
    )

  if (installed) return <Done installed={installed} />

  const pendingScreen = (
    <Card title="La instalación quedó a medias">
      <p>
        Este PC ya es de <strong>{pending?.restaurant || 'tu restaurante'}</strong>, pero no terminó
        de bajar los datos. ¿Se cortó el internet? Revísalo y sigue: no hay que volver a elegir
        nada.
      </p>
      <Message text={error} />
      <Button
        variant="main"
        large
        disabled={busy !== null}
        onClick={() =>
          void run('resume', () => post<Installed>('resume'))
            .then((r) => r && setInstalled(r))
            .catch(() => {})
        }
      >
        {busy ? 'Bajando los datos…' : 'Seguir bajando los datos'}
      </Button>
    </Card>
  )

  // Cut after registering: it goes on with the saved credential. Cut while registering: whoever
  // installs signs in again (and changes the password, if it was temporary) and it goes on.
  if (pending && !pending.sign_in) return pendingScreen

  if (!session)
    return (
      <SignInForm
        busy={busy !== null}
        error={error}
        onSend={(email, password) =>
          void run('sign-in', () => post<Session>('sign-in', { email, password }))
            .then((s) => s && setSession(s))
            .catch(() => {})
        }
      />
    )

  if (session.must_change_password)
    return (
      <NewPassword
        busy={busy !== null}
        error={error}
        onSend={(password) =>
          void run('password', () => post<Session>('password', { password }))
            .then((s) => s && setSession(s))
            .catch(() => {})
        }
      />
    )

  if (pending) return pendingScreen

  return (
    <Choose
      session={session}
      busy={busy}
      error={error}
      onInstall={async (choice) => {
        try {
          const r = await run('install', () => post<Installed>('install', choice))
          if (r) setInstalled(r)
          return null
        } catch (e) {
          // The location has a register PC: the person confirms replacing it.
          if (e instanceof SetupFailure && e.code === 'location_has_hub') {
            setError(null)
            return e.data.hub as SetupLocation['hub']
          }
          // The PC was registered but the download was cut: it continues from there.
          const now = await readSetup()
          if (now?.pending) setPending(now.pending)
          return null
        }
      }}
    />
  )
}

export function SignInForm({
  busy,
  error,
  onSend,
}: {
  busy: boolean
  error: string | null
  onSend: (email: string, password: string) => void
}) {
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [missing, setMissing] = useState<string | null>(null)
  const send = (e: FormEvent) => {
    e.preventDefault()
    if (busy) return
    if (!email.trim() || !password) {
      setMissing(!email.trim() ? 'Escribe tu correo' : 'Escribe tu contraseña')
      return
    }
    setMissing(null)
    onSend(email, password)
  }
  const problem = missing ?? error
  return (
    <Card title="Instalar este PC de caja" focus={false}>
      <p className="text-muted">
        Entra con el correo y la contraseña de tu cuenta de Faro. Este PC baja de la nube la carta,
        el plano, el personal y las cuentas de las mesas que están abiertas.
      </p>
      <form className="flex flex-col gap-4" onSubmit={send}>
        <label className="flex flex-col gap-1">
          <span className="font-semibold">Correo</span>
          <input
            className={fieldClass}
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            autoComplete="username"
            aria-invalid={missing === 'Escribe tu correo' || undefined}
            aria-describedby="setup-message"
            // biome-ignore lint/a11y/noAutofocus: it is the only thing to do on this screen
            autoFocus
            autoCapitalize="off"
            spellCheck={false}
            maxLength={254}
          />
        </label>
        <label className="flex flex-col gap-1">
          <span className="font-semibold">Contraseña</span>
          <input
            className={fieldClass}
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete="current-password"
            aria-invalid={missing === 'Escribe tu contraseña' || error !== null || undefined}
            aria-describedby="setup-message"
            maxLength={200}
          />
        </label>
        <Message text={busy ? 'Comprobando…' : problem} />
        <Button type="submit" variant="main" large disabled={busy}>
          Entrar
        </Button>
      </form>
      <p className="text-muted">{FORGOT_PASSWORD}</p>
    </Card>
  )
}

export function NewPassword({
  busy,
  error,
  onSend,
}: {
  busy: boolean
  error: string | null
  onSend: (password: string) => void
}) {
  const [password, setPassword] = useState('')
  const [again, setAgain] = useState('')
  const [problem, setProblem] = useState<string | null>(null)
  const send = (e: FormEvent) => {
    e.preventDefault()
    if (busy) return
    const wrong = newPasswordProblem(password, again)
    if (wrong) return setProblem(wrong)
    setProblem(null)
    onSend(password)
  }
  return (
    <Card title="Pon tu contraseña" focus={false}>
      <p className="text-muted">
        Entraste con una contraseña temporal. Escoge la tuya: con ella instalas los PC de caja de tu
        restaurante.
      </p>
      <form className="flex flex-col gap-4" onSubmit={send}>
        <label className="flex flex-col gap-1">
          <span className="font-semibold">Contraseña nueva</span>
          <span id="setup-password-hint" className="text-muted">
            {PASSWORD_HINT}
          </span>
          <input
            className={fieldClass}
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            aria-describedby="setup-password-hint setup-message"
            aria-invalid={problem !== null || undefined}
            autoComplete="new-password"
            // biome-ignore lint/a11y/noAutofocus: it is the only thing to do on this screen
            autoFocus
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
            maxLength={200}
          />
        </label>
        <Message text={busy ? 'Guardando…' : (problem ?? error)} />
        <Button type="submit" variant="main" large disabled={busy}>
          Guardar y seguir
        </Button>
      </form>
    </Card>
  )
}

interface ChoiceBody {
  restaurant_id: string
  location_id: string | null
  location_name?: string
  replace: boolean
}

function Choose({
  session,
  busy,
  error,
  onInstall,
}: {
  session: Session
  busy: string | null
  error: string | null
  onInstall: (choice: ChoiceBody) => Promise<SetupLocation['hub'] | null>
}) {
  const { restaurants } = session
  const [restaurantId, setRestaurantId] = useState<string | null>(
    restaurants.length === 1 ? (restaurants[0]?.id ?? null) : null,
  )
  const restaurant = restaurants.find((r) => r.id === restaurantId) ?? null
  const usable = restaurant?.locations.filter((l) => l.ready) ?? []
  const [locationId, setLocationId] = useState<string | null>(null)
  const [newName, setNewName] = useState('Principal')
  const [replacing, setReplacing] = useState<SetupLocation['hub'] | null>(null)

  // With one location ready, it is chosen.
  useEffect(() => {
    setLocationId(usable.length === 1 ? (usable[0]?.id ?? null) : null)
    setReplacing(null)
  }, [usable.length, usable[0]?.id])

  if (restaurants.length === 0)
    return (
      <Card title={`Hola, ${session.account.name}`}>
        <p>
          Tu cuenta todavía no tiene restaurantes. Pídele a quien te vendió Faro que te agregue al
          tuyo.
        </p>
        <SetupSupport />
      </Card>
    )

  const empty = restaurant !== null && restaurant.locations.length === 0
  const location = restaurant?.locations.find((l) => l.id === locationId) ?? null
  const choice = (replace: boolean): ChoiceBody | null =>
    restaurant === null
      ? null
      : empty
        ? {
            restaurant_id: restaurant.id,
            location_id: null,
            location_name: newName.trim() || 'Principal',
            replace,
          }
        : location
          ? { restaurant_id: restaurant.id, location_id: location.id, replace }
          : null

  const go = async (replace: boolean) => {
    const c = choice(replace)
    if (!c) return
    const hub = await onInstall(c)
    if (hub) setReplacing(hub)
  }

  if (busy === 'install') return <Downloading name={restaurant?.name ?? 'tu restaurante'} />

  if (replacing && restaurant && location)
    return (
      <Card title="Esa sede ya tiene un PC de caja">
        <p>
          <strong>{replacing.name}</strong> atiende {location.name}; se conectó por última vez el{' '}
          {when(replacing.last_seen_at)}.
        </p>
        <p>
          Si sigues, este PC lo reemplaza y ese PC dejará de atender: los celulares tendrán que
          entrar aquí. Los pedidos y pagos que ese PC no alcanzó a subir a la nube no llegarán a
          este.
        </p>
        <Message text={error} />
        <Button variant="danger" large onClick={() => void go(true)}>
          Reemplazar ese PC de caja
        </Button>
        <Button variant="ghost" onClick={() => setReplacing(null)}>
          Volver
        </Button>
      </Card>
    )

  return (
    <Card title={`Hola, ${session.account.name}`}>
      {restaurants.length > 1 && (
        <section className="flex flex-col gap-2">
          <h2 className="font-semibold">¿Qué restaurante es?</h2>
          <Group label="Restaurante" className="flex flex-col gap-2">
            {restaurants.map((r) => (
              <Option
                key={r.id}
                shape="card"
                selected={r.id === restaurantId}
                onChoose={() => setRestaurantId(r.id)}
              >
                {r.name}
              </Option>
            ))}
          </Group>
        </section>
      )}
      {restaurant && empty && (
        <section className="flex flex-col gap-2">
          <p>
            <strong>{restaurant.name}</strong> todavía no tiene datos: este PC empieza vacío y tú
            quedas como administrador.
          </p>
          <label className="flex flex-col gap-1">
            <span className="font-semibold">Nombre de la sede</span>
            <input
              className={fieldClass}
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              maxLength={60}
            />
          </label>
        </section>
      )}
      {restaurant && !empty && (
        <section className="flex flex-col gap-2">
          {restaurants.length === 1 && <p className="text-lg font-semibold">{restaurant.name}</p>}
          <h2 className="font-semibold">¿Qué sede atiende este PC?</h2>
          <Group label="Sede" className="flex flex-col gap-2">
            {restaurant.locations.map((l) => (
              <Option
                key={l.id}
                shape="card"
                selected={l.id === locationId}
                onChoose={() => setLocationId(l.id)}
                disabled={!l.ready}
                describedBy={l.ready ? undefined : `not-ready-${l.id}`}
                detail={
                  l.hub
                    ? `PC de caja actual: ${l.hub.name} (último contacto: ${when(l.hub.last_seen_at)})`
                    : undefined
                }
              >
                {l.name}
              </Option>
            ))}
          </Group>
          {restaurant.locations
            .filter((l) => !l.ready)
            .map((l) => (
              <p key={l.id} id={`not-ready-${l.id}`} className="text-muted">
                {l.name}: su PC de caja todavía no subió los datos a la nube. Prende ese PC con la
                versión nueva de Faro y con internet, espera unos minutos y vuelve a intentar.
              </p>
            ))}
        </section>
      )}
      <Message text={error} />
      {restaurant !== null && choice(false) === null && (
        <p id="setup-choose-hint" className="text-muted">
          Elige una sede para seguir.
        </p>
      )}
      <Button
        variant="main"
        large
        disabled={busy !== null || choice(false) === null}
        aria-describedby={choice(false) === null ? 'setup-choose-hint' : undefined}
        onClick={() => void go(false)}
      >
        Instalar aquí
      </Button>
    </Card>
  )
}

/** While the hub downloads: after a while it says what to do if the internet was cut. */
function Downloading({ name }: { name: string }) {
  const [slow, setSlow] = useState(false)
  useEffect(() => {
    const t = setTimeout(() => setSlow(true), 90_000)
    return () => clearTimeout(t)
  }, [])
  return (
    <Card title={`Bajando ${name}…`}>
      <p role="status">
        {slow
          ? 'Sigue bajando. Si se cortó el internet, Faro te avisa y puedes seguir después desde donde quedó.'
          : 'Estamos bajando la carta, el plano, el personal y las cuentas abiertas. Puede tardar un minuto; no cierres esta ventana.'}
      </p>
    </Card>
  )
}

function Done({ installed }: { installed: Installed }) {
  const [waiting, setWaiting] = useState(false)
  const enter = async () => {
    setWaiting(true)
    // The hub restarts to serve normally: it is waited for and the page opens again.
    for (let i = 0; i < 40; i++) {
      const s = await readSetup()
      if (s?.state === 'ready') break
      await new Promise((r) => setTimeout(r, 500))
    }
    window.location.reload()
  }
  const s = installed.summary
  return (
    <Card title="Listo: este PC de caja quedó instalado">
      <p>
        <strong>{installed.restaurant}</strong> · {installed.location}
      </p>
      {s && (
        <ul className="list-disc pl-5">
          <li>{s.products} productos en la carta</li>
          <li>{s.tables} mesas</li>
          <li>{s.people} personas del personal, con sus mismos PIN y contraseñas</li>
          <li>{s.printers} impresoras</li>
        </ul>
      )}
      {installed.admin && (
        <section className="flex flex-col gap-1 rounded-2xl border border-divider bg-surface-2/60 p-4">
          <p>Entras a la caja con:</p>
          <p>
            Correo: <strong className="font-mono">{installed.admin.email}</strong>
          </p>
          <p>Contraseña: la misma de tu cuenta de Faro.</p>
          <p className="text-muted">
            Para autorizar anulaciones y descuentos en el salón, crea un Supervisor en Personal y
            roles: él entra con PIN.
          </p>
        </section>
      )}
      {installed.printersDown.length > 0 && (
        <p role="alert" className="rounded-2xl border border-alert-strong p-4">
          {installed.printersDown.length === 1 ? 'La impresora ' : 'Las impresoras '}
          <strong>{installed.printersDown.join(', ')}</strong>{' '}
          {installed.printersDown.length === 1 ? 'no responde' : 'no responden'} desde este PC.
          Revisa que estén prendidas y conectadas a la red del local. Si cambió su dirección,
          corrígela en la caja, en Cocina e impresoras.
        </p>
      )}
      {installed.historyFrom && (
        <p className="text-muted">
          En este PC los reportes van desde el {dayName(installed.historyFrom)}. Los días anteriores
          se ven en el panel del dueño, en internet.
        </p>
      )}
      <p className="text-muted">
        Los celulares y la cocina tienen que volver a entrar: abre Faro en cada uno con la dirección
        de este PC (sale en la caja, en Personal y roles → Equipos).
      </p>
      <p className="sr-only" role="status">
        {waiting ? 'Abriendo Faro…' : ''}
      </p>
      <Button variant="main" large disabled={waiting} onClick={() => void enter()}>
        {waiting ? 'Abriendo…' : 'Entrar'}
      </Button>
    </Card>
  )
}
