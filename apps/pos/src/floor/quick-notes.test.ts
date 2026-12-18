import { describe, expect, it } from 'vitest'
import { toggleQuickNote } from './OrderEntry'

// Quick notes (closing of phase 1): one tap adds the note, another takes it out, and nothing is cut
// off a kitchen instruction.

describe('toggleQuickNote', () => {
  it('adds it after what was written and takes it out again', () => {
    expect(toggleQuickNote('', 'Sin hielo')).toBe('Sin hielo')
    expect(toggleQuickNote('salsa aparte', 'Sin hielo')).toBe('salsa aparte, Sin hielo')
    expect(toggleQuickNote('salsa aparte, sin hielo', 'Sin hielo')).toBe('salsa aparte')
  })

  it('does not touch what was written when adding (a trailing comma is not doubled)', () => {
    expect(toggleQuickNote('poco hielo ,  limón,', 'Sin sal')).toBe('poco hielo ,  limón, Sin sal')
  })

  it('refuses one that does not fit in 200 letters instead of cutting the instructions', () => {
    const long = 'x'.repeat(195)
    expect(toggleQuickNote(long, 'Sin cebolla')).toBeNull()
    expect(toggleQuickNote('x'.repeat(187), 'Sin cebolla')).toHaveLength(200)
  })
})
