import { isValidPassword, PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from '@pos/core'

// A new password, the same rule everywhere (ADR-019): the one Faro account opens the register, the
// panel and the installation of a register PC, so every form checks it as the cloud does.

export { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH }

/** What the forms say under the field. */
export const PASSWORD_HINT = `Mínimo ${PASSWORD_MIN_LENGTH} caracteres.`

/**
 * What to do with a forgotten password: the same answer at the register, in the panel, when
 * installing a register PC and in Personal y roles (ADR-019). Whoever administers the staff gives
 * a temporary one; the administrator asks Faro (`admin reset-password`).
 */
export const FORGOT_PASSWORD =
  '¿Olvidaste tu contraseña? Pídele a quien administra el personal una contraseña temporal; si eres el administrador, pídesela a Faro.'

/** The repetition of a new password, the same label in every form. */
export const REPEAT_LABEL = 'Repite la contraseña nueva'

/** The button that shows what was typed in a password field: fixed text, `aria-pressed` says it. */
export const SHOW_PASSWORD = 'Mostrar contraseña'

/** What is wrong with a new password and its repetition, or null if it can be sent. */
export function newPasswordProblem(password: string, again: string): string | null {
  if (!isValidPassword(password))
    return password.normalize('NFC').length > PASSWORD_MAX_LENGTH
      ? `Usa como máximo ${PASSWORD_MAX_LENGTH} caracteres.`
      : `Usa al menos ${PASSWORD_MIN_LENGTH} caracteres.`
  if (password !== again) return 'Las dos contraseñas no son iguales.'
  return null
}
