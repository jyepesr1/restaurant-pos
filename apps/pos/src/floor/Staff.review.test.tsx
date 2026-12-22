import type { ReactElement, ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

// «Personal y roles» after the screens review of task 1.15 (revisor-ux): a way to retry reading,
// one answer to a forgotten password, «Copiar», the account's state with «Ver por qué», Enter does
// not save the whole person, a confirmation before «Nuevo PIN» and shorter texts. On the server.

vi.mock('./context', () => ({ useFloor: () => ({}), floor: {} }))
vi.mock('./FloorFrame', () => ({ FloorFrame: ({ children }: { children: unknown }) => children }))
vi.mock('../ui/toasts', () => ({ useNotify: () => Object.assign(() => {}, { error: () => {} }) }))

const {
  AccountStatus,
  newPinQuestion,
  OnlyOneManages,
  ReadError,
  ROLE_NOTES,
  TemporaryDetails,
  TemporaryPasswordField,
  USERNAME_DETAIL,
  usernameOption,
} = await import('./Staff')
const { FORGOT_PASSWORD } = await import('../ui/password')

const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')

/** Every element of a tree, without rendering it (no browser): to read the handlers it has. */
function elements(node: ReactNode): ReactElement<Record<string, unknown>>[] {
  if (!node || typeof node !== 'object') return []
  if (Array.isArray(node)) return node.flatMap(elements)
  const e = node as ReactElement<Record<string, unknown>>
  return [e, ...elements(e.props.children as ReactNode)]
}

describe('«Personal y roles» after the review', () => {
  it('if reading fails, it says why and offers «Intentar de nuevo» (UX 5)', () => {
    const page = renderToStaticMarkup(<ReadError message="No hay conexión" onRetry={() => {}} />)
    expect(page).toContain('role="alert"')
    expect(text(page)).toContain('No hay conexión')
    expect(text(page)).toContain('Intentar de nuevo')
  })

  it('a single admin: the shared answer, never «crea otra persona» as the way back in (UX 3)', () => {
    const t = text(renderToStaticMarkup(<OnlyOneManages />))
    expect(t).toContain(FORGOT_PASSWORD)
    expect(t).not.toContain('crea otra persona con el rol Administrador del sistema')
  })

  it('the temporary password can be copied, with a button of at least 48 px (UX 10)', () => {
    const page = renderToStaticMarkup(
      <TemporaryDetails email="ana@spritz.co" password="Temporal-1234" />,
    )
    expect(text(page)).toContain('Temporal-1234')
    expect(page).toMatch(/<button[^>]*min-h-12[^>]*>.*Copiar/)
  })

  it('the account: its label and, behind «Ver por qué», the reason (UX 4)', () => {
    const page = renderToStaticMarkup(
      <AccountStatus
        account={{ label: 'Lista', detail: 'Entra con su cuenta.', tone: 'free', icon: 'check' }}
      />,
    )
    expect(page).toMatch(
      /<details[^>]*>.*<summary[^>]*>Ver por qué<\/summary>.*Entra con su cuenta/,
    )
  })

  it('Enter in the temporary password does not save the whole person (UX 11)', () => {
    const tree = TemporaryPasswordField({
      value: 'x',
      helpId: 'h',
      onChange: () => {},
      onAnother: () => {},
    })
    const input = elements(tree).find((e) => e.type === 'input')
    expect(input).toBeDefined()
    expect(input?.props.onKeyDown).toBeUndefined()
  })

  it('«Nuevo PIN» asks first: the current PIN stops working (UX 6)', () => {
    expect(newPinQuestion('Luis')).toMatch(/Luis.*PIN de ahora deja de servir/)
  })

  it('the role note in two sentences, administration with email (UX 16)', () => {
    expect(ROLE_NOTES).toHaveLength(2)
    expect(ROLE_NOTES[1]).toBe(
      'Quien tiene un permiso de administración entra con correo. «Personal y roles» deja dar cualquier permiso: dáselo solo a alguien de toda confianza.',
    )
  })

  it('«Con su usuario» only for whoever already has one, and short (UX 17)', () => {
    expect(usernameOption({ signInMethod: 'username', user: 'caja' })).toBe('Con su usuario «caja»')
    expect(usernameOption({ signInMethod: 'username', user: '' })).toBeNull()
    expect(usernameOption({ signInMethod: 'email', user: 'caja' })).toBeNull()
    expect(USERNAME_DETAIL).toBe('Hasta que le pongas su correo')
  })
})
