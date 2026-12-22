import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { Review, ReviewConflict, ReviewQuarantine, ReviewRejection } from './review-text'

// «Para revisar» rendered on the server (no browser): what waits, with its actions by permission;
// what was not taken; and what was already looked at, behind a button.

vi.mock('./context', () => ({
  useFloor: () => ({ connection: 'connected', cloud: null, catalog: null, session: null }),
  floor: {},
}))
vi.mock('../ui/route', () => ({ navigate: () => {} }))
vi.mock('../ui/toasts', () => ({ useNotify: () => Object.assign(() => {}, { error: () => {} }) }))

const { ReviewList } = await import('./Review')

const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')

const base = {
  order_id: 'O1',
  order: {
    id: 'O1',
    channel: 'dine_in',
    tableId: null,
    mergedTables: [],
    status: 'open',
    dayNumber: 7,
    items: {},
    payments: {},
  },
  user_name: 'Ana',
  device_name: 'Celular de Ana',
  at: '2026-12-18T20:40:00.000Z',
} as const

const conflict = (fields: Partial<ReviewConflict> = {}): ReviewConflict =>
  ({
    ...base,
    event_id: 'E1',
    type: 'OrderOpened',
    event: { type: 'OrderOpened', data: {} },
    id: 'C1',
    conflict: 'duplicate_table',
    description: 'Dos pedidos',
    unapplied: false,
    reviewed: null,
    ...fields,
  }) as ReviewConflict

const quarantined = (fields: Partial<ReviewQuarantine> = {}): ReviewQuarantine =>
  ({
    ...base,
    event_id: 'E2',
    type: 'ItemAdded',
    event: { type: 'ItemAdded', data: { name: 'Tagliata', quantity: 1 } },
    reason: 'revoked_device',
    money: false,
    resolved: null,
    ...fields,
  }) as ReviewQuarantine

const rejected = (fields: Partial<ReviewRejection> = {}): ReviewRejection =>
  ({
    ...base,
    event_id: 'E3',
    type: 'PaymentRecorded',
    event: { type: 'PaymentRecorded', data: { amount: 1_000, method: 'cash' } },
    reason: 'register_only',
    ...fields,
  }) as ReviewRejection

const review = (fields: Partial<Review> = {}): Review => ({
  conflicts: [],
  quarantined: [],
  rejected: [],
  pending: 0,
  can_discard: false,
  ...fields,
})

const render = (r: Review) =>
  text(
    renderToStaticMarkup(
      <ReviewList review={r} catalog={null} onReviewed={() => {}} onDiscard={() => {}} />,
    ),
  )

describe('ReviewList', () => {
  it('with nothing put aside, says so', () => {
    const t = render(review())
    expect(t).toContain('No hay nada por revisar.')
    expect(t).not.toContain('No aceptado en los últimos 7 días')
    expect(t).not.toContain('Ver lo ya revisado')
  })

  it('a conflict: what, who, why, what to do, the order and «Marcar como revisado»', () => {
    const t = render(review({ conflicts: [conflict()], pending: 1 }))
    expect(t).toContain('Por revisar (1)')
    expect(t).toContain('Guardado con aviso')
    expect(t).toContain('Abrir el pedido #7')
    expect(t).toContain('Ana · Celular de Ana')
    expect(t).toContain('Qué hacer:')
    expect(t).toContain('Juntar con otra mesa')
    expect(t).toContain('Abrir el pedido')
    expect(t).toContain('Marcar como revisado')
  })

  it('the order link only while the order is open', () => {
    const closed = conflict({ order: { ...base.order, status: 'closed' } as never })
    const t = render(review({ conflicts: [closed], pending: 1 }))
    expect(t).not.toContain('Abrir el pedido </button>')
    expect(t.match(/Abrir el pedido/g)).toHaveLength(1)
  })

  it('quarantine: «Descartar» only for whoever manages the devices', () => {
    const without = render(review({ quarantined: [quarantined()], pending: 1 }))
    expect(without).toContain('Apartado')
    expect(without).not.toMatch(/Descartar(?!lo)/)
    expect(without).toContain('Descartarlo lo hace quien administra los equipos.')
    const withIt = render(review({ quarantined: [quarantined()], pending: 1, can_discard: true }))
    expect(withIt).toMatch(/Descartar(?!lo)/)
  })

  it('money in quarantine is never discarded here: it goes to the register close', () => {
    const t = render(
      review({
        quarantined: [quarantined({ money: true, type: 'PaymentRecorded' })],
        pending: 1,
        can_discard: true,
      }),
    )
    expect(t).toContain('al cerrar la caja')
    expect(t).toContain('Ir a la caja')
    expect(t).not.toMatch(/Descartar(?!lo)/)
  })

  it('with only the reports, a payment put aside says who reviews it, without «Ir a la caja»', () => {
    const r = review({
      quarantined: [quarantined({ money: true, type: 'PaymentRecorded' })],
      pending: 1,
    })
    const t = text(
      renderToStaticMarkup(
        <ReviewList
          review={r}
          catalog={null}
          closesRegister={false}
          onReviewed={() => {}}
          onDiscard={() => {}}
        />,
      ),
    )
    expect(t).not.toContain('Ir a la caja')
    expect(t).toContain('Lo revisa quien cierra la caja.')
  })

  it('what was not taken goes apart, with no action', () => {
    const t = render(review({ rejected: [rejected()] }))
    expect(t).toContain('No aceptado en los últimos 7 días')
    expect(t).toContain('No se aceptó: esto solo se hace desde un equipo de caja.')
    expect(t).not.toContain('Marcar como revisado')
    expect(t).toContain('No hay nada por revisar.')
  })

  it('a rejected payment the register close recorded again is shown settled, without advice', () => {
    const t = render(
      review({
        rejected: [rejected({ resolved: { at: 'x', by: 'Carla', resolution: 'accepted' } })],
      }),
    )
    expect(t).toContain('Registrado en la caja por Carla')
    expect(t).toContain('ya cuenta en la caja')
    expect(t).not.toContain('Qué hacer:')
    expect(t).not.toContain('hacerlo otra vez')
  })

  it('what was looked at waits behind a button', () => {
    const t = render(
      review({
        conflicts: [conflict({ reviewed: { at: 'x', by: 'Carla' } })],
        quarantined: [quarantined({ resolved: { at: 'x', by: 'Admin', resolution: 'discarded' } })],
      }),
    )
    expect(t).toContain('Ver lo ya revisado en los últimos 7 días (2)')
    expect(t).toContain('No hay nada por revisar.')
    expect(t).not.toContain('Marcar como revisado')
  })
})
