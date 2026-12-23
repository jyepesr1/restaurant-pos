import { newId } from '@pos/core'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { NewPayment } from './Checkout'
import { byText, hooks, mount, textOf, walk } from './hook-runtime'
import { openOrders, type VisibleOrder } from './projection'
import { inOrder, itemData, local, opening, testCatalog } from './testing'

// What the check does when the hub does not take a charge: it is told as an error, and the panel
// stays, to try again or, if the payment was saved here, to say so with its change.

const state: { orders: VisibleOrder[]; catalog: unknown; connection: string; gone: boolean } = {
  orders: [],
  catalog: null,
  connection: 'connected',
  gone: false,
}
const recordConfirmed = vi.fn()
const savedOrder = vi.fn(async (): Promise<unknown> => null)
const notify = Object.assign(vi.fn(), { error: vi.fn() })

vi.mock('react', async () => ({ ...(await vi.importActual<object>('react')), ...hooks }))
vi.mock('./context', () => ({
  floor: {
    recordConfirmed,
    record: vi.fn(),
    registerStatus: async () => ({ tip_pool: 0, held_payments: [] }),
    orderMoney: async () => ({ held: [], behind: false }),
    sync: { order: () => savedOrder() },
  },
  useFloor: () => ({
    catalog: state.catalog,
    session: { permissions: ['record_payment', 'close_table'], user: { id: 'u', name: 'Carla' } },
    device: { type: 'register' },
    connection: state.connection,
  }),
  useLocalView: () => ({
    orders: state.gone ? [] : state.orders,
    shift: { id: 's1', pendingConfirmation: false },
    setAside: [],
  }),
}))
vi.mock('../ui/route', () => ({
  useRoute: () => ({ params: new URLSearchParams(`order=${state.orders[0]?.status.id}`) }),
  navigate: vi.fn(),
}))
vi.mock('../ui/hotkeys', () => ({ useHotkeys: () => {}, useWithKeyboard: () => false }))
vi.mock('../ui/toasts', () => ({ useNotify: () => notify }))

const { Check } = await import('./Check')
const { CheckoutPanel } = await import('./Checkout')
const { NotConfirmedError } = await import('./engine')
const { UnappliedError } = await import('./unapplied')

type El = { type: unknown; props: Record<string, unknown> }

beforeEach(() => {
  vi.resetAllMocks()
  savedOrder.mockResolvedValue(null)
  state.connection = 'connected'
  state.gone = false
  vi.stubGlobal('document', { getElementById: () => null })
  const id = newId()
  const catalog = testCatalog()
  state.catalog = {
    ...catalog,
    restaurant: {
      ...catalog.restaurant,
      checkout: {
        paymentMethods: ['cash'],
        customMethods: [],
        suggestedTip: 1000,
        cashRounding: 100,
        cashRoundingMode: 'nearest_half_down',
        roundingMode: 'half_up',
      },
    },
  }
  state.orders = openOrders(
    inOrder([
      local('OrderOpened', id, { ...opening, channel: 'takeout', table_id: null }, 'confirmed'),
      local('ItemAdded', id, itemData(), 'confirmed'),
    ]),
  )
})

/** Opens the panel, charges, and says whether the panel is still open. */
async function charge() {
  const m = mount(() => Check())
  const panel = () => ([...walk(m.tree)] as El[]).find((e) => e.type === CheckoutPanel) as El
  const open = ([...walk(m.tree)] as El[]).find(
    (e) => e.props.icon === 'bill' && typeof e.props.onClick === 'function',
  )
  await m.act(() => (open?.props.onClick as ((e: object) => void) | undefined)?.({}))
  expect(panel().props.charging).not.toBeNull()
  await m.act(() =>
    (panel().props.onCharge as (p: unknown) => void)({ payment_id: newId(), amount: 1, change: 0 }),
  )
  await m.flush()
  return panel().props.charging !== null
}

describe('a charge the hub does not take', () => {
  it('refused: it is told as an error and the panel stays to try again', async () => {
    recordConfirmed.mockRejectedValue(new Error('No se pudo'))
    expect(await charge()).toBe(true)
    expect(notify.error).toHaveBeenCalledExactlyOnceWith('No se pudo')
    expect(notify).not.toHaveBeenCalled()
  })

  it('not confirmed in time: the panel stays and tells it, without a notice that would get old', async () => {
    recordConfirmed.mockRejectedValue(new NotConfirmedError('La caja no confirmó a tiempo.'))
    expect(await charge()).toBe(true)
    expect(notify.error).not.toHaveBeenCalled()
  })

  it('saved without applying: no notice that goes away, the check says it', async () => {
    recordConfirmed.mockRejectedValue(new UnappliedError('No se aplicó'))
    expect(await charge()).toBe(false)
    expect(notify.error).not.toHaveBeenCalled()
  })
})

describe('a charge saved here that the hub has not confirmed', () => {
  type Payment = { amount: number; change: number | null }

  /** The order of the screen with its payments already saved here, confirmed or not. */
  function keeping(results: ('confirmed' | 'timeout')[]) {
    const id = newId()
    const events = [
      local('OrderOpened', id, { ...opening, channel: 'takeout', table_id: null }, 'confirmed'),
      local('ItemAdded', id, itemData({ unit_price: 20_000 }), 'confirmed'),
    ]
    state.orders = openOrders(inOrder(events))
    recordConfirmed.mockImplementation(async (_type: string, _order: string, data: object) => {
      const result = results.shift()
      events.push(
        local(
          'PaymentRecorded',
          id,
          data as never,
          result === 'confirmed' ? 'confirmed' : 'pending',
        ),
      )
      state.orders = openOrders(inOrder(events))
      if (result === 'timeout') throw new NotConfirmedError('La caja no confirmó a tiempo.')
    })
  }

  const cash = (amount: number, change: number): Payment =>
    ({
      payment_id: newId(),
      check_id: null,
      method: 'cash',
      amount,
      tip: 0,
      tendered: amount + change,
      change,
      rounding_adjustment: 0,
      rounding: null,
      cardTerminal: null,
      charge_reference: null,
      custom_method_id: null,
    }) as Payment

  function screen() {
    const m = mount(() => Check())
    const all = () => [...walk(m.tree)] as El[]
    const panel = () => all().find((e) => e.type === CheckoutPanel) as El
    return {
      panel,
      said: () => textOf(m.tree).replace(/\u00a0/g, ' '),
      async open() {
        const button = all().find(
          (e) => e.props.icon === 'bill' && typeof e.props.onClick === 'function',
        )
        await m.act(() => (button?.props.onClick as ((e: object) => void) | undefined)?.({}))
      },
      async close() {
        await m.act(() => (panel().props.onClose as () => void)())
      },
      async refresh() {
        await m.act(() =>
          (panel().props.onRefresh as (chosen: unknown) => void)({ method: 'nequi' }),
        )
      },
      render: () => m.act(() => {}),
      leave: () => m.unmount(),
      async press(label: string) {
        await m.act(() => (byText(m.tree, label)?.props.onClick as (() => void) | undefined)?.())
        await m.flush()
      },
      async pay(payment: Payment) {
        await m.act(() => (panel().props.onCharge as (p: Payment) => void)(payment))
        await m.flush()
      },
    }
  }

  it('the panel knows whether the hub already took it, from the same order it shows', async () => {
    keeping(['timeout'])
    const s = screen()
    await s.open()
    expect(s.panel().props.unconfirmed).toBe(false)
    const payment = cash(8_000, 0)
    await s.pay(payment)
    expect(s.panel().props.unconfirmed).toBe(true)
    expect(s.panel().props.timedOut).toBe((payment as unknown as NewPayment).payment_id)
  })

  it('reopening offers only what is left, not the payment already saved', async () => {
    keeping(['timeout'])
    const s = screen()
    await s.open()
    const before = (s.panel().props.charging as { available: number }).available
    await s.pay(cash(8_000, 0))
    await s.close()
    await s.open()
    expect((s.panel().props.charging as { available: number }).available).toBe(before - 8_000)
  })

  it('a confirmed cash payment leaves its change on screen', async () => {
    keeping(['confirmed'])
    const s = screen()
    await s.open()
    await s.pay(cash(8_000, 4_200))
    expect(s.said()).toMatch(/Cambio a entregar\$ ?4\.200/)
  })

  it('not confirmed in time: the change to hand back stays on screen', async () => {
    keeping(['timeout'])
    const s = screen()
    await s.open()
    await s.pay(cash(8_000, 4_200))
    expect(s.said()).toMatch(/Cambio a entregar\$ ?4\.200/)
  })

  it('not confirmed in time: the change of the payment before is not shown as this one’s', async () => {
    keeping(['confirmed', 'timeout'])
    const s = screen()
    await s.open()
    await s.pay(cash(8_000, 4_200))
    await s.open()
    await s.pay(cash(5_000, 0))
    expect(s.said()).not.toMatch(/Cambio a entregar\$ ?4\.200/)
  })

  it('a payment the hub refused leaves no change to hand back', async () => {
    keeping([])
    recordConfirmed.mockRejectedValue(new Error('No se pudo'))
    const s = screen()
    await s.open()
    await s.pay(cash(8_000, 4_200))
    expect(s.said()).not.toContain('Cambio a entregar')
  })

  it('not confirmed in time with the panel closed meanwhile: a notice tells it', async () => {
    keeping([])
    let refuse = (_: Error) => {}
    recordConfirmed.mockReturnValue(
      new Promise((_, reject) => {
        refuse = reject
      }),
    )
    const s = screen()
    await s.open()
    const paying = s.pay(cash(8_000, 0))
    await s.close()
    refuse(new NotConfirmedError('La caja no confirmó a tiempo.'))
    await paying
    expect(notify.error).toHaveBeenCalledExactlyOnceWith('La caja no confirmó a tiempo.')
  })

  it('while the hub does not answer, the check does not show its change as good', async () => {
    let refuse = (_: Error) => {}
    keeping(['confirmed'])
    const record = recordConfirmed.getMockImplementation() as (...a: unknown[]) => Promise<void>
    recordConfirmed.mockImplementation(async (...a: unknown[]) => {
      await record(...a)
      await new Promise((_, reject) => {
        refuse = reject
      })
    })
    const s = screen()
    await s.open()
    const paying = s.pay(cash(8_000, 4_200))
    // The hub is asked first whether something is set aside.
    await vi.waitFor(() => expect(recordConfirmed).toHaveBeenCalled())
    await s.close()
    expect(s.said()).not.toContain('Cambio a entregar')
    refuse(new NotConfirmedError('La caja no confirmó a tiempo.'))
    await paying
    expect(s.said()).toMatch(/Cambio a entregar\$ ?4\.200/)
  })

  it('the order goes away while it waits: a notice tells it was not confirmed', async () => {
    let refuse = (_: Error) => {}
    recordConfirmed.mockReturnValue(
      new Promise((_, reject) => {
        refuse = reject
      }),
    )
    const s = screen()
    await s.open()
    const paying = s.pay(cash(8_000, 0))
    state.gone = true
    await s.render()
    refuse(new NotConfirmedError('La caja no confirmó a tiempo.'))
    await paying
    expect(notify.error).toHaveBeenCalledExactlyOnceWith('La caja no confirmó a tiempo.')
  })

  it('leaving the screen while it waits: a notice tells it was not confirmed', async () => {
    let refuse = (_: Error) => {}
    recordConfirmed.mockReturnValue(
      new Promise((_, reject) => {
        refuse = reject
      }),
    )
    const s = screen()
    await s.open()
    const paying = s.pay(cash(8_000, 0))
    s.leave()
    refuse(new NotConfirmedError('La caja no confirmó a tiempo.'))
    await paying
    expect(notify.error).toHaveBeenCalledExactlyOnceWith('La caja no confirmó a tiempo.')
  })

  it('voiding the last payment does not bring back the change already handed over', async () => {
    keeping(['confirmed', 'confirmed'])
    const s = screen()
    await s.open()
    await s.pay(cash(8_000, 4_200))
    await s.open()
    const second = cash(5_000, 0) as unknown as NewPayment
    await s.pay(second as never)
    expect(s.said()).not.toContain('Cambio a entregar')
    const order = state.orders[0] as VisibleOrder
    const payments = structuredClone(order.status.payments)
    const last = payments[second.payment_id]
    if (last) last.voided = true
    state.orders = [{ ...order, status: { ...order.status, payments } }]
    await s.render()
    expect(s.said()).not.toContain('Cambio a entregar')
  })

  it('a second payment refused leaves the change of the first one in view', async () => {
    keeping(['confirmed'])
    const s = screen()
    await s.open()
    await s.pay(cash(8_000, 4_200))
    recordConfirmed.mockRejectedValue(new Error('No se pudo'))
    await s.open()
    await s.pay(cash(5_000, 1_000))
    expect(s.said()).toMatch(/Cambio a entregar\$ ?4\.200/)
  })

  it('split by another device with the panel open: what it charged is no longer there', async () => {
    keeping([])
    const s = screen()
    await s.open()
    const order = state.orders[0] as VisibleOrder
    const checks = [{ id: newId(), name: 'Cuenta 1', amount: 10_000, suggestedTip: 1_000 }]
    state.orders = [{ ...order, status: { ...order.status, checks } as never }]
    await s.render()
    expect(s.panel().props.owed).toBeNull()
  })

  it('the network goes with the panel open: nothing is saved', async () => {
    keeping(['confirmed'])
    const s = screen()
    await s.open()
    state.connection = 'disconnected'
    await s.render()
    await s.pay(cash(8_000, 0))
    expect(recordConfirmed).not.toHaveBeenCalled()
    expect(notify.error.mock.lastCall?.[0]).toContain('Sin conexión con el PC de caja')
    expect(s.panel().props.charging).not.toBeNull()
  })

  it('two charges at once record a single payment', async () => {
    keeping(['confirmed', 'confirmed'])
    const s = screen()
    await s.open()
    const payment = cash(8_000, 0)
    await Promise.all([s.pay(payment), s.pay(payment)])
    expect(recordConfirmed).toHaveBeenCalledOnce()
  })

  it('another device charged a part: the panel knows what is owed now and takes it', async () => {
    keeping([])
    const s = screen()
    await s.open()
    const { available } = s.panel().props.charging as { available: number }
    expect(s.panel().props.owed).toBe(available)
    const id = state.orders[0]?.status.id as string
    state.orders = openOrders(
      inOrder([
        local('OrderOpened', id, { ...opening, channel: 'takeout', table_id: null }, 'confirmed'),
        local('ItemAdded', id, itemData({ unit_price: 20_000 }), 'confirmed'),
        local(
          'PaymentRecorded',
          id,
          { ...cash(5_000, 0), register_shift_id: newId() } as never,
          'confirmed',
        ),
      ]),
    )
    await s.render()
    expect(s.panel().props.owed).toBe(available - 5_000)
    await s.refresh()
    expect(s.panel().props.charging).toMatchObject({
      available: available - 5_000,
      chosen: { method: 'nequi' },
    })
  })

  it('charged in full but not closed: it says the payment was recorded, with its change', async () => {
    keeping(['confirmed'])
    const record = recordConfirmed.getMockImplementation() as (...a: unknown[]) => Promise<void>
    recordConfirmed.mockImplementation(async (...a: unknown[]) => {
      if (a[0] === 'OrderClosed') throw new Error('Todavía queda saldo.')
      await record(...a)
    })
    const s = screen()
    await s.open()
    const { available } = s.panel().props.charging as { available: number }
    // The order read back after the payment is the one of the screen.
    savedOrder.mockImplementation(async () => state.orders[0]?.status ?? null)
    await s.pay(cash(available, 4_200))
    expect(notify.error).toHaveBeenCalledExactlyOnceWith(
      'El pago quedó registrado, pero la mesa no se cerró. Todavía queda saldo.',
    )
    expect(s.said()).toMatch(/Cambio a entregar\$ ?4\.200/)
    expect(s.panel().props.charging).toBeNull()
  })

  it('«Cerrar la mesa» after one not confirmed in time keeps its own change', async () => {
    keeping(['timeout'])
    const s = screen()
    await s.open()
    const { available } = s.panel().props.charging as { available: number }
    await s.pay(cash(available, 4_200))
    await s.close()
    recordConfirmed.mockResolvedValue(undefined)
    await s.press('Cerrar la mesa')
    expect(s.said()).toMatch(/Pagado y cerrado.*Cambio a entregar\$ ?4\.200/)
  })
})
