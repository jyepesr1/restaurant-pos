import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

// One way to sign in (task 1.15, ADR-019): the register asks for the email; what is typed without
// «@» goes as a username from before, and the hub decides. «Mi cuenta» says when there is no
// internet to change the password. Rendered on the server: no browser.

const status = {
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

const { FORGOT, RECENT_CHANGE, SignIn, signInData } = await import('./SignIn')
const { Account, PasswordForm, whyNotNow } = await import('./Account')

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
    expect(FORGOT).toContain('Si usas Faro en otro restaurante, te la restablece Faro')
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
    expect(t).toContain('Repítela')
    expect(t).toContain('en la caja, en el panel')
  })

  it('with the temporary one at hand, the current one is not asked', () => {
    const page = renderToStaticMarkup(
      <PasswordForm askCurrent={false} action="Guardar y entrar" onSend={async () => {}} />,
    )
    expect(text(page)).not.toContain('Contraseña actual')
    expect(text(page)).toContain('Guardar y entrar')
  })
})
