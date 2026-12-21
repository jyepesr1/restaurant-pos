import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import {
  DEFAULT_VARIANCE_THRESHOLD,
  fullConfig,
  MAX_SUGGESTED_TIP,
  MAX_VARIANCE_THRESHOLD,
  percentText,
  RestaurantConfig,
  SUGGESTED_TIP_OPTIONS,
  VARIANCE_THRESHOLD_OPTIONS,
} from './config'
import { SETTINGS_OPERATIONS } from './records/settings'

// The suggested tip's cap and the close's threshold are written once (1.11b review, «dinero
// (bajo)»): the config, the editing rules and the screens take them from here.

describe('the tip cap and the close threshold', () => {
  it('the config and the editing rules use the same limits', () => {
    expect(fullConfig().suggested_tip).toBe(MAX_SUGGESTED_TIP)
    expect(fullConfig().register_variance_threshold).toBe(DEFAULT_VARIANCE_THRESHOLD)
    expect(RestaurantConfig.safeParse({ suggested_tip: MAX_SUGGESTED_TIP }).success).toBe(true)
    expect(RestaurantConfig.safeParse({ suggested_tip: MAX_SUGGESTED_TIP + 1 }).success).toBe(false)
    expect(
      RestaurantConfig.safeParse({ register_variance_threshold: MAX_VARIANCE_THRESHOLD + 1 })
        .success,
    ).toBe(false)
    const tip = SETTINGS_OPERATIONS['settings.tip']?.schema
    const threshold = SETTINGS_OPERATIONS['settings.threshold']?.schema
    expect(tip?.safeParse({ points: MAX_SUGGESTED_TIP }).success).toBe(true)
    expect(tip?.safeParse({ points: MAX_SUGGESTED_TIP + 1 }).success).toBe(false)
    expect(threshold?.safeParse({ pesos: MAX_VARIANCE_THRESHOLD }).success).toBe(true)
    expect(threshold?.safeParse({ pesos: MAX_VARIANCE_THRESHOLD + 1 }).success).toBe(false)
  })

  it('every option the screens offer is one the rules accept', () => {
    for (const p of SUGGESTED_TIP_OPTIONS) expect(p).toBeLessThanOrEqual(MAX_SUGGESTED_TIP)
    for (const v of VARIANCE_THRESHOLD_OPTIONS)
      expect(v).toBeLessThanOrEqual(MAX_VARIANCE_THRESHOLD)
    expect(VARIANCE_THRESHOLD_OPTIONS).toContain(DEFAULT_VARIANCE_THRESHOLD)
  })
})

describe('a percentage as it is written in Colombia', () => {
  it('with a decimal comma, never a dot', () => {
    expect(percentText(0)).toBe('0 %')
    expect(percentText(1000)).toBe('10 %')
    expect(percentText(750)).toBe('7,5 %')
    expect(percentText(825)).toBe('8,25 %')
    expect(percentText(805)).toBe('8,05 %')
    expect(percentText(1)).toBe('0,01 %')
    expect(() => percentText(7.5)).toThrow()
    expect(() => percentText(-1)).toThrow()
  })

  it('property: the text reads back as the same basis points', () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 10_000 }), (points) => {
        const text = percentText(points)
        expect(text).not.toContain('.')
        const [whole, decimals = ''] = text.replace(' %', '').split(',')
        expect(Number(whole) * 100 + Number(decimals.padEnd(2, '0'))).toBe(points)
      }),
    )
  })
})
