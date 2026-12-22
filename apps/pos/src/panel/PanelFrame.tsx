import { type ReactNode, useEffect, useRef, useState } from 'react'
import { Button } from '../ui/Button'
import { Icon, type IconName } from '../ui/icons'
import { FaroMark } from '../ui/Logo'
import { tabClass } from '../ui/Options'
import { leaveThen, navigate } from '../ui/route'
import { ScrollRow } from '../ui/ScrollRow'
import { SidePanel } from '../ui/SidePanel'
import { ThemeButton } from '../ui/ThemeChoice'
import type { Me, PanelRestaurant } from './api'
import { type LiveState, useLiveState } from './live'
import { PanelPasswordForm } from './PanelAccount'
import { PendingRequests } from './PanelActions'
import { RestaurantChoice } from './PanelSignIn'

// The frame of the owner's panel: the restaurant and who entered at the top, with dark mode and
// «Salir». The sections go in a bar at the bottom on the phone (within reach of the thumb) and at
// the top on wider screens. Each one shows only to whoever has its permission (docs/PANEL.md):
// the floor and the kitchen ask only for «Entrar desde fuera del local».

export interface Section {
  route: string
  name: string
  icon: IconName
  /** The permission it asks for, besides the session. */
  needs: 'view_reports' | 'remote_access' | 'manage_users' | 'manage_inventory'
  /** On the phone it goes in «Más», not in the bar. */
  more?: boolean
  /** Besides `needs`, at least one of these (what can be edited, task 1.11b). */
  withAny?: readonly string[]
}

export const SECTIONS: readonly Section[] = [
  { route: '/', name: 'Hoy', icon: 'gauge', needs: 'view_reports' },
  { route: '/floor', name: 'Salón', icon: 'floorPlan', needs: 'remote_access' },
  { route: '/kitchen', name: 'Cocina', icon: 'fire', needs: 'remote_access' },
  { route: '/alerts', name: 'Alertas', icon: 'warning', needs: 'view_reports' },
  { route: '/register', name: 'Caja', icon: 'bill', needs: 'view_reports', more: true },
  { route: '/reports', name: 'Reportes', icon: 'chart', needs: 'view_reports', more: true },
  // Task 1.11d: sold out from the panel, and closing sessions or blocking a person.
  { route: '/menu', name: 'Carta', icon: 'menu', needs: 'remote_access', more: true },
  { route: '/staff', name: 'Personal', icon: 'person', needs: 'manage_users', more: true },
  // Tasks 2.1 and 2.2: the ingredients, their stock and the recipes.
  {
    route: '/inventory',
    name: 'Inventario',
    icon: 'box',
    needs: 'manage_inventory',
    more: true,
  },
  // Task 1.11b: the menu, the floor plan and the register's rules, edited in the cloud.
  {
    route: '/edit',
    name: 'Editar',
    icon: 'pencil',
    needs: 'remote_access',
    more: true,
    withAny: ['edit_catalog', 'edit_prices', 'manage_devices', 'manage_users'],
  },
]

/** How many sections fit in the phone's bar besides «Más» (five tabs on a 320 px phone). */
const BAR_SIZE = 4

/**
 * The phone's bar and «Más». Whoever edits gets «Editar» in the bar (review of 1.11b: a price was
 * four taps away): Más → Editar → product → Guardar becomes Editar → product → Guardar. If the bar
 * is full, «Cocina» (the least looked at from outside the restaurant) moves to «Más».
 */
export function phoneBar(sections: readonly Section[]): { inBar: Section[]; inMore: Section[] } {
  const edit = sections.find((s) => s.route === '/edit')
  let bar = sections.filter((s) => !s.more)
  if (edit) {
    if (bar.length >= BAR_SIZE) bar = bar.filter((s) => s.route !== '/kitchen')
    bar = [...bar.slice(0, BAR_SIZE - 1), edit]
  }
  return { inBar: bar, inMore: sections.filter((s) => !bar.includes(s)) }
}

/** The sections this person can open, in order. */
export const sectionsFor = (me: Me) =>
  SECTIONS.filter(
    (s) =>
      me.user.permissions.includes(s.needs) &&
      (!s.withAny || s.withAny.some((p) => me.user.permissions.includes(p))),
  )

export function PanelFrame({
  me,
  route,
  title,
  actions,
  onSignOut,
  onSwitchRestaurant,
  onChangePassword,
  children,
}: {
  me: Me
  route: string
  title: string
  /** The screen's own buttons, next to the title. */
  actions?: ReactNode
  onSignOut: () => void
  /** Opens another restaurant of the same Faro account (ADR-019). */
  onSwitchRestaurant?: (restaurant: PanelRestaurant) => Promise<void>
  /** «Mi cuenta → Cambiar contraseña» (only signed in with a Faro account). */
  onChangePassword?: (current: string, password: string) => Promise<void>
  children: ReactNode
}) {
  const liveState = useLiveState()
  const heading = useRef<HTMLHeadingElement>(null)
  useEffect(() => {
    document.title = `${title} · ${me.restaurant.name}`
  }, [title, me.restaurant.name])
  // Focus goes to the title on arriving at a section, as in the register.
  // biome-ignore lint/correctness/useExhaustiveDependencies: only when the section changes
  useEffect(() => {
    heading.current?.focus({ preventScroll: true })
  }, [route])

  const [moreOpen, setMoreOpen] = useState(false)
  const [switching, setSwitching] = useState(false)
  const [accountOpen, setAccountOpen] = useState(false)
  // Whoever signed in with a username from before has no Faro account to change here.
  const account = onChangePassword && me.account ? me.account : null
  const restaurants = me.account?.restaurants ?? []
  const canSwitch = onSwitchRestaurant !== undefined && restaurants.length > 1
  const sections = sectionsFor(me)
  const { inBar, inMore } = phoneBar(sections)
  const tab = (s: Section, look: 'row' | 'bar' | 'list') => {
    const current = s.route === route
    return (
      <button
        key={s.route}
        type="button"
        aria-current={current ? 'page' : undefined}
        // An editor with unsaved changes (the floor plan) asks before leaving (review of 1.11b).
        // «Más» closes first, so the question shows on the screen being left.
        onClick={() => {
          setMoreOpen(false)
          leaveThen(() => navigate(s.route))
        }}
        className={
          look === 'row'
            ? tabClass(current)
            : `flex min-w-0 items-center gap-2 rounded-lg transition-colors focus-visible:outline-3 focus-visible:outline-focus ${
                current
                  ? 'bg-action-soft font-semibold text-action-text'
                  : 'font-medium text-foreground hover:bg-surface-2'
              } ${look === 'bar' ? 'min-h-14 flex-1 flex-col justify-center gap-0.5 text-sm' : 'min-h-12 shrink-0 px-3'}`
        }
      >
        <Icon name={s.icon} className="size-5 shrink-0" />
        {/* Five tabs on a 320 px phone: a long name is cut, never pushes the others out. */}
        <span className="max-w-full truncate">{s.name}</span>
      </button>
    )
  }

  return (
    <div className="flex min-h-dvh flex-col">
      <button
        type="button"
        onClick={() => document.getElementById('content')?.focus()}
        className="sr-only z-50 rounded-lg bg-action-strong px-4 py-3 font-semibold text-white focus:not-sr-only focus:fixed focus:top-2 focus:left-2"
      >
        Saltar al contenido
      </button>
      <header className="sticky top-0 z-30 border-b border-divider bg-sidebar">
        <div className="mx-auto flex min-h-16 max-w-6xl items-center gap-2 px-3 py-2 md:px-6">
          {/* The restaurant and who entered, where the logo with name says «con Faro». */}
          <span className="mr-auto flex min-w-0 items-center gap-2.5">
            {/* On the narrowest phones the name needs the room: it is what tells one from another. */}
            <FaroMark className="size-9 shrink-0 max-[359px]:hidden" />
            <span className="flex min-w-0 flex-col leading-tight">
              <span className="truncate text-lg font-semibold max-[359px]:text-base">
                {me.restaurant.name}
              </span>
              <span className="truncate text-sm text-muted">{me.user.name}</span>
            </span>
          </span>
          {canSwitch && (
            // On the phone «Restaurante» with its icon: «Cambiar» alone clashed with «Cambiar
            // contraseña» (review 1.15, UX 13).
            <Button
              variant="ghost"
              icon="dish"
              aria-haspopup="dialog"
              aria-label="Cambiar de restaurante"
              onClick={() => setSwitching(true)}
              className="max-sm:px-2"
            >
              <span className="max-sm:hidden">Cambiar de restaurante</span>
              <span className="sm:hidden">Restaurante</span>
            </Button>
          )}
          {account && (
            <Button
              variant="ghost"
              icon="person"
              aria-haspopup="dialog"
              onClick={() => setAccountOpen(true)}
              className="max-sm:px-2"
            >
              <span className="max-sm:sr-only">Mi cuenta</span>
            </Button>
          )}
          <ThemeButton />
          <Button variant="ghost" icon="exit" onClick={onSignOut} className="max-sm:px-2">
            Salir
          </Button>
        </div>
      </header>
      {/* In their own row: ten sections do not fit next to the restaurant's name. One line that
          scrolls sideways, and out of the fixed bar: it leaves with the page, so on a tablet it
          never covers what is being read. */}
      <SectionsRow route={route}>{sections.map((s) => tab(s, 'row'))}</SectionsRow>

      <main
        id="content"
        tabIndex={-1}
        className="mx-auto flex w-full max-w-6xl flex-1 flex-col gap-4 p-4 pb-28 outline-none md:p-6 md:pb-6"
      >
        {/* A waiter's request for authorization shows on every tab (task 1.11d). */}
        <PendingRequests />
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <h1 ref={heading} tabIndex={-1} className="text-xl font-semibold outline-none">
              {title}
            </h1>
            {/* «Inventario» reads when it opens and after each save, not every few seconds. */}
            {route !== '/inventory' && <LiveMark state={liveState} />}
          </div>
          {actions}
        </div>
        {children}
      </main>

      <nav
        aria-label="Secciones"
        className="fixed inset-x-0 bottom-0 z-30 flex gap-1 border-t border-divider bg-sidebar px-3 pt-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] md:hidden"
      >
        {inBar.map((s) => tab(s, 'bar'))}
        {inMore.length > 0 && (
          <button
            type="button"
            aria-haspopup="dialog"
            aria-current={inMore.some((s) => s.route === route) ? 'page' : undefined}
            onClick={() => setMoreOpen(true)}
            className={`flex min-h-14 min-w-0 flex-1 flex-col items-center justify-center gap-0.5 rounded-lg text-sm font-medium transition-colors focus-visible:outline-3 focus-visible:outline-focus ${
              inMore.some((s) => s.route === route)
                ? 'bg-action-soft text-action-text'
                : 'text-foreground hover:bg-surface-2'
            }`}
          >
            <Icon name="ellipsis" className="size-5 shrink-0" />
            Más
          </button>
        )}
      </nav>
      {canSwitch && (
        <SidePanel
          opened={switching}
          title="Cambiar de restaurante"
          onClose={() => setSwitching(false)}
        >
          <RestaurantChoice
            restaurants={restaurants}
            current={me.restaurant.id}
            onChoose={async (r) => {
              if (r.id !== me.restaurant.id) await onSwitchRestaurant(r)
              setSwitching(false)
            }}
          />
        </SidePanel>
      )}
      {account && onChangePassword && (
        <SidePanel opened={accountOpen} title="Mi cuenta" onClose={() => setAccountOpen(false)}>
          <h2 className="mb-3 text-lg font-semibold">Cambiar contraseña</h2>
          <PanelPasswordForm email={account.email} onSend={onChangePassword} />
        </SidePanel>
      )}
      <SidePanel opened={moreOpen} title="Más" onClose={() => setMoreOpen(false)}>
        <nav aria-label="Más secciones" className="flex flex-col gap-2">
          {inMore.map((s) => tab(s, 'list'))}
        </nav>
      </SidePanel>
    </div>
  )
}

/** The sections from 768 px up, in one line, with the current one in sight. */
export function SectionsRow({ route, children }: { route: string; children: ReactNode }) {
  const row = useRef<HTMLElement>(null)
  // biome-ignore lint/correctness/useExhaustiveDependencies: only when the section changes
  useEffect(() => {
    row.current
      ?.querySelector('[aria-current="page"]')
      ?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [route])
  return (
    <nav ref={row} aria-label="Secciones" className="hidden border-b border-divider md:block">
      <ScrollRow className="mx-auto max-w-6xl pt-1">
        <div className="flex w-max gap-1">{children}</div>
      </ScrollRow>
    </nav>
  )
}

const LIVE_TEXT: Record<LiveState, string> = {
  live: 'En vivo',
  connecting: 'Conectando…',
  // Without the socket the screen still reads by itself: it says how often, without alarm.
  down: 'Se actualiza cada 15 s',
}

/**
 * Whether the screen updates by itself as things happen (the live socket) or only every 15 s. Small
 * and quiet, in gray (green is «libre» and «listo» in Faro): the data's own state («Actualizado…»,
 * «Sin noticias…») is what matters.
 */
export function LiveMark({ state }: { state: LiveState | null }) {
  if (!state) return null
  return (
    <span className="inline-flex items-center gap-1.5 text-sm text-muted">
      {state === 'live' && (
        <span aria-hidden="true" className="size-2 shrink-0 rounded-full bg-foreground" />
      )}
      {LIVE_TEXT[state]}
    </span>
  )
}
