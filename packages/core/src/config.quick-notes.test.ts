import { describe, expect, it } from 'vitest'
import { DEFAULT_QUICK_NOTES, fullConfig, RestaurantConfig } from './config'
import { newId } from './id'

// Quick notes and the printers' buzzer in the restaurant config: boundaries and what a config
// saved before they existed does (closing of phase 1).

describe('quick notes', () => {
  it('the defaults are the seven the owner chose, in that order, and each is valid', () => {
    expect([...DEFAULT_QUICK_NOTES]).toEqual([
      'Sin hielo',
      'Sin sal',
      'Sin cebolla',
      'Sin picante',
      'Término medio',
      'Bien asado',
      'Para llevar',
    ])
    expect(fullConfig({ quick_notes: [...DEFAULT_QUICK_NOTES] }).quick_notes).toHaveLength(7)
  })

  it('a config saved before they existed gets the defaults, each time a fresh array', () => {
    const a = fullConfig({})
    const b = fullConfig({})
    expect(a.quick_notes).toEqual([...DEFAULT_QUICK_NOTES])
    expect(a.quick_notes).not.toBe(b.quick_notes)
    a.quick_notes.push('Otra')
    expect(fullConfig({}).quick_notes).toHaveLength(DEFAULT_QUICK_NOTES.length)
    expect([...DEFAULT_QUICK_NOTES]).toHaveLength(7)
  })

  it('30 letters pass and 31 do not, counting after trimming', () => {
    expect(fullConfig({ quick_notes: ['x'.repeat(30)] }).quick_notes).toEqual(['x'.repeat(30)])
    expect(fullConfig({ quick_notes: [` ${'x'.repeat(30)} `] }).quick_notes).toEqual([
      'x'.repeat(30),
    ])
    expect(() => fullConfig({ quick_notes: ['x'.repeat(31)] })).toThrow()
  })

  it('12 notes pass, 13 do not', () => {
    const notes = (n: number) => Array.from({ length: n }, (_, i) => `nota ${i}`)
    expect(fullConfig({ quick_notes: notes(12) }).quick_notes).toHaveLength(12)
    expect(() => fullConfig({ quick_notes: notes(13) })).toThrow()
  })

  it('repeats are caught ignoring case in Spanish (Ñ/ñ, É/é) and after trimming', () => {
    expect(() => fullConfig({ quick_notes: ['Ñandú', 'ñANDÚ'] })).toThrow(/repetidas/)
    expect(() => fullConfig({ quick_notes: ['Término', 'TÉRMINO'] })).toThrow(/repetidas/)
    expect(() => fullConfig({ quick_notes: ['Sin sal', ' sin sal '] })).toThrow(/repetidas/)
    // Different words are not repeats even when one contains the other.
    expect(
      fullConfig({ quick_notes: ['Sin sal', 'Sin sal ni pimienta'] }).quick_notes,
    ).toHaveLength(2)
  })

  it('what is not a list of text is refused, and the strict config refuses a misspelled key', () => {
    expect(() => fullConfig({ quick_notes: 'Sin sal' })).toThrow()
    expect(() => fullConfig({ quick_notes: [null] })).toThrow()
    expect(() => fullConfig({ quick_notes: [1] })).toThrow()
    expect(RestaurantConfig.safeParse({ quick_note: ['Sin sal'] }).success).toBe(false)
  })

  it('the order is kept exactly as saved', () => {
    expect(fullConfig({ quick_notes: ['b', 'a', 'c'] }).quick_notes).toEqual(['b', 'a', 'c'])
  })
})

describe('printer buzzer ids', () => {
  it('a config from before it existed has none', () => {
    expect(fullConfig({}).printer_beep_ids).toEqual([])
  })

  it('50 printers pass and 51 do not', () => {
    const ids = (n: number) => Array.from({ length: n }, () => newId())
    expect(fullConfig({ printer_beep_ids: ids(50) }).printer_beep_ids).toHaveLength(50)
    expect(() => fullConfig({ printer_beep_ids: ids(51) })).toThrow()
  })

  it('refuses an id with the wrong length or letters, a number or null', () => {
    for (const bad of ['', 'abc', `${newId()}x`, newId().toLowerCase(), 5, null])
      expect(() => fullConfig({ printer_beep_ids: [bad] }), String(bad)).toThrow()
  })

  it('a pre-existing config that already had other keys is untouched by the new ones', () => {
    const saved = { courses_enabled: true, cash_rounding: 100 }
    const full = fullConfig(saved)
    expect(full).toMatchObject(saved)
    expect(full.printer_beep_ids).toEqual([])
  })
})
