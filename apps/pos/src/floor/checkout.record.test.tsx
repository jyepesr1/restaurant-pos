import { newId } from '@pos/core'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Charging } from './Checkout'
import { byText, hooks, mount, textOf, walk } from './hook-runtime'
import { orderState } from './single-look.order-state'

// Charging with a single final button (owner, 22-dec-2026): the panel is the confirmation. What it
// says is what it records, a double tap on the «Cobrar» that opened it records nothing, and Enter
// in a field only goes to the button.

vi.mock('react', async () => ({ ...(await vi.importActual<object>('react')), ...hooks }))
const { CheckoutPanel } = await import('./Checkout')
const { DOUBLE_TAP_MS, SidePanel } = await import('../ui/SidePanel')

type El = { type: unknown; props: Record<string, unknown> }
const all = (tree: unknown) => [...walk(tree)] as El[]
const said = (tree: unknown) => textOf(tree).replace(/\s+/g, ' ').trim()

let clock = 0
let keydown: ((e: unknown) => void) | null = null
beforeEach(() => {
  clock = 10_000
  keydown = null
  vi.spyOn(performance, 'now').mockImplementation(() => clock)
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {} })
  vi.stubGlobal('window', {
    addEventListener: (type: string, f: (e: unknown) => void) => {
      if (type === 'keydown') keydown = f
    },
    removeEventListener: () => {},
  })
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const terminal = (provider: string, name: string) => ({ id: newId(), name, provider })

function open(over: Record<string, unknown> = {}) {
  const onCharge = vi.fn()
  const checkId = newId()
  const charging = (over.charging as Charging | undefined) ?? {
    checkId,
    name: 'Mesa 5',
    available: 58_000,
    initialTip: 5_800,
    check: null,
    split: false,
  }
  const panel = CheckoutPanel({
    order: orderState(),
    owed: charging.available,
    onRefresh: () => {},
    unconfirmed: true,
    timedOut: null,
    setAside: false,
    rules: {
      paymentMethods: ['cash', 'card', 'nequi'],
      customMethods: [{ id: newId(), name: 'QR Bancolombia', active: true }],
      checkoutOrder: [],
      suggestedTip: 1000,
      cashRounding: 100,
      cashRoundingMode: 'nearest_half_down',
      roundingMode: 'half_up',
    } as never,
    cardTerminals: [terminal('bold', 'Bold barra')] as never,
    taken: false,
    onClose: () => {},
    onCharge,
    ...over,
    charging,
  }) as unknown as { type: (p: unknown) => unknown; props: object }
  let props = panel.props
  const m = mount(() => panel.type(props))
  const footer = () => (all(m.tree).find((e) => e.type === SidePanel) as El).props.footer as El
  const button = { focus: vi.fn() }
  return {
    m,
    /** The screen behind passes something else: the order changed, a charge started or ended. */
    now: (more: object) =>
      m.act(() => {
        props = { ...props, ...more }
      }),
    onCharge,
    checkId,
    footer,
    button,
    says: () => said(footer().props.children),
    tap: () => m.act(() => (footer().props.onClick as (e: unknown) => void)({ detail: 1 })),
    /** Enter or Space with the button in focus: the browser sends a click with no taps. */
    pressButton: () => m.act(() => (footer().props.onClick as (e: unknown) => void)({ detail: 0 })),
    choose: (label: string) =>
      m.act(() => (byText(m.tree, label)?.props.onChoose as (() => void) | undefined)?.()),
    click: (label: string) =>
      m.act(() => (byText(m.tree, label)?.props.onClick as (() => void) | undefined)?.()),
    type: (value: string, text: string) =>
      m.act(() => {
        const field = all(m.tree).find((e) => e.type === 'input' && e.props.value === value)
        ;(field?.props.onChange as ((e: unknown) => void) | undefined)?.({
          target: { value: text },
        })
      }),
    press: async (key: string, on: 'page' | 'input' | 'button' = 'page', repeat = false) => {
      const ref = footer().props.ref as { current: unknown } | undefined
      if (ref) ref.current = button
      const e = {
        key,
        repeat,
        preventDefault: vi.fn(),
        target: { closest: (s: string) => (s.split(', ').includes(on) ? {} : null) },
      }
      await m.act(() => keydown?.(e))
      return e
    },
    settle: () => {
      clock += DOUBLE_TAP_MS
    },
  }
}

describe('the button that records', () => {
  it('says the amount and the method, and records exactly that in one tap', async () => {
    const c = open()
    c.settle()
    expect(c.says()).toMatch(/^Registrar \$ ?63\.800 en efectivo$/)
    await c.tap()
    expect(c.onCharge).toHaveBeenCalledOnce()
    expect(c.onCharge.mock.lastCall?.[0]).toMatchObject({
      check_id: c.checkId,
      method: 'cash',
      amount: 58_000,
      tip: 5_800,
      tendered: 63_800,
      change: 0,
      rounding_adjustment: 0,
    })
  })

  it.each([
    ['Tarjeta crédito', 'tarjeta crédito', 'card', 'credit'],
    ['Tarjeta débito', 'tarjeta débito', 'card', 'debit'],
    ['Nequi', 'Nequi', 'nequi', null],
    ['QR Bancolombia', 'QR Bancolombia', 'other', null],
  ])('%s: the button follows the choice', async (label, inSentence, method, cardType) => {
    const c = open()
    c.settle()
    await c.choose(label)
    expect(c.says()).toMatch(new RegExp(`^Registrar \\$ ?63\\.800 en ${inSentence}$`))
    await c.tap()
    const sent = c.onCharge.mock.lastCall?.[0]
    expect(sent).toMatchObject({ method, amount: 58_000, tip: 5_800, tendered: null, change: null })
    expect(sent.cardTerminal?.card_type ?? null).toBe(cardType)
  })

  it('names the terminal’s provider when there is more than one', async () => {
    const c = open({
      cardTerminals: [terminal('bold', 'Bold'), terminal('redeban', 'Redeban')],
    })
    await c.choose('Tarjeta crédito')
    expect(c.says()).toContain('en tarjeta crédito (Bold)')
  })

  it('follows what is typed: a partial payment and what the guest hands over', async () => {
    const c = open()
    c.settle()
    await c.type('58.000', '20000')
    expect(c.says()).toMatch(/^Registrar \$ ?25\.800 en efectivo$/)
    await c.type('25.800', '30000')
    await c.tap()
    expect(c.onCharge.mock.lastCall?.[0]).toMatchObject({
      amount: 20_000,
      tip: 5_800,
      tendered: 30_000,
      change: 4_200,
    })
  })

  it('is off with less than what is owed, with nothing to charge and while it is recorded', async () => {
    const c = open()
    c.settle()
    await c.type('63.800', '50000')
    expect(c.footer().props.disabled).toBe(true)
    await c.tap()
    expect(c.onCharge).not.toHaveBeenCalled()

    const nothing = open()
    await nothing.type('58.000', '')
    expect(nothing.footer().props.disabled).toBe(true)

    const busy = open({ taken: true })
    busy.settle()
    expect(busy.footer().props.disabled).toBe(true)
    expect(busy.says()).toBe('Registrando…')
    await busy.tap()
    expect(busy.onCharge).not.toHaveBeenCalled()
  })

  it('a card without a terminal cannot be recorded', async () => {
    const c = open({ cardTerminals: [] })
    c.settle()
    await c.choose('Tarjeta crédito')
    expect(c.footer().props.disabled).toBe(true)
    await c.tap()
    expect(c.onCharge).not.toHaveBeenCalled()
  })

  it('trying again after a failure sends the same payment, never a second one', async () => {
    const c = open()
    c.settle()
    await c.tap()
    await c.tap()
    const [first, second] = c.onCharge.mock.calls.map((x) => x[0].payment_id)
    expect(first).toBe(second)
  })
})

describe('what does not record by accident', () => {
  it('the second tap of a double tap on «Cobrar»', async () => {
    const c = open()
    await c.tap()
    clock += DOUBLE_TAP_MS - 1
    await c.tap()
    expect(c.onCharge).not.toHaveBeenCalled()
    clock += 1
    await c.tap()
    expect(c.onCharge).toHaveBeenCalledOnce()
  })

  it('nor chooses the method or the tip that appeared under the finger', async () => {
    const c = open(owing(58_000, { tappedAt: { x: 900, y: 600 } }))
    const guard = all(c.m.tree).find((e) => typeof e.props.onClickCapture === 'function') as El
    const click = (detail: number, x = 905) => {
      const e = {
        detail,
        clientX: x,
        clientY: 600,
        preventDefault: vi.fn(),
        stopPropagation: vi.fn(),
      }
      ;(guard.props.onClickCapture as (e: unknown) => void)(e)
      return e.stopPropagation.mock.calls.length > 0
    }
    expect(click(1)).toBe(true)
    expect(click(0)).toBe(false)
    // Somewhere else it is someone quick choosing the method: it is not lost.
    expect(click(1, 1_100)).toBe(false)
    c.settle()
    expect(click(1)).toBe(false)
  })

  it('Enter records from the panel, but in a field it only goes to the button', async () => {
    const c = open()
    c.settle()
    await c.press('Enter', 'input')
    expect(c.onCharge).not.toHaveBeenCalled()
    expect(c.button.focus).toHaveBeenCalledOnce()
    await c.press('Enter')
    expect(c.onCharge).toHaveBeenCalledOnce()
  })

  it('Enter held down does nothing, also on the button', async () => {
    const c = open()
    c.settle()
    for (const on of ['page', 'input', 'button'] as const) {
      const e = await c.press('Enter', on, true)
      expect(e.preventDefault).toHaveBeenCalled()
    }
    expect(c.onCharge).not.toHaveBeenCalled()
    expect(c.button.focus).not.toHaveBeenCalled()
  })

  it('Enter on another button is that button’s, and F3 only changes the method', async () => {
    const c = open()
    c.settle()
    const e = await c.press('Enter', 'button')
    expect(e.preventDefault).not.toHaveBeenCalled()
    await c.press('F3')
    expect(c.says()).toContain('en tarjeta crédito')
    expect(c.onCharge).not.toHaveBeenCalled()
  })
})

const lastPayment = (c: ReturnType<typeof open>) => c.onCharge.mock.lastCall?.[0]
const owing = (available: number, more: Record<string, unknown> = {}) => ({
  charging: {
    checkId: null,
    name: 'Mesa 5',
    available,
    initialTip: 0,
    check: null,
    ...more,
  },
})

describe('what is recorded at the edges', () => {
  it.each([
    [20_050, 20_000, -50],
    [20_051, 20_100, 49],
  ])('cash that closes %i rounds to %i and records the adjustment', async (due, cash, adjust) => {
    const c = open(owing(due))
    c.settle()
    expect(c.says().replace(/\D/g, '')).toBe(String(cash))
    await c.tap()
    expect(lastPayment(c)).toMatchObject({
      amount: due,
      tendered: cash,
      change: 0,
      rounding_adjustment: adjust,
      rounding: { multiple: 100, mode: 'nearest_half_down' },
    })
  })

  it('a partial cash payment and a card are never rounded', async () => {
    const partial = open(owing(20_050))
    partial.settle()
    await partial.type('20.050', '10025')
    await partial.tap()
    expect(lastPayment(partial)).toMatchObject({ amount: 10_025, rounding: null })
    expect(lastPayment(partial).tendered).toBe(10_025)

    const card = open(owing(20_050))
    card.settle()
    await card.choose('Tarjeta débito')
    expect(card.says().replace(/\D/g, '')).toBe('20050')
    await card.tap()
    expect(lastPayment(card)).toMatchObject({ amount: 20_050, rounding_adjustment: 0 })
  })

  it('a typed amount above what is owed is cut to it', async () => {
    const c = open(owing(20_000))
    c.settle()
    await c.type('20.000', '999999')
    await c.tap()
    expect(lastPayment(c).amount).toBe(20_000)
  })

  it('a check of a split order: its id and its tip, whole or in part', async () => {
    const id = newId()
    const split = owing(30_000, {
      checkId: id,
      initialTip: null,
      check: { amount: 30_000, suggestedTip: 3_000 },
    })
    const whole = open(split)
    whole.settle()
    await whole.tap()
    expect(lastPayment(whole)).toMatchObject({ check_id: id, amount: 30_000, tip: 3_000 })

    const part = open(split)
    part.settle()
    await part.type('30.000', '10000')
    await part.tap()
    expect(lastPayment(part)).toMatchObject({ check_id: id, amount: 10_000, tip: 1_000 })
  })

  it('a tip typed as a percentage: the button and the payment carry it, capped at 100', async () => {
    const c = open(owing(18_000))
    c.settle()
    await c.choose('%')
    await c.type('', '10')
    const tip = c.says().replace(/\D/g, '')
    await c.tap()
    expect(lastPayment(c).tip).toBeGreaterThan(0)
    expect(Number(tip)).toBe(18_000 + lastPayment(c).tip)
    await c.type('10', '500')
    await c.tap()
    const capped = lastPayment(c).tip
    await c.type('100', '100')
    await c.tap()
    expect(lastPayment(c).tip).toBe(capped)
  })

  it('«Deja el cambio de propina» moves the change to the tip', async () => {
    const c = open(owing(18_000, { initialTip: 500 }))
    c.settle()
    await c.type('18.500', '50000')
    await c.click('Deja el cambio de propina')
    await c.tap()
    expect(lastPayment(c)).toMatchObject({ tip: 32_000, tendered: 50_000, change: 0 })
  })

  it('the terminal chosen is the one recorded and the one remembered', async () => {
    const setItem = vi.fn()
    vi.stubGlobal('localStorage', { getItem: () => null, setItem })
    const redeban = terminal('redeban', 'Redeban')
    const c = open({ cardTerminals: [terminal('bold', 'Bold'), redeban] })
    c.settle()
    await c.choose('Tarjeta débito')
    await c.choose('Redeban')
    expect(c.says()).toContain('en tarjeta débito (Redeban)')
    await c.tap()
    expect(lastPayment(c).cardTerminal.card_terminal_id).toBe(redeban.id)
    expect(setItem).toHaveBeenCalledWith('pos-last-card-terminal', redeban.id)
  })

  it('two terminals of one provider: there is nothing to tell apart on the button', async () => {
    const c = open({ cardTerminals: [terminal('bold', 'Barra'), terminal('bold', 'Salón')] })
    await c.choose('Tarjeta crédito')
    expect(c.says()).toMatch(/en tarjeta crédito$/)
  })

  it('F2 and F4 change the method without recording', async () => {
    const c = open()
    c.settle()
    await c.press('F4')
    expect(c.says()).toContain('en tarjeta débito')
    await c.press('F2')
    expect(c.says()).toContain('en efectivo')
    expect(c.onCharge).not.toHaveBeenCalled()
  })

  it('Enter right after opening, or with money missing, records nothing', async () => {
    const early = open()
    await early.press('Enter')
    expect(early.onCharge).not.toHaveBeenCalled()
    // Not in silence: the next one is on the button, and that one does record.
    expect(early.button.focus).toHaveBeenCalledOnce()
    await early.pressButton()
    expect(early.onCharge).toHaveBeenCalledOnce()

    const short = open()
    short.settle()
    await short.type('63.800', '50000')
    const e = await short.press('Enter', 'input')
    expect(short.button.focus).not.toHaveBeenCalled()
    expect(e.preventDefault).not.toHaveBeenCalled()
    await short.press('Enter')
    expect(short.onCharge).not.toHaveBeenCalled()
  })

  it('a new balance is a new form, with another payment id', () => {
    const panel = (available: number) =>
      CheckoutPanel({
        charging: { checkId: null, name: 'Mesa 5', available, initialTip: 0, check: null },
      } as never) as unknown as { key: string }
    expect(panel(58_000).key).not.toBe(panel(30_000).key)
    expect(panel(58_000).key).toBe(panel(58_000).key)
  })
})

describe('the order behind changes with the panel open', () => {
  /** The order with this panel's payment in it, as the local view has it once it is saved here. */
  const withPayment = (id: string) => ({ ...orderState(), payments: { [id]: { id } } }) as never
  const title = (c: ReturnType<typeof open>) => said(c.m.tree)
  /** The hub did not answer the payment just sent. */
  const held = (c: ReturnType<typeof open>) => ({
    order: withPayment(lastPayment(c).payment_id),
    owed: 0,
    taken: false,
    timedOut: lastPayment(c).payment_id,
  })

  it('saved without an answer: it is not offered again and the change stays in view', async () => {
    const onClose = vi.fn()
    const c = open({ onClose })
    c.settle()
    await c.type('63.800', '70000')
    await c.tap()
    const order = withPayment(lastPayment(c).payment_id)
    await c.now({ taken: true, order, owed: 0 })
    expect(c.says()).toBe('Registrando…')
    await c.now(held(c))
    expect(title(c)).toMatch(/Pago de \$ ?63\.800 en efectivo: guardado, sin confirmar/)
    expect(title(c)).toMatch(/Cambio a entregar ?\$ ?6\.200/)
    expect(c.says()).toBe('Ver la cuenta')
    await c.press('Enter')
    await c.tap()
    expect(c.onCharge).toHaveBeenCalledOnce()
    expect(onClose).toHaveBeenCalledOnce()
  })

  it('what is shown is what was sent, and nothing changes while it is recorded', async () => {
    const c = open()
    c.settle()
    await c.type('63.800', '70000')
    await c.tap()
    const order = withPayment(lastPayment(c).payment_id)
    await c.now({ taken: true, order, owed: 0 })
    expect(all(c.m.tree).find((e) => e.type === 'fieldset')?.props.disabled).toBe(true)
    await c.press('F3')
    await c.now(held(c))
    await c.press('F3')
    expect(title(c)).toMatch(/Pago de \$ ?63\.800 en efectivo/)
    expect(title(c)).toMatch(/Cambio a entregar ?\$ ?6\.200/)
  })

  it('confirmed late, with the panel still open: it says it was recorded', async () => {
    const c = open()
    c.settle()
    await c.tap()
    await c.now(held(c))
    expect(title(c)).toContain('sin confirmar')
    await c.now({ unconfirmed: false })
    expect(title(c)).toMatch(/en efectivo: registrado/)
    expect(title(c)).not.toContain('sin confirmar')
    expect(c.says()).toBe('Ver la cuenta')
  })

  it('another register charged first: while it waits, it is not taken as refused', async () => {
    const c = open()
    c.settle()
    await c.tap()
    // Its payment does not fit in what is owed now, so the order does not count it.
    await c.now({ ...held(c), order: orderState(), owed: 30_000 })
    expect(title(c)).toContain('guardado, sin confirmar')
    expect(c.says()).toBe('Ver la cuenta')
    await c.now({ unconfirmed: false })
    expect(title(c)).toContain('no entró a la cuenta')
  })

  it('refused at once: the button comes back, without saying it was saved', async () => {
    const c = open()
    c.settle()
    await c.tap()
    await c.now({ taken: true, order: withPayment(lastPayment(c).payment_id), owed: 0 })
    await c.now({ taken: false, order: orderState(), owed: 58_000 })
    expect(c.says()).toContain('Registrar')
  })

  it('the same balance with another tax: the suggested tip follows the order', async () => {
    const c = open(owing(20_000, { initialTip: null }))
    c.settle()
    await c.tap()
    const before = lastPayment(c).tip
    const order = orderState()
    const items = Object.fromEntries(
      Object.entries(order.items).map(([id, i]) => [id, { ...i, rate: 0 }]),
    )
    await c.now({ order: { ...order, items } })
    await c.tap()
    expect(lastPayment(c).tip).toBeGreaterThan(before)
  })

  it('refused afterwards: it says so and does not offer it again here', async () => {
    const c = open()
    c.settle()
    await c.type('63.800', '70000')
    await c.tap()
    await c.now(held(c))
    await c.now({ order: orderState(), owed: 58_000, unconfirmed: false })
    expect(title(c)).toMatch(/Pago de \$ ?63\.800 en efectivo: no entró a la cuenta/)
    expect(title(c)).not.toContain('Cambio a entregar')
    expect(c.says()).toBe('Ver la cuenta')
    await c.press('Enter')
    expect(c.onCharge).toHaveBeenCalledOnce()
  })

  it('set aside for review: it says not to charge it again and where it is resolved', async () => {
    const c = open()
    c.settle()
    await c.type('63.800', '70000')
    await c.tap()
    // Even with something else of the order still waiting.
    await c.now({ ...held(c), order: orderState(), owed: 58_000, setAside: true })
    expect(title(c)).toMatch(/Pago de \$ ?63\.800 en efectivo: apartado para revisar/)
    expect(title(c)).toContain('No lo cobres otra vez')
    expect(title(c)).not.toContain('Cambio a entregar')
    expect(c.says()).toBe('Ver la cuenta')
    await c.press('Enter')
    expect(c.onCharge).toHaveBeenCalledOnce()
  })

  it('another amount is owed: it says so, records nothing and offers to charge that', async () => {
    const onRefresh = vi.fn()
    const c = open({ onRefresh })
    c.settle()
    await c.choose('Nequi')
    await c.now({ owed: 30_000 })
    expect(said(c.footer())).toMatch(/ahora faltan \$ ?30\.000/)
    await c.press('Enter')
    expect(c.onCharge).not.toHaveBeenCalled()
    const refresh = all(c.footer()).find((e) => typeof e.props.onClick === 'function') as El
    await c.m.act(() => (refresh.props.onClick as () => void)())
    expect(onRefresh).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ method: 'nequi', tip: { type: 'value', pesos: 5_800 } }),
    )
  })

  it('opened again, it keeps the method, the terminal and «sin propina»', async () => {
    const cardTerminals = [terminal('bold', 'Bold'), terminal('redeban', 'Redeban')]
    const onRefresh = vi.fn()
    const first = open({ cardTerminals, onRefresh })
    await first.choose('Tarjeta débito')
    await first.choose('Redeban')
    await first.choose('Sin propina')
    await first.now({ owed: 30_000 })
    const refresh = all(first.footer()).find((e) => typeof e.props.onClick === 'function') as El
    await first.m.act(() => (refresh.props.onClick as () => void)())
    const chosen = onRefresh.mock.lastCall?.[0]

    const c = open({ ...owing(30_000, { chosen, initialTip: 5_800 }), cardTerminals })
    expect(c.says()).toMatch(/^Registrar \$ ?30\.000 en tarjeta débito \(Redeban\)$/)
  })

  it.each([
    ['below the suggested one of now: it stays', 500],
    ['none: none', 0],
    ['above it: the suggested one, not the tip of the whole bill', 10_000],
  ])('opened again with a tip in pesos, %s', async (_, pesos) => {
    const chosen = {
      method: 'nequi',
      cardTerminal: null,
      tip: { type: 'value', pesos },
      tendered: null,
    }
    const c = open(owing(18_000, { chosen }))
    c.settle()
    await c.tap()
    const suggested = open(owing(18_000, { initialTip: null }))
    suggested.settle()
    await suggested.choose('Nequi')
    await suggested.tap()
    expect(lastPayment(suggested).tip).toBeGreaterThan(500)
    expect(lastPayment(c).tip).toBe(Math.min(pesos, lastPayment(suggested).tip))
  })

  it('a 5 % asked for on the pre-bill is still 5 % of what is left', async () => {
    const onRefresh = vi.fn()
    const c = open({ ...owing(58_000, { initialTip: 2_900, tipPoints: 500 }), onRefresh })
    await c.now({ owed: 18_000 })
    const refresh = all(c.footer()).find((e) => typeof e.props.onClick === 'function') as El
    await c.m.act(() => (refresh.props.onClick as () => void)())
    expect(onRefresh.mock.lastCall?.[0].tip).toEqual({ type: 'percent', points: 500 })
  })

  it('opened again, it keeps the cash that was handed over and a typed percentage', async () => {
    const chosen = {
      method: 'cash',
      cardTerminal: null,
      tip: { type: 'percent', points: 1200 },
      tendered: 100_000,
    }
    const c = open(owing(18_000, { chosen }))
    c.settle()
    // «Otro porcentaje», with its 12 in the field.
    expect(all(c.m.tree).some((e) => e.type === 'input' && e.props.value === '12')).toBe(true)
    await c.tap()
    const paid = lastPayment(c)
    expect(paid.tendered).toBe(100_000)
    expect(paid.change).toBe(100_000 - 18_000 - paid.tip)
  })

  it('voided by another register: it says so, without the change and without charging', async () => {
    const c = open()
    c.settle()
    await c.type('63.800', '70000')
    await c.tap()
    const id = lastPayment(c).payment_id
    await c.now(held(c))
    const order = { ...orderState(), payments: { [id]: { id, voided: true } } }
    await c.now({ order, owed: 58_000 })
    expect(title(c)).toContain('anulado')
    expect(title(c)).not.toContain('Cambio a entregar')
    expect(c.says()).toBe('Ver la cuenta')
  })

  it('the bill was split meanwhile: it does not say that nothing is owed', async () => {
    const c = open()
    await c.now({ owed: null })
    expect(said(c.footer())).toContain('La división de la cuenta cambió')
    expect(said(c.footer())).toContain('Ver la cuenta')
    expect(said(c.footer())).not.toContain('ya no falta nada')
  })

  it('nothing is owed any more: only back to the check', async () => {
    const onClose = vi.fn()
    const c = open({ onClose })
    await c.now({ owed: 0 })
    expect(said(c.footer())).toContain('ya no falta nada por cobrar')
    const back = all(c.footer()).find((e) => typeof e.props.onClick === 'function') as El
    await c.m.act(() => (back.props.onClick as () => void)())
    expect(onClose).toHaveBeenCalledOnce()
  })
})
