import { newId, PaymentMethod } from '@pos/core'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { Option } from '../ui/Options'
import { ThemeChoice } from '../ui/ThemeChoice'
import { textOf, walk } from './hook-runtime'
import { ProductGrid } from './OrderMenu'
import type { CatalogProduct } from './order'

// The controls the single look redrew (ADR-024): the product cards with their «−» and «+», how it
// is paid (tiles with an icon) and the light or dark choice.

vi.mock('../ui/theme', () => ({
  useTheme: () => ({ theme: 'dark', dark: true, select: () => {} }),
}))

type El = { type: unknown; props: Record<string, unknown> }
const all = (tree: unknown) => [...walk(tree)] as El[]

const product = (over: Partial<CatalogProduct> = {}) =>
  ({
    id: newId(),
    name: 'Limonada',
    description: null,
    price: 9000,
    favorite: false,
    photo: null,
    variants: [],
    groups: [],
    ...over,
  }) as unknown as CatalogProduct

const tapProduct = vi.fn()
const takeOne = vi.fn()
beforeEach(() => {
  tapProduct.mockClear()
  takeOne.mockClear()
})

const grid = (
  p: CatalogProduct,
  over: Partial<Parameters<typeof ProductGrid>[0]> = {},
  quantity = 0,
) =>
  ProductGrid({
    list: [p],
    searchQuery: '',
    disabled: false,
    marking: false,
    quantityInOrder: () => quantity,
    soldOut: () => false,
    iconOfProduct: new Map(),
    tapProduct,
    takeOne,
    ...over,
  })

const steps = (tree: unknown) => all(tree).filter((e) => e.props.icon && e.props.label)

describe('the product card', () => {
  it('«−» is off at zero and the card says the price', () => {
    const [minus, more] = steps(grid(product()))
    expect(minus?.props).toMatchObject({ label: 'Uno menos de Limonada', disabled: true })
    expect(more?.props).toMatchObject({ label: 'Agregar Limonada', disabled: false, main: false })
  })

  it('with some in the order, «−» takes one back and «+» adds one', () => {
    const p = product()
    const [minus, more] = steps(grid(p, {}, 3))
    expect(minus?.props.disabled).toBe(false)
    ;(minus?.props.onClick as (() => void) | undefined)?.()
    ;(more?.props.onClick as (() => void) | undefined)?.()
    expect(takeOne.mock.calls).toEqual([[p]])
    expect(tapProduct.mock.calls).toEqual([[p]])
    expect(textOf(grid(p, {}, 3))).toContain('3')
  })

  it('with variants says «desde» the cheapest', () => {
    const p = product({
      price: 0,
      variants: [
        { id: 'v1', name: 'Grande', price: 15000 },
        { id: 'v2', name: 'Pequeña', price: 11000 },
      ] as unknown as CatalogProduct['variants'],
    })
    expect(textOf(grid(p)).replace(/\s/g, ' ')).toMatch(/desde \$ ?11\.000/)
  })

  it('sold out has no «−» or «+» and says so in words', () => {
    const tree = grid(product(), { soldOut: () => true }, 2)
    expect(steps(tree)).toEqual([])
    expect(textOf(tree)).toContain('Agotado')
    // They still count in the order's total.
    expect(textOf(tree)).toContain('×2')
    const main = all(tree).find((e) => e.type === 'button')
    expect(main?.props['aria-label']).toBe('Limonada, agotado, 2 en el pedido')
  })

  it('marking sold-out items hides «−» and «+», and the card still taps', () => {
    const p = product()
    const tree = grid(p, { marking: true }, 1)
    expect(steps(tree)).toEqual([])
    const main = all(tree).find((e) => e.type === 'button')
    ;(main?.props.onClick as (() => void) | undefined)?.()
    expect(tapProduct).toHaveBeenCalledWith(p)
  })

  it('until the orders are read nothing adds or takes back', () => {
    const tree = grid(product(), { disabled: true }, 1)
    expect(steps(tree).map((e) => e.props.disabled)).toEqual([true, true])
  })
})

describe('how it is paid', () => {
  it('a tile says its state without color alone and keeps its icon', () => {
    const on = renderToStaticMarkup(
      <Option shape="tile" icon="card" radio selected onChoose={() => {}}>
        Crédito
      </Option>,
    )
    expect(on).toContain('role="radio"')
    expect(on).toContain('aria-checked="true"')
    // The ✓ and the method's own icon.
    expect(on.match(/<svg/g)).toHaveLength(2)
    const off = renderToStaticMarkup(
      <Option shape="tile" icon="card" selected={false} onChoose={() => {}}>
        Crédito
      </Option>,
    )
    expect(off).toContain('aria-pressed="false"')
    expect(off.match(/<svg/g)).toHaveLength(1)
  })

  it('every payment method, the restaurant’s own too, has an icon', async () => {
    vi.resetModules()
    const { hooks } = await import('./hook-runtime')
    vi.doMock('react', async () => ({
      ...(await vi.importActual<object>('react')),
      ...hooks,
    }))
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {} })
    vi.stubGlobal('window', { addEventListener: () => {}, removeEventListener: () => {} })
    const { CheckoutPanel } = await import('./Checkout')
    const { mount } = await import('./hook-runtime')
    const { Option: Tile } = await import('../ui/Options')
    const { orderState } = await import('./single-look.order-state')
    const custom = { id: newId(), name: 'Bonos Sodexo de almuerzo', active: true }
    const methods = PaymentMethod.options.filter((m) => m !== 'other')
    const panel = CheckoutPanel({
      charging: {
        checkId: newId(),
        name: 'Cuenta',
        available: 20000,
        initialTip: 0,
        check: null,
      } as never,
      order: orderState(),
      owed: 20000,
      onRefresh: () => {},
      unconfirmed: false,
      timedOut: null,
      setAside: false,
      rules: {
        paymentMethods: methods,
        customMethods: [custom],
        checkoutOrder: [],
        suggestedTip: 1000,
        cashRounding: 100,
        cashRoundingMode: 'nearest_half_down',
        roundingMode: 'half_up',
      } as never,
      cardTerminals: [],
      taken: false,
      onClose: () => {},
      onCharge: () => {},
    }) as unknown as { type: (p: unknown) => unknown; props: unknown }
    const form = mount(() => panel.type(panel.props))
    const tiles = all(form.tree).filter((e) => e.type === Tile && e.props.shape === 'tile')
    const icons = Object.fromEntries(tiles.map((t) => [textOf(t.props.children), t.props.icon]))
    expect(tiles.length).toBeGreaterThanOrEqual(methods.length + 1)
    expect(tiles.filter((t) => !t.props.icon)).toEqual([])
    expect(icons.Efectivo).toBe('bill')
    expect(icons['Bonos Sodexo de almuerzo']).toBe('receipt')
    vi.doUnmock('react')
    vi.unstubAllGlobals()
  })
})

describe('light, dark or as the device', () => {
  it('is a single choice of three with the current one checked', () => {
    const html = renderToStaticMarkup(<ThemeChoice />)
    expect(html).toContain('role="radiogroup"')
    expect(html.match(/role="radio"/g)).toHaveLength(3)
    expect(html.match(/aria-checked="true"/g)).toHaveLength(1)
    expect(html).toMatch(/aria-checked="true"[^>]*>.*?Oscuro/)
  })
})
