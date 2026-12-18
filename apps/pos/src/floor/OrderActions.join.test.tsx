import type { ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { JoinOption } from './OrderActions'

// The «Juntar con otra mesa» panel (owner, 10-nov-2026), rendered on the server (no browser): the
// side panel is drawn in place, since a portal needs a document.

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

const { JoinOrdersPanel, OrderActionsPanel } = await import('./OrderActions')

const option = (fields: Partial<JoinOption> = {}): JoinOption => ({
  orderId: 'A',
  label: 'Mesa 5',
  waiter: 'Ana',
  units: 3,
  total: 120_000,
  notes: null,
  changes: 0,
  block: null,
  zone: null,
  ...fields,
})

const panel = (options: JoinOption[], online = true) =>
  renderToStaticMarkup(
    <JoinOrdersPanel
      online={online}
      here="Mesa 3"
      options={options}
      onClose={() => {}}
      onJoin={async () => {}}
    />,
  )

describe('JoinOrdersPanel', () => {
  it('lists the occupied tables with waiter, products, total and note', () => {
    const html = panel([
      option(),
      option({ orderId: 'B', label: 'Mesa 6', waiter: null, units: 1, notes: 'sin gluten' }),
    ])
    expect(html).toContain('Juntar con otra mesa')
    expect(html).toContain('pasa a esta cuenta, en la mesa 3')
    expect(html).toContain('Mesa 5 · Ana')
    expect(html).toContain('3 productos')
    expect(html).toMatch(/120\.000/)
    expect(html).toContain('1 producto · ')
    expect(html).toContain('Nota: sin gluten')
    expect(html).toContain('la pantalla de cocina lo muestra en esta mesa, sin papel')
  })

  it('nothing chosen yet: the button asks for the table and is disabled', () => {
    const html = panel([option()])
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Elige la mesa<\/button>/)
    expect(html).not.toContain('Sí, juntarlas')
  })

  it('without another occupied table, it says so', () => {
    expect(panel([])).toContain('No hay otra mesa ocupada.')
  })

  it('offline: it explains why and does not let join', () => {
    const html = panel([option()], false)
    expect(html).toContain('Sin conexión con la caja: para juntar cuentas')
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Sin conexión<\/button>/)
  })
})

describe('JoinOrdersPanel: what cannot be joined, and empty tables', () => {
  it('a blocked table shows why without tapping it, and cannot be chosen', () => {
    const block = 'La mesa 5 ya tiene pagos: cóbrala aparte en caja, o anula el pago allá'
    const html = panel([option({ block })])
    expect(html).toContain(block)
    const card = html.match(/<button[^>]*aria-describedby="join-block-A"[^>]*>/)?.[0]
    expect(card).toContain('disabled=""')
    expect(html).toContain('id="join-block-A"')
    expect(html).toContain('No hay mesa para juntar')
  })

  it('a table opened with no products says so instead of «0 productos · $0»', () => {
    const html = panel([option({ units: 0, total: 0 })])
    expect(html).toContain('Sin productos')
    expect(html).not.toContain('0 productos')
  })
})

describe('JoinOrdersPanel: a table with changes waiting for «Enviar»', () => {
  it('can be chosen, and says its changes go out when joining', () => {
    const html = panel([option({ changes: 2 })])
    expect(html).toContain('2 cambios sin enviar (salen al juntar)')
    expect(html).not.toMatch(/<button[^>]*aria-describedby="join-block-A"/)
  })
})

describe('OrderActionsPanel: «Juntar con otra mesa»', () => {
  const actions = (withTable: boolean, withOrder: boolean) =>
    renderToStaticMarkup(
      <OrderActionsPanel
        withTable={withTable}
        withOrder={withOrder}
        onClose={() => {}}
        onChoose={() => {}}
      />,
    )

  it('shows with a table and an order', () => {
    expect(actions(true, true)).toContain('Juntar con otra mesa')
  })

  it('not without an order yet, nor for an order without a table', () => {
    expect(actions(true, false)).not.toContain('Juntar con otra mesa')
    expect(actions(false, true)).not.toContain('Juntar con otra mesa')
  })
})

describe('closing of phase 1: the join list and its option', () => {
  it('groups the occupied tables by zone when there is more than one', () => {
    const html = renderToStaticMarkup(
      <JoinOrdersPanel
        online
        here="Mesa 3"
        options={[
          option({ orderId: 'A', label: 'Mesa 5', zone: 'Salón' }),
          option({ orderId: 'B', label: 'Mesa 20', zone: 'Terraza' }),
        ]}
        onClose={() => {}}
        onJoin={async () => {}}
      />,
    )
    expect(html).toContain('Mesas ocupadas de Salón')
    expect(html).toContain('Mesas ocupadas de Terraza')
    expect(html.indexOf('Mesa 5')).toBeLessThan(html.indexOf('Mesa 20'))
  })

  it('without another occupied table, «Juntar con otra mesa» does not show', () => {
    const html = (canJoin: boolean) =>
      renderToStaticMarkup(
        <OrderActionsPanel
          withTable
          withOrder
          canJoin={canJoin}
          onClose={() => {}}
          onChoose={() => {}}
        />,
      )
    expect(html(false)).not.toContain('Juntar con otra mesa')
    expect(html(true)).toContain('Juntar con otra mesa')
  })
})
