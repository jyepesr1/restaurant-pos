import type { OrderState } from '@pos/core'
import type { Catalog } from '@pos/sync'
import { describe, expect, it } from 'vitest'
import {
  changeOf,
  conflictText,
  pendingOf,
  quarantineText,
  type Review,
  type ReviewConflict,
  type ReviewEntry,
  type ReviewQuarantine,
  rejectionText,
  settledLabel,
  settledOf,
  whoAndWhen,
} from './review-text'
import { testCatalog } from './testing'

// «Para revisar» (closing of phase 1): each conflict, event in quarantine and rejection told in
// restaurant words, with what to do. Whatever the stored event carries (a rejected one may not even
// be valid), the text never breaks.

const catalog = testCatalog({
  tables: [{ id: 'M12', zoneId: 'Z', name: '12', x: 0, y: 0, shape: 'square', capacity: 4 }],
} as Partial<Catalog>)
const table = catalog.tables[0]

function order(fields: Partial<OrderState> = {}): OrderState {
  return {
    id: 'O1',
    channel: 'dine_in',
    tableId: 'M12',
    mergedTables: [],
    status: 'open',
    dayNumber: null,
    items: {},
    payments: {},
    ...fields,
  } as unknown as OrderState
}

const entry = (fields: Partial<ReviewEntry> = {}): ReviewEntry => ({
  event_id: 'E1',
  type: 'ItemAdded',
  order_id: 'O1',
  order: order(),
  event: { type: 'ItemAdded', aggregate_type: 'order', data: { name: 'Tagliata', quantity: 2 } },
  user_name: 'Ana',
  device_name: 'Celular de Ana',
  at: '2026-12-18T20:40:00.000Z',
  ...fields,
})

const conflict = (fields: Partial<ReviewConflict> = {}): ReviewConflict => ({
  ...entry(),
  id: 'C1',
  conflict: 'duplicate_table',
  description: 'Dos pedidos abiertos en la misma mesa: únelos en caja',
  unapplied: false,
  reviewed: null,
  ...fields,
})

const quarantined = (fields: Partial<ReviewQuarantine> = {}): ReviewQuarantine => ({
  ...entry(),
  reason: 'revoked_device',
  money: false,
  resolved: null,
  ...fields,
})

describe('changeOf', () => {
  it('names the change, the products and the table', () => {
    expect(changeOf(entry(), catalog)).toBe(`Agregar 2 Tagliata a la Mesa ${table?.name}`)
    expect(changeOf(entry({ type: 'OrderOpened' }), catalog)).toBe(`Abrir la Mesa ${table?.name}`)
  })

  it('a payment with its amount and method', () => {
    const e = entry({
      type: 'PaymentRecorded',
      event: { data: { amount: 40_000, tip: 4_000, rounding_adjustment: 0, method: 'nequi' } },
    })
    expect(changeOf(e, catalog)).toMatch(/^Cobro de \$\s?44\.000 en Nequi de la Mesa/)
  })

  it('an unknown method, a broken event or no order never break it', () => {
    const odd = entry({
      type: 'PaymentRecorded',
      order: null,
      event: { data: { amount: 'mucho', method: 'bitcoin' } },
    })
    expect(changeOf(odd, catalog)).toMatch(/^Cobro de \$\s?0 en un medio de pago del pedido/)
    expect(changeOf(entry({ type: null, event: null, order: null }), null)).toBe(
      'Un cambio de un equipo',
    )
    expect(changeOf(entry({ type: 'ShiftClosed', order: null, event: 'roto' }), null)).toBe(
      'Abrir, contar o cerrar la caja',
    )
    expect(changeOf(entry({ type: 'Inventado' }), catalog)).toBe(
      `Un cambio en la Mesa ${table?.name}`,
    )
  })
})

describe('whoAndWhen', () => {
  it('who, from which device and when; what is missing is left out', () => {
    expect(whoAndWhen(entry())).toMatch(/^Ana · Celular de Ana · \d+ .*dic/)
    expect(whoAndWhen(entry({ user_name: null, device_name: null, at: 'no-es-fecha' }))).toBe('')
  })
})

describe('conflictText', () => {
  it('two orders on one table: join them while it is open', () => {
    const open = conflictText(conflict(), catalog)
    expect(open.why).toContain('misma mesa')
    expect(open.todo).toContain('Juntar con otra mesa')
    const closed = conflictText(conflict({ order: order({ status: 'closed' }) }), catalog)
    expect(closed.todo).toContain('no hay que hacer nada')
  })

  it('saved without applying: says its money does not count and what to do, as the device did', () => {
    const t = conflictText(
      conflict({
        conflict: 'order_closed',
        unapplied: true,
        type: 'PaymentRecorded',
        event: {
          type: 'PaymentRecorded',
          data: {
            payment_id: 'P1',
            amount: 10_000,
            tip: 0,
            rounding_adjustment: 0,
            method: 'cash',
            custom_method_id: null,
          },
        },
      }),
      catalog,
    )
    expect(t.why).toContain('no se aplicó')
    expect(t.why).toContain('dinero no cuenta')
    expect(t.todo).toContain('devuélvelo al cliente')
  })

  it.each([
    ['table_locked', 'Revisa con los dos meseros'],
    ['item_moved', 'No hay que hacer nada'],
    ['price_mismatch', 'antes de cobrar'],
    ['order_closed', 'pedido aparte'],
    ['unknown_table', 'mesa del plano'],
    ['item_not_found', 'Revisa la Mesa'],
  ])('%s says what to do', (type, todo) => {
    expect(conflictText(conflict({ conflict: type }), catalog).todo).toContain(todo)
  })

  it('a second problem in the same conflict is shown too (a price that does not match)', () => {
    const locked = conflictText(
      conflict({
        conflict: 'table_locked',
        description:
          'Un mesero cambió la mesa de otro sin estar al día. Revisa también el precio: Precio $9.000, en la carta $10.000',
      }),
      catalog,
    )
    expect(locked.why).toContain('Revisa también el precio: Precio $9.000, en la carta $10.000.')
    const twice = conflictText(
      conflict({
        description:
          'Dos pedidos abiertos en la misma mesa: únelos en caja. Revisa también el precio: Precio $9.000',
      }),
      catalog,
    )
    expect(twice.why).toMatch(
      /dos pedidos en esa mesa\. Revisa también el precio: Precio \$9\.000\.$/,
    )
    // Alone, nothing is added.
    expect(conflictText(conflict(), catalog).why).toMatch(/en esa mesa\.$/)
  })

  it('an order the PC never took is named by its opening, also put aside', () => {
    const lost = entry({ order: null, opened: { table_id: 'M12', channel: 'dine_in' } })
    expect(changeOf(lost, catalog)).toBe('Agregar 2 Tagliata a la Mesa 12')
    const takeaway = entry({ order: null, opened: { table_id: null, channel: 'takeout' } })
    expect(changeOf(takeaway, catalog)).toBe('Agregar 2 Tagliata al pedido Para llevar')
    expect(changeOf(entry({ order: null, opened: null }), catalog)).toBe(
      'Agregar 2 Tagliata al pedido',
    )
  })

  it('a price mismatch carries what the register PC found', () => {
    const t = conflictText(
      conflict({ conflict: 'price_mismatch', description: 'Precio $9.000, en la carta $10.000' }),
      catalog,
    )
    expect(t.why).toContain('Precio $9.000, en la carta $10.000')
  })
})

describe('quarantineText', () => {
  it('why it was put aside and that it never applied', () => {
    const t = quarantineText(quarantined(), catalog)
    expect(t.why).toContain('equipo que ya se retiró')
    expect(t.why).toContain('no se aplicó')
    expect(t.todo).toContain('descártalo')
    expect(quarantineText(quarantined({ reason: 'unknown_session' }), catalog).why).toContain(
      'reinstalarlo',
    )
    expect(quarantineText(quarantined({ reason: 'otro' }), catalog).why).toContain(
      'no pudo comprobar',
    )
  })

  it('money waits for the register close', () => {
    expect(quarantineText(quarantined({ money: true }), catalog).todo).toContain(
      'al cerrar la caja',
    )
  })

  it('a payment recorded again at the close says it counts, not that it was discarded', () => {
    const accepted = quarantined({
      money: true,
      type: 'PaymentRecorded',
      resolved: { at: 'x', by: 'Carla', resolution: 'accepted' },
    })
    expect(quarantineText(accepted, catalog).why).toContain('ya cuenta en la caja')
    expect(settledLabel({ by: 'Carla', resolution: 'accepted' })).toBe(
      'Registrado en la caja por Carla',
    )
    expect(settledLabel({ by: 'Carla', resolution: 'discarded' })).toBe('Descartado por Carla')
    expect(settledLabel({ by: null, resolution: 'discarded' })).toBe('Descartado')
    const discarded = quarantined({ resolved: { at: 'x', by: null, resolution: 'discarded' } })
    expect(quarantineText(discarded, catalog).why).toContain('Por eso no se aplicó.')
    expect(quarantineText(discarded, catalog).why).not.toContain('ya cuenta')
  })
})

describe('rejectionText', () => {
  it('in words, with a known reason or not', () => {
    const r = { ...entry(), reason: 'table_occupied' }
    expect(rejectionText(r, catalog).why).toBe('No se aceptó: esa mesa ya tiene otro pedido.')
    expect(rejectionText({ ...r, reason: 'raro' }, catalog).why).toContain('raro')
  })

  it('money settled at the register close: what happened, and no «do it again»', () => {
    const r = { ...entry({ type: 'PaymentRecorded' }), reason: 'other_register_shift' }
    expect(rejectionText(r, catalog).todo).toContain('hacerlo otra vez')
    const recorded = rejectionText(
      { ...r, resolved: { at: 'x', by: 'Carla', resolution: 'accepted' } },
      catalog,
    )
    expect(recorded.why).toContain('lo registraron de nuevo: ya cuenta en la caja')
    expect(recorded.todo).toBeNull()
    const discarded = rejectionText(
      { ...r, resolved: { at: 'x', by: 'Carla', resolution: 'discarded' } },
      catalog,
    )
    expect(discarded.why).toContain('lo descartaron: no cuenta')
    expect(discarded.todo).toBeNull()
  })
})

describe('pendingOf and settledOf', () => {
  it('split what waits from what was looked at', () => {
    const review: Review = {
      conflicts: [conflict(), conflict({ id: 'C2', reviewed: { at: 'x', by: 'Ana' } })],
      quarantined: [
        quarantined(),
        quarantined({ event_id: 'E2', resolved: { at: 'x', by: null, resolution: 'discarded' } }),
      ],
      rejected: [],
      pending: 2,
      can_discard: true,
    }
    expect(pendingOf(review).conflicts.map((c) => c.id)).toEqual(['C1'])
    expect(pendingOf(review).quarantined.map((q) => q.event_id)).toEqual(['E1'])
    expect(settledOf(review).conflicts.map((c) => c.id)).toEqual(['C2'])
    expect(settledOf(review).quarantined.map((q) => q.event_id)).toEqual(['E2'])
  })
})
