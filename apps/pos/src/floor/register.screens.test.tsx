import type { ShiftMovement, ShiftReconciliation } from '@pos/core'
import type { ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { EarlierClose, HeldPayment, SignInFailure } from './engine'

// The register screen's pending items closed for Phase 1 (task «Caja y dinero»), rendered on the
// server (no browser): voided movements and the drawer, the tip pool limit, what the close keeps
// apart (held payments, voids without their payment), the card close per provider and per day,
// failed sign-ins, the closed checks and the order of the methods at checkout.

vi.mock('./context', () => ({
  useFloor: () => ({ connection: 'connected', cloud: null }),
  floor: {},
}))
vi.mock('../ui/route', () => ({ navigate: () => {} }))
vi.mock('../ui/toasts', () => ({ useNotify: () => Object.assign(() => {}, { error: () => {} }) }))
vi.mock('../ui/SidePanel', () => ({
  SidePanel: ({
    opened,
    title,
    children,
    footer,
  }: {
    opened: boolean
    title: string
    children: ReactNode
    footer?: ReactNode
  }) =>
    opened ? (
      <section>
        <h2>{title}</h2>
        {children}
        {footer}
      </section>
    ) : null,
}))

const {
  ClosedChecks,
  Closeout,
  DrawerPanel,
  MovementPanel,
  Movements,
  Result,
  SignInFailures,
  VoidMovementPanel,
  shiftCloseMethods,
} = await import('./Register')
const { CheckoutOrder } = await import('./RegisterSettings')

/** Without tags and with plain spaces, to read it as text. */
const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')

const movement = (fields: Partial<ShiftMovement> = {}): ShiftMovement => ({
  id: 'M1',
  type: 'cash_out',
  amount: 30_000,
  description: 'Compra',
  toWhom: null,
  time: '2026-10-26T20:00:00.000Z',
  voided: null,
  ...fields,
})

const reconciliation = (fields: Partial<ShiftReconciliation> = {}): ShiftReconciliation => ({
  shiftId: 's1',
  registerId: 'r1',
  base: 100_000,
  openedAt: '2026-10-26T13:00:00.000Z',
  byMethod: [],
  movements: [],
  cashCounts: [],
  unapplied: [],
  drawerOpenings: [],
  orphanVoids: [],
  cash: {
    charged: 0,
    refunds: 0,
    cashIn: 0,
    cashOut: 0,
    tipPayouts: 0,
    withdrawals: 0,
    expected: 100_000,
  },
  closed: null,
  ...fields,
})

const closeout = (
  fields: {
    r?: ShiftReconciliation
    held?: HeldPayment[]
    earlier?: EarlierClose[]
    providers?: (string | undefined)[]
    reports?: Record<string, string>
  } = {},
) => {
  const r = fields.r ?? reconciliation()
  const catalog = fields.providers
    ? ({
        cardTerminals: fields.providers.map((p, i) => ({
          id: `D${i}`,
          name: `D${i}`,
          provider: p,
        })),
      } as never)
    : null
  return renderToStaticMarkup(
    <Closeout
      reconciliation={r}
      rules={{ paymentMethods: ['cash', 'card'] } as never}
      quantities={{}}
      onQuantitiesChange={() => {}}
      methods={shiftCloseMethods({ paymentMethods: ['cash', 'card'] } as never, r, catalog)}
      reports={fields.reports ?? {}}
      onReportsChange={() => {}}
      openTables={[]}
      noNetwork={null}
      online
      pendingMoney={0}
      held={fields.held}
      earlier={fields.earlier}
      onBack={() => {}}
      onClose={() => {}}
    />,
  )
}

describe('cash movements: voided ones and the drawer without a sale', () => {
  it('a voided movement stays listed, struck through, with «Anulado» and its reason', () => {
    const html = renderToStaticMarkup(
      <Movements
        reconciliation={reconciliation({
          movements: [
            movement({ voided: { reason: 'El valor estaba mal', userId: 'u', time: '' } }),
            movement({
              id: 'M2',
              type: 'withdrawal',
              amount: 200_000,
              description: 'A la caja fuerte',
            }),
          ],
        })}
        canVoid
      />,
    )
    expect(text(html)).toContain('Anulado · El valor estaba mal')
    expect(html).toContain('line-through')
    expect(text(html)).toContain('Retiro parcial · A la caja fuerte')
    // Only the one still standing can be voided.
    expect(html.match(/>Anular</g)).toHaveLength(1)
    expect(html).toContain('aria-label="Anular: Retiro parcial de $200.000"')
  })

  it('without the permission (or offline) there is no «Anular»', () => {
    const html = renderToStaticMarkup(
      <Movements reconciliation={reconciliation({ movements: [movement()] })} />,
    )
    expect(html).not.toContain('>Anular<')
  })

  it('the drawer opened without a sale is listed with its reason', () => {
    const html = renderToStaticMarkup(
      <Movements
        reconciliation={reconciliation({
          drawerOpenings: [
            {
              eventId: 'D1',
              reason: 'Cambiar un billete',
              userId: 'u',
              time: '2026-10-26T20:10:00.000Z',
            },
          ],
        })}
      />,
    )
    expect(text(html)).toContain('Cajón abierto sin venta · Cambiar un billete')
  })

  it('the void panel asks why, and offers to record the right one; nothing before a reason', () => {
    const html = renderToStaticMarkup(
      <VoidMovementPanel
        movement={movement()}
        taken={false}
        onClose={() => {}}
        onVoid={() => {}}
      />,
    )
    const t = text(html)
    expect(t).toContain('Anular el movimiento')
    expect(t).toContain('Salida de $30.000 · Compra')
    expect(t).toContain('No se borra')
    expect(t).toContain('Se registró por error')
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Anular<\/button>/)
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Anular y registrar el correcto<\/button>/)
  })

  it('the drawer panel asks what for, and does not open without it', () => {
    const html = renderToStaticMarkup(
      <DrawerPanel opened taken={false} onClose={() => {}} onOpen={() => {}} />,
    )
    expect(text(html)).toContain('Cambiar un billete')
    expect(text(html)).toContain('No mueve dinero')
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Abrir el cajón<\/button>/)
  })

  it('a movement given again opens with what it had (reason, amount)', () => {
    const html = renderToStaticMarkup(
      <MovementPanel
        type="withdrawal"
        prefill={{ amount: 150_000, description: 'Banco', toWhom: null }}
        reconciliation={reconciliation({ cash: { ...reconciliation().cash, expected: 500_000 } })}
        today="2026-10-26"
        taken={false}
        onClose={() => {}}
        onSave={() => {}}
      />,
    )
    expect(html).toContain('value="150.000"')
    expect(html).toContain('value="Banco"')
    expect(text(html)).toContain('¿A dónde va?')
    expect(html).not.toMatch(/<button[^>]*disabled=""[^>]*>Registrar/)
  })
})

describe('the tip payout and the pool carried from day to day', () => {
  const payout = (amount: number, tipPool: number | null) =>
    renderToStaticMarkup(
      <MovementPanel
        type="tip_payout"
        prefill={{ amount, description: 'Pago de propinas', toWhom: 'Todo el equipo' }}
        reconciliation={reconciliation({ cash: { ...reconciliation().cash, expected: 900_000 } })}
        today="2026-10-26"
        tipPool={tipPool}
        taken={false}
        onClose={() => {}}
        onSave={() => {}}
      />,
    )

  it('shows the pool and lets pay up to it', () => {
    const html = payout(50_000, 50_000)
    expect(text(html)).toContain(
      'En el fondo de propinas hay $50.000 (acumulado de todos los días).',
    )
    expect(html).not.toMatch(/<button[^>]*disabled=""[^>]*>Registrar/)
  })

  it('above the pool it says so and does not let register', () => {
    const html = payout(50_001, 50_000)
    expect(text(html)).toContain('Es más de lo que hay en el fondo de propinas')
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Registrar \$50\.001/)
  })

  it('without knowing the pool (the hub did not answer) the hub decides', () => {
    expect(text(payout(50_001, null))).not.toContain('fondo de propinas hay')
  })
})

describe('the close: what stays apart, and the card terminal close', () => {
  const held: HeldPayment = {
    event_id: 'H1',
    kind: 'quarantined',
    type: 'PaymentRecorded',
    order_id: 'O1',
    shift_id: 'S1',
    method: 'cash',
    amount: 40_000,
    tip: 0,
    reason: 'revoked_device',
    received_at: '2026-10-26T20:00:00.000Z',
  }

  it('held payments are listed apart from what there should be', () => {
    const t = text(closeout({ held: [held] }))
    expect(t).toContain('Pagos retenidos por el PC de caja')
    expect(t).toContain('no van en «Debería haber»')
    expect(t).toContain('Pago · Efectivo · $40.000 · en revisión')
  })

  it('a payment void without its payment is warned about', () => {
    const t = text(
      closeout({
        r: reconciliation({
          orphanVoids: [{ eventId: 'V', orderId: 'O', paymentId: 'P', userId: 'u', time: '' }],
        }),
      }),
    )
    expect(t).toContain(
      'Hay una anulación de pago que no tiene su pago en este turno: no se restó.',
    )
  })

  it('a single provider: one field; the second shift of the day subtracts the earlier ones', () => {
    const first = text(closeout({ providers: ['bold'] }))
    expect(first).toContain('Cierre de Bold (total con propinas)')
    expect(first).not.toContain('del día')
    const html = closeout({
      providers: ['bold'],
      earlier: [
        {
          shift_id: 'A',
          register_id: 'R',
          closed_at: '',
          others: [{ method: 'card', custom_method_id: null, reported: 80_000 }],
        },
      ],
      reports: { 'card:': '200.000' },
    })
    expect(text(html)).toContain('Cierre de Bold (total con propinas), del día')
    expect(text(html)).toContain(
      'Este turno: $120.000 (el datáfono dice $200.000 del día, menos $80.000 de turnos anteriores).',
    )
  })

  it('several providers: one field per provider', () => {
    const html = closeout({ providers: ['bold', 'redeban', 'bold'] })
    const t = text(html)
    expect(t).toContain('Cierre de Bold')
    expect(t).toContain('Cierre de Redeban')
    expect(html.match(/inputMode="numeric"/gi)?.length).toBeGreaterThan(0)
  })

  it('the result shows partial withdrawals and the drawer openings', () => {
    const r = reconciliation({
      cash: { ...reconciliation().cash, withdrawals: 300_000, expected: 0 },
      drawerOpenings: [
        { eventId: 'D', reason: 'Revisar el cajón', userId: 'u', time: '2026-10-26T20:10:00.000Z' },
      ],
      closed: {
        expected: 0,
        counted: 0,
        variance: 0,
        justification: null,
        otherMethods: [],
        time: '',
      },
    })
    const t = text(renderToStaticMarkup(<Result reconciliation={r} rules={null} />))
    expect(t).toContain('Retiros parciales -$300.000')
    expect(t).toContain('El cajón se abrió 1 vez sin venta')
    expect(t).toContain('Revisar el cajón')
  })
})

describe('failed sign-ins, closed checks and the checkout order', () => {
  it('failed sign-ins of today: how many, and the detail (never what was typed)', () => {
    const list: SignInFailure[] = [
      {
        at: '2026-10-26T20:00:00.000Z',
        kind: 'pin',
        label: '',
        user_name: null,
        device_name: 'Celular 2',
        locked: true,
      },
      {
        at: '2026-10-26T19:00:00.000Z',
        kind: 'password',
        label: 'caja@ejemplo.co',
        user_name: 'Caja',
        device_name: null,
        locked: false,
      },
    ]
    const t = text(renderToStaticMarkup(<SignInFailures list={list} />))
    expect(t).toContain('Intentos fallidos de entrar hoy: 2')
    expect(t).toContain('con PIN · no se sabe quién · en Celular 2 · quedó en espera')
    expect(t).toContain('con contraseña · Caja')
  })

  it('the closed checks link to the check, with their total', () => {
    const html = renderToStaticMarkup(
      <ClosedChecks
        catalog={{ tables: [{ id: 'T4', name: '4' }] } as never}
        list={[
          {
            orderId: 'O1',
            tableId: 'T4',
            mergedTables: [],
            dayNumber: 12,
            total: 85_000,
            closedAt: new Date().toISOString(),
          },
        ]}
      />,
    )
    expect(html).toContain('href="/check?order=O1"')
    expect(text(html)).toContain('Mesa 4')
    expect(text(html)).toContain('#12')
    expect(text(html)).toContain('$85.000')
    expect(text(html)).toContain('cerrada a las')
    expect(renderToStaticMarkup(<ClosedChecks catalog={null} list={[]} />)).toBe('')
  })

  it('the checkout order: the first cannot go up nor the last down', () => {
    const html = renderToStaticMarkup(
      <CheckoutOrder
        methods={[
          { key: 'cash', name: 'Efectivo' },
          { key: 'nequi', name: 'Nequi' },
        ]}
        onChange={() => {}}
      />,
    )
    expect(text(html)).toContain('Orden al cobrar')
    expect(html).toMatch(
      /<button[^>]*disabled=""[^>]*aria-label="Subir Efectivo"|aria-label="Subir Efectivo"[^>]*disabled=""/,
    )
    expect(html).toMatch(
      /<button[^>]*disabled=""[^>]*aria-label="Bajar Nequi"|aria-label="Bajar Nequi"[^>]*disabled=""/,
    )
    expect(html).not.toMatch(/aria-label="Bajar Efectivo"[^>]*disabled=""/)
  })
})
