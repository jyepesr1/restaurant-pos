import { newId } from '@pos/core'
import { describe, expect, it } from 'vitest'
import type { EarlierClose, HeldPayment, RegisterConfig } from './engine'
import {
  cardEntered,
  cardProviders,
  cardReport,
  clearCountDraft,
  closedChecksOfShift,
  earlierCard,
  earlierOfToday,
  heldPaymentText,
  loadCountDraft,
  moved,
  orderedMethods,
  providerKey,
  saveCountDraft,
} from './register-cash'
import { inOrder, itemData, local, opening, testCatalog } from './testing'

// What the register screen computes beyond the reconciliation (task «Caja y dinero»).

const pesos = (n: number) => `$${n.toLocaleString('es-CO')}`

const close = (
  others: EarlierClose['others'],
  fields: Partial<EarlierClose> = {},
): EarlierClose => ({
  shift_id: newId(),
  register_id: newId(),
  closed_at: '2026-10-24T18:00:00.000Z',
  others,
  ...fields,
})
const card = (reported: number, providers?: { provider: string; reported: number }[]) => ({
  method: 'card',
  custom_method_id: null,
  reported,
  ...(providers ? { providers } : {}),
})

describe('the card terminal close: providers and earlier shifts of the day', () => {
  it('the providers of the card terminals, once each, an unknown one as «other»', () => {
    const catalog = testCatalog({
      cardTerminals: [
        { id: '1', name: 'Bold 1', provider: 'bold' },
        { id: '2', name: 'Bold 2', provider: 'bold' },
        { id: '3', name: 'Redeban', provider: 'redeban' },
        { id: '4', name: 'Viejo' },
        { id: '5', name: 'Raro', provider: 'nuevo' },
      ],
    })
    expect(cardProviders(catalog)).toEqual(['bold', 'redeban', 'other'])
    expect(cardProviders(null)).toEqual([])
  })

  it('a single provider and the first shift of the day: what is typed', () => {
    expect(cardReport({ 'card:': '120.000' }, ['bold'], [], 'card:')).toEqual({
      typed: 120_000,
      before: 0,
      reported: 120_000,
    })
  })

  it('the second shift of the day subtracts what earlier shifts reported of the card', () => {
    const earlier = [close([card(80_000)]), close([card(-5_000), card(0)])]
    expect(earlierCard(earlier)).toEqual({ total: 75_000, byProvider: {}, unsplit: 75_000 })
    expect(cardReport({ 'card:': '200.000' }, ['bold'], earlier, 'card:')).toEqual({
      typed: 200_000,
      before: 75_000,
      reported: 125_000,
    })
  })

  it('several providers: one field each, the card is the sum and carries the breakdown', () => {
    const reports = { [providerKey('bold')]: '100.000', [providerKey('redeban')]: '-2.000' }
    const r = cardReport(reports, ['bold', 'redeban'], [])
    expect(r).toEqual({
      typed: 98_000,
      before: 0,
      reported: 98_000,
      providers: [
        { provider: 'bold', reported: 100_000 },
        { provider: 'redeban', reported: -2_000 },
      ],
    })
    // The breakdown always adds up to what is reported (the core schema requires it).
    expect(r.providers?.reduce((a, p) => a + p.reported, 0)).toBe(r.reported)
  })

  it('several providers and earlier shifts: each provider subtracts its own', () => {
    const earlier = [
      close([
        card(50_000, [
          { provider: 'bold', reported: 30_000 },
          { provider: 'redeban', reported: 20_000 },
        ]),
      ]),
    ]
    const r = cardReport(
      { [providerKey('bold')]: '70.000', [providerKey('redeban')]: '20.000' },
      ['bold', 'redeban'],
      earlier,
    )
    // Bold closes by day (70.000 − 30.000); Redeban by batch: its 20.000 are this shift's.
    expect(r.reported).toBe(60_000)
    expect(r.providers).toEqual([
      { provider: 'bold', reported: 40_000 },
      { provider: 'redeban', reported: 20_000 },
    ])
  })

  it('an earlier close without breakdown cannot be attributed among providers: not subtracted', () => {
    const r = cardReport(
      { [providerKey('bold')]: '70.000', [providerKey('redeban')]: '20.000' },
      ['bold', 'redeban'],
      [close([card(10_000)])],
    )
    expect(r).toEqual({
      typed: 90_000,
      before: 0,
      reported: 90_000,
      providers: [
        { provider: 'bold', reported: 70_000 },
        { provider: 'redeban', reported: 20_000 },
      ],
    })
  })

  it('a batch close (Redeban) is the shift as typed: nothing is subtracted', () => {
    expect(cardReport({ c: '70.000' }, ['redeban'], [close([card(50_000)])], 'c')).toEqual({
      typed: 70_000,
      before: 0,
      reported: 70_000,
    })
  })

  it('what goes after a decimal comma is not pesos', () => {
    expect(cardReport({ c: '125.000,00' }, ['bold'], [], 'c').reported).toBe(125_000)
  })

  it('only the closes of the same calendar date share the Bold day', () => {
    const at = (closed_at: string) => ({ ...close([card(1)]), closed_at })
    const list = [at('2026-12-18T22:00:00.000Z'), at('2026-12-19T04:30:00.000Z')]
    // Both closes are of the 18th in Bogotá (5:00 p. m. and 11:30 p. m.). At 1:30 a. m. of the 19th
    // (06:30Z) Bold's day is new: nothing is subtracted; at 8:00 p. m. of the 18th, both are.
    expect(earlierOfToday(list, '2026-12-19T06:30:00.000Z')).toEqual([])
    expect(earlierOfToday(list, '2026-12-19T01:00:00.000Z')).toHaveLength(2)
  })

  it('the card is entered when every provider field has something (empty is not 0)', () => {
    expect(cardEntered({ 'card:': '0' }, ['bold'], 'card:')).toBe(true)
    expect(cardEntered({}, ['bold'], 'card:')).toBe(false)
    expect(cardEntered({ [providerKey('bold')]: '1' }, ['bold', 'redeban'])).toBe(false)
    expect(
      cardEntered({ [providerKey('bold')]: '1', [providerKey('redeban')]: '0' }, [
        'bold',
        'redeban',
      ]),
    ).toBe(true)
  })
})

describe('the count draft', () => {
  const memory = () => {
    const data = new Map<string, string>()
    return {
      data,
      getItem: (k: string) => data.get(k) ?? null,
      setItem: (k: string, v: string) => void data.set(k, v),
      removeItem: (k: string) => void data.delete(k),
    }
  }

  it('what was typed survives (a reload, another screen) and is per shift', () => {
    const storage = memory()
    saveCountDraft('S1', { quantities: { bill50000: 3 }, reports: { 'card:': '120.000' } }, storage)
    expect(loadCountDraft('S1', storage)).toEqual({
      quantities: { bill50000: 3 },
      reports: { 'card:': '120.000' },
    })
    expect(loadCountDraft('S2', storage)).toBeNull()
    clearCountDraft('S1', storage)
    expect(loadCountDraft('S1', storage)).toBeNull()
  })

  it('with nothing typed it is cleared; something unreadable is ignored', () => {
    const storage = memory()
    saveCountDraft('S1', { quantities: { bill50000: 1 }, reports: {} }, storage)
    saveCountDraft('S1', { quantities: { bill50000: 0 }, reports: { 'card:': ' ' } }, storage)
    expect(storage.data.size).toBe(0)
    storage.setItem('faro.cash-count-draft.S1', '{nope')
    expect(loadCountDraft('S1', storage)).toBeNull()
    storage.setItem(
      'faro.cash-count-draft.S1',
      JSON.stringify({ quantities: { a: -1, b: 1.5, c: 2 }, reports: { x: 5, y: '1' } }),
    )
    expect(loadCountDraft('S1', storage)).toEqual({ quantities: { c: 2 }, reports: { y: '1' } })
  })

  it('without storage it does not fail', () => {
    expect(() => saveCountDraft('S1', { quantities: { a: 1 }, reports: {} }, null)).not.toThrow()
    expect(loadCountDraft('S1', null)).toBeNull()
  })
})

describe('the closed checks of the shift', () => {
  const SHIFT = newId()
  const pay = (order: string, amount: number, shift = SHIFT, time?: string) =>
    local(
      'PaymentRecorded',
      order,
      {
        payment_id: newId(),
        check_id: null,
        register_shift_id: shift,
        method: 'cash',
        amount,
        tip: 0,
        tendered: amount,
        change: 0,
        rounding_adjustment: 0,
        rounding: null,
        cardTerminal: null,
        charge_reference: null,
      },
      'confirmed',
      time ? { hub_estimated_time: time, device_time: time } : {},
    )
  // The hub's time (when it received it) is what the order keeps as its close.
  const closedAtTime = (l: ReturnType<typeof local>, at: string) => ({
    ...l,
    event: { ...l.event, received_at: at, hub_estimated_time: at, device_time: at },
  })
  const order = (price: number, closedAt: string, shift = SHIFT, closes = true) => {
    const id = newId()
    return [
      local('OrderOpened', id, { ...opening, table_id: 'T1' }),
      local('ItemAdded', id, itemData({ unit_price: price }) as never),
      pay(id, price, shift),
      ...(closes ? [closedAtTime(local('OrderClosed', id, {}), closedAt)] : []),
    ]
  }

  it('lists the closed ones with a payment of the shift, newest first, with their total', () => {
    const early = order(20_000, '2026-10-24T16:00:00.000Z')
    const late = order(30_000, '2026-10-24T17:00:00.000Z')
    const stillOpen = order(10_000, '', SHIFT, false)
    const otherShift = order(40_000, '2026-10-24T17:30:00.000Z', newId())
    const list = closedChecksOfShift(
      inOrder([...early, ...late, ...stillOpen, ...otherShift]),
      SHIFT,
    )
    expect(list.map((c) => c.total)).toEqual([30_000, 20_000])
    expect(list[0]).toMatchObject({ tableId: 'T1', mergedTables: [] })
    expect(list[0]?.orderId).toBe(late[0]?.event.aggregate_id)
  })

  it('at most `limit`; without payments in the shift, nothing', () => {
    const many = Array.from({ length: 5 }, (_, i) =>
      order(1_000 + i, `2026-10-24T1${i}:00:00.000Z`),
    ).flat()
    expect(closedChecksOfShift(inOrder(many), SHIFT, 3)).toHaveLength(3)
    expect(closedChecksOfShift(inOrder(many), newId())).toEqual([])
  })
})

describe('held payments in words', () => {
  const held = (fields: Partial<HeldPayment>): HeldPayment => ({
    event_id: newId(),
    kind: 'quarantined',
    type: 'PaymentRecorded',
    order_id: newId(),
    shift_id: 'S1',
    method: 'cash',
    amount: 40_000,
    tip: 2_000,
    reason: 'revoked_device',
    received_at: '2026-10-24T18:00:00.000Z',
    ...fields,
  })

  it('says what it is, the method, the money with tip and why', () => {
    expect(heldPaymentText(held({}), pesos)).toBe(
      'Pago · Efectivo · $42.000 · en revisión (el equipo fue retirado)',
    )
    expect(
      heldPaymentText(
        held({ kind: 'rejected', type: 'RefundRecorded', method: 'nequi', tip: 0, reason: 'x' }),
        pesos,
      ),
    ).toBe('Devolución · Nequi · $40.000 · rechazado')
    expect(heldPaymentText(held({ method: null, type: 'PaymentVoided' }), pesos)).toContain(
      'Anulación de pago · $42.000',
    )
  })
})

describe('the order of the methods at checkout', () => {
  const config = (fields: Partial<RegisterConfig> = {}): RegisterConfig => ({
    payment_methods: ['cash', 'card', 'nequi'],
    suggested_tip: 1000,
    custom_methods: [
      { id: 'SODEXO', name: 'Sodexo', active: true },
      { id: 'OLD', name: 'Viejo', active: false },
    ],
    cardTerminals: [],
    ...fields,
  })

  it('without an order: the enabled ones, then the active custom ones', () => {
    expect(orderedMethods(config()).map((m) => m.key)).toEqual(['cash', 'card', 'nequi', 'SODEXO'])
    expect(orderedMethods(config())[1]?.name).toBe('Tarjeta crédito y débito')
  })

  it('with an order: as chosen, and what is missing from it goes after', () => {
    expect(
      orderedMethods(config({ checkout_order: ['nequi', 'SODEXO', 'gone'] })).map((m) => m.key),
    ).toEqual(['nequi', 'SODEXO', 'cash', 'card'])
  })

  it('moving one up or down; at the ends it stays', () => {
    expect(moved(['a', 'b', 'c'], 2, -1)).toEqual(['a', 'c', 'b'])
    expect(moved(['a', 'b', 'c'], 0, 1)).toEqual(['b', 'a', 'c'])
    expect(moved(['a', 'b', 'c'], 0, -1)).toEqual(['a', 'b', 'c'])
    expect(moved(['a', 'b', 'c'], 2, 1)).toEqual(['a', 'b', 'c'])
  })
})
