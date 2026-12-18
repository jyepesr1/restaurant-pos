import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import {
  type ActionsAnswer,
  type MenuAnswer,
  type PanelCommand,
  PanelError,
  type PanelRequest,
  panelApi,
  type StaffAnswer,
} from './api'
import {
  LOCATION_OFFLINE,
  latestCommand,
  left,
  MenuView,
  outcomeOf,
  type Remote,
  RequestsView,
  requestLine,
  StaffView,
  serverNow,
} from './PanelActions'
import type { Polled } from './summary'

// The panel acting on the location (task 1.11d, ADR-020), rendered on the server: the waiters'
// requests with their counter, «Autorizar» and «Rechazar»; «Agotar» from the menu; closing
// sessions and blocking from the staff, with «¿Seguro?»; and what each action ended in, in words.

const NOW = Date.parse('2026-12-18T20:00:00.000Z')
const iso = (ms: number) => new Date(ms).toISOString()
const ME = 'U-ME'

const polledOf = <T,>(data: T): Polled<T> => ({
  data,
  receivedAt: iso(NOW),
  failed: false,
  error: null,
  errorKind: null,
})

const request = (fields: Partial<PanelRequest> = {}): PanelRequest => ({
  id: 'R1',
  action: 'void_sent_item',
  aggregate_id: 'O1',
  summary: {
    table: 'Mesa 4',
    order_number: 7,
    product: 'Aperol Spritz',
    quantity: 1,
    amount: 32_000,
    reason: 'Error del mesero',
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

const command = (fields: Partial<PanelCommand> = {}): PanelCommand => ({
  id: 'C1',
  kind: 'product_availability',
  data: { product_id: 'P1', variant_id: null, sold_out: true },
  requested_by: { user_id: ME, name: 'Gloria' },
  created_at: iso(NOW - 5000),
  expires_at: iso(NOW + 115_000),
  status: 'sent',
  reason: null,
  message: null,
  finished_at: null,
  ...fields,
})

const actions = (fields: Partial<ActionsAnswer> = {}): ActionsAnswer => ({
  server_now: iso(NOW),
  hub: { connected: true },
  commands: [],
  requests: [],
  ...fields,
})

const remoteOf = (answer: ActionsAnswer, permissions: string[] = []): Remote => ({
  polled: polledOf(answer),
  send: async () => {},
  can: (p) => permissions.includes(p),
  userId: ME,
})

const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')

describe('what an action ended in', () => {
  it('in words, never color alone', () => {
    expect(outcomeOf(command()).text).toBe('Enviado al local: esperando respuesta…')
    expect(outcomeOf(command({ status: 'applied', message: 'Agotado' })).text).toBe(
      'Aplicado: Agotado',
    )
    expect(
      outcomeOf(command({ status: 'rejected', reason: 'no_permission', message: 'Sin permiso' })),
    ).toMatchObject({ text: 'No se aplicó: Sin permiso', icon: 'warning' })
    expect(outcomeOf(command({ status: 'expired' })).text).toContain('Venció')
    expect(outcomeOf(command({ status: 'not_delivered' })).text).toBe(LOCATION_OFFLINE)
  })

  it('the newest recent command for that target; an old one is not shown', () => {
    const fresh = command({ id: 'new' })
    const old = command({ id: 'old', created_at: iso(NOW - 3_600_000) })
    const answer = actions({ commands: [fresh, old] })
    expect(latestCommand(answer, (c) => c.kind === 'product_availability', NOW)?.id).toBe('new')
    expect(latestCommand(actions({ commands: [old] }), () => true, NOW)).toBeNull()
  })

  it('the location’s clock, from the last answer', () => {
    const polled = { ...polledOf(actions({ server_now: iso(NOW + 30_000) })) }
    expect(serverNow(polled, NOW + 1000)).toBe(NOW + 31_000)
    expect(left(65_000)).toBe('1:05')
  })
})

describe('the requests to authorize, on every tab', () => {
  it('with the counter, what, where, how much, who and the time left', () => {
    const html = renderToStaticMarkup(
      <RequestsView
        remote={remoteOf(actions({ requests: [request(), request({ id: 'R2' })] }), [
          'authorize_remotely',
        ])}
        deviceNow={NOW}
      />,
    )
    const t = text(html)
    expect(t).toContain('Autorizaciones pendientes (2)')
    expect(t).toContain('Anular lo enviado a cocina')
    expect(t).toContain('Mesa 4 · #7 · 1 × Aperol Spritz · $')
    expect(t).toContain('Motivo: Error del mesero')
    expect(t).toContain('Lo pide Ana desde Celular de Ana')
    expect(t).toContain('Vence en 4:00')
    expect(t.match(/Autorizar/g)?.length).toBeGreaterThanOrEqual(2)
    expect(t).toContain('Rechazar')
  })

  it('an expired one is not offered; without any, nothing shows', () => {
    const html = renderToStaticMarkup(
      <RequestsView
        remote={remoteOf(actions({ requests: [request({ expires_at: iso(NOW - 1) })] }))}
        deviceNow={NOW}
      />,
    )
    expect(html).toBe('')
  })

  it('the location offline: said before trying, and the buttons wait', () => {
    const html = renderToStaticMarkup(
      <RequestsView
        remote={remoteOf(actions({ hub: { connected: false }, requests: [request()] }))}
        deviceNow={NOW}
      />,
    )
    expect(html).toContain(LOCATION_OFFLINE)
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>.*Autorizar/)
  })

  it('one’s own request is authorized by someone else', () => {
    const html = renderToStaticMarkup(
      <RequestsView
        remote={remoteOf(
          actions({ requests: [request({ requested_by: { user_id: ME, name: 'Gloria' } })] }),
        )}
        deviceNow={NOW}
      />,
    )
    expect(text(html)).toContain('La pediste tú: la autoriza otra persona.')
    expect(text(html)).not.toContain('Rechazar')
  })

  it('a decision the location rejected says why', () => {
    const html = renderToStaticMarkup(
      <RequestsView
        remote={remoteOf(
          actions({
            requests: [request()],
            commands: [
              command({
                kind: 'authorization_decision',
                data: { request_id: 'R1', approve: true, reason: null },
                status: 'rejected',
                reason: 'not_pending',
                message: 'El mesero ya la canceló',
                finished_at: iso(NOW),
              }),
            ],
          }),
        )}
        deviceNow={NOW}
      />,
    )
    expect(text(html)).toContain('No se aplicó: El mesero ya la canceló')
  })

  it('a summary without product: the order and its total', () => {
    expect(
      requestLine(
        request({
          action: 'cancel_order',
          summary: {
            table: 'Mesa 2',
            order_number: null,
            product: null,
            quantity: null,
            amount: 0,
            reason: null,
          },
        }),
      ),
    ).toBe('Mesa 2 · $0')
  })

  it('passing a table says to whom', () => {
    expect(
      requestLine(
        request({
          action: 'reassign_table',
          summary: {
            table: 'Mesa 5',
            order_number: 9,
            product: null,
            quantity: null,
            amount: null,
            reason: 'Cambio de turno',
            detail: 'Pasa a Luis',
          },
        }),
      ),
    ).toBe('Mesa 5 · #9 · Pasa a Luis')
  })
})

describe('«Carta»: sold out from the panel', () => {
  const menu: MenuAnswer = {
    server_now: iso(NOW),
    categories: [
      {
        id: 'C',
        name: 'Spritz',
        products: [
          { id: 'P1', name: 'Aperol', price: 32_000, variants: [] },
          { id: 'P2', name: 'Limonada', price: 9_000, variants: [{ id: 'V1', name: 'Jarra' }] },
        ],
      },
    ],
    sold_out: ['P1:', 'P2:V1'],
  }

  it('what is sold out says so in words, with «Ya hay»; the rest «Agotar»', () => {
    const html = renderToStaticMarkup(
      <MenuView
        polled={polledOf(menu)}
        remote={remoteOf(actions(), ['mark_product_sold_out'])}
        deviceNow={NOW}
      />,
    )
    const t = text(html)
    expect(t).toContain('Aperol $')
    expect(t.match(/Agotado/g)?.length).toBe(2)
    expect(t).toContain('Ya hay')
    expect(t).toContain('Limonada · Jarra')
    expect(t).toContain('Agotar')
  })

  it('the search tolerates typos, as everywhere in Faro', () => {
    const t = text(
      renderToStaticMarkup(
        <MenuView
          polled={polledOf(menu)}
          remote={remoteOf(actions())}
          deviceNow={NOW}
          initialText="apreol"
        />,
      ),
    )
    expect(t).toContain('Aperol')
    expect(t).not.toContain('Limonada')
  })

  it('without the permission, only to look', () => {
    const t = text(
      renderToStaticMarkup(
        <MenuView polled={polledOf(menu)} remote={remoteOf(actions())} deviceNow={NOW} />,
      ),
    )
    expect(t).toContain('Tu rol no puede marcar productos agotados')
    expect(t).not.toContain('Ya hay')
  })

  it('on its way, the product says it; offline, the buttons wait', () => {
    const html = renderToStaticMarkup(
      <MenuView
        polled={polledOf(menu)}
        remote={remoteOf(actions({ hub: { connected: false }, commands: [command()] }), [
          'mark_product_sold_out',
        ])}
        deviceNow={NOW}
      />,
    )
    expect(html).toContain('Enviado al local: esperando respuesta…')
    expect(html).toContain(LOCATION_OFFLINE)
  })
})

describe('«Personal»: close sessions and block', () => {
  const staff: StaffAnswer = {
    server_now: iso(NOW),
    people: [
      { id: 'U-ANA', name: 'Ana', role: 'Mesero', blocked: null },
      {
        id: 'U-LUIS',
        name: 'Luis',
        role: 'Mesero',
        blocked: { at: iso(NOW - 3_600_000), by: ME, by_name: 'Gloria', reason: 'Llegó tarde' },
      },
      { id: ME, name: 'Gloria', role: 'Administrador del sistema', blocked: null },
    ],
  }

  it('the buttons, the block said in words and nothing for oneself', () => {
    const t = text(
      renderToStaticMarkup(
        <StaffView polled={polledOf(staff)} remote={remoteOf(actions())} deviceNow={NOW} />,
      ),
    )
    expect(t).toContain('Cerrar sesiones')
    expect(t).toContain('Bloquear')
    expect(t).toContain('Bloqueada')
    expect(t).toContain('Motivo: Llegó tarde. La bloqueó Gloria')
    expect(t).toContain('Desbloquear')
    expect(t).toContain('Gloria · tú')
    // Ana: close + block; Luis: unblock. Gloria (oneself): none.
    expect(t.match(/Cerrar sesiones/g)?.length).toBe(2)
  })

  it('closing sessions asks «¿Seguro?»', () => {
    const t = text(
      renderToStaticMarkup(
        <StaffView
          polled={polledOf(staff)}
          remote={remoteOf(actions())}
          deviceNow={NOW}
          initialAsking={{ personId: 'U-ANA', what: 'close' }}
        />,
      ),
    )
    expect(t).toContain(
      '¿Seguro? Se cierran ya las sesiones de Ana en todos los equipos del local.',
    )
    expect(t).toContain('Sí, cerrar sesiones')
  })

  it('blocking asks the reason and «¿Seguro?»', () => {
    const html = renderToStaticMarkup(
      <StaffView
        polled={polledOf(staff)}
        remote={remoteOf(actions())}
        deviceNow={NOW}
        initialAsking={{ personId: 'U-ANA', what: 'block' }}
      />,
    )
    expect(text(html)).toContain('Motivo del bloqueo')
    expect(text(html)).toContain('¿Seguro?')
    // Without a reason it cannot be sent.
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Escribe el motivo/)
  })

  it('the result of the last action next to the person', () => {
    const t = text(
      renderToStaticMarkup(
        <StaffView
          polled={polledOf(staff)}
          remote={remoteOf(
            actions({
              commands: [
                command({
                  kind: 'block_user',
                  data: { user_id: 'U-ANA', reason: 'x' },
                  status: 'applied',
                  message: 'Bloqueada',
                  finished_at: iso(NOW),
                }),
              ],
            }),
          )}
          deviceNow={NOW}
        />,
      ),
    )
    expect(t).toContain('Aplicado: Bloqueada')
  })
})

describe('the client for the actions', () => {
  const answer = (status: number, body: unknown) =>
    vi.fn(
      async () =>
        new Response(JSON.stringify(body), {
          status,
          headers: { 'content-type': 'application/json' },
        }),
    )

  it('sends the command with kind and data', async () => {
    const fetch = answer(201, { id: 'C1', expires_at: iso(NOW) })
    const api = panelApi({ fetch: fetch as unknown as typeof globalThis.fetch })
    await api.command('close_sessions', { user_id: 'U' })
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('/v1/panel/commands')
    expect(JSON.parse(String(init.body))).toEqual({
      kind: 'close_sessions',
      data: { user_id: 'U' },
    })
  })

  it('the location offline (409) and a missing permission (403) come with the cloud’s words', async () => {
    const offline = panelApi({
      fetch: answer(409, { error: 'hub_offline', message: LOCATION_OFFLINE }) as never,
    })
    await expect(offline.command('close_sessions', {})).rejects.toMatchObject({
      kind: 'conflict',
      message: LOCATION_OFFLINE,
    })
    const denied = panelApi({
      fetch: answer(403, {
        error: 'no_permission',
        message: 'Tu rol no puede autorizar a distancia',
      }) as never,
    })
    const e = await denied.command('authorization_decision', {}).catch((x) => x)
    expect(e).toBeInstanceOf(PanelError)
    expect(e.message).toBe('Tu rol no puede autorizar a distancia')
  })
})

describe('Codex review of 1.11d: the panel screens', () => {
  const menu: MenuAnswer = {
    server_now: iso(NOW),
    categories: [
      {
        id: 'C',
        name: 'Spritz',
        products: [{ id: 'P1', name: 'Aperol', price: 32_000, variants: [] }],
      },
    ],
    sold_out: [],
  }
  const applied = (finishedAt: number) =>
    command({ status: 'applied', message: 'Agotado', finished_at: iso(finishedAt) })

  it('sold out applied before the menu shows it: the result shows and the button waits for the menu', () => {
    const html = renderToStaticMarkup(
      <MenuView
        polled={polledOf(menu)}
        remote={remoteOf(actions({ commands: [applied(NOW - 2000)] }), ['mark_product_sold_out'])}
        deviceNow={NOW}
      />,
    )
    const t = text(html)
    expect(t).toContain('Aplicado: Agotado. Esperando que la carta se actualice…')
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Actualizando…/)
    expect(t).not.toMatch(/Agotar\b/)
  })

  it('once the menu shows it, the usual state; long after, a later change at the register is not hidden', () => {
    const caughtUp = text(
      renderToStaticMarkup(
        <MenuView
          polled={polledOf({ ...menu, sold_out: ['P1:'] })}
          remote={remoteOf(actions({ commands: [applied(NOW - 2000)] }), ['mark_product_sold_out'])}
          deviceNow={NOW}
        />,
      ),
    )
    expect(caughtUp).toContain('Ya hay')
    expect(caughtUp).not.toContain('Esperando que la carta')
    const later = renderToStaticMarkup(
      <MenuView
        polled={polledOf(menu)}
        remote={remoteOf(actions({ commands: [applied(NOW - 5 * 60_000)] }), [
          'mark_product_sold_out',
        ])}
        deviceNow={NOW}
      />,
    )
    expect(text(later)).toContain('Agotar')
    expect(later).not.toMatch(/disabled=""[^>]*>Agotar/)
  })

  const forbidden = <T,>(data: T): Polled<T> => ({
    ...polledOf(data),
    failed: true,
    error: 'Tu rol no puede administrar el personal',
    errorKind: 'forbidden',
  })

  it('a 403 on «Personal» hides the names, reasons and controls read before', () => {
    const staff: StaffAnswer = {
      server_now: iso(NOW),
      people: [
        {
          id: 'U-LUIS',
          name: 'Luis',
          role: 'Mesero',
          blocked: { at: iso(NOW), by: ME, by_name: 'Gloria', reason: 'Llegó tarde' },
        },
      ],
    }
    const t = text(
      renderToStaticMarkup(
        <StaffView polled={forbidden(staff)} remote={remoteOf(actions())} deviceNow={NOW} />,
      ),
    )
    expect(t).toContain('Tu rol no puede administrar el personal')
    expect(t).not.toContain('Luis')
    expect(t).not.toContain('Llegó tarde')
    expect(t).not.toContain('Desbloquear')
  })

  it('a 403 on «Carta» hides it too', () => {
    const t = text(
      renderToStaticMarkup(
        <MenuView
          polled={forbidden(menu)}
          remote={remoteOf(actions(), ['mark_product_sold_out'])}
          deviceNow={NOW}
        />,
      ),
    )
    expect(t).not.toContain('Aperol')
    expect(t).not.toContain('Agotar')
  })
})
