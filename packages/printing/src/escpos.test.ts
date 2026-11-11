import { describe, expect, it } from 'vitest'
import { drawerPulse, escpos } from './escpos'
import { readEscpos } from './reader'

// The cash drawer pulse (task 1.13): the exact bytes that open it, and that it prints nothing. And
// the character sizes a line can ask for.

describe('drawerPulse', () => {
  it('is ESC p 0 25 250 and nothing else', () => {
    expect([...drawerPulse()]).toEqual([0x1b, 0x70, 0x00, 0x19, 0xfa])
  })

  it('prints nothing and does not cut: the reader shows it as the drawer', () => {
    expect(readEscpos(drawerPulse())).toEqual({ text: '[cajón]', cuts: 0 })
  })

  it('each call returns its own bytes (changing one does not change the next)', () => {
    const first = drawerPulse()
    first[0] = 0
    expect(drawerPulse()[0]).toBe(0x1b)
  })
})

describe('character size (GS !)', () => {
  const sizeOf = (line: { text: string; large?: boolean; tall?: boolean }) => {
    const bytes = [...escpos([line], { columns: 32, page: 'pc850' })]
    // The line's own size command comes after the code page; the last one resets it.
    const at = bytes.findIndex((b, i) => b === 0x1d && bytes[i + 1] === 0x21)
    return bytes[at + 2]
  }

  it('normal, double height only (notes) and double height and width', () => {
    expect(sizeOf({ text: 'a' })).toBe(0x00)
    expect(sizeOf({ text: 'a', tall: true })).toBe(0x01)
    expect(sizeOf({ text: 'a', large: true })).toBe(0x11)
    expect(sizeOf({ text: 'a', large: true, tall: true })).toBe(0x11)
  })
})
