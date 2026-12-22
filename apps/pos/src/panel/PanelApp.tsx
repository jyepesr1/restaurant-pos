import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Button } from '../ui/Button'
import { applyBrand, isBrand } from '../ui/brand'
import { navigate, useRoute } from '../ui/route'
import {
  type Me,
  type PanelApi,
  PanelError,
  type PanelRestaurant,
  panelApi,
  rulesOf,
  SESSION_CLOSED,
} from './api'
import { Dashboard } from './Dashboard'
import { createLive, LiveContext, type LiveFeed, liveUrl } from './live'
import { PanelMenu, PanelStaff, RemoteProvider } from './PanelActions'
import { PanelAlerts } from './PanelAlerts'
import { PanelEdit } from './PanelEdit'
import { PanelFloor } from './PanelFloor'
import { PanelFrame, SECTIONS } from './PanelFrame'
import { PanelInventory } from './PanelInventory'
import { PanelKitchen } from './PanelKitchen'
import { PanelRegister } from './PanelRegister'
import { CsvButton, PanelReports, useCloudReports } from './PanelReports'
import { PanelSignIn } from './PanelSignIn'
import { seesSignInFailures } from './PanelSignInFailures'
import { rememberChosen } from './restaurant'
import { checkMe, type SessionChecks, sessionChecks } from './session-checks'
import { createTabs, sameIdentity } from './tabs'

// The owner's panel in the cloud (task 1.11c-1, ADR-017). It opens by asking who is signed in
// (the cookie may still be valid); without a session, «Entrar». A 401 later takes it back there
// with a notice.

type Session =
  | { state: 'checking' }
  | { state: 'offline'; message: string }
  | { state: 'signed-out'; notice: string | null }
  | { state: 'signed-in'; me: Me }

/** The other tabs of this browser (they share the cookie): one per page. */
let defaultTabs: ReturnType<typeof createTabs> | null = null
const browserTabs = () => {
  defaultTabs ??= createTabs()
  return defaultTabs
}

/** Whether the person can see the dashboard and the reports. */
export const canViewReports = (me: Me) => me.user.permissions.includes('view_reports')

export function PanelApp({
  api: given,
  live = given === undefined,
  tabs = browserTabs(),
}: {
  api?: PanelApi
  /** Opens the live WebSocket (task 1.11c-2); off by default with a given (test) client. */
  live?: boolean
  /** The other open tabs of the panel (review 1.15, Codex #10). */
  tabs?: Pick<ReturnType<typeof createTabs>, 'announce' | 'listen'>
}) {
  const [session, setSession] = useState<Session>({ state: 'checking' })
  const api = useMemo(
    () => given ?? panelApi({ onUnauthorized: () => setSession(signedOut(SESSION_CLOSED)) }),
    [given],
  )
  const shown = useRef<Session>(session)
  shown.current = session
  // Bumped by «Reintentar»: asks again who is signed in.
  const [check, setCheck] = useState(0)
  // Every `api.me()` and every change made here share it: only the newest one decides who the tab
  // is (an older answer that arrives last is ignored).
  const checks = useMemo(() => sessionChecks(), [])
  /** A change of the session made in this tab: whatever was being checked is old. */
  const change = (next: Session) => {
    checks.changed()
    setSession(next)
  }

  /**
   * Another tab changed the shared session (another restaurant, signing in or out, a new
   * password), or the live check answered: who this tab is now, before showing anything else.
   */
  const revalidate = useMemo(
    () => (fresh: Me) => {
      const now = shown.current
      if (now.state === 'signed-in' && sameIdentity(now.me, fresh)) return
      setSession({ state: 'signed-in', me: fresh })
    },
    [],
  )
  useEffect(
    () =>
      tabs.listen(() => {
        // Still opening: the first check is asked again, so the newest one opens the panel.
        if (shown.current.state === 'checking') return setCheck((n) => n + 1)
        checkMe(checks, () => api.me(), {
          me: revalidate,
          failed: (e) => {
            if (e instanceof PanelError && e.kind === 'unauthorized')
              setSession((s) => (s.state === 'signed-in' ? signedOut(SESSION_CLOSED) : s))
          },
        }).catch(() => {})
      }),
    [api, tabs, revalidate, checks],
  )

  /** A screen got a 403: who the session is (and what it may do) is read again. */
  const refreshMe = useCallback(() => {
    checkMe(checks, () => api.me(), {
      me: revalidate,
      failed: (e) => {
        if (e instanceof PanelError && e.kind === 'unauthorized')
          setSession((s) => (s.state === 'signed-in' ? signedOut(SESSION_CLOSED) : s))
      },
    }).catch(() => {})
  }, [api, checks, revalidate])

  // biome-ignore lint/correctness/useExhaustiveDependencies: `check` is the retry
  useEffect(() => {
    let current = true
    setSession({ state: 'checking' })
    checkMe(checks, () => api.me(), {
      wanted: () => current,
      me: (me) => setSession({ state: 'signed-in', me }),
      // Without internet it is not known whether there is a session: it says so and retries.
      failed: (e) =>
        setSession(
          e instanceof PanelError && e.kind === 'offline'
            ? { state: 'offline', message: e.message }
            : signedOut(null),
        ),
    }).catch(() => {})
    return () => {
      current = false
    }
  }, [api, check, checks])

  if (session.state === 'checking') return <p className="p-6 text-muted">Abriendo el panel…</p>
  if (session.state === 'offline')
    return <Offline message={session.message} onRetry={() => setCheck((n) => n + 1)} />
  if (session.state === 'signed-out')
    return (
      <PanelSignIn
        api={api}
        notice={session.notice}
        onSignedIn={(me) => {
          change({ state: 'signed-in', me })
          tabs.announce()
          navigate('/')
        }}
      />
    )
  const signedIn = (
    <SignedIn
      api={api}
      me={session.me}
      onRefreshMe={refreshMe}
      onSignOut={() => {
        // The session is forgotten here even if the cloud does not answer: the cookie expires.
        void api
          .signOut()
          .catch(() => {})
          .finally(() => tabs.announce())
        change(signedOut(null))
      }}
      onSwitchRestaurant={async (r) => {
        const me = await api.switchRestaurant(r.id)
        rememberChosen(r)
        change({ state: 'signed-in', me })
        tabs.announce()
        navigate('/')
      }}
      onChangePassword={async (current, password) => {
        // The cloud ends every other session of the account and gives this one a new one.
        const me = await api.changePassword(current, password)
        change({ state: 'signed-in', me })
        tabs.announce()
      }}
    />
  )
  return live ? (
    // Another restaurant is another session and another live room: the connection starts again.
    <Live
      key={session.me.restaurant.id}
      api={api}
      checks={checks}
      onMe={revalidate}
      onSignedOut={() => change(signedOut(SESSION_CLOSED))}
    >
      {signedIn}
    </Live>
  ) : (
    signedIn
  )
}

/**
 * The tab's live connection while there is a session (docs/PANEL.md#aviso-en-vivo-websocket): the screens below
 * read again when the cloud says something changed. If the session ended, back to «Entrar».
 */
function Live({
  api,
  checks,
  onMe,
  onSignedOut,
  children,
}: {
  api: PanelApi
  /** Shared with the tab: an older answer than another check or change is ignored. */
  checks: SessionChecks
  /** Who the session is now, as the live check found it: another restaurant replaces this one. */
  onMe: (me: Me) => void
  onSignedOut: () => void
  children: ReactNode
}) {
  const current = useRef({ api, checks, onMe, onSignedOut })
  current.current = { api, checks, onMe, onSignedOut }
  // A stopped connection (another restaurant, signed out) no longer says who the tab is.
  const stopped = useRef(false)
  const [connection] = useState(() =>
    createLive({
      url: liveUrl(),
      checkSession: () =>
        checkMe(current.current.checks, () => current.current.api.me(), {
          wanted: () => !stopped.current,
          me: (me) => current.current.onMe(me),
        }),
      onSignedOut: () => {
        if (!stopped.current) current.current.onSignedOut()
      },
    }),
  )
  useEffect(() => {
    stopped.current = false
    connection.start()
    return () => {
      stopped.current = true
      connection.stop()
    }
  }, [connection])
  const feed: LiveFeed = connection
  return <LiveContext.Provider value={feed}>{children}</LiveContext.Provider>
}

const signedOut = (notice: string | null): Session => ({ state: 'signed-out', notice })

/** Opening without internet: nothing to show yet, only to try again. */
export function Offline({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <main className="flex min-h-dvh items-start justify-center px-4 py-10 sm:items-center">
      <div className="flex w-full max-w-md flex-col gap-4 rounded-3xl border border-divider bg-surface p-5 shadow-float sm:p-8">
        <h1 className="font-heading text-2xl font-bold tracking-tight">
          No se pudo abrir el panel
        </h1>
        <p role="status">{message}</p>
        <Button variant="main" large onClick={onRetry}>
          Reintentar
        </Button>
      </div>
    </main>
  )
}

/** The section a route opens: `/` is «Hoy», or «Salón» for whoever cannot see the reports. */
export function sectionOf(route: string, me: Me): string {
  const known = SECTIONS.some((s) => s.route === route)
  const section = known ? route : '/'
  return section === '/' && !canViewReports(me) ? '/floor' : section
}

function SignedIn({
  api,
  me,
  onSignOut,
  onSwitchRestaurant,
  onChangePassword,
  onRefreshMe,
}: {
  api: PanelApi
  me: Me
  /** A screen got a 403: the session's permissions are read again. */
  onRefreshMe?: () => void
  onSignOut: () => void
  onSwitchRestaurant: (restaurant: PanelRestaurant) => Promise<void>
  onChangePassword: (current: string, password: string) => Promise<void>
}) {
  const { route } = useRoute()
  // The restaurant's brand, as the register shows it: an unknown one is Faro's. It is remembered
  // on the device (panel.html paints it before loading next time).
  const brand = me.restaurant.brand
  useEffect(() => {
    applyBrand(isBrand(brand) ? brand : 'faro')
  }, [brand])
  const section = sectionOf(route, me)
  // Whoever only sees the floor lands there; the address says so (Back does not return to `/`).
  useEffect(() => {
    if (section !== route && location.pathname !== section) history.replaceState(null, '', section)
  }, [section, route])
  const allowed = canViewReports(me)
  const frame = (title: string, children: ReactNode) => (
    <PanelFrame
      me={me}
      route={section}
      title={title}
      onSignOut={onSignOut}
      onSwitchRestaurant={onSwitchRestaurant}
      onChangePassword={onChangePassword}
    >
      {children}
    </PanelFrame>
  )
  const timeZone = me.restaurant.time_zone
  return (
    <RemoteProvider api={api} me={me}>
      {screen()}
    </RemoteProvider>
  )
  function screen() {
    switch (section) {
      case '/floor':
        return frame('Salón', <PanelFloor api={api} timeZone={timeZone} />)
      case '/kitchen':
        return frame('Cocina', <PanelKitchen api={api} timeZone={timeZone} />)
      case '/menu':
        return frame('Carta', <PanelMenu api={api} onForbidden={onRefreshMe} />)
      case '/staff':
        return frame(
          'Personal',
          me.user.permissions.includes('manage_users') ? (
            <PanelStaff api={api} onForbidden={onRefreshMe} />
          ) : (
            <NoPermission />
          ),
        )
      case '/inventory':
        return frame(
          'Inventario',
          me.user.permissions.includes('manage_inventory') ? (
            <PanelInventory api={api} timeZone={timeZone} onForbidden={onRefreshMe} />
          ) : (
            <NoPermission />
          ),
        )
      case '/edit':
        return frame('Editar', <PanelEdit api={api} me={me} onBrandChanged={onRefreshMe} />)
      case '/alerts':
        return frame(
          'Alertas',
          allowed ? (
            <PanelAlerts api={api} place={{ timeZone, rules: rulesOf(me) }} />
          ) : (
            <NoPermission />
          ),
        )
      case '/register':
        return frame(
          'Caja',
          allowed ? (
            <PanelRegister
              api={api}
              place={{ timeZone, rules: rulesOf(me) }}
              seesFailures={seesSignInFailures(me.user.permissions)}
            />
          ) : (
            <NoPermission />
          ),
        )
      case '/reports':
        return allowed ? (
          <ReportsSection
            api={api}
            me={me}
            onSignOut={onSignOut}
            onSwitchRestaurant={onSwitchRestaurant}
            onChangePassword={onChangePassword}
          />
        ) : (
          frame('Reportes', <NoPermission />)
        )
      default:
        return frame(
          'Hoy',
          allowed ? (
            <Dashboard api={api} place={{ timeZone, rules: rulesOf(me) }} />
          ) : (
            <NoPermission />
          ),
        )
    }
  }
}

function ReportsSection({
  api,
  me,
  onSignOut,
  onSwitchRestaurant,
  onChangePassword,
}: {
  api: PanelApi
  me: Me
  onSignOut: () => void
  onSwitchRestaurant: (restaurant: PanelRestaurant) => Promise<void>
  onChangePassword: (current: string, password: string) => Promise<void>
}) {
  const state = useCloudReports(api)
  const rules = rulesOf(me)
  return (
    <PanelFrame
      me={me}
      route="/reports"
      title="Reportes"
      onSignOut={onSignOut}
      onSwitchRestaurant={onSwitchRestaurant}
      onChangePassword={onChangePassword}
      actions={<CsvButton state={state} rules={rules} restaurant={me.restaurant.name} />}
    >
      <PanelReports state={state} rules={rules} />
    </PanelFrame>
  )
}

/** Hoy, Alertas, Caja and Reportes ask for «Ver todos los reportes». */
export function NoPermission() {
  return (
    <div className="flex flex-col gap-3 rounded-2xl border border-divider bg-surface p-5">
      <h2 className="text-lg font-semibold">Tu rol no puede ver esta sección</h2>
      <p className="text-muted">
        Para verla, pide al administrador que le dé a tu rol el permiso «Ver todos los reportes».
      </p>
      <Button className="self-start" onClick={() => location.reload()}>
        Ya me lo dieron: volver a cargar
      </Button>
    </div>
  )
}
