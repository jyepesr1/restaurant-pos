import { describe, expect, it } from 'vitest'
import {
  ambiguousQuantity,
  formatQuantity,
  isBaseUnit,
  quantityText,
  readQuantity,
} from './quantities'

describe('quantities in thousandths', () => {
  it('reads what the person types', () => {
    for (const [text, value] of [
      ['250', 250_000],
      ['1.500', 1_500_000],
      ['1.234,5', 1_234_500],
      ['0,25', 250],
      ['0.25', 250],
      ['0,001', 1],
      ['1.25', 1250],
      ['0.500', 500],
      [' 12,125 ', 12_125],
      ['-3,5', -3500],
      ['−3', -3000],
      ['0', 0],
      ['-0', 0],
    ] as const)
      expect(readQuantity(text), text).toBe(value)
  })

  it('refuses what is not a quantity', () => {
    for (const text of [
      '',
      'kilo',
      '1,2345',
      '1.2345',
      '1,2,3',
      '1.23.456',
      '1e3',
      '9999999999',
      ',',
    ])
      expect(readQuantity(text), text).toBeNull()
  })

  it('shows them in Spanish, without trailing zeros', () => {
    expect(formatQuantity(1_234_500)).toBe('1.234,5')
    expect(formatQuantity(1_000_000_000)).toBe('1.000.000')
    expect(formatQuantity(-1)).toBe('−0,001')
    expect(quantityText(1000, 'unit')).toBe('1 unidad')
    expect(quantityText(2500, 'unit')).toBe('2,5 unidades')
    expect(quantityText(-250_000, 'g')).toBe('−250 g')
    expect(quantityText(0, 'ml')).toBe('0 ml')
  })

  it('what it shows can be typed back', () => {
    for (const q of [1, 999, 1000, 1001, 123_456, 98_765_432, -45_600])
      expect(readQuantity(formatQuantity(q))).toBe(q)
  })

  it('by the kilo, «1.250» may be a thousand and a quarter or one and a quarter: it is asked', () => {
    expect(ambiguousQuantity('1.250')).toEqual({ thousands: 1_250_000, decimal: 1250 })
    expect(ambiguousQuantity(' 12.500 ')).toEqual({ thousands: 12_500_000, decimal: 12_500 })
    for (const clear of ['1,250', '1250', '1.25', '0.250', '1.250.000', '1.250,5', '12', '', 'x'])
      expect(ambiguousQuantity(clear), clear).toBeNull()
  })

  it('knows its units', () => {
    expect(isBaseUnit('ml')).toBe(true)
    expect(isBaseUnit('kg')).toBe(false)
  })
})
