import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ToastProvider } from '../ui/toasts'
import { EMPTY } from './poller'
import type { Polled } from './summary'
import { me, periodReportOf, rules, summaryOf } from './testing'

// The owner's panel screens (task 1.11c-1), rendered on the server (no browser): what the
// dashboard says in each state, «Entrar», the frame and the reports without the Z reprint.

vi.mock('../ui/theme', () => ({
  useTheme: () => ({ theme: 'system', dark: false, select: () => {} }),
}))

const { DashboardView } = await import('./Dashboard')
const { NoPermission, Offline, canViewReports } = await import('./PanelApp')
const {
  failureMessage,
  failureOf,
  LEGACY_LINK,
  LegacyCredentials,
  NewPassword,
  PanelSignIn,
  PasswordInput,
  PERMISSION_HINT,
  RestaurantChoice,
} = await import('./PanelSignIn')
const { FORGOT_PASSWORD } = await import('../ui/password')
const { OFFLINE, PanelError, WRONG_CREDENTIALS } = await import('./api')
const { PanelFrame } = await import('./PanelFrame')
const { PanelPasswordForm } = await import('./PanelAccount')
const { ReportContent, shortcutsFor, tooLongMessage } = await import('../floor/ReportsView')
const { daysIn } = await import('../floor/periods')
const { PanelReports } = await import('./PanelReports')
const { rulesOf } = await import('./api')

/** Without tags and with plain spaces, to read it as text. */
const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')

const place: { timeZone: string; rules: typeof rules | null } = {
  timeZone: 'America/Bogota',
  rules,
}
const dashboard = (polled: Polled<ReturnType<typeof summaryOf>>, where = place) =>
  text(renderToStaticMarkup(<DashboardView polled={polled} place={where} />))
const answered = (summary = summaryOf()) => ({
  data: summary,
  receivedAt: summary.server_now,
  failed: false,
  error: null,
})

afterEach(() => vi.unstubAllGlobals())

describe('the dashboard', () => {
  it('while the first answer has not arrived it says it is reading', () => {
    expect(dashboard(EMPTY)).toContain('Leyendo las ventas…')
  })

  it('«Cajas abiertas»: who opened each one and since when, and the cash expected (task 1.11c-3)', () => {
    const one = {
      opened_by: 'ana',
      opened_at: '2026-10-29T21:05:00.000Z',
      expected_cash: 350_000,
    }
    const t = dashboard(answered(summaryOf({ registers: { open: [one], expected_cash: 350_000 } })))
    expect(t).toContain('Cajas abiertas ahora')
    expect(t).toContain('Ana desde las 4:05 p. m.')
    expect(t).toContain('$350.000 en efectivo que debe haber en las cajas')
    expect(t).toContain('Ver la caja')
    const none = dashboard(answered(summaryOf({ registers: { open: [], expected_cash: 0 } })))
    expect(none).toContain('Ninguna caja abierta')
    expect(none).not.toContain('efectivo esperado')
    const three = dashboard(
      answered(
        summaryOf({
          registers: { open: [one, { ...one, opened_by: 'x' }, one], expected_cash: 1_050_000 },
        }),
      ),
    )
    expect(three).toContain('3 cajas abiertas')
    expect(three).toContain('$1.050.000')
    // An answer from a cloud without the card (older): nothing is drawn.
    expect(dashboard(answered())).not.toContain('Cajas abiertas')
  })

  it('today in whole pesos, against last week with an arrow and the percentage', () => {
    const page = renderToStaticMarkup(<DashboardView polled={answered()} place={place} />)
    const t = text(page)
    expect(t).toContain('$1.250.000')
    expect(t).toContain('Ventas hasta ahora')
    expect(t).toContain('+25 % frente al jueves pasado a esta hora')
    expect(t).toContain('El jueves pasado, a esta hora: $1.000.000 · ese día cerró en $1.800.000')
    expect(t).toContain('Ticket promedio')
    expect(t).toContain('$89.286')
    // The secondary figures with their own difference: 31 against 25 guests.
    expect(t).toContain('El jueves pasado, a esta hora: 25 +24 %')
    expect(t).toContain('Actualizado 9:41 p. m.')
    expect(t).toContain('Comensales 31')
    expect(t).toContain('Propinas $112.000')
    expect(t).toContain('Cuentas cerradas 14')
    expect(t).toMatch(/jueves,? 29 de octubre de 2026/)
    // The arrow goes with the percentage: never color alone.
    expect(page).toContain('M12 19V5')
  })

  it('by payment method, with its payments and tips', () => {
    const t = dashboard(answered())
    expect(t).toContain('Efectivo 5 pagos $450.000 + propina $30.000')
    expect(t).toMatch(/Tarjeta[^$]*9 pagos \$800\.000/)
  })

  it('names the restaurant own payment methods; without its rules, the generic name', () => {
    const s = summaryOf()
    s.report.byMethod = [
      { method: 'other', customMethodId: 'qr', sale: 30_000, tip: 0, payments: 1 },
    ]
    expect(dashboard(answered(s))).toContain('QR Bancolombia')
    expect(dashboard(answered(s), { ...place, rules: null })).not.toContain('QR Bancolombia')
  })

  it('the times go in the restaurant time zone', () => {
    expect(dashboard(answered(), { ...place, timeZone: 'America/Mexico_City' })).toMatch(
      /Actualizado 8:41 p\. m\./,
    )
  })

  it('without sales last week it gives no percentage (no division by zero)', () => {
    const s = summaryOf()
    s.last_week.report_until_now.sales.net = 0
    const t = dashboard(answered(s))
    expect(t).toContain('Ese jueves a esta hora no había ventas')
    expect(t).not.toContain('Infinity')
    expect(t).not.toContain('NaN')
  })

  it('says when it was updated and what the local still has to send', () => {
    const t = dashboard(answered(summaryOf({ local: { ...summaryOf().local, pending: 3 } })))
    expect(t).toMatch(/Actualizado 9:41 p\. m\./)
    expect(t).toContain('Faltan 3 datos del local por llegar')
  })

  it('a fall goes with its arrow, not in red', () => {
    const s = summaryOf()
    s.report.sales.net = 800_000
    const page = renderToStaticMarkup(<DashboardView polled={answered(s)} place={place} />)
    expect(text(page)).toContain('-20 % frente al jueves pasado a esta hora')
    expect(page).toContain('M12 5v14')
    expect(page).toMatch(/bg-neutral-soft[^>]*><svg(?:(?!<\/span>).)*<\/svg>-20 %/)
  })

  it('without news from the restaurant for over 2 minutes it says so and dates the figures', () => {
    const s = summaryOf({
      server_now: '2026-10-30T02:45:00.000Z',
      local: { last_seen_at: '2026-10-30T02:38:00.000Z', last_event_at: null, pending: 5 },
    })
    const page = renderToStaticMarkup(<DashboardView polled={answered(s)} place={place} />)
    const t = text(page)
    expect(t).toMatch(/Sin noticias del restaurante desde las 9:38 p\. m\./)
    expect(t).toMatch(
      /Puede que la caja esté apagada o sin internet\. Las cifras son de las 9:38 p\. m\./,
    )
    expect(t).toMatch(/Ventas hasta las 9:38 p\. m\./)
    expect(t).not.toContain('por llegar')
    expect(page).toContain('bg-alert-soft')
  })

  it('when the cloud stops answering it keeps the numbers and says from when they are', () => {
    const t = dashboard({ ...answered(), failed: true, error: 'Sin conexión a internet.' })
    expect(t).toMatch(
      /Sin conexión a internet: no llegan datos del restaurante Las cifras son de las 9:41 p\. m\./,
    )
    expect(t).toMatch(/Ventas hasta las 9:41 p\. m\./)
    expect(t).toContain('$1.250.000')
  })

  it('a closed session or a server error is not «sin conexión a internet»', () => {
    for (const errorKind of ['unauthorized', 'server']) {
      const t = dashboard({ ...answered(), failed: true, error: 'x', errorKind })
      expect(t).not.toContain('Sin conexión a internet')
      expect(t).toMatch(/No se pudo actualizar Las cifras son de las 9:41 p\. m\./)
    }
    const offline = dashboard({ ...answered(), failed: true, error: 'x', errorKind: 'offline' })
    expect(offline).toContain('Sin conexión a internet')
  })

  it('failing before any answer it explains and says it keeps trying, only once', () => {
    const t = dashboard({ ...EMPTY, failed: true, error: 'Sin conexión a internet.' })
    expect(t).toContain('Sin conexión a internet. Lo intentamos de nuevo solos cada 15 s.')
    // The status line is not shown too: the notice is said once.
    expect(t.match(/Sin conexión a internet/g)).toHaveLength(1)
    // Without a way to ask again (a test's answer) there is no button.
    expect(t).not.toContain('Intentar ahora')
  })

  it('«Intentar ahora» asks again at once, before the first answer and after a failure', () => {
    const retry = vi.fn()
    const first = renderToStaticMarkup(
      <DashboardView
        polled={{ ...EMPTY, failed: true, error: 'Sin conexión a internet.', retry }}
        place={place}
      />,
    )
    expect(text(first)).toContain('Intentar ahora')
    // A button of the design system: 48 px at least.
    expect(first).toMatch(/<button[^>]*min-h-12[^>]*>(?:(?!<\/button>).)*Intentar ahora/)
    const later = dashboard({ ...answered(), failed: true, error: 'x', retry })
    expect(later).toContain('Intentar ahora')
    // Up to date, there is nothing to try.
    expect(dashboard({ ...answered(), retry })).not.toContain('Intentar ahora')
  })

  it('reading for more than 5 s says it is taking longer than usual', async () => {
    const { FirstAnswer, SLOW_READ_MS } = await import('./DataStatus')
    expect(SLOW_READ_MS).toBe(5000)
    const slow = text(
      renderToStaticMarkup(
        <FirstAnswer polled={EMPTY} reading="Leyendo las ventas…" failure="x" slow />,
      ),
    )
    expect(slow).toContain('Leyendo las ventas… Tarda más de lo normal')
    expect(dashboard(EMPTY)).not.toContain('Tarda más de lo normal')
  })

  it('announces only the state (a hidden live region), not the visible time', () => {
    const page = renderToStaticMarkup(<DashboardView polled={answered()} place={place} />)
    expect(page).toMatch(/<p aria-live="polite" class="sr-only">Cifras al día<\/p>/)
    expect(page.match(/aria-live/g)).toHaveLength(1)
  })

  it('a day with no closed checks says so', () => {
    const s = summaryOf()
    s.report = { ...s.report, byMethod: [], sales: { ...s.report.sales, net: 0, checks: 0 } }
    expect(dashboard(answered(s))).toContain('Todavía no hay cuentas cerradas hoy.')
  })
})

describe('permissions', () => {
  it('the dashboard and the reports ask for «Ver todos los reportes»', () => {
    expect(canViewReports(me())).toBe(true)
    expect(canViewReports(me(['remote_access']))).toBe(false)
    const t = text(renderToStaticMarkup(<NoPermission />))
    expect(t).toContain('Tu rol no puede ver esta sección')
    expect(t).toContain('«Ver todos los reportes»')
  })
})

describe('opening without internet', () => {
  it('says it and offers «Reintentar»', () => {
    const t = text(
      renderToStaticMarkup(<Offline message="Sin conexión a internet." onRetry={() => {}} />),
    )
    expect(t).toContain('Sin conexión a internet.')
    expect(t).toContain('Reintentar')
  })
})

describe('«Entrar»', () => {
  const signIn = (notice: string | null = null) =>
    renderToStaticMarkup(
      <PanelSignIn
        api={{
          signIn: async () => me(),
          switchRestaurant: async () => me(),
          signInWithUsername: async () => me(),
        }}
        notice={notice}
        onSignedIn={() => {}}
      />,
    )

  it('asks for the email and the password, with what the browser needs to fill them in', () => {
    const page = signIn()
    expect(text(page)).toContain('Correo')
    expect(page).toContain('type="email"')
    expect(page).toContain('autoComplete="username"')
    expect(page).toContain('autoComplete="current-password"')
    expect(page).toContain('type="password"')
    expect(page).not.toContain('Tu sesión se cerró')
  })

  it('does not ask for the restaurant, nor say the password is the register one', () => {
    const page = signIn()
    expect(text(page)).not.toContain('Restaurante')
    expect(page).not.toContain('panel-restaurant-help')
    expect(text(page)).not.toMatch(/la de la caja|de la caja\./)
    expect(text(page)).toContain('Entra con el correo y la contraseña de tu cuenta de Faro.')
  })

  it('the password can be shown, and the hint waits for a failed attempt', () => {
    const page = signIn()
    // A fixed name; `aria-pressed` says whether it shows (review 1.15, UX 7).
    expect(page).toMatch(/aria-pressed="false"[^>]*>Mostrar contraseña<\/button>/)
    expect(page).not.toContain('Ocultar')
    expect(text(page)).not.toContain(PERMISSION_HINT)
    expect(PERMISSION_HINT).toBe(
      `${FORGOT_PASSWORD} Para entrar aquí, tu rol necesita el permiso «Entrar desde fuera del local».`,
    )
    expect(PERMISSION_HINT).not.toMatch(/de la caja/)
  })

  it('the hint follows only a refusal: not without internet nor during a wait (UX 2)', () => {
    expect(failureOf(new PanelError('unauthorized', WRONG_CREDENTIALS, 401)).refused).toBe(true)
    expect(failureOf(new PanelError('offline', OFFLINE)).refused).toBe(false)
    expect(
      failureOf(new PanelError('rate_limited', 'Demasiados intentos.', 429, 8000)).refused,
    ).toBe(false)
    expect(failureOf(new Error('x')).refused).toBe(false)
  })

  it('a failure with a wait is announced once, with the wait (UX 8)', () => {
    expect(
      failureMessage(failureOf(new PanelError('unauthorized', WRONG_CREDENTIALS, 401, 4000))),
    ).toBe('Revisa el correo y la contraseña. Espera 4 s y vuelve a intentar.')
    expect(
      failureMessage(
        failureOf(
          new PanelError(
            'rate_limited',
            'Demasiados intentos. Espera 8 s y vuelve a intentar.',
            429,
            8000,
          ),
        ),
      ),
    ).toBe('Demasiados intentos. Espera 8 s y vuelve a intentar.')
    expect(failureMessage(failureOf(new PanelError('offline', OFFLINE)))).toBe(OFFLINE)
  })

  it('the username of before stays as a secondary option during the transition (Codex #6)', () => {
    expect(text(signIn())).toContain(LEGACY_LINK)
    const page = renderToStaticMarkup(
      <LegacyCredentials notice={null} onAccount={() => {}} onSend={async () => {}} />,
    )
    const t = text(page)
    expect(t).toContain('Restaurante')
    expect(t).toContain('Usuario')
    expect(page).toContain('autoComplete="organization"')
    expect(page).toContain('autoComplete="current-password"')
    expect(t).toContain('Entrar con mi correo de Faro')
  })

  it('«Mostrar contraseña» controls its field (UX 7)', () => {
    const page = renderToStaticMarkup(<PasswordInput id="p" value="" onChange={() => {}} />)
    expect(page).toMatch(/aria-pressed="false" aria-controls="p"[^>]*>Mostrar contraseña/)
  })

  it('the notice of a closed session is a status, and the title can take the focus', () => {
    const page = signIn('Tu sesión se cerró. Entra de nuevo.')
    expect(page).toMatch(/role="status"[^>]*>.*Tu sesión se cerró/)
    expect(page).toMatch(/<h1 id="panel-sign-in-title"[^>]*tabindex="-1"/)
  })

  it('shows why it is back at «Entrar»', () => {
    expect(text(signIn('Tu sesión se cerró. Entra de nuevo.'))).toContain(
      'Tu sesión se cerró. Entra de nuevo.',
    )
  })

  it('«Pon tu contraseña nueva»: the shared minimum, twice, and a way back', () => {
    const page = renderToStaticMarkup(
      <NewPassword temporary="temporal-123" onSend={async () => {}} onBack={() => {}} />,
    )
    const t = text(page)
    expect(t).toContain('Pon tu contraseña nueva')
    expect(t).toContain('Mínimo 10 caracteres.')
    expect(t).toContain('Repite la contraseña nueva')
    expect(t).toContain('Guardar y entrar')
    expect(t).toContain('Volver')
    expect(page.match(/autoComplete="new-password"/g)).toHaveLength(2)
  })

  it('the restaurants of the account, the open one marked', () => {
    const page = renderToStaticMarkup(
      <RestaurantChoice
        restaurants={[
          { id: 'r1', name: 'La Spritzzería', slug: 'la-spritzzeria' },
          { id: 'r2', name: 'Café del Parque', slug: null },
        ]}
        current="r1"
        onChoose={async () => {}}
      />,
    )
    expect(text(page)).toContain('La Spritzzería')
    expect(text(page)).toContain('Café del Parque')
    expect(page).toMatch(/aria-current="true"[^>]*>.*La Spritzzería.*Abierto/)
    expect(page.match(/aria-current/g)).toHaveLength(1)
  })
})

describe('the frame', () => {
  it('names the restaurant and the person, the sections and «Salir»', () => {
    const page = renderToStaticMarkup(
      <PanelFrame me={me()} route="/reports" title="Reportes" onSignOut={() => {}}>
        contenido
      </PanelFrame>,
    )
    const t = text(page)
    expect(t).toContain('La Spritzzería')
    expect(t).toContain('Ana Gómez')
    expect(t).toContain('Hoy')
    expect(t).toContain('Salir')
    // «Salir» is visible text also on the phone, not only for screen readers.
    expect(page).not.toMatch(/sr-only[^>]*>Salir/)
    expect(page).toMatch(/aria-current="page"[^>]*>.*?Reportes/)
  })

  it('only the top bar stays fixed: the sections go in one line below it, and leave with the page', () => {
    const page = renderToStaticMarkup(
      <PanelFrame me={me()} route="/reports" title="Reportes" onSignOut={() => {}}>
        contenido
      </PanelFrame>,
    )
    const header = /<header[\s\S]*?<\/header>/.exec(page)?.[0] ?? ''
    expect(header).toContain('sticky')
    expect(header).not.toContain('Secciones')
    const row = /<nav aria-label="Secciones"[\s\S]*?<\/nav>/.exec(page)?.[0] ?? ''
    expect(row).toContain('md:block')
    expect(row).toContain('overflow-x-auto')
    expect(row).not.toMatch(/sticky|fixed|flex-wrap/)
  })
})

describe('changing restaurant', () => {
  const account = (n: number) => ({
    email: 'ana@spritz.co',
    restaurants: [
      { id: 'r1', name: 'La Spritzzería', slug: 'la-spritzzeria' },
      { id: 'r2', name: 'Café del Parque', slug: 'cafe-del-parque' },
    ].slice(0, n),
  })
  const frame = (who: ReturnType<typeof me>, switching = true) =>
    text(
      renderToStaticMarkup(
        <PanelFrame
          me={who}
          route="/"
          title="Hoy"
          onSignOut={() => {}}
          {...(switching ? { onSwitchRestaurant: async () => {} } : {})}
        >
          x
        </PanelFrame>,
      ),
    )

  it('an account with several restaurants can change in the panel', () => {
    expect(frame({ ...me(), account: account(2) })).toContain('Cambiar de restaurante')
  })

  it('on the phone it says «Restaurante» with its icon, never «Cambiar» alone (UX 13)', () => {
    const page = renderToStaticMarkup(
      <PanelFrame
        me={{ ...me(), account: account(2) }}
        route="/"
        title="Hoy"
        onSignOut={() => {}}
        onSwitchRestaurant={async () => {}}
      >
        x
      </PanelFrame>,
    )
    expect(page).toMatch(/aria-label="Cambiar de restaurante"/)
    expect(page).toMatch(/class="sm:hidden">Restaurante</)
    expect(page).not.toMatch(/>Cambiar</)
  })

  it('«Mi cuenta → Cambiar contraseña» with a Faro account, not with a username from before (Codex #11)', () => {
    const withAccount = (who: ReturnType<typeof me>) =>
      text(
        renderToStaticMarkup(
          <PanelFrame
            me={who}
            route="/"
            title="Hoy"
            onSignOut={() => {}}
            onChangePassword={async () => {}}
          >
            x
          </PanelFrame>,
        ),
      )
    expect(withAccount({ ...me(), account: account(1) })).toContain('Mi cuenta')
    expect(withAccount({ ...me(), account: null })).not.toContain('Mi cuenta')
    const form = text(
      renderToStaticMarkup(<PanelPasswordForm email="ana@spritz.co" onSend={async () => {}} />),
    )
    expect(form).toContain('ana@spritz.co')
    expect(form).toContain('Contraseña actual')
    expect(form).toContain('Contraseña nueva')
    expect(form).toContain('Repite la contraseña nueva')
    expect(form).toContain('Cambiar contraseña')
    expect(form).toContain('avísales')
  })

  it('with one restaurant, or a username from before, there is nothing to change', () => {
    expect(frame({ ...me(), account: account(1) })).not.toContain('Cambiar de restaurante')
    expect(frame({ ...me(), account: null })).not.toContain('Cambiar de restaurante')
    expect(frame(me())).not.toContain('Cambiar de restaurante')
  })
})

describe('the restaurant brand', () => {
  const frame = (brand: string | null) =>
    renderToStaticMarkup(
      <PanelFrame me={me(undefined, { brand })} route="/" title="Tablero" onSignOut={() => {}}>
        x
      </PanelFrame>,
    )
  it('shows the restaurant logo with its brand, Faro with none', () => {
    expect(frame('la-spritzzeria')).toContain('/brand/la-spritzzeria.svg')
    expect(frame(null)).not.toContain('/brand/la-spritzzeria.svg')
  })
})

describe('the reports in the panel', () => {
  const closing = {
    shiftId: 's1',
    businessDay: '2026-10-29',
    openedAt: '2026-10-29T16:00:00.000Z',
    openedBy: 'ana',
    closedBy: 'ana',
    base: 200_000,
    byMethod: [],
    closed: {
      time: '2026-10-30T04:00:00.000Z',
      expected: 650_000,
      counted: 650_000,
      variance: 0,
      otherMethods: [],
      justification: null,
    },
  } as unknown as ReturnType<typeof periodReportOf>['closings'][number]
  const content = (reprint?: { onReprint: () => Promise<void>; canSelectPrinter: boolean }) =>
    text(
      renderToStaticMarkup(
        <ToastProvider>
          <ReportContent
            report={periodReportOf({ closings: [closing], printer: true })}
            period={{ from: '2026-10-29', until: '2026-10-29' }}
            loading={false}
            rules={null}
            reprint={reprint}
          />
        </ToastProvider>,
      ),
    )

  it('show the register closes without reprinting the Z report', () => {
    const t = content()
    expect(t).toContain('Cierres de caja')
    expect(t).toContain('Cuadra')
    expect(t).not.toContain('Reimprimir')
    expect(t).not.toContain('impresora')
  })

  it('the register keeps its reprint', () => {
    expect(content({ onReprint: async () => {}, canSelectPrinter: true })).toContain(
      'Reimprimir cierre',
    )
  })

  it('the register asks for 62 days at most, counted with both ends; the panel for any period', () => {
    expect(daysIn({ from: '2026-10-16', until: '2026-10-29' })).toBe(14)
    expect(daysIn({ from: '2026-10-29', until: '2026-10-29' })).toBe(1)
    expect(tooLongMessage(62)).toBe('Elige un período de 62 días o menos.')
  })

  it('the panel offers the months and the year (task 1.11c-3); the register has no «Este año»', () => {
    const names = (max: number | null) => shortcutsFor(max).map((x) => x.name)
    expect(names(null)).toEqual([
      'Hoy',
      'Ayer',
      'Últimos 7 días',
      'Este mes',
      'Mes pasado',
      'Este año',
      'Otras fechas',
    ])
    expect(names(62)).toEqual([
      'Hoy',
      'Ayer',
      'Últimos 7 días',
      'Este mes',
      'Mes pasado',
      'Otras fechas',
    ])
    const state = {
      shortcut: 'today' as const,
      select: () => {},
      requested: null,
      shown: null,
      loading: true,
      progress: null,
      error: null,
      load: () => {},
    }
    const html = renderToStaticMarkup(<PanelReports state={state} rules={null} />)
    expect(html).not.toContain('disabled=""')
    expect(text(html)).not.toContain('llegan pronto')
    expect(text(html)).toContain('Este año')
    // While the cloud adds up a long period, it says how far it got.
    const preparing = renderToStaticMarkup(
      <PanelReports state={{ ...state, progress: { ready: 62, total: 365 } }} rules={null} />,
    )
    expect(text(preparing)).toContain('Preparando el reporte: 62 de 365 días…')
  })

  it('a period longer than 31 days shows the voids, cancellations and discounts as totals', () => {
    const report = periodReportOf()
    report.detail_totals = {
      voids: { count: 3, units: 4, value: 52_000 },
      cancellations: { count: 1, value: 30_000 },
      discounts: { count: 2, amount: 12_500 },
    }
    report.report.voids = []
    report.report.cancellations = []
    report.report.discounts = []
    const html = text(
      renderToStaticMarkup(
        <ReportContent
          report={report}
          period={{ from: '2026-01-01', until: '2026-10-30' }}
          loading={false}
          rules={rules}
        />,
      ),
    )
    expect(html).toContain('3 anulaciones · 4 unidades')
    expect(html).toContain('$52.000')
    expect(html).toContain('1 pedido cancelado')
    expect(html).toContain('2 descuentos y cortesías')
    expect(html).toContain('$12.500')
    expect(html).toContain(
      'Para ver cada anulación y cada descuento, elige un período de hasta 31 días.',
    )
    expect(html).not.toContain('Nada anulado ni cancelado')
  })

  it('name the restaurant own payment methods, also the archived ones', () => {
    const report = periodReportOf()
    report.report.byMethod = [
      { method: 'other', customMethodId: 'qr', sale: 30_000, tip: 0, payments: 1 },
      { method: 'other', customMethodId: 'sodexo', sale: 20_000, tip: 0, payments: 1 },
    ]
    const t = text(
      renderToStaticMarkup(
        <ToastProvider>
          <ReportContent
            report={report}
            period={{ from: '2026-10-29', until: '2026-10-29' }}
            loading={false}
            rules={rulesOf(me())}
          />
        </ToastProvider>,
      ),
    )
    expect(t).toContain('QR Bancolombia')
    expect(t).toContain('Sodexo')
  })
})
