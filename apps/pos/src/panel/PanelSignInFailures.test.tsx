import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { PanelSignInFailure, SignInFailuresAnswer } from './api'
import { failureLine, SignInFailuresView, seesSignInFailures } from './PanelSignInFailures'
import { EMPTY } from './poller'
import type { Polled } from './summary'

// «Intentos fallidos de entrar hoy» in the panel's «Caja» (cierre de pendientes de la Fase 1),
// rendered on the server (no browser).

const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')
/** The line with plain spaces (the time comes with narrow no-break ones). */
const line = (f: PanelSignInFailure) => failureLine(f, TZ).replace(/\s/g, ' ')
const TZ = 'America/Bogota'

const failure = (over: Partial<PanelSignInFailure> = {}): PanelSignInFailure => ({
  at: '2026-10-29T02:41:00.000Z',
  kind: 'pin',
  label: 'PIN que no es de nadie',
  user_id: null,
  device_name: 'Celular 2',
  locked: false,
  ...over,
})

const answered = (failures: PanelSignInFailure[]): Polled<SignInFailuresAnswer> => ({
  data: {
    server_now: '2026-10-29T02:45:00.000Z',
    today: '2026-10-28',
    day: '2026-10-28',
    failures,
  },
  receivedAt: '2026-10-29T02:45:00.000Z',
  failed: false,
  error: null,
  errorKind: null,
})

const view = (polled: Polled<SignInFailuresAnswer>) =>
  text(renderToStaticMarkup(<SignInFailuresView polled={polled} timeZone={TZ} />))

describe('«Intentos fallidos de entrar hoy»', () => {
  it('only whoever closes the register or reads the reports sees it', () => {
    expect(seesSignInFailures(['view_reports'])).toBe(true)
    expect(seesSignInFailures(['close_register_shift'])).toBe(true)
    expect(seesSignInFailures(['remote_access', 'take_order'])).toBe(false)
  })

  it('each one with the time, how, who, where and whether it waited; never what was typed', () => {
    expect(line(failure())).toBe('9:41 p. m. · con PIN · no se sabe quién · en Celular 2')
    expect(
      line(failure({ label: 'Luis', user_id: '01JF0000000000000000000000', locked: true })),
    ).toBe('9:41 p. m. · con PIN · Luis · en Celular 2 · quedó en espera un rato')
    expect(line(failure({ kind: 'password', label: 'carla@x.co', device_name: null }))).toBe(
      '9:41 p. m. · con contraseña · carla@x.co',
    )
  })

  it('the list with how many, or that nobody got it wrong', () => {
    const t = view(answered([failure(), failure({ kind: 'password', label: 'carla@x.co' })]))
    expect(t).toContain('Intentos fallidos de entrar hoy (2)')
    expect(t).toContain('con contraseña · carla@x.co')
    expect(view(answered([]))).toContain('Nadie se ha equivocado de PIN ni de contraseña hoy.')
    expect(view(answered(Array.from({ length: 50 }, () => failure())))).toContain('(50 o más)')
  })

  it('before the first answer (or if it fails) it shows nothing: «Caja» already says how it is', () => {
    expect(view(EMPTY)).toBe('')
    expect(view({ ...EMPTY, failed: true, error: 'Sin conexión a internet.' })).toBe('')
  })
})
