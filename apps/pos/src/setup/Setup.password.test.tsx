import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { FORGOT_PASSWORD, REPEAT_LABEL } from '../ui/password'
import { NewPassword, SignInForm } from './Setup'

// «Pon tu contraseña» when installing a register PC (task 1.12): it announces the shared minimum of
// 10 characters (ADR-019), not 8, so nobody chooses one the cloud then refuses.

describe('the new password when installing', () => {
  it('announces at least 10 characters', () => {
    const page = renderToStaticMarkup(<NewPassword busy={false} error={null} onSend={() => {}} />)
    expect(page).toContain('Mínimo 10 caracteres.')
    expect(page).not.toMatch(/\b8 caracteres/)
  })

  it('the repetition says what it repeats (review 1.15, UX 15)', () => {
    const page = renderToStaticMarkup(<NewPassword busy={false} error={null} onSend={() => {}} />)
    expect(page).toContain(REPEAT_LABEL)
    expect(page).not.toContain('Repítela')
  })
})

describe('signing in to install', () => {
  it('a forgotten password: the one shared answer, not «quien te vendió Faro» (review 1.15, UX 3)', () => {
    const page = renderToStaticMarkup(<SignInForm busy={false} error={null} onSend={() => {}} />)
    expect(page).toContain(FORGOT_PASSWORD)
    expect(page).not.toContain('quien te vendió Faro')
  })
})
