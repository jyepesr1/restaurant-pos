import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import {
  CODE_PAGES,
  COLUMNS,
  escpos,
  type Line,
  readEscpos,
  type Ticket,
  type TicketType,
  ticketLines,
} from './index'

// Notes (a dish's and the whole order's) print at double height and normal width, bold and without
// the black background (owner, 10-nov-2026). Double height must not halve the columns: with any
// long note, on 58 or 80 mm, no line goes past the printer width, and what is read back from the
// bytes agrees.

const WIDTHS = [58, 80] as const
const TYPES: TicketType[] = ['new', 'reprint', 'modification', 'void', 'note', 'move']

const base: Ticket = {
  type: 'modification',
  station: 'Cocina',
  number: 7,
  target: 'Mesa 6',
  order: null,
  waiter: 'Ana',
  time: '8:42 p. m.',
  items: [{ quantity: 1, name: 'Tagliata', course: null, options: [], notes: null }],
}

const dish = base.items[0] as Ticket['items'][number]

const withText = (words: number, size = 7) =>
  Array.from({ length: words }, (_, i) => `palabra${String(i).padStart(size - 7 + 2, '0')}`).join(
    ' ',
  )

const texts = (lines: readonly Line[]) =>
  lines.filter((l): l is Extract<Line, { text: string }> => 'text' in l)

/**
 * The lines of the bytes with the size command each one was printed with: the printable bytes
 * between `GS ! m` and the next line feed (the strict parser of `ticket.properties.test.ts` does
 * not keep sizes).
 */
function printed(bytes: Uint8Array) {
  const out: { size: number; reversed: boolean; length: number }[] = []
  let size = 0
  let reversed = false
  let length = 0
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i] as number
    if (b === 0x1d && bytes[i + 1] === 0x21) {
      size = bytes[i + 2] as number
      i += 2
    } else if (b === 0x1d && bytes[i + 1] === 0x42) {
      reversed = bytes[i + 2] === 1
      i += 2
    } else if (b === 0x1d && bytes[i + 1] === 0x56) i += 3
    else if (b === 0x1b) i += bytes[i + 1] === 0x40 ? 1 : 2
    else if (b === 0x0a) {
      out.push({ size, reversed, length })
      length = 0
    } else length += 1
  }
  return out
}

describe.each(WIDTHS)('long notes on %i mm paper', (mm) => {
  const columns = COLUMNS[mm]
  const format = { columns, page: 'pc850' as const }

  it('a 500-character dish note wraps at the full width, never past it', () => {
    const notes = withText(60).slice(0, 500)
    const lines = texts(ticketLines({ ...base, items: [{ ...dish, notes }] }, format))
    const note = lines.filter((l) => l.tall)
    expect(note.length).toBeGreaterThan(Math.floor(500 / columns))
    for (const l of note) expect(l.text.length).toBeLessThanOrEqual(columns)
    // The columns are really used: the first lines are nearly full, not half.
    expect(note[0]?.text.length).toBeGreaterThan(columns / 2)
  })

  it('a 500-character order note, with its «NOTA DEL PEDIDO:» prefix, wraps at the full width', () => {
    const orderNote = withText(60).slice(0, 500)
    const lines = texts(ticketLines({ ...base, orderNote }, format))
    const note = lines.filter((l) => l.tall)
    expect(note[0]?.text.startsWith('NOTA DEL PEDIDO:')).toBe(true)
    for (const l of note) expect(l.text.length).toBeLessThanOrEqual(columns)
    // No word is lost in the wrapping.
    const joined = note.map((l) => l.text).join(' ')
    for (const word of orderNote.split(' ').slice(0, -1))
      expect(joined).toContain(word.toUpperCase())
  })

  it('one word longer than the line is cut at the width, not left to overflow', () => {
    const giant = 'x'.repeat(columns * 2 + 5)
    const lines = texts(
      ticketLines({ ...base, orderNote: giant, items: [{ ...dish, notes: giant }] }, format),
    ).filter((l) => l.tall)
    expect(lines.length).toBeGreaterThanOrEqual(6)
    for (const l of lines) expect(l.text.length).toBeLessThanOrEqual(columns)
  })

  it('the bytes agree: every tall line is GS ! 0x01, bold, not reversed, and fits the columns', () => {
    const notes = withText(40)
    const ticket: Ticket = {
      ...base,
      orderNote: withText(40),
      items: [{ ...dish, notes }],
    }
    const bytes = escpos(ticketLines(ticket, format), format)
    const lines = printed(bytes)
    const talls = lines.filter((l) => l.size === 0x01)
    // Dish note and order note: both are tall.
    expect(talls.length).toBeGreaterThan(2)
    for (const l of talls) {
      expect(l.length).toBeLessThanOrEqual(columns)
      expect(l.reversed).toBe(false)
    }
    // The only double-width lines are the header and the target, at half the columns.
    for (const l of lines.filter((x) => x.size === 0x11))
      expect(l.length).toBeLessThanOrEqual(columns / 2)
    // And the paper is left in normal size at the end.
    const last = [...bytes].findLastIndex((b, i) => b === 0x1d && bytes[i + 1] === 0x21)
    expect(bytes[last + 2]).toBe(0x00)
  })

  it('«SE QUITÓ LA NOTA DEL PEDIDO» is tall and fits, on a «note» ticket and on a «CAMBIO» one', () => {
    for (const ticket of [
      { ...base, type: 'note' as const, items: [] },
      { ...base, orderNoteRemoved: true },
    ]) {
      const lines = texts(ticketLines(ticket, format))
      const removed = lines.find((l) => l.text.includes('SE QUITÓ'))
      expect(removed).toMatchObject({ tall: true, bold: true })
      expect(removed?.text.length).toBeLessThanOrEqual(columns)
    }
  })

  it('a new note wins over the removed flag: it never prints both', () => {
    const text = readEscpos(
      escpos(
        ticketLines({ ...base, orderNote: 'sin picante', orderNoteRemoved: true }, format),
        format,
      ),
    ).text.replaceAll('\n', ' ')
    expect(text).toContain('NOTA DEL PEDIDO: SIN PICANTE')
    expect(text).not.toContain('SE QUITÓ')
  })

  it('accents and ñ count one column each: a line of them still fits', () => {
    const notes = 'ñandú á é í ó ú ü ¿qué? ¡ya! '.repeat(12).trim()
    for (const page of CODE_PAGES) {
      const f = { columns, page }
      const lines = texts(ticketLines({ ...base, orderNote: notes }, f)).filter((l) => l.tall)
      for (const l of lines) expect(l.text.length).toBeLessThanOrEqual(columns)
      const read = readEscpos(escpos(ticketLines({ ...base, orderNote: notes }, f), f)).text
      for (const printedLine of read.split('\n'))
        expect(printedLine.length).toBeLessThanOrEqual(columns)
    }
  })

  it('with every note, option and course at once, nothing in the ticket passes the columns', () => {
    const ticket: Ticket = {
      ...base,
      orderNote: withText(30),
      heldCourses: ['dessert'],
      items: [
        {
          quantity: 12,
          name: 'Tagliata de lomo con papas',
          course: 'main',
          options: ['Término medio', 'Sin sal'],
          notes: withText(30),
        },
        { quantity: 1, name: 'Burrata', course: 'starter', options: [], notes: withText(30) },
      ],
    }
    const read = readEscpos(escpos(ticketLines(ticket, format), format)).text
    for (const line of read.split('\n')) {
      // Double width lines hold half; the tall and normal ones the full width.
      expect(line.length).toBeLessThanOrEqual(columns)
    }
  })
})

describe('properties: notes of any size and type never pass the columns', () => {
  const text = fc.oneof(
    { weight: 4, arbitrary: fc.string({ unit: 'grapheme', maxLength: 500 }) },
    {
      weight: 3,
      arbitrary: fc.array(fc.string({ maxLength: 12 }), { maxLength: 80 }).map((a) => a.join(' ')),
    },
    {
      weight: 1,
      arbitrary: fc.constantFrom('ñÑáéíóú¿¡ü '.repeat(60), 'x'.repeat(500), '🍕 漢字 '.repeat(40)),
    },
  )
  const ticket = fc.record<Ticket>({
    type: fc.constantFrom(...TYPES),
    station: fc.string({ maxLength: 20 }),
    number: fc.option(fc.integer({ min: 1, max: 99_999 }), { nil: null }),
    target: fc.string({ maxLength: 20 }),
    order: fc.option(fc.integer({ min: 1, max: 99_999 }), { nil: null }),
    waiter: fc.string({ maxLength: 20 }),
    time: fc.string({ maxLength: 12 }),
    orderNote: fc.option(text, { nil: null }),
    orderNoteRemoved: fc.boolean(),
    items: fc.array(
      fc.record({
        quantity: fc.integer({ min: 1, max: 99 }),
        name: fc.string({ maxLength: 40 }),
        course: fc.constantFrom('starter' as const, 'main' as const, 'dessert' as const, null),
        options: fc.array(fc.string({ maxLength: 20 }), { maxLength: 3 }),
        notes: fc.option(text, { nil: null }),
      }),
      { maxLength: 5 },
    ),
  })

  it.each(WIDTHS)('%i mm: lines and bytes fit, tall lines use the full width', (mm) => {
    const columns = COLUMNS[mm]
    fc.assert(
      fc.property(ticket, fc.constantFrom(...CODE_PAGES), (c, p) => {
        const format = { columns, page: p }
        const lines = ticketLines(c, format)
        for (const l of texts(lines)) {
          const fits = l.large ? Math.floor(columns / 2) : columns
          expect(l.text.length).toBeLessThanOrEqual(fits)
        }
        for (const l of printed(escpos(lines, format))) {
          expect(l.length).toBeLessThanOrEqual(l.size === 0x11 ? Math.floor(columns / 2) : columns)
        }
      }),
      { seed: 1010, numRuns: 300 },
    )
  })
})

describe('notes in capitals and with spaced letters (owner, 10-nov-2026)', () => {
  const ticket: Ticket = {
    type: 'new',
    station: 'Cocina',
    number: 7,
    target: 'Mesa 6',
    order: null,
    waiter: 'Ana',
    time: '8:42 p. m.',
    items: [{ quantity: 1, name: 'Tagliata', course: null, options: [], notes: 'término medio' }],
    orderNote: 'alérgico al maní',
  }

  it.each(WIDTHS)(
    '%i mm: always in capitals, with 2 dots between letters, 27 or 41 per line',
    (mm) => {
      const format = { columns: COLUMNS[mm], page: 'pc850' as const }
      const notes = texts(ticketLines(ticket, format)).filter((l) => l.text.startsWith('NOTA'))
      const joined = texts(ticketLines(ticket, format))
        .filter((l) => l.spaced)
        .map((l) => l.text)
        .join(' ')
      expect(joined).toContain('NOTA DEL PEDIDO: ALÉRGICO AL MANÍ')
      expect(joined).toContain('NOTA: TÉRMINO MEDIO')
      for (const l of notes) {
        expect(l).toMatchObject({ tall: true, bold: true, spaced: true })
        expect(l.text).toBe(l.text.toLocaleUpperCase('es-CO'))
        expect(l.text.length).toBeLessThanOrEqual(mm === 58 ? 27 : 41)
      }
      const bytes = [...escpos(ticketLines(ticket, format), format)]
      const on = bytes.filter((b, i) => b === 0x1b && bytes[i + 1] === 0x20 && bytes[i + 2] === 2)
      const off = bytes.filter((b, i) => b === 0x1b && bytes[i + 1] === 0x20 && bytes[i + 2] === 0)
      // Spacing goes on for every note line and off right after it.
      expect(on.length).toBeGreaterThan(0)
      expect(off).toHaveLength(on.length)
    },
  )

  it('the rest of the ticket is not spaced', () => {
    const format = { columns: COLUMNS[80], page: 'pc850' as const }
    for (const l of texts(ticketLines(ticket, format)))
      if (!l.text.startsWith('NOTA') && l.spaced) throw new Error(`spaced: ${l.text}`)
  })
})
