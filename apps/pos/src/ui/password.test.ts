import { isValidPassword, PASSWORD_MIN_LENGTH } from '@pos/core'
import { describe, expect, it } from 'vitest'
import { FORGOT_PASSWORD, newPasswordProblem, PASSWORD_HINT } from './password'

// A new password follows the shared rule of @pos/core (ADR-019: at least 10 characters), the same
// one the cloud applies: a form that let 8 or 9 through failed halfway through the installation.

describe('a new password', () => {
  it('asks for the shared minimum, which is 10', () => {
    expect(PASSWORD_MIN_LENGTH).toBe(10)
    expect(PASSWORD_HINT).toBe('Mínimo 10 caracteres.')
    for (const short of ['', 'a'.repeat(8), 'a'.repeat(9)])
      expect(newPasswordProblem(short, short)).toBe('Usa al menos 10 caracteres.')
    expect(newPasswordProblem('a'.repeat(10), 'a'.repeat(10))).toBeNull()
  })

  it('agrees with the validator of @pos/core, also with letters that arrive decomposed', () => {
    const decomposed = `${'n\u0303'.repeat(5)}abcde` // «ñññññabcde» as n + tilde: 10 letters
    for (const p of ['a'.repeat(9), 'a'.repeat(10), decomposed, 'x'.repeat(200), 'x'.repeat(201)])
      expect(newPasswordProblem(p, p) === null).toBe(isValidPassword(p))
    expect(newPasswordProblem('x'.repeat(201), 'x'.repeat(201))).toBe(
      'Usa como máximo 200 caracteres.',
    )
  })

  it('the two must be equal', () => {
    expect(newPasswordProblem('una-clave-larga', 'una-clave-larg')).toBe(
      'Las dos contraseñas no son iguales.',
    )
  })
})

describe('a forgotten password', () => {
  it('one answer for everyone, with a way out for the administrator and no invented contact', () => {
    expect(FORGOT_PASSWORD).toBe(
      '¿Olvidaste tu contraseña? Pídele a quien administra el personal una contraseña temporal; si eres el administrador, pídesela a Faro.',
    )
    expect(FORGOT_PASSWORD).not.toMatch(/@|\d{3}|quien te vendió|crea otra persona/)
  })
})
