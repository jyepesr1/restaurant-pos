import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

// One way to sign in (task 1.15, ADR-019): the register asks for the email; what is typed without
// «@» goes as a username from before, and the hub decides. «Mi cuenta» says when there is no
// internet to change the password. Rendered on the server: no browser.

const status: Record<string, unknown> = {
  device: { type: 'register' },
  sessionClosedBy: null,
  catalog: null,
  session: { user: { name: 'Carla' } },
  connection: 'connected',
  cloud: null,
  simulatingOffline: false,
}
vi.mock('./context', () => ({
  useFloor: () => status,
  floor: { temporaryAtHand: false },
}))
vi.mock('./FloorFrame', () => ({ FloorFrame: ({ children }: { children: unknown }) => children }))

const { FORGOT, RECENT_CHANGE, SignIn, signInData, tooManyAttempts } = await import('./SignIn')
const { FORGOT_PASSWORD } = await import('../ui/password')
const { Account, CONFIRM_TEXT, NewPassword, PasswordForm, SHARED_EMAIL, whyNotNow } = await import(
  './Account'
)

const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')

describe('signing in at the register', () => {
  it('asks for the email, as an email the browser can fill in', () => {
    const page = renderToStaticMarkup(<SignIn />)
    expect(text(page)).toContain('Correo')
    expect(text(page)).not.toMatch(/\bUsuario\b/)
    expect(page).toContain('type="email"')
    expect(page).toContain('autoComplete="username"')
    expect(page).toContain('noValidate')
    expect(text(page)).toContain('Mesero o supervisor: entrar con PIN')
    expect(text(page)).toContain(FORGOT)
  })

  it('after a wrong password it does not say yet that it may have changed in Faro', () => {
    const page = renderToStaticMarkup(<SignIn />)
    expect(text(page)).not.toContain(RECENT_CHANGE)
    expect(RECENT_CHANGE).toContain('Vuelve a intentar en unos segundos')
  })

  it('what to do with a forgotten password', () => {
    expect(FORGOT).toContain('Pídele a quien administra el personal una contraseña temporal')
    // The administrator, who has nobody above in the restaurant, asks Faro (review 1.15, UX 3).
    expect(FORGOT).toContain('si eres el administrador, pídesela a Faro')
    expect(FORGOT).toBe(FORGOT_PASSWORD)
  })

  it('«Demasiados intentos» is announced once with the wait, not left in a hidden countdown', () => {
    expect(tooManyAttempts(7_200)).toBe('Demasiados intentos. Espera 8 s.')
    expect(tooManyAttempts(10)).toBe('Demasiados intentos. Espera 1 s.')
  })

  it('with «@» it is the email; without it, a username from before (the hub decides)', () => {
    expect(signInData(' carla@spritz.co ', 'x')).toEqual({
      email: 'carla@spritz.co',
      password: 'x',
    })
    expect(signInData(' caja ', 'x')).toEqual({ user: 'caja', password: 'x' })
  })
})

describe('«Mi cuenta → Cambiar contraseña»', () => {
  it('says beforehand why it cannot be changed without internet', () => {
    const base = { connection: 'connected' as const, cloud: null, simulatingOffline: false }
    expect(whyNotNow(base)).toBeNull()
    expect(
      whyNotNow({ ...base, cloud: { state: 'offline', pending: 0, last_upload_at: null } }),
    ).toMatch(/no tiene internet.*se cambia en la nube/)
    expect(
      whyNotNow({ ...base, cloud: { state: 'revoked', pending: 0, last_upload_at: null } }),
    ).toMatch(/desde el panel/)
    expect(whyNotNow({ ...base, connection: 'no_response' })).toMatch(/No hay conexión/)
    expect(whyNotNow({ ...base, simulatingOffline: true })).toMatch(/No hay conexión/)
  })

  it('asks for the current one, the new one with the shared minimum, and its repetition', () => {
    const page = renderToStaticMarkup(<Account />)
    const t = text(page)
    expect(t).toContain('Cambiar contraseña')
    expect(t).toContain('Contraseña actual')
    expect(t).toContain('Mínimo 10 caracteres.')
    expect(t).toContain('Repite la contraseña nueva')
    expect(t).toContain('en la caja, en el panel')
  })

  it('warns that a shared email changes for everyone who uses it (review 1.15, UX 12)', () => {
    expect(text(renderToStaticMarkup(<Account />))).toContain(SHARED_EMAIL)
    expect(SHARED_EMAIL).toMatch(/correo de la caja.*cambia para todas/)
  })

  it('without the cloud the button stays off too, not only without the register PC (UX 14)', () => {
    const before = status.cloud
    status.cloud = { state: 'offline', pending: 0, last_upload_at: null } as never
    try {
      expect(renderToStaticMarkup(<Account />)).toMatch(/<button type="submit"[^>]* disabled=""/)
    } finally {
      status.cloud = before
    }
    expect(renderToStaticMarkup(<Account />)).not.toMatch(/<button type="submit"[^>]* disabled=""/)
  })

  it('a username from before changes its password without internet: only the register PC is needed (third review)', () => {
    const offline = { state: 'offline', pending: 0, last_upload_at: null } as const
    const local = { user: { name: 'Caja' }, withUsername: true } as never
    const base = { connection: 'connected' as const, simulatingOffline: false, session: local }
    expect(whyNotNow({ ...base, cloud: offline })).toBeNull()
    expect(whyNotNow({ ...base, cloud: { ...offline, state: 'revoked' } })).toBeNull()
    const noHub = whyNotNow({ ...base, cloud: offline, connection: 'no_response' })
    expect(noHub).toMatch(/No hay conexión con el PC de caja/)
    expect(noHub).not.toMatch(/internet/)
    const before = { session: status.session, cloud: status.cloud }
    status.session = local
    status.cloud = offline as never
    try {
      const page = renderToStaticMarkup(<Account />)
      expect(page).not.toMatch(/<button type="submit"[^>]* disabled=""/)
      expect(text(page)).toContain('también sin internet')
      expect(text(page)).not.toContain('en la caja, en el panel y para instalar')
    } finally {
      status.session = before.session
      status.cloud = before.cloud
    }
  })

  it('a person still to confirm: their Faro password links it, or they go on with the temporary one (Codex #5)', () => {
    const before = status.session
    status.session = { user: { name: 'Carla' }, needsConfirmation: true } as never
    try {
      const t = text(renderToStaticMarkup(<NewPassword />))
      expect(t).toContain('Liga tu cuenta de Faro')
      expect(t).toContain('Tu contraseña de Faro')
      expect(t).toContain('Ligar mi cuenta')
      expect(t).toContain('Seguir con la temporal en este PC')
      expect(t).not.toContain('Contraseña nueva')
      expect(CONFIRM_TEXT).toContain('Tu correo ya tiene cuenta de Faro')
    } finally {
      status.session = before
    }
    // Anyone else with a temporary one chooses a new one.
    expect(text(renderToStaticMarkup(<NewPassword />))).toContain('Pon tu contraseña nueva')
  })

  it('with the temporary one at hand, the current one is not asked', () => {
    const page = renderToStaticMarkup(
      <PasswordForm askCurrent={false} action="Guardar y entrar" onSend={async () => {}} />,
    )
    expect(text(page)).not.toContain('Contraseña actual')
    expect(text(page)).toContain('Guardar y entrar')
  })
})
