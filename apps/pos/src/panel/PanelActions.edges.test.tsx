import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { ActionsAnswer, PanelCommand, PanelRequest } from './api'
import { latestCommand, outcomeOf, type Remote, RequestsView, serverNow } from './PanelActions'
import type { Polled } from './summary'

// Edge cases of the panel's remote actions (task 1.11d): a device clock that is off, a stale
// answer, the second the request ends, requests that ended a moment ago, and a decision on its way.

const NOW = Date.parse('2026-12-18T20:00:00.000Z')
const HOUR = 3_600_000
const iso = (ms: number) => new Date(ms).toISOString()
const ME = 'U-ME'

const polledAt = (answer: ActionsAnswer, receivedAtDevice: number): Polled<ActionsAnswer> => ({
  data: answer,
  receivedAt: iso(receivedAtDevice),
  failed: false,
  error: null,
  errorKind: null,
})

const request = (fields: Partial<PanelRequest> = {}): PanelRequest => ({
  id: 'R1',
  action: 'comp',
  aggregate_id: 'O1',
  summary: {
    table: 'Mesa 4',
    order_number: 7,
    product: 'Aperol',
    quantity: 1,
    amount: 32_000,
    reason: null,
  },
  requested_by: { user_id: 'U-ANA', name: 'Ana' },
  device_name: 'Celular de Ana',
  created_at: iso(NOW - 60_000),
  expires_at: iso(NOW + 240_000),
  status: 'pending',
  decided_by: null,
  decided_at: null,
  reason: null,
  ...fields,
})

const answer = (fields: Partial<ActionsAnswer> = {}): ActionsAnswer => ({
  server_now: iso(NOW),
  hub: { connected: true },
  commands: [],
  requests: [],
  ...fields,
})

const remote = (polled: Polled<ActionsAnswer>): Remote => ({
  polled,
  send: async () => {},
  can: () => true,
  userId: ME,
})

const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')
const render = (polled: Polled<ActionsAnswer>, deviceNow: number) =>
  text(renderToStaticMarkup(<RequestsView remote={remote(polled)} deviceNow={deviceNow} />))

describe('the countdown follows the location’s clock, not the device’s', () => {
  it.each([
    ['an hour behind', -HOUR],
    ['an hour ahead', HOUR],
    ['a day off', 24 * HOUR],
    ['exact', 0],
  ])('device clock %s: the same time left', (_label, skew) => {
    // The answer arrived 10 s ago by the device's own (wrong) clock.
    const received = NOW + skew - 10_000
    const t = render(polledAt(answer({ requests: [request()] }), received), NOW + skew)
    // 4:00 left when the answer was made, 10 s have passed: 3:50.
    expect(t).toContain('Vence en 3:50')
    expect(t).toContain('Autorizaciones pendientes (1)')
  })

  it('a stale answer does not keep offering a request that has already expired', () => {
    // Polled 5 minutes ago (the connection was lost): the request (4 min left then) is over.
    const t = render(polledAt(answer({ requests: [request()] }), NOW - 5 * 60_000), NOW)
    expect(t).not.toContain('Vence en')
    expect(t).not.toContain('Autorizaciones pendientes')
  })

  it('without an answer yet it falls back to the device clock', () => {
    const empty: Polled<{ server_now: string }> = {
      data: null,
      receivedAt: null,
      failed: false,
      error: null,
      errorKind: null,
    }
    expect(serverNow(empty, NOW)).toBe(NOW)
    // An answer that failed keeps the last good one for the clock.
    const stale = { ...polledAt(answer({ server_now: iso(NOW - 1000) }), NOW - 1000), failed: true }
    expect(serverNow(stale, NOW + 4000)).toBe(NOW + 4000)
  })
})

describe('the second the request ends', () => {
  it('at the exact expiry it is gone; one millisecond before it still shows 0:01', () => {
    const exactly = request({ expires_at: iso(NOW) })
    expect(render(polledAt(answer({ requests: [exactly] }), NOW), NOW)).toBe('')
    const almost = request({ expires_at: iso(NOW + 1) })
    const t = render(polledAt(answer({ requests: [almost] }), NOW), NOW)
    expect(t).toContain('Vence en 0:01')
  })

  it('a pending request with the hub offline shows, but cannot be answered (buttons disabled)', () => {
    const html = renderToStaticMarkup(
      <RequestsView
        remote={remote(polledAt(answer({ hub: { connected: false }, requests: [request()] }), NOW))}
        deviceNow={NOW}
      />,
    )
    expect(html.match(/<button[^>]*disabled/g)?.length).toBe(2)
  })
})

describe('what the panel says of requests that ended', () => {
  const ended = (status: PanelRequest['status'], over: Partial<PanelRequest> = {}) =>
    request({ status, decided_at: iso(NOW - 30_000), ...over })

  it('answered by someone else a moment ago: said in words with who; older than 2 minutes: gone', () => {
    const approved = ended('approved', { decided_by: { user_id: 'U-GLO', name: 'Gloria' } })
    expect(render(polledAt(answer({ requests: [approved] }), NOW), NOW)).toContain(
      'Autorizada por Gloria',
    )
    const old = ended('approved', {
      decided_by: { user_id: 'U-GLO', name: 'Gloria' },
      decided_at: iso(NOW - 2 * 60_000),
    })
    expect(render(polledAt(answer({ requests: [old] }), NOW), NOW)).toBe('')
  })

  it('canceled and expired ones are said, the one I answered myself or asked is not repeated to me', () => {
    const canceled = ended('canceled', { id: 'R2' })
    const expired = ended('expired', { id: 'R3', decided_at: null, expires_at: iso(NOW - 10_000) })
    const t = render(polledAt(answer({ requests: [canceled, expired] }), NOW), NOW)
    expect(t).toContain('El mesero la canceló')
    expect(t).toContain('Venció sin respuesta')
    expect(t).toContain('Autorizaciones de hace un momento')
    const mine = ended('rejected', { requested_by: { user_id: ME, name: 'Gloria' } })
    expect(render(polledAt(answer({ requests: [mine] }), NOW), NOW)).toBe('')
  })

  it('each pending request is counted once', () => {
    const r = request()
    const t = render(polledAt(answer({ requests: [r, { ...r, id: 'R2' }] }), NOW), NOW)
    expect(t).toContain('Autorizaciones pendientes (2)')
  })
})

describe('a decision that is on its way', () => {
  const decision = (
    status: PanelCommand['status'],
    over: Partial<PanelCommand> = {},
  ): PanelCommand => ({
    id: 'C1',
    kind: 'authorization_decision',
    data: { request_id: 'R1', approve: true, reason: null },
    requested_by: { user_id: ME, name: 'Gloria' },
    created_at: iso(NOW - 2000),
    expires_at: iso(NOW + 118_000),
    status,
    reason: null,
    message: null,
    finished_at: null,
    ...over,
  })

  it('«sent»: both buttons wait and say so; no second answer can start', () => {
    const html = renderToStaticMarkup(
      <RequestsView
        remote={remote(
          polledAt(answer({ requests: [request()], commands: [decision('sent')] }), NOW),
        )}
        deviceNow={NOW}
      />,
    )
    expect(text(html)).toContain('Enviando…')
    expect(html.match(/<button[^>]*disabled/g)?.length).toBe(2)
  })

  it('«applied» alone shows no error line; «rejected», «expired» and «not delivered» do, in words', () => {
    const lines = (c: PanelCommand) =>
      render(polledAt(answer({ requests: [request()], commands: [c] }), NOW), NOW)
    expect(lines(decision('applied', { finished_at: iso(NOW) }))).not.toContain('No se aplicó')
    expect(lines(decision('rejected', { message: 'Ya venció', finished_at: iso(NOW) }))).toContain(
      'No se aplicó: Ya venció',
    )
    expect(lines(decision('expired', { finished_at: iso(NOW) }))).toContain('Venció')
    expect(lines(decision('not_delivered', { finished_at: iso(NOW) }))).toContain(
      'El local no tiene conexión',
    )
  })

  it('another request’s decision does not mark this one', () => {
    const other = decision('sent', { data: { request_id: 'OTHER', approve: true, reason: null } })
    const html = renderToStaticMarkup(
      <RequestsView
        remote={remote(polledAt(answer({ requests: [request()], commands: [other] }), NOW))}
        deviceNow={NOW}
      />,
    )
    expect(text(html)).not.toContain('Enviando…')
  })

  it('a rejection without message or reason still says it was not applied', () => {
    expect(outcomeOf(decision('rejected')).text).toBe('No se aplicó: el local lo rechazó')
    expect(outcomeOf(decision('rejected', { reason: 'self' })).text).toBe('No se aplicó: self')
  })

  it('results older than 10 minutes are not shown any more', () => {
    const old = decision('applied', { finished_at: iso(NOW - 11 * 60_000) })
    expect(latestCommand(answer({ commands: [old] }), () => true, NOW)).toBeNull()
    const edge = decision('applied', { finished_at: iso(NOW - 10 * 60_000 + 1) })
    expect(latestCommand(answer({ commands: [edge] }), () => true, NOW)?.id).toBe('C1')
  })
})
