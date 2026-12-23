import { describe, expect, it, vi } from 'vitest'
import { ApiError } from './api'
import type { HeldPayment } from './engine'
import { byText, hooks, mount, textOf, walk } from './hook-runtime'

// Rescuing at the close a payment the hub held (closing of the Phase 1 money items): «Registrar»
// or «Descartar», each with a reason; the hub's words when it does not take it; nothing to tap
// once the count is saved (the list is only read then).

vi.mock('react', async () => ({ ...(await vi.importActual<object>('react')), ...hooks }))
vi.mock('./context', () => ({ useFloor: () => ({}), floor: {} }))
vi.mock('../ui/route', () => ({ navigate: () => {} }))
vi.mock('../ui/toasts', () => ({ useNotify: () => Object.assign(() => {}, { error: () => {} }) }))

const { HeldPayments } = await import('./HeldPayments')

const held: HeldPayment = {
  event_id: 'H1',
  kind: 'quarantined',
  type: 'PaymentRecorded',
  order_id: 'O1',
  shift_id: 'S1',
  method: 'nequi',
  amount: 40_000,
  tip: 4_000,
  reason: 'revoked_device',
  received_at: '2026-10-26T20:00:00.000Z',
}

function list(
  onResolve?: (
    h: HeldPayment,
    a: 'record' | 'discard',
    r: string,
    distinct?: boolean,
  ) => Promise<void>,
  names?: Record<string, string>,
) {
  const m = mount(() => HeldPayments({ list: [held], onResolve, names }))
  const tap = (label: string) => {
    const b = byText(m.tree, label)
    if (!b) throw new Error(`No button «${label}»`)
    if (b.props.disabled) throw new Error(`«${label}» is disabled`)
    return m.act(() => (b.props.onClick as () => unknown)())
  }
  const type = (text: string) => {
    const input = [...walk(m.tree)].find((e) => e.type === 'input')
    return m.act(() =>
      ((input as { props: Record<string, unknown> }).props.onChange as (e: unknown) => void)({
        target: { value: text },
      }),
    )
  }
  const text = () => textOf(m.tree)
  return { m, tap, type, text }
}

describe('a held payment rescued at the close', () => {
  it('«Registrar» asks the reason and sends it', async () => {
    const calls: unknown[] = []
    const l = list(async (h, a, r) => {
      calls.push([h.event_id, a, r])
    })
    await l.tap('Registrar')
    expect(l.text()).toContain('¿Por qué se registra?')
    expect(byText(l.m.tree, 'Registrar $44.000')?.props.disabled).toBe(true)
    await l.type('  El cliente sí pagó  ')
    await l.tap('Registrar $44.000')
    expect(calls).toEqual([['H1', 'record', 'El cliente sí pagó']])
    // Done: back to the two buttons (the list rereads from the hub).
    expect(byText(l.m.tree, 'Descartar')).toBeDefined()
  })

  it('«Descartar» with its reason; what the hub refuses is shown and the form stays', async () => {
    const l = list(async () => {
      throw new Error('Ese pago ya está registrado: descártalo.')
    })
    await l.tap('Descartar')
    expect(l.text()).toContain('¿Por qué se descarta?')
    await l.type('Prueba del equipo viejo')
    await l.tap('Sí, descartar')
    expect(l.text()).toContain('Ese pago ya está registrado: descártalo.')
    expect(byText(l.m.tree, 'Sí, descartar')).toBeDefined()
    await l.tap('Volver')
    expect(byText(l.m.tree, 'Registrar')).toBeDefined()
  })

  it('the check has a later one for the same: it asks before recording a second', async () => {
    const calls: unknown[] = []
    const l = list(async (_h, a, _r, distinct) => {
      calls.push([a, distinct])
      if (!distinct) throw new ApiError('same_payment', 'Ya tiene otro pago por el mismo valor.')
    })
    await l.tap('Registrar')
    await l.type('El cliente sí pagó')
    await l.tap('Registrar $44.000')
    expect(l.text()).toContain('¿Son dos pagos distintos?')
    expect(l.text()).toContain('Ya tiene otro pago por el mismo valor.')
    await l.tap('No, es el mismo')
    expect(calls).toHaveLength(1)
    expect(byText(l.m.tree, 'Descartar')).toBeDefined()

    await l.tap('Registrar')
    await l.type('El cliente sí pagó')
    await l.tap('Registrar $44.000')
    await l.tap('Sí, registrar $44.000')
    expect(calls.at(-1)).toEqual(['record', true])
    expect(byText(l.m.tree, 'Descartar')).toBeDefined()
  })

  it('with an answer on its way, no other payment is opened', async () => {
    let answer: (e: unknown) => void = () => {}
    const m = mount(() =>
      HeldPayments({
        list: [held, { ...held, event_id: 'H2', amount: 9_000 }],
        onResolve: () => new Promise((_, no) => (answer = no)),
      }),
    )
    const button = (label: string) => byText(m.tree, label)?.props ?? {}
    const tap = (label: string) => m.act(() => (button(label).onClick as () => unknown)())
    await tap('Registrar')
    const input = [...walk(m.tree)].find((e) => e.type === 'input')
    if (!input) throw new Error('No field for the reason')
    const typed = { target: { value: 'Sí pagó' } }
    await m.act(() => (input.props.onChange as (e: unknown) => void)(typed))
    // The one left with its two buttons is the second one.
    expect(button('Descartar').disabled).toBe(false)
    const going = tap('Registrar $44.000')
    await m.flush()
    expect(button('Registrar').disabled).toBe(true)
    expect(button('Descartar').disabled).toBe(true)
    answer(new ApiError('same_payment', 'Ya tiene otro.'))
    await going
    await m.flush()
    expect(byText(m.tree, 'Sí, registrar $44.000')).toBeDefined()
  })

  it('each one says which order it is of and when it arrived, to tell two alike apart', () => {
    const at = new Intl.DateTimeFormat('es-CO', { hour: 'numeric', minute: '2-digit' }).format(
      new Date(held.received_at),
    )
    expect(list(undefined, { O1: 'Mesa 4 · #12' }).text()).toContain(`Mesa 4 · #12 · llegó `)
    expect(list(undefined, { O1: 'Mesa 4 · #12' }).text()).toContain(at)
    // An order this device does not know: only when it arrived.
    expect(list().text()).toContain('llegó ')
  })

  it('a void or refund to record says it takes the money out', async () => {
    const m = mount(() =>
      HeldPayments({
        list: [{ ...held, type: 'RefundRecorded' }],
        onResolve: async () => {},
      }),
    )
    const record = byText(m.tree, 'Registrar') as { props: Record<string, unknown> }
    await m.act(() => (record.props.onClick as () => unknown)())
    expect(byText(m.tree, 'Registrar -$44.000')).toBeDefined()
  })

  it('without the rescue (the count is saved), only the list and what to do', () => {
    const l = list()
    expect(l.text()).toContain('Pago · Nequi · $44.000 · en revisión')
    expect(l.text()).toContain('Explícalos al cerrar.')
    expect(byText(l.m.tree, 'Registrar')).toBeUndefined()
  })
})
