import { EMAIL_PERMISSIONS, type Permission } from '@pos/core'
import type { ConnectionState } from '@pos/sync'
import { type ReactNode, useEffect, useRef, useState } from 'react'
import { Button, buttonClass } from '../ui/Button'
import {
  ConnectionIndicator,
  type ConnectionState as VisibleStatus,
} from '../ui/ConnectionIndicator'
import { Icon, type IconName } from '../ui/icons'
import { SOFT_TONES } from '../ui/Label'
import { Logo } from '../ui/Logo'
import { guardBack, navigate, useRoute } from '../ui/route'
import { ThemeButton, ThemeChoice } from '../ui/ThemeChoice'
import { cloudLabel, SEES_CLOUD } from './cloud'
import { floor, useFloor } from './context'
import type { Session, UnappliedNotice } from './engine'
import { roleName } from './people'

// The frame of the operation screens (task 1.3c): a sidebar with the sections the role can use,
// and at the top the title, the connection and dark mode. On the register and the tablet the
// sidebar is always visible (icons only on tablet); on the phone it opens from the menu, to leave
// the screen to the order.

// Connected to the hub is "Solo red local" until the hub says it reaches the cloud (up to date or
// uploading, task 1.11): then it is "En línea" (brief §5, rule 7).
const STATUS: Record<ConnectionState, VisibleStatus> = {
  connected: 'local_only',
  connecting: 'connecting',
  no_response: 'offline',
  disconnected: 'offline',
}

/**
 * How tall the top bar is now: it grows with a notice or a printer that fails, and what sticks below
 * it (the order at the register) starts where it ends.
 */
const trackHeight = (header: HTMLElement | null) => {
  if (!header || typeof ResizeObserver === 'undefined') return
  const root = document.documentElement
  const watch = new ResizeObserver(() =>
    root.style.setProperty('--header-height', `${header.offsetHeight}px`),
  )
  watch.observe(header)
  return () => watch.disconnect()
}

/**
 * «Simular corte» is for testing and for the demo, not for staff: it shows in development or if the
 * app was opened once with `?demo=1` on this device (`?demo=0` removes it).
 */
function demoMode(): boolean {
  try {
    const demo = new URLSearchParams(location.search).get('demo')
    if (demo === '1') localStorage.setItem('pos:demo', '1')
    if (demo === '0') localStorage.removeItem('pos:demo')
    return import.meta.env.DEV || localStorage.getItem('pos:demo') === '1'
  } catch {
    return import.meta.env.DEV
  }
}

interface Section {
  route: string
  name: string
  icon: IconName
  /** Any of these permissions shows it; without a list, everyone who signs in sees it. */
  permissions?: readonly string[]
  /** Other routes that are part of this section (the order is part of the dining room). */
  also?: readonly string[]
  /** Only for whoever signed in with a password (ADR-019: their Faro account). */
  withPassword?: boolean
}

const SECTIONS: readonly { group: string; sections: readonly Section[] }[] = [
  {
    group: 'Servicio',
    sections: [
      { route: '/', name: 'Salón', icon: 'table', also: ['/order', '/check'] },
      { route: '/kitchen', name: 'Pedidos en cocina', icon: 'fire' },
      {
        route: '/register',
        name: 'Caja',
        icon: 'bill',
        permissions: ['open_register_shift', 'record_payment'],
      },
    ],
  },
  {
    group: 'Administración',
    sections: [
      { route: '/reports', name: 'Reportes', icon: 'chart', permissions: ['view_reports'] },
      {
        route: '/review',
        name: 'Para revisar',
        icon: 'warning',
        permissions: ['close_register_shift', 'view_reports'],
      },
      {
        route: '/menu',
        name: 'Carta',
        icon: 'menu',
        permissions: ['edit_catalog', 'edit_prices'],
      },
      {
        route: '/floor-plan',
        name: 'Plano del salón',
        icon: 'floorPlan',
        permissions: ['edit_catalog'],
      },
      {
        route: '/staff',
        name: 'Personal y roles',
        icon: 'people',
        permissions: ['manage_users'],
      },
      {
        route: '/kitchen/settings',
        name: 'Cocina e impresoras',
        icon: 'printer',
        permissions: ['manage_devices'],
      },
      {
        route: '/register/settings',
        name: 'Caja y pagos',
        icon: 'card',
        permissions: ['manage_devices'],
      },
      { route: '/cloud', name: 'Copia en la nube', icon: 'cloud', permissions: ['manage_devices'] },
    ],
  },
  {
    group: 'Mi cuenta',
    sections: [{ route: '/account', name: 'Cambiar contraseña', icon: 'key', withPassword: true }],
  },
]

/**
 * Whether the session was opened with a password. A session saved before ADR-019 does not say:
 * whoever has a permission that asks for an email signed in with one.
 */
export const signedInWithPassword = (session: Session | null) =>
  session?.withPassword ??
  session?.permissions.some((p) => EMAIL_PERMISSIONS.has(p as Permission)) ??
  false

const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase())
    .join('')

export function FloorFrame({
  title,
  back,
  guardExit,
  actions,
  search,
  children,
}: {
  title: string
  back?: string
  /**
   * Back, changing section and Salir go through here before leaving the screen (e.g., to
   * warn about unsaved changes): it receives what it would do and decides whether to do it.
   */
  guardExit?: (action: () => void) => void
  /** The screen's own buttons, at the top right. */
  actions?: ReactNode
  /** At the register, the screen's search takes the title's place at the top (the panel says it). */
  search?: ReactNode
  children: ReactNode
}) {
  const {
    connection,
    pendingList,
    session,
    simulatingOffline,
    catalog,
    printers,
    cloud,
    unappliedNotices,
  } = useFloor()
  const downPrinters = printers.filter((i) => i.status === 'failed')
  const { route } = useRoute()
  const [menuOpen, setMenuOpen] = useState(false)
  const heading = useRef<HTMLHeadingElement>(null)
  const exitWith = (action: () => void) => (guardExit ? guardExit(action) : action())
  // The back gesture asks too, like «Volver» (closing of phase 1).
  const guardRef = useRef(guardExit)
  guardRef.current = guardExit
  const guarded = guardExit !== undefined
  useEffect(() => {
    if (!guarded) return
    return guardBack((proceed) => (guardRef.current ? guardRef.current(proceed) : proceed()))
  }, [guarded])
  const go = (target: string) =>
    exitWith(() => {
      setMenuOpen(false)
      navigate(target)
    })
  const restaurant = catalog?.restaurant.name
  const permissions = session?.permissions ?? []
  const groups = SECTIONS.map((g) => ({
    ...g,
    sections: g.sections.filter(
      (s) =>
        (!s.permissions || s.permissions.some((p) => permissions.includes(p))) &&
        (!s.withPassword || signedInWithPassword(session)),
    ),
  })).filter((g) => g.sections.length > 0)
  const withNavigation = session !== null && groups.length > 0
  const inLine =
    connection === 'connected' && (cloud?.state === 'up_to_date' || cloud?.state === 'uploading')
  // The register sees how the upload goes; with no link to the hub, what it last heard is stale.
  const cloudStatus =
    connection === 'connected' && cloud && SEES_CLOUD.some((p) => permissions.includes(p))
      ? cloudLabel(cloud)
      : null
  // The admin goes from the label to the «Copia en la nube» screen, where a problem is fixed.
  const cloudLink = cloudStatus !== null && permissions.includes('manage_devices')

  useEffect(() => {
    document.title = `${title} · ${restaurant ?? 'Faro'}`
  }, [title, restaurant])
  // Focus goes to the title on arriving at the screen, not every time the title changes (a takeout
  // order gets its number later): focus is not stolen from whoever is typing.
  useEffect(() => {
    heading.current?.focus({ preventScroll: true })
  }, [])
  // The phone menu is modal: focus moves into it, what is behind becomes inert and does not scroll,
  // it closes with Escape and focus returns to the menu button.
  const menuButton = useRef<HTMLButtonElement>(null)
  const closeMenuButton = useRef<HTMLButtonElement>(null)
  const page = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!menuOpen) return
    const background = page.current
    const savedOverflow = document.body.style.overflow
    background?.setAttribute('inert', '')
    document.body.style.overflow = 'hidden'
    closeMenuButton.current?.focus()
    const onKeystroke = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenuOpen(false)
    }
    window.addEventListener('keydown', onKeystroke)
    return () => {
      window.removeEventListener('keydown', onKeystroke)
      background?.removeAttribute('inert')
      document.body.style.overflow = savedOverflow
      menuButton.current?.focus()
    }
  }, [menuOpen])

  const navigation = (isCompact: boolean) => (
    <nav aria-label="Secciones" className="flex flex-col gap-5">
      {groups.map((g) => (
        <div key={g.group} className="flex flex-col gap-1">
          <p
            className={`px-3 text-sm font-medium text-muted ${isCompact ? 'lg:block hidden' : ''}`}
          >
            {g.group}
          </p>
          {g.sections.map((s) => {
            const current = s.route === route || (s.also?.includes(route) ?? false)
            return (
              <button
                key={s.route}
                type="button"
                aria-current={current ? 'page' : undefined}
                onClick={() => go(s.route)}
                className={`flex min-h-12 items-center gap-3 rounded-lg px-3 text-left font-medium transition-colors focus-visible:outline-3 focus-visible:outline-focus ${
                  current ? 'bg-action-soft text-action-text' : 'text-foreground hover:bg-surface-2'
                } ${isCompact ? 'flex-col justify-center gap-1 px-1 py-2 text-sm lg:flex-row lg:justify-start lg:gap-3 lg:px-3 lg:py-0 lg:text-base' : ''}`}
              >
                <Icon name={s.icon} className="size-5 shrink-0" />
                {/* On the tablet, the name under the icon (closing of phase 1), not the icon alone. */}
                <span className={isCompact ? 'text-center leading-tight lg:text-left' : ''}>
                  {s.name}
                </span>
              </button>
            )
          })}
        </div>
      ))}
    </nav>
  )

  const who = session && (
    <div className="flex items-center gap-3">
      <span
        aria-hidden="true"
        className="flex size-10 shrink-0 items-center justify-center rounded-full bg-action-soft font-semibold text-action-text"
      >
        {initials(session.user.name)}
      </span>
      <span className="flex min-w-0 flex-col leading-tight">
        <span className="truncate text-sm font-semibold">{session.user.name}</span>
        <span className="truncate text-sm text-muted">{roleName(session.user.role)}</span>
      </span>
    </div>
  )

  const exit = session && (
    <Button
      variant="ghost"
      icon="exit"
      className="w-full justify-start px-3 font-medium"
      onClick={() => exitWith(() => void floor.exit())}
    >
      Salir
    </Button>
  )

  return (
    <div className="flex min-h-dvh">
      {/* The first Tab jumps over the sidebar and the header (closing of phase 1). */}
      <button
        type="button"
        onClick={() => document.getElementById('content')?.focus()}
        className="sr-only z-50 rounded-lg bg-action-strong px-4 py-3 font-semibold text-white focus:not-sr-only focus:fixed focus:top-2 focus:left-2"
      >
        Saltar al contenido
      </button>
      <div ref={page} className="contents">
        {/* Register and tablet: the sidebar always visible (on tablet, icons with short names). */}
        {withNavigation && (
          <aside className="sticky top-0 hidden h-dvh w-24 shrink-0 flex-col gap-6 border-r border-divider bg-sidebar px-2 py-4 md:flex lg:w-64 lg:px-4">
            <div className="flex justify-center lg:justify-start lg:px-1">
              <span className="hidden lg:block">
                <Logo name={restaurant} />
              </span>
              <span className="lg:hidden" title={restaurant ?? 'Faro'}>
                <Logo markOnly />
              </span>
            </div>
            <div className="-mx-1 flex-1 overflow-y-auto px-1 py-1">{navigation(true)}</div>
            <div className="hidden flex-col lg:flex">
              <ThemeButton withText />
              {exit}
            </div>
            <Button
              variant="ghost"
              icon="exit"
              aria-label="Salir"
              className="lg:hidden"
              onClick={() => exitWith(() => void floor.exit())}
            />
          </aside>
        )}

        <div className="flex min-w-0 flex-1 flex-col">
          <header
            ref={trackHeight}
            className="sticky top-0 z-30 border-b border-divider bg-sidebar"
          >
            <div className="flex min-h-16 flex-wrap items-center gap-2 px-3 py-2 md:px-5">
              {withNavigation && (
                <Button
                  ref={menuButton}
                  variant="ghost"
                  icon="hamburger"
                  aria-label="Menú"
                  aria-expanded={menuOpen}
                  className="md:hidden"
                  onClick={() => setMenuOpen(true)}
                />
              )}
              {back && (
                <Button
                  variant="ghost"
                  icon="back"
                  aria-label="Volver"
                  onClick={() => exitWith(() => navigate(back))}
                />
              )}
              {!withNavigation && (
                <span className="mr-auto">
                  <Logo name={restaurant} />
                </span>
              )}
              <h1
                ref={heading}
                tabIndex={-1}
                className={`mr-auto min-w-0 flex-1 basis-24 truncate text-lg font-semibold outline-none md:text-xl ${withNavigation ? '' : 'sr-only'} ${search ? 'lg:sr-only' : ''}`}
              >
                {title}
              </h1>
              {search && <div className="mr-auto hidden max-w-md flex-1 lg:block">{search}</div>}
              <ConnectionIndicator
                status={inLine ? 'online' : STATUS[connection]}
                pendingList={pendingList}
                compact
                hideStatus={cloudStatus !== null}
                // Failing printers have their own button (below); here, that they are fine.
                printers={
                  downPrinters.length === 0 && connection === 'connected' ? printers.length : 0
                }
              />
              {cloudStatus &&
                (() => {
                  const content = (
                    <>
                      <Icon name={cloudStatus.icon} />
                      <span className="sm:hidden" aria-hidden="true">
                        {cloudStatus.short}
                      </span>
                      <span className="max-sm:sr-only">{cloudStatus.text}</span>
                    </>
                  )
                  const pill = (
                    <span
                      className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-sm font-medium whitespace-nowrap ${SOFT_TONES[cloudStatus.tone]}`}
                    >
                      {content}
                    </span>
                  )
                  // The pill looks like the others; what is tapped is 48 px tall.
                  return cloudLink ? (
                    <button
                      type="button"
                      onClick={() => go('/cloud')}
                      className="inline-flex min-h-12 min-w-12 items-center justify-center rounded-lg hover:brightness-97 focus-visible:outline-3 focus-visible:outline-focus"
                    >
                      {pill}
                    </button>
                  ) : (
                    pill
                  )
                })()}
              <span aria-live="polite" className="contents">
                {downPrinters.length > 0 && (
                  <button
                    type="button"
                    onClick={() => go('/kitchen')}
                    className="inline-flex min-h-12 items-center gap-2 rounded-full bg-alert-strong px-3 text-sm font-semibold text-white focus-visible:outline-3 focus-visible:outline-focus"
                  >
                    <Icon name="printer" className="size-5" />
                    {downPrinters.length === 1
                      ? `${downPrinters[0]?.name} no imprime`
                      : `${downPrinters.length} impresoras no imprimen`}
                  </button>
                )}
              </span>
              <div className="flex items-center gap-1">
                {actions}
                {(simulatingOffline || demoMode()) && (
                  <button
                    type="button"
                    role="switch"
                    aria-checked={simulatingOffline}
                    onClick={() => floor.simulateOffline(!simulatingOffline)}
                    className={`${buttonClass(simulatingOffline ? 'danger' : 'secondary')} whitespace-nowrap`}
                  >
                    {simulatingOffline && <Icon name="check" />}
                    Simular corte
                  </button>
                )}
                {/* On the phone it is in the menu («Modo de pantalla»): the header keeps one row. */}
                <span className={withNavigation ? 'hidden md:inline lg:hidden' : ''}>
                  <ThemeButton />
                </span>
              </div>
              {withNavigation && (
                <div className="ml-1 hidden max-w-52 border-l border-divider pl-4 max-lg:[&>div>span:last-child]:sr-only md:block">
                  {who}
                </div>
              )}
            </div>
            {session && (
              <UnappliedNotices
                notices={unappliedNotices}
                nameOf={(id) =>
                  catalog?.staff.find((p) => p.id === id)?.name ??
                  (session.user.id === id ? session.user.name : null)
                }
              />
            )}
          </header>
          <main id="content" tabIndex={-1} className="flex-1 outline-none">
            {children}
          </main>
        </div>
      </div>

      {/* Phone: the sidebar as a drawer that opens from the menu. */}
      {withNavigation && menuOpen && (
        <div className="fixed inset-0 z-40 md:hidden">
          <button
            type="button"
            aria-hidden="true"
            tabIndex={-1}
            className="absolute inset-0 bg-black/40"
            onClick={() => setMenuOpen(false)}
          />
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Menú"
            className="absolute inset-y-0 left-0 flex w-72 max-w-[85vw] flex-col gap-6 bg-sidebar p-4 shadow-float"
          >
            <div className="flex items-center justify-between">
              <Logo name={restaurant} />
              <Button
                ref={closeMenuButton}
                variant="ghost"
                icon="close"
                aria-label="Cerrar el menú"
                onClick={() => setMenuOpen(false)}
              />
            </div>
            <div className="rounded-lg bg-surface-2 p-3">{who}</div>
            <div className="-mx-1 flex-1 overflow-y-auto px-1 py-1">{navigation(false)}</div>
            <ThemeChoice />
            {exit}
          </div>
        </div>
      )}
    </div>
  )
}

/** The band with what the hub did not apply: a screen focuses it after a failed charge. */
export const UNAPPLIED_NOTICE_ID = 'unapplied-notice'

/** Takes the focus to the notice of what the hub did not apply, if there is one on screen. */
export const focusUnappliedNotice = () => document.getElementById(UNAPPLIED_NOTICE_ID)?.focus()

/**
 * What this device did that the hub saved without applying (task 1.7b): in the top bar (it stays
 * in view while scrolling), on every screen, one at a time («1 de 3»): «Entendido» shows the next
 * one. Unlike a toast it does not go away by itself: it may be money to hand back.
 */
function UnappliedNotices({
  notices,
  nameOf,
}: {
  notices: readonly UnappliedNotice[]
  /** The name of whoever did it, if this device knows it. */
  nameOf: (userId: string) => string | null
}) {
  const band = useRef<HTMLElement>(null)
  const [notice] = notices
  if (!notice) return null
  const who = nameOf(notice.userId)
  return (
    <section
      ref={band}
      id={UNAPPLIED_NOTICE_ID}
      tabIndex={-1}
      aria-label="Lo que no se aplicó"
      className="border-t-2 border-alert-strong bg-alert-soft px-3 py-2 text-alert-text md:px-5"
    >
      {/* A new notice is a new alert: the screen reader reads it when it shows. */}
      <div key={notice.eventId} role="alert" className="flex flex-wrap items-center gap-3">
        <Icon name="warning" className="size-6 shrink-0 self-start" />
        <p className="min-w-0 flex-1 basis-56">
          <span className="flex flex-wrap items-baseline justify-between gap-x-3">
            <span className="font-semibold">
              {who ? `No se aplicó (lo hizo ${who})` : 'No se aplicó'}
            </span>
            {notices.length > 1 && (
              <span className="figures text-sm">{`1 de ${notices.length}`}</span>
            )}
          </span>
          {notice.text}
        </p>
        <Button
          className="ml-auto"
          aria-label={`Entendido: ${notice.text}`}
          onClick={() => {
            void floor.acknowledgeUnapplied(notice.eventId)
            // The next one shows in the same place: the focus stays on it.
            if (notices.length > 1) band.current?.focus()
          }}
        >
          Entendido
        </Button>
      </div>
    </section>
  )
}
