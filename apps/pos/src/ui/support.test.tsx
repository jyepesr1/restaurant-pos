import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { asksForFaro, SUPPORT_MESSAGE, SupportLink, supportUrl } from './support'

// The support button (closing of phase 1): only with a number from the cloud, never invented.

describe('supportUrl', () => {
  it('opens a chat with the number and a short message without personal data', () => {
    expect(supportUrl('573001234567')).toBe(
      `https://wa.me/573001234567?text=${encodeURIComponent(SUPPORT_MESSAGE)}`,
    )
    expect(SUPPORT_MESSAGE).toBe('Hola, necesito ayuda con Faro.')
  })

  it.each([
    null,
    undefined,
    '',
    '+573001234567',
    '0573001234567',
    '12345',
    'javascript:alert(1)',
    '573001234567/../x',
  ])('links nothing with %s', (value) => {
    expect(supportUrl(value)).toBeNull()
  })
})

describe('SupportLink', () => {
  it('is a link that opens apart, at least 48 px, with its text', () => {
    const html = renderToStaticMarkup(<SupportLink whatsapp="573001234567" />)
    expect(html).toContain('Escribir a Faro por WhatsApp')
    expect(html).toContain('target="_blank"')
    expect(html).toContain('rel="noopener noreferrer"')
    expect(html).toContain('min-h-12')
    expect(html).toContain('aria-hidden="true"')
  })

  it('renders nothing without a number', () => {
    expect(renderToStaticMarkup(<SupportLink whatsapp={null} />)).toBe('')
    expect(renderToStaticMarkup(<SupportLink whatsapp="no" />)).toBe('')
  })
})

describe('asksForFaro', () => {
  it.each([
    ['No se pudo entrar desde esta dirección. Avisa a Faro.', true],
    ['La nube todavía no tiene esta función: avísale a Faro.', true],
    ['La copia de la nube está incompleta. Avísale a Faro.', true],
    ['Entra con el correo de tu cuenta de Faro', false],
    ['', false],
    [null, false],
  ])('«%s» → %s', (text, expected) => {
    expect(asksForFaro(text)).toBe(expected)
  })
})
