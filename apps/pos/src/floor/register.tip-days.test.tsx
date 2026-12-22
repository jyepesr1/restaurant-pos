import type { ShiftReconciliation } from '@pos/core'
import { describe, expect, it, vi } from 'vitest'
import { byText, hooks, mount, textOf, walk } from './hook-runtime'

// The tip payout chooses the days it pays (closing of the Phase 1 money items,
// DINERO.md#fondo-de-propinas): the days with tips pending come from the hub, all start chosen, the
// amount cannot pass what the chosen days have (nor the pool), and what is saved names those days.

vi.mock('react', async () => ({ ...(await vi.importActual<object>('react')), ...hooks }))
vi.mock('./context', () => ({ useFloor: () => ({}), floor: {} }))
vi.mock('../ui/route', () => ({ navigate: () => {} }))
vi.mock('../ui/toasts', () => ({ useNotify: () => Object.assign(() => {}, { error: () => {} }) }))

const { MovementPanel } = await import('./Register')
const { RefundPanel } = await import('./CheckActions')

const reconciliation: ShiftReconciliation = {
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
    expected: 900_000,
  },
  closed: null,
}

type Saved = { amount: number; days: string[]; to_whom: string | null }

function panel(
  tipDays: { day: string; pending: number }[] | null,
  tipPool: number | null = tipDays?.reduce((a, d) => a + d.pending, 0) ?? null,
) {
  const saved: Saved[] = []
  const m = mount(() =>
    MovementPanel({
      type: 'tip_payout',
      prefill: { amount: 0, description: 'Pago de propinas', toWhom: 'Todo el equipo' },
      reconciliation,
      tipPool,
      tipDays,
      today: '2026-10-26',
      taken: false,
      onClose: () => {},
      onSave: (d) => saved.push(d as Saved),
    }),
  )
  const text = () => textOf(m.tree).replace(/\s+/g, ' ')
  const options = () =>
    [...walk(m.tree)].filter(
      (e) => typeof e.props.onChoose === 'function' && e.props.selected !== undefined,
    )
  const day = (label: string) => {
    const o = options().find((e) => textOf(e.props.children).startsWith(label))
    if (!o) throw new Error(`No day «${label}»`)
    return o
  }
  const tapDay = (label: string) => m.act(() => (day(label).props.onChoose as () => void)())
  const type = (amount: number) => {
    const input = [...walk(m.tree)].find(
      (e) => e.type === 'input' && e.props.inputMode === 'numeric',
    )
    return m.act(() =>
      ((input as { props: Record<string, unknown> }).props.onChange as (e: unknown) => void)({
        target: { value: String(amount) },
      }),
    )
  }
  const button = (label: string) => byText(m.tree, label)
  // The panel's footer (its main button) is a prop of the side panel, not one of its children.
  const footer = (label: string) =>
    [...walk((m.tree as { props: { footer: unknown } }).props.footer)].find(
      (e) => e.props.onClick && textOf(e.props.children).startsWith(label),
    )
  const register = async () => {
    const first = footer('Registrar')
    if (!first || first.props.disabled) throw new Error('«Registrar» is disabled')
    await m.act(() => (first.props.onClick as () => void)())
    await m.act(() =>
      (
        (footer('Sí, registrar') as { props: Record<string, unknown> }).props.onClick as () => void
      )(),
    )
  }
  const disabled = () => Boolean(footer('Registrar')?.props.disabled)
  return { m, text, day, tapDay, type, button, register, disabled, saved }
}

const DAYS = [
  { day: '2026-10-24', pending: 3_000 },
  { day: '2026-10-25', pending: 5_000 },
  { day: '2026-10-26', pending: 2_000 },
]

describe('the tip payout names its days', () => {
  it('all pending days start chosen; the payout saves them, oldest first', async () => {
    const p = panel(DAYS)
    expect(p.text()).toContain('¿De qué días son?')
    expect(p.text()).toContain('De esos días falta pagar $10.000.')
    expect(p.day('sáb').props.selected).toBe(true)
    await p.type(4_000)
    await p.register()
    expect(p.saved).toEqual([
      expect.objectContaining({
        amount: 4_000,
        days: ['2026-10-24', '2026-10-25', '2026-10-26'],
        to_whom: 'Todo el equipo',
      }),
    ])
  })

  it('the days that arrive after the panel opened start chosen too', async () => {
    let days: typeof DAYS | null = null
    const saved: Saved[] = []
    const m = mount(() =>
      MovementPanel({
        type: 'tip_payout',
        prefill: { amount: 0, description: 'Pago de propinas', toWhom: 'Todo el equipo' },
        reconciliation,
        tipPool: days ? 10_000 : null,
        tipDays: days,
        today: '2026-10-26',
        taken: false,
        onClose: () => {},
        onSave: (d) => saved.push(d as Saved),
      }),
    )
    expect(textOf(m.tree)).not.toContain('¿De qué días son?')
    await m.act(() => {
      days = DAYS
    })
    expect(textOf(m.tree).replace(/\s+/g, ' ')).toContain('De esos días falta pagar $10.000.')
  })

  it('only some days: the amount cannot pass what they have, and «Poner» fills it in', async () => {
    const p = panel(DAYS)
    await p.tapDay('dom')
    await p.tapDay('lun')
    expect(p.text()).toContain('De esos días falta pagar $3.000.')
    await p.type(3_001)
    expect(p.text()).toContain('Es más de lo que falta pagar de los días elegidos ($3.000)')
    expect(p.disabled()).toBe(true)
    const fill = p.button('Poner $3.000')
    expect(fill).toBeDefined()
    await p.m.act(() =>
      ((fill as { props: Record<string, unknown> }).props.onClick as () => void)(),
    )
    expect(p.disabled()).toBe(false)
    await p.register()
    expect(p.saved[0]).toMatchObject({ amount: 3_000, days: ['2026-10-24'] })
  })

  it('without any day chosen it cannot be registered', async () => {
    const p = panel(DAYS)
    for (const d of ['sáb', 'dom', 'lun']) await p.tapDay(d)
    await p.type(1_000)
    expect(p.text()).toContain('Elige de qué días son las propinas.')
    expect(p.disabled()).toBe(true)
  })

  it('«Poner» never offers more than the pool (a day can have more than the pool)', async () => {
    // A tip refunded after it was paid out left another day at −4.000: the pool is 6.000.
    const p = panel(DAYS, 6_000)
    expect(p.button('Poner $6.000')).toBeDefined()
    await p.type(6_001)
    expect(p.text()).toContain('Es más de lo que hay en el fondo de propinas')
  })

  it('a pool in negative says why and lets nothing be paid', async () => {
    const p = panel([], -2_000)
    expect(p.text()).toContain('El fondo de propinas está en -$')
    await p.type(1)
    expect(p.disabled()).toBe(true)
  })

  it('an older hub that does not say the days: the payout is today’s, as before', async () => {
    const p = panel(null, 10_000)
    expect(p.text()).not.toContain('¿De qué días son?')
    await p.type(1_000)
    await p.register()
    expect(p.saved[0]).toMatchObject({ amount: 1_000, days: ['2026-10-26'] })
  })
})

describe('giving back a tip already paid out', () => {
  const payment = {
    id: 'P',
    checkId: null,
    registerShiftId: 'S',
    method: 'nequi' as const,
    customMethodId: null,
    amount: 40_000,
    tip: 4_000,
    roundingAdjustment: 0,
    voided: false,
    refundedSale: 0,
    refundedTip: 0,
    refundIds: [],
  }
  const refund = (tipPool: number | null, tip: number) => {
    const m = mount(() =>
      RefundPanel({
        payment,
        methodName: 'Nequi',
        tipPool,
        taken: false,
        onClose: () => {},
        onRefund: () => {},
      }),
    )
    const inputs = [...walk(m.tree)].filter((e) => e.type === 'input')
    return m
      .act(() =>
        ((inputs[1] as { props: Record<string, unknown> }).props.onChange as (e: unknown) => void)({
          target: { value: String(tip) },
        }),
      )
      .then(() => textOf(m.tree).replace(/\s+/g, ' '))
  }

  it('is allowed, but it says the pool goes below zero', async () => {
    expect(await refund(1_000, 4_000)).toContain(
      'Esa propina ya se repartió: el fondo de propinas quedará en -$3.000.',
    )
  })

  it('within the pool, or without knowing it, nothing is said', async () => {
    expect(await refund(4_000, 4_000)).not.toContain('ya se repartió')
    expect(await refund(null, 4_000)).not.toContain('ya se repartió')
  })
})

describe('voiding a payment whose tip was already paid out', () => {
  const voiding = async (tipPool: number | null, tip: number) => {
    const { VoidPaymentPanel } = await import('./Check')
    const m = mount(() =>
      VoidPaymentPanel({
        paymentId: 'P1',
        tip,
        tipPool,
        taken: false,
        onClose: () => {},
        onVoid: () => {},
      }),
    )
    return textOf(m.tree).replace(/\s+/g, ' ')
  }

  it('is allowed, but it says the pool goes below zero', async () => {
    expect(await voiding(1_000, 4_000)).toContain(
      'La propina de este pago ya se repartió: el fondo de propinas quedará en -$3.000.',
    )
  })

  it('within the pool, without a tip, or without knowing the pool, nothing is said', async () => {
    expect(await voiding(4_000, 4_000)).not.toContain('ya se repartió')
    expect(await voiding(0, 0)).not.toContain('ya se repartió')
    expect(await voiding(null, 4_000)).not.toContain('ya se repartió')
  })
})
