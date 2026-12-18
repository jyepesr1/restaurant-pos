import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { NewPassword } from './Setup'

// «Pon tu contraseña» when installing a register PC (task 1.12): it announces the shared minimum of
// 10 characters (ADR-019), not 8, so nobody chooses one the cloud then refuses.

describe('the new password when installing', () => {
  it('announces at least 10 characters', () => {
    const page = renderToStaticMarkup(<NewPassword busy={false} error={null} onSend={() => {}} />)
    expect(page).toContain('Mínimo 10 caracteres.')
    expect(page).not.toMatch(/\b8 caracteres/)
  })
})
