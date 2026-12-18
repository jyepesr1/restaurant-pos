import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { RemoteAuthorization } from './engine'
import { authorizeLayout } from './OrderActions'
import { AskRemotely, countdown, type Phase, RemoteView } from './RemoteAuthorization'

// «Pedir autorización a distancia» on the device (task 1.11d), rendered on the server: the button,
// the wait with its countdown and «Cancelar», and each way it can end, always in words (the color
// is never the only sign).

const NOW = Date.parse('2026-12-18T20:00:00.000Z')
const request = (fields: Partial<RemoteAuthorization> = {}): RemoteAuthorization => ({
  id: 'R',
  status: 'pending',
  expiresAtMs: NOW + 272_000,
  authorizationId: null,
  decidedBy: null,
  reason: null,
  ...fields,
})
const view = (phase: Phase, error: string | null = null) =>
  renderToStaticMarkup(
    <RemoteView phase={phase} now={NOW} error={error} onAsk={() => {}} onCancel={() => {}} />,
  )

describe('countdown', () => {
  it('minutes and seconds, never below zero', () => {
    expect(countdown(300_000)).toBe('5:00')
    expect(countdown(272_000)).toBe('4:32')
    expect(countdown(9_100)).toBe('0:10')
    expect(countdown(-5)).toBe('0:00')
  })
})

describe('RemoteView', () => {
  it('first, the button to ask', () => {
    const html = renderToStaticMarkup(
      <AskRemotely
        remote={{
          follower: {
            remoteAuthorization: async () => request(),
            cancelRemoteAuthorization: async () => request(),
            onRemoteAuthorization: () => () => {},
          },
          ask: async () => request(),
          onApproved: async () => {},
        }}
      />,
    )
    expect(html).toContain('Pedir autorización a distancia')
  })

  it('waiting: says to whom it went, the time left and lets cancel', () => {
    const html = view({ kind: 'waiting', r: request() })
    expect(html).toContain('Esperando la autorización desde el panel')
    expect(html).toContain('Vence en 4:32')
    expect(html).toContain('Cancelar la solicitud')
    // Only the state is announced: the countdown, which changes every second, is outside it.
    const status = html.match(/<p role="status"[^>]*>([^<]*)<\/p>/)
    expect(status?.[1]).toContain('Esperando')
    expect(status?.[1]).not.toContain('Vence')
    expect(html).not.toContain('Pedir autorización')
  })

  it('rejected: who and why, and it can be asked again', () => {
    const html = view({
      kind: 'ended',
      r: request({ status: 'rejected', decidedBy: 'Gloria', reason: 'Ese plato sí salió' }),
    })
    expect(html).toContain('No lo autorizó Gloria: «Ese plato sí salió»')
    expect(html).toContain('Pedir otra vez a distancia')
  })

  it('expired after 5 minutes', () => {
    expect(view({ kind: 'ended', r: request({ status: 'expired' }) })).toContain(
      'Nadie respondió en 5 minutos',
    )
  })

  it('approved: who authorized, while it is saved', () => {
    expect(
      view({ kind: 'approved', r: request({ status: 'approved', decidedBy: 'Gloria' }) }),
    ).toContain('Autorizado por Gloria. Guardando…')
  })

  it('the hub’s error, in its words', () => {
    expect(
      view({ kind: 'idle' }, 'La caja no tiene conexión con la nube: pide el PIN de un supervisor'),
    ).toContain('pide el PIN de un supervisor')
  })
})

describe('the request through a lost connection (Codex review of 1.11d)', () => {
  it('a waiting request stays on screen when the connection drops: unmounting it would cancel it', () => {
    expect(authorizeLayout(false, true, true)).toBe('waiting_offline')
    expect(authorizeLayout(true, true, true)).toBe('ask')
    // Not waiting: without a connection nothing can be asked, as before.
    expect(authorizeLayout(false, true, false)).toBe('offline')
    expect(authorizeLayout(true, false, false)).toBe('missing')
    expect(authorizeLayout(true, true, false)).toBe('ask')
  })
})
