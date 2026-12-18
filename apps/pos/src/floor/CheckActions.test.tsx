import { newId, type OrderState, type Payment } from '@pos/core'
import type { LocalEvent } from '@pos/sync'
import type { ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { linesOf } from './checks'
import { openOrders } from './projection'
import { inOrder, itemData, local, opening } from './testing'

// Discounts, comps, reopening and refunds on the check (task «Caja y dinero»), rendered on the
// server (no browser): the side panel is drawn in place.

vi.mock('../ui/SidePanel', () => ({
  SidePanel: ({
    title,
    children,
    footer,
  }: {
    title: string
    children: ReactNode
    footer?: ReactNode
  }) => (
    <section>
      <h2>{title}</h2>
      {children}
      {footer}
    </section>
  ),
}))

const {
  DiscountList,
  DiscountPanel,
  discountName,
  discountPermission,
  percentPoints,
  RefundPanel,
  RemoveDiscountPanel,
  ReopenPanel,
  refundable,
} = await import('./CheckActions')
const { WaiterPanel } = await import('./OrderActions')

function orderWith(
  prices: number[],
  more: (id: string, items: string[]) => LocalEvent[] = () => [],
) {
  const id = newId()
  const items = prices.map((p) => itemData({ unit_price: p, name: `Plato ${p}` }))
  const ids = items.map((i) => i.item_id)
  const events = [
    local('OrderOpened', id, opening),
    ...items.map((i) => local('ItemAdded', id, i)),
    ...more(id, ids),
  ] as LocalEvent[]
  const v = openOrders(inOrder(events)).find((p) => p.status.id === id)
  if (!v) throw new Error('no order')
  return { status: v.status as OrderState, ids }
}

const noop = async () => {}

describe('helpers', () => {
  it('percentPoints reads «15» and «12,5»; rejects 0, more than 100 and text', () => {
    expect(percentPoints('15')).toBe(1500)
    expect(percentPoints('12,5')).toBe(1250)
    expect(percentPoints('0,01')).toBe(1)
    expect(percentPoints('100')).toBe(10_000)
    for (const bad of ['0', '100,01', '101', 'abc', '', '1,234'])
      expect(percentPoints(bad)).toBeNull()
  })

  it('discountName and the permission each one asks for', () => {
    expect(discountName({ rule: 'percent', value: 1250 })).toBe('12,5 %')
    expect(discountName({ rule: 'value', value: 5000 })).toContain('5.000')
    expect(discountName({ rule: 'comp', value: 14_900 })).toBe('Cortesía')
    expect(discountPermission('comp')).toBe('comp')
    expect(discountPermission('percent')).toBe('apply_discount')
  })

  it('refundable: what is left of the sale and the tip', () => {
    const p = { amount: 50_000, tip: 5_000, refundedSale: 20_000, refundedTip: 5_000 } as Payment
    expect(refundable(p)).toEqual({ sale: 30_000, tip: 0 })
  })
})

describe('DiscountPanel', () => {
  const panel = (permissions: string[], online = true) => {
    const { status } = orderWith([40_900, 12_900])
    return renderToStaticMarkup(
      <DiscountPanel
        order={status}
        lines={linesOf(status)}
        permissions={permissions}
        online={online}
        onClose={() => {}}
        onApply={noop}
      />,
    )
  }

  it('offers the whole check and each product, percentage, value and comp', () => {
    const html = panel(['apply_discount', 'comp'])
    expect(html).toContain('Dar un descuento')
    expect(html).toContain('A toda la cuenta')
    expect(html).toContain('Plato 40900')
    expect(html).toContain('Porcentaje')
    expect(html).toContain('Cortesía')
    expect(html).toContain('La cortesía es de un producto')
    // Nothing typed yet: the button says what is missing.
    expect(html).toContain('Escribe el valor')
  })

  it('without the permission: the supervisor PIN instead of the button', () => {
    const html = panel(['take_order'])
    expect(html).not.toContain('Escribe el valor</button>')
    expect(html).toContain('Escribe el valor y el motivo; después, el PIN de quien autoriza.')
  })

  it('offline without the permission: it says the PIN needs the connection', () => {
    expect(panel(['take_order'], false)).toContain('Hace falta conexión con la caja')
  })
})

describe('DiscountPanel: what changed under it', () => {
  it('quick percentages are offered; a rounding mode goes into the preview', () => {
    const { status } = orderWith([12_950])
    const html = renderToStaticMarkup(
      <DiscountPanel
        order={status}
        lines={linesOf(status)}
        permissions={['apply_discount']}
        online={false}
        roundingMode="half_even"
        onClose={() => {}}
        onApply={noop}
      />,
    )
    for (const q of ['5 %', '10 %', '15 %']) expect(html).toContain(q)
    // Offline with the permission: it says why the button waits.
    expect(html).toContain('Sin conexión con el PC de caja')
  })
})

describe('DiscountList', () => {
  it('lists each discount with its reason and «Quitar»; a joined product is outside it', () => {
    const discount = newId()
    const { status, ids } = orderWith([100_000], (id, items) => [
      local(
        'DiscountApplied',
        id,
        {
          discount_id: discount,
          scope: 'order',
          rule: 'percent',
          value: 1000,
          unit_count: null,
          amounts: [{ item_id: items[0] as string, amount: 10_000 }],
        },
        'confirmed',
        { reason: 'Cliente frecuente' },
      ),
      local('ItemAdded', id, itemData({ unit_price: 50_000, name: 'Llegó después' })),
    ])
    const html = renderToStaticMarkup(
      <DiscountList
        order={status}
        lines={linesOf(status)}
        canChange
        online
        taken={false}
        onRemove={() => {}}
        onReapply={() => {}}
      />,
    )
    expect(ids).toHaveLength(1)
    expect(html).toContain('10 % · Toda la cuenta')
    expect(html).toContain('Cliente frecuente')
    expect(html).toContain('Quitar')
    expect(html).toContain('No cubre 1 producto que llegó después: Llegó después.')
    expect(html).toContain('Reaplicar 10 % sobre todo')
  })

  it('without «Dar descuentos» there is no reapply button, but it says how', () => {
    const discount = newId()
    const { status } = orderWith([100_000], (id, items) => [
      local(
        'DiscountApplied',
        id,
        {
          discount_id: discount,
          scope: 'order',
          rule: 'percent',
          value: 1000,
          unit_count: null,
          amounts: [{ item_id: items[0] as string, amount: 10_000 }],
        },
        'confirmed',
        { reason: 'Cliente frecuente' },
      ),
      local('ItemAdded', id, itemData({ unit_price: 50_000, name: 'Llegó después' })),
    ])
    const html = renderToStaticMarkup(
      <DiscountList
        order={status}
        lines={linesOf(status)}
        canChange
        canReapply={false}
        online
        taken={false}
        onRemove={() => {}}
        onReapply={() => {}}
      />,
    )
    expect(html).not.toContain('Reaplicar 10 %')
    expect(html).toContain('quítalo y dalo otra vez con el PIN')
  })

  it('without discounts nothing is drawn', () => {
    const { status } = orderWith([1_000])
    expect(
      renderToStaticMarkup(
        <DiscountList
          order={status}
          lines={linesOf(status)}
          canChange
          online
          taken={false}
          onRemove={() => {}}
          onReapply={() => {}}
        />,
      ),
    ).toBe('')
  })
})

describe('RemoveDiscountPanel, ReopenPanel and RefundPanel', () => {
  it('removing a comp without the permission asks for the PIN', () => {
    const html = renderToStaticMarkup(
      <RemoveDiscountPanel
        discount={{
          id: 'D',
          scope: 'item',
          rule: 'comp',
          value: 14_900,
          amounts: { I: 14_900 },
          reason: 'Cumpleaños',
        }}
        withPermission={false}
        online
        onClose={() => {}}
        onRemove={noop}
      />,
    )
    expect(html).toContain('Quitar la cortesía')
    expect(html).toContain('PIN')
  })

  it('reopening says what it is for and asks for the reason', () => {
    const html = renderToStaticMarkup(
      <ReopenPanel title="Mesa 4" taken={false} onClose={() => {}} onReopen={() => {}} />,
    )
    expect(html).toContain('Reabrir la cuenta de la mesa 4')
    expect(html).toContain('Corregir un pago')
    expect(html).toContain('Elige el motivo')
  })

  it('a refund goes by the same method and says what is left', () => {
    const payment = {
      id: 'P',
      checkId: null,
      registerShiftId: 'S',
      method: 'nequi',
      customMethodId: null,
      amount: 40_000,
      tip: 4_000,
      roundingAdjustment: 0,
      voided: false,
      refundedSale: 0,
      refundedTip: 0,
      refundIds: [],
    } satisfies Payment
    const html = renderToStaticMarkup(
      <RefundPanel
        payment={payment}
        methodName="Nequi"
        taken={false}
        onClose={() => {}}
        onRefund={() => {}}
      />,
    )
    expect(html).toContain('Devolver dinero')
    expect(html).toContain('por el mismo medio del pago (Nequi)')
    expect(html).toContain('De la propina')
    expect(html).toContain('Escribe cuánto')
  })
})

describe('WaiterPanel', () => {
  const staff = [
    { id: 'A', name: 'Ana' },
    { id: 'B', name: 'Beto' },
    { id: 'C', name: 'Carla' },
  ]
  it('offers everyone but who serves it now; without permission, the PIN', () => {
    const html = renderToStaticMarkup(
      <WaiterPanel
        table="Mesa 5"
        current="A"
        staff={staff}
        withPermission={false}
        online
        onClose={() => {}}
        onAssign={noop}
      />,
    )
    expect(html).toContain('Pasar la mesa 5 a otro mesero')
    expect(html).toContain('Hoy la atiende Ana')
    expect(html).toContain('Beto')
    expect(html).toContain('Carla')
    expect(html).not.toContain('>Ana<')
    expect(html).toContain('Elige el mesero y después pásale el celular al supervisor')
  })

  it('with the permission (the cashier): the button, no PIN', () => {
    const html = renderToStaticMarkup(
      <WaiterPanel
        table="Mesa 5"
        current="A"
        staff={staff}
        withPermission
        online
        onClose={() => {}}
        onAssign={noop}
      />,
    )
    expect(html).toContain('Elige el mesero')
    expect(html).not.toContain('PIN')
  })
})
