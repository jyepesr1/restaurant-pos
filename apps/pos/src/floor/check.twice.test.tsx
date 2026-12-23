import { newId } from '@pos/core'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SetAsideHere } from './checks'
import type { HeldPayment } from './engine'
import { hooks, mount, textOf, walk } from './hook-runtime'
import { openOrders, type VisibleOrder } from './projection'
import { inOrder, itemData, local, opening, testCatalog } from './testing'

// Nothing of the check ends up twice: a payment the hub set aside is resolved before charging
// again, and a discount without an answer in time is not given a second time.

const state = {
  orders: [] as VisibleOrder[],
  catalog: null as unknown,
  connection: 'connected',
  setAside: [] as SetAsideHere[],
  permissions: [] as string[],
  device: 'register',
  events: [] as ReturnType<typeof local>[],
}
const floor = {
  recordConfirmed: vi.fn(),
  replaceDiscount: vi.fn(),
  giveDiscountAgain: vi.fn(),
  registerStatus: vi.fn(),
  orderMoney: vi.fn(),
  resolveHeldPayment: vi.fn(),
  record: vi.fn(),
  sync: { order: async () => null },
}
const notify = Object.assign(vi.fn(), { error: vi.fn() })

vi.mock('react', async () => ({ ...(await vi.importActual<object>('react')), ...hooks }))
vi.mock('./context', () => ({
  floor,
  useFloor: () => ({
    catalog: state.catalog,
    session: { permissions: state.permissions, user: { id: 'u', name: 'Carla' } },
    device: { type: state.device },
    connection: state.connection,
  }),
  useLocalView: () => ({
    orders: state.orders,
    shift: { id: 's1', pendingConfirmation: false },
    setAside: state.setAside,
  }),
}))
vi.mock('../ui/route', () => ({
  useRoute: () => ({ params: new URLSearchParams(`order=${state.orders[0]?.status.id}`) }),
  navigate: vi.fn(),
}))
const hotkeys: Record<string, () => void> = {}
vi.mock('../ui/hotkeys', () => ({
  useHotkeys: (keys: Record<string, () => void>) => Object.assign(hotkeys, keys),
  useWithKeyboard: () => false,
}))
vi.mock('../ui/toasts', () => ({ useNotify: () => notify }))

const { Check } = await import('./Check')
const { CheckoutPanel } = await import('./Checkout')
const { DiscountList, DiscountPanel, RemoveDiscountPanel } = await import('./CheckActions')
const { HeldPayments } = await import('./HeldPayments')
const { NotConfirmedError, RejectedError, SetAsideError } = await import('./engine')

type El = { type: unknown; props: Record<string, unknown> }

const orderId = newId()
const discount = {
  discount_id: newId(),
  scope: 'order' as const,
  rule: 'percent' as const,
  value: 1000,
  unit_count: null,
}

beforeEach(() => {
  vi.resetAllMocks()
  state.connection = 'connected'
  state.setAside = []
  state.device = 'register'
  state.permissions = [
    'record_payment',
    'close_table',
    'close_register_shift',
    'apply_discount',
    'void_payment',
  ]
  floor.registerStatus.mockResolvedValue({ tip_pool: 0, held_payments: [] })
  heldAtHub()
  vi.stubGlobal('document', { getElementById: () => null })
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
  const first = itemData({ unit_price: 100_000 })
  state.events = [
    local('OrderOpened', orderId, { ...opening, channel: 'takeout', table_id: null }, 'confirmed'),
    local('ItemAdded', orderId, first, 'confirmed'),
    local(
      'DiscountApplied',
      orderId,
      { ...discount, amounts: [{ item_id: first.item_id as string, amount: 10_000 }] },
      'confirmed',
    ),
    local('ItemAdded', orderId, itemData({ unit_price: 50_000 }), 'confirmed'),
  ]
  state.orders = openOrders(inOrder(state.events))
})

const held = (over: Partial<HeldPayment> = {}): HeldPayment => ({
  event_id: newId(),
  kind: 'quarantined',
  type: 'PaymentRecorded',
  order_id: orderId,
  shift_id: 's1',
  method: 'cash',
  amount: 140_000,
  tip: 0,
  reason: 'unknown_session',
  received_at: '2026-12-22T20:00:00.000Z',
  content_hash: 'h1',
  ...over,
})
const heldAtHub = (...list: HeldPayment[]) =>
  floor.orderMoney.mockResolvedValue({
    held: list.map((h) => ({ shift_open: true, register_retired: false, ...h })),
    stopped: list.some((h) => (h as { shift_open?: boolean }).shift_open !== false),
    behind: false,
  })

async function screen() {
  const m = mount(() => Check())
  await m.flush()
  const all = () => [...walk(m.tree)] as El[]
  const find = (type: unknown) => all().find((e) => e.type === type)
  const call = async (type: unknown, prop: string, ...args: unknown[]) => {
    const target = find(type)
    if (!target) throw new Error(`Nothing on screen takes «${prop}»`)
    let failure: unknown = null
    await m.act(async () => {
      try {
        await (target.props[prop] as (...a: unknown[]) => unknown)(...args)
      } catch (e) {
        failure = e
      }
    })
    await m.flush()
    return failure
  }
  const chargeButton = () => all().find((e) => e.props.icon === 'bill')
  return {
    m,
    all,
    find,
    call,
    chargeButton,
    said: () => textOf(m.tree),
    held: () =>
      find(HeldPayments)?.props as { list: HeldPayment[]; onResolve?: unknown } | undefined,
    async open() {
      const tap = chargeButton()?.props.onClick as ((e: object) => void) | undefined
      await m.act(() => tap?.({}))
    },
    charging: () => find(CheckoutPanel)?.props.charging ?? null,
    async press(label: string) {
      const button = all().find(
        (e) =>
          typeof (e.props.onClick ?? e.props.onChoose) === 'function' &&
          textOf(e.props.children).trim() === label,
      )
      if (!button) throw new Error(`No button «${label}»`)
      await m.act(() => ((button.props.onClick ?? button.props.onChoose) as () => void)())
      await m.flush()
    },
  }
}

describe('a payment the hub set aside', () => {
  it('without any, it is charged as always', async () => {
    const s = await screen()
    expect(s.held()).toBeUndefined()
    await s.open()
    expect(s.charging()).not.toBeNull()
  })

  it('is shown on its check, and nothing else is charged, not even with the key', async () => {
    heldAtHub(held())
    const s = await screen()
    expect(s.held()?.list).toHaveLength(1)
    expect(s.held()?.onResolve).toBeTypeOf('function')
    expect(s.chargeButton()?.props.disabled).toBe(true)
    await s.open()
    await s.m.act(() => hotkeys.F9?.())
    expect(s.charging()).toBeNull()
    expect(notify.error.mock.lastCall?.[0]).toContain('pago apartado')
    // Nor does what is owed change: it could no longer be recorded.
    expect(s.said()).not.toContain('Descuento o cortesía')
    expect(s.said()).not.toContain('Partes iguales')
    expect(s.find(DiscountList)?.props.canChange).toBe(false)
  })

  it('found with the panel already open: nothing is saved', async () => {
    let answer = (_: unknown) => {}
    floor.orderMoney.mockReturnValue(new Promise((r) => (answer = r)))
    const s = await screen()
    await s.open()
    heldAtHub(held())
    answer({ held: [{ ...held(), shift_open: true }], behind: false })
    await s.m.flush()
    await s.call(CheckoutPanel, 'onCharge', { payment_id: newId(), amount: 1, change: 0 })
    expect(floor.recordConfirmed).not.toHaveBeenCalled()
    expect(notify.error.mock.lastCall?.[0]).toContain('pago apartado')
  })

  it('just charged: the panel says it at once, and closing it leaves the check blocked', async () => {
    const s = await screen()
    await s.open()
    const payment = { payment_id: newId(), amount: 140_000, change: 0 }
    const h = held()
    floor.recordConfirmed.mockImplementation(async () => {
      state.setAside = [{ ...h, payment_id: payment.payment_id }]
      heldAtHub(h)
      throw new SetAsideError(true)
    })
    await s.call(CheckoutPanel, 'onCharge', payment)
    expect(s.find(CheckoutPanel)?.props.setAside).toBe(true)
    expect(s.find(CheckoutPanel)?.props.timedOut).toBe(payment.payment_id)
    expect(notify.error).not.toHaveBeenCalled()
    await s.call(CheckoutPanel, 'onClose')
    expect(s.held()?.list).toHaveLength(1)
    await s.open()
    expect(s.charging()).toBeNull()
  })

  it('set aside later, after no answer in time: the same panel tells it', async () => {
    const s = await screen()
    await s.open()
    const payment = { payment_id: newId(), amount: 140_000, change: 0 }
    floor.recordConfirmed.mockRejectedValue(new NotConfirmedError('No contestó'))
    await s.call(CheckoutPanel, 'onCharge', payment)
    expect(s.find(CheckoutPanel)?.props.setAside).toBe(false)
    state.setAside = [{ ...held(), payment_id: payment.payment_id }]
    await s.m.act(() => {})
    expect(s.find(CheckoutPanel)?.props.setAside).toBe(true)
  })

  it('recorded from the check: it says so and the check can be charged again', async () => {
    const h = held()
    heldAtHub(h)
    floor.resolveHeldPayment.mockResolvedValue({
      status: 'recorded',
      event_id: 'E',
      conflict: null,
    })
    const s = await screen()
    heldAtHub()
    expect(await s.call(HeldPayments, 'onResolve', h, 'record', 'Sí pagó')).toBeNull()
    expect(floor.resolveHeldPayment).toHaveBeenCalledExactlyOnceWith(
      's1',
      h.event_id,
      'record',
      'Sí pagó',
      'h1',
    )
    expect(notify.mock.lastCall?.[0]).toMatch(/Quedó registrado en la caja: \$\s?140\.000/)
    expect(s.held()).toBeUndefined()
  })

  it('not taken by the hub: its words are shown and the list is asked again', async () => {
    const h = held()
    heldAtHub(h)
    floor.resolveHeldPayment.mockRejectedValue(new Error('Ese pago ya no está retenido'))
    const s = await screen()
    heldAtHub()
    const failure = await s.call(HeldPayments, 'onResolve', h, 'record', 'Sí pagó')
    expect((failure as Error).message).toContain('ya no está retenido')
    expect(s.held()).toBeUndefined()
  })

  it('without permission to close the register it is shown and blocks, with nothing to tap', async () => {
    state.permissions = ['record_payment']
    heldAtHub(held())
    const s = await screen()
    expect(s.held()?.onResolve).toBeUndefined()
    expect((s.held() as unknown as { intro: string }).intro).toContain(
      'pídele a quien cierra la caja',
    )
    expect(s.chargeButton()?.props.disabled).toBe(true)
  })

  it('the hub cannot say it: what this device saw blocks, and it can be asked again', async () => {
    state.setAside = [{ ...held(), payment_id: newId() }]
    floor.orderMoney.mockRejectedValue(new Error('Sin red'))
    const s = await screen()
    expect(s.held()?.list).toHaveLength(1)
    expect(s.held()?.onResolve).toBeUndefined()
    // Discarded at the close: only the hub knows it.
    heldAtHub()
    await s.press('Volver a consultar')
    expect(s.held()).toBeUndefined()
    await s.open()
    expect(s.charging()).not.toBeNull()
  })

  const pay = { payment_id: newId(), amount: 1, change: 0 }

  it('of another register: it blocks here and is resolved there', async () => {
    const h = held({ shift_id: 's2' })
    heldAtHub(h)
    const s = await screen()
    expect(s.chargeButton()?.props.disabled).toBe(true)
    const elsewhere = s.find(HeldPayments)?.props.elsewhere as (
      h: HeldPayment,
    ) => { why: string; canDiscard: boolean } | null
    expect(elsewhere(h)).toMatchObject({ canDiscard: false })
    expect(elsewhere(h)?.why).toContain('otra caja')
    expect(elsewhere(held())).toBeNull()
    // Resolved there: this one asks again and goes on.
    heldAtHub()
    await s.press('Volver a consultar')
    expect(s.held()).toBeUndefined()
  })

  it('of a register no longer in use: it is discarded here, on its own shift', async () => {
    const h = { ...held({ shift_id: 's2' }), register_retired: true }
    heldAtHub(h)
    floor.resolveHeldPayment.mockResolvedValue({
      status: 'discarded',
      event_id: null,
      conflict: null,
    })
    const s = await screen()
    const elsewhere = s.find(HeldPayments)?.props.elsewhere as (h: HeldPayment) => unknown
    expect(elsewhere(h)).toMatchObject({ canDiscard: true })
    heldAtHub()
    await s.call(HeldPayments, 'onResolve', h, 'discard', 'Caja retirada')
    expect(floor.resolveHeldPayment.mock.calls[0]?.slice(0, 3)).toEqual([
      's2',
      h.event_id,
      'discard',
    ])
    expect(s.chargeButton()?.props.disabled).toBe(false)
  })

  it('of a shift already closed: it is told and does not block', async () => {
    floor.orderMoney.mockResolvedValue({ held: [{ ...held(), shift_open: false }], behind: false })
    const s = await screen()
    expect(s.held()?.onResolve).toBeUndefined()
    await s.open()
    expect(s.charging()).not.toBeNull()
  })

  it('is asked again right before charging, whatever the screen knew', async () => {
    const s = await screen()
    await s.open()
    heldAtHub(held({ shift_id: 's2' }))
    await s.call(CheckoutPanel, 'onCharge', pay)
    expect(floor.recordConfirmed).not.toHaveBeenCalled()
    expect(notify.error.mock.lastCall?.[0]).toContain('pago apartado')
  })

  it('the hub cannot say it: nothing is charged, and the screen says so before', async () => {
    floor.orderMoney.mockRejectedValue(new Error('Sin red'))
    const s = await screen()
    expect(s.said()).toContain('No se pudo consultar al PC de caja')
    await s.open()
    await s.call(CheckoutPanel, 'onCharge', pay)
    expect(floor.recordConfirmed).not.toHaveBeenCalled()
    expect(notify.error.mock.lastCall?.[0]).toContain('No se guardó nada')
  })

  it('the network goes while it is asked: nothing is saved', async () => {
    const s = await screen()
    await s.open()
    floor.orderMoney.mockImplementation(async () => {
      state.connection = 'offline'
      await s.m.act(() => {})
      return { held: [], stopped: false, behind: false }
    })
    await s.call(CheckoutPanel, 'onCharge', pay)
    expect(floor.recordConfirmed).not.toHaveBeenCalled()
  })

  it('the hub has a payment that did not arrive here: nothing is charged until it does', async () => {
    floor.orderMoney.mockResolvedValue({ held: [], stopped: false, behind: true })
    const s = await screen()
    expect(s.said()).toContain('Está llegando un pago')
    expect(s.chargeButton()?.props.disabled).toBe(true)
    heldAtHub()
    await s.press('Volver a consultar')
    expect(s.chargeButton()?.props.disabled).toBe(false)
  })

  it('recorded, but its answer was lost: still blocked, and told outside the list', async () => {
    const h = held()
    heldAtHub(h)
    floor.resolveHeldPayment.mockRejectedValue(new Error('No hay conexión'))
    const s = await screen()
    floor.orderMoney.mockResolvedValue({ held: [], stopped: false, behind: true })
    await s.call(HeldPayments, 'onResolve', h, 'record', 'Sí pagó')
    expect(notify.error.mock.lastCall?.[0]).toBe('No hay conexión')
    expect(s.chargeButton()?.props.disabled).toBe(true)
  })

  it('asking by itself does not keep the session open; a tap does', async () => {
    const s = await screen()
    expect(floor.orderMoney.mock.calls).toEqual([[orderId, { touch: false }]])
    await s.open()
    await s.call(CheckoutPanel, 'onCharge', pay)
    expect(floor.orderMoney.mock.calls[1]).toEqual([orderId])
  })
})

describe('whoever changes the check without moving its money', () => {
  const told = () => floor.orderMoney.mockResolvedValue({ held: [], stopped: true, behind: false })
  const discountOf = {
    spec: { scope: 'order', rule: 'value', pesos: 5_000 },
    reason: 'Promo',
    pin: null,
  }

  it.each([
    ['a supervisor at the register', 'register', ['take_order', 'apply_discount', 'split_check']],
    ['a waiter on a phone', 'waiter', ['take_order']],
    ['a cashier on a phone', 'waiter', ['record_payment', 'apply_discount', 'split_check']],
  ])('%s: told that it waits, without the payment, and nothing to tap', async (_, type, can) => {
    state.device = type
    state.permissions = can
    told()
    const s = await screen()
    expect(s.said()).toContain('La caja está revisando un pago de esta cuenta')
    expect(s.find(HeldPayments)).toBeUndefined()
    expect(s.find(DiscountList)?.props.canChange).toBe(false)
    expect(s.said()).not.toContain('Descuento o cortesía')
    expect(s.said()).not.toContain('Partes iguales')
    // Asked again by hand once the register has resolved it.
    heldAtHub()
    await s.press('Volver a consultar')
    expect(s.said()).toContain('Descuento o cortesía')
  })

  it('with the check already open, it is asked again before a discount or the split', async () => {
    state.permissions = [...state.permissions, 'split_check']
    const s = await screen()
    await s.press('Descuento o cortesía')
    told()
    const failure = await s.call(DiscountPanel, 'onApply', discountOf)
    expect(String(failure)).toContain('no se puede descontar ni dividir')
    expect(floor.recordConfirmed).not.toHaveBeenCalled()

    heldAtHub()
    const t = await screen()
    await t.press('Partes iguales')
    told()
    await t.press('Dividir en 2')
    expect(floor.record).not.toHaveBeenCalled()
    expect(notify.error.mock.lastCall?.[0]).toContain('no se puede descontar ni dividir')
  })

  it('losing the permission with the check open: the amounts are gone at once', async () => {
    const past = held({ event_id: 'P', amount: 7_000 })
    floor.orderMoney.mockResolvedValue({
      held: [
        { ...held(), shift_open: true, register_retired: false },
        { ...past, shift_open: false, register_retired: false },
      ],
      stopped: true,
      behind: false,
    })
    const s = await screen()
    expect(s.held()?.list).toHaveLength(1)
    // Until the hub answers whoever is there now, nothing of what it told before is shown.
    floor.orderMoney.mockReturnValue(new Promise(() => {}))
    const asked = floor.orderMoney.mock.calls.length
    state.permissions = ['take_order', 'apply_discount']
    await s.m.act(() => {})
    await s.m.flush()
    expect(s.find(HeldPayments)).toBeUndefined()
    expect(s.said()).not.toMatch(/7\.000|turno/)
    expect(s.said()).toContain('La caja está revisando un pago de esta cuenta')
    expect(floor.orderMoney.mock.calls.length).toBe(asked + 1)
  })

  it('gaining the permission: it still waits, and it is asked again', async () => {
    state.permissions = ['take_order', 'apply_discount']
    told()
    const s = await screen()
    floor.orderMoney.mockReturnValue(new Promise(() => {}))
    const asked = floor.orderMoney.mock.calls.length
    state.permissions = ['record_payment', 'apply_discount']
    await s.m.act(() => {})
    await s.m.flush()
    expect(floor.orderMoney.mock.calls.length).toBe(asked + 1)
    expect(s.find(DiscountList)?.props.canChange).toBe(false)
  })

  it('without the network the discount is saved as always', async () => {
    state.connection = 'offline'
    const s = await screen()
    await s.press('Descuento o cortesía')
    floor.orderMoney.mockRejectedValue(new Error('No hay conexión'))
    expect(await s.call(DiscountPanel, 'onApply', discountOf)).toBeNull()
    expect(floor.recordConfirmed).toHaveBeenCalledOnce()
  })

  it('a split can be undone with a payment set aside', async () => {
    state.permissions = [...state.permissions, 'split_check']
    const checks = [70_000, 70_000].map((amount, i) => ({
      check_id: newId(),
      name: `Cuenta ${i + 1}`,
      amount,
      suggested_tip: 0,
      items: [],
    }))
    state.orders = openOrders(
      inOrder([...state.events, local('CheckSplit', orderId, { checks }, 'confirmed')]),
    )
    heldAtHub(held())
    const s = await screen()
    const split = s.all().find((e) => 'canUndo' in e.props)
    expect(split?.props).toMatchObject({ canUndo: true, canCharge: false })
  })

  it('of a register no longer in use, cash has to be passed to this drawer', async () => {
    const other = { shift_id: 's2', register_retired: true, shift_open: true }
    const why = async () => {
      const s = await screen()
      const f = s.find(HeldPayments)?.props.elsewhere as (h: HeldPayment) => { why: string }
      return (h: HeldPayment) => f(h).why
    }
    const inCash = held({ ...other })
    heldAtHub(inCash)
    expect((await why())(inCash)).toContain('pasa ese dinero del cajón viejo a este')
    const byNequi = held({ ...other, method: 'nequi' })
    heldAtHub(byNequi)
    expect((await why())(byNequi)).not.toContain('cajón')
  })
})

describe('a discount without an answer in time', () => {
  const late = () => new NotConfirmedError('No contestó')
  const events = () => floor.recordConfirmed.mock.calls.map((c) => c[0])
  const reapply = async (
    removed: unknown,
    given: unknown,
    later: Promise<unknown> = new Promise(() => {}),
  ) => {
    const settled = (e: unknown) =>
      e ? { status: 'rejected', reason: e } : { status: 'fulfilled', value: {} }
    floor.replaceDiscount.mockResolvedValue({
      removed: settled(removed),
      given: settled(given),
      later: () => later,
    })
    const s = await screen()
    const order = state.orders[0]?.status
    await s.call(DiscountList, 'onReapply', order?.discounts[discount.discount_id])
    return s
  }

  it('reapplied, but its answer could not be read: the original is not given back', async () => {
    await reapply(null, new Error('IndexedDB failed'))
    expect(events()).toEqual([])
  })

  it('reapplied and refused after the wait: it says the order has no discount', async () => {
    const refused = { status: 'rejected', reason: new RejectedError('discount_mismatch') }
    const later = Promise.resolve({ removed: { status: 'fulfilled', value: {} }, given: refused })
    await reapply(null, late(), later)
    expect(notify.error.mock.calls.flat().join(' ')).toContain('el de antes quedó quitado')
    // It is only told: another discount may have been given meanwhile.
    expect(events()).toEqual([])
  })

  it('reapplied: the original is not given back while the new one waits', async () => {
    await reapply(null, late())
    expect(events()).toEqual([])
    expect(notify.error.mock.lastCall?.[0]).toContain('no lo repitas')
    await reapply(late(), late())
    expect(events()).toEqual([])
  })

  it('reapplied, and the removal refused: nothing is given', async () => {
    await reapply(new RejectedError('no_permission'), new RejectedError('depends_on_rejected'))
    expect(events()).toEqual([])
    expect(notify.error.mock.lastCall?.[0]).toContain('sigue como estaba')
  })

  it('reapplied, and only the new one refused: it is given again on the order as it is now', async () => {
    floor.giveDiscountAgain.mockResolvedValue({ amount: 17_000, fixed: false })
    await reapply(null, new RejectedError('discount_mismatch'))
    expect(floor.giveDiscountAgain).toHaveBeenCalledExactlyOnceWith(
      orderId,
      expect.objectContaining({ id: discount.discount_id, rule: 'percent', value: 1000 }),
      'half_up',
    )
    expect(notify.mock.lastCall?.[0]).toMatch(/Descuento reaplicado: \$\s?17\.000/)
  })

  it('left as a fixed value: it says so', async () => {
    floor.giveDiscountAgain.mockResolvedValue({ amount: 10_000, fixed: true })
    await reapply(null, new RejectedError('discount_mismatch'))
    expect(notify.error.mock.lastCall?.[0]).toMatch(/valor fijo de \$\s?10\.000/)
  })

  it('given again without an answer: it says it is saved, not that it was lost', async () => {
    floor.giveDiscountAgain.mockRejectedValue(late())
    await reapply(null, new RejectedError('negative_balance'))
    expect(notify.error.mock.lastCall?.[0]).toContain('no lo repitas')
    expect(notify.error.mock.lastCall?.[0]).not.toContain('dalo otra vez')
  })

  it('it is not known if it was given: it does not say to give it again', async () => {
    floor.giveDiscountAgain.mockRejectedValue(new Error('IndexedDB failed'))
    await reapply(null, new RejectedError('discount_mismatch'))
    expect(notify.error.mock.lastCall?.[0]).toContain('revisa la cuenta antes de darlo otra vez')
    expect(notify.error.mock.lastCall?.[0]).not.toContain('quedó quitado')
  })

  it('refused every time: it says the discount is gone and why', async () => {
    floor.giveDiscountAgain.mockRejectedValue(new RejectedError('order_closed'))
    await reapply(null, new RejectedError('discount_mismatch'))
    expect(notify.error.mock.lastCall?.[0]).toMatch(/dalo otra vez.*ya estaba cerrado/)
  })

  it('reapplied well: it says how much', async () => {
    await reapply(null, null)
    expect(notify.mock.lastCall?.[0]).toMatch(/Descuento reaplicado: \$\s?15\.000/)
  })

  it('given: its panel closes, so it is not given again from there', async () => {
    floor.recordConfirmed.mockRejectedValue(late())
    const s = await screen()
    await s.press('Descuento o cortesía')
    const choice = {
      spec: { scope: 'order', rule: 'value', pesos: 5_000 },
      reason: 'Promo',
      pin: null,
    }
    expect(await s.call(DiscountPanel, 'onApply', choice)).toBeNull()
    expect(s.find(DiscountPanel)).toBeUndefined()
    expect(notify.error.mock.lastCall?.[0]).toContain('no lo repitas')
  })

  it('given, and refused: the panel stays with the reason', async () => {
    floor.recordConfirmed.mockRejectedValue(new RejectedError('negative_balance'))
    const s = await screen()
    await s.press('Descuento o cortesía')
    const choice = {
      spec: { scope: 'order', rule: 'value', pesos: 5_000 },
      reason: 'Promo',
      pin: null,
    }
    expect(await s.call(DiscountPanel, 'onApply', choice)).toBeInstanceOf(RejectedError)
    expect(s.find(DiscountPanel)).toBeDefined()
  })

  it('removed: its panel closes with the same notice', async () => {
    floor.recordConfirmed.mockRejectedValue(late())
    const s = await screen()
    const order = state.orders[0]?.status
    await s.call(DiscountList, 'onRemove', order?.discounts[discount.discount_id])
    expect(await s.call(RemoveDiscountPanel, 'onRemove', { reason: 'Error', pin: null })).toBeNull()
    expect(s.find(RemoveDiscountPanel)).toBeUndefined()
    expect(notify.error.mock.lastCall?.[0]).toContain('no lo repitas')
  })
})
