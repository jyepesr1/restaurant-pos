import { type Line, type RasterImage, SPACING } from './document'
import { CODE_PAGE_NUMBER, type CodePage, encode } from './encoding'

// ESC/POS commands from Epson's basic set, which generic thermal printers understand.
// Only what every 58 or 80 mm printer has is used: size, bold, reversed, alignment,
// raster image (the logo), feed and cut.

const ESC = 0x1b
const GS = 0x1d
const LF = 0x0a

const begin = [ESC, 0x40]
const codePageTable = (n: number) => [ESC, 0x74, n]
const align = (center: boolean) => [ESC, 0x61, center ? 1 : 0]
const bold = (yes: boolean) => [ESC, 0x45, yes ? 1 : 0]
const reversed = (yes: boolean) => [GS, 0x42, yes ? 1 : 0]
/** `GS !`: width in the high nibble, height in the low one (0 = normal, 1 = double). */
const size = (style: { large?: boolean; tall?: boolean } = {}) => [
  GS,
  0x21,
  style.large ? 0x11 : style.tall ? 0x01 : 0x00,
]
/** `ESC SP n`: n dots of space after each letter. */
const spacing = (dots: number) => [ESC, 0x20, dots]
/** Feeds n lines: the cut lands below the printout and not in the middle of the last product. */
const advance = (n: number) => [ESC, 0x64, n]
/** Partial cut (leaves a tab): the paper does not fall on the kitchen floor. */
const cut = [GS, 0x56, 0x42, 0x00]
/** `GS v 0`: prints a 1-bit raster image (the logo), as wide as it is. */
const raster = (image: RasterImage) => {
  const rowBytes = image.width / 8
  return [
    GS,
    0x76,
    0x30,
    0,
    rowBytes & 0xff,
    rowBytes >> 8,
    image.height & 0xff,
    image.height >> 8,
    // Exactly the bytes the header announces: anything extra would print as garbage.
    ...fromBase64(image.data).slice(0, rowBytes * image.height),
  ]
}

const BASE64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'

/** Base64 to bytes; by hand, because the package runs without the browser's or Node's APIs. */
function fromBase64(text: string): number[] {
  const bytes: number[] = []
  let bits = 0
  let pending = 0
  for (const c of text) {
    if (c === '=') break
    bits = ((bits << 6) | BASE64.indexOf(c)) & 0xffff
    pending += 6
    if (pending >= 8) {
      pending -= 8
      bytes.push((bits >> pending) & 0xff)
    }
  }
  return bytes
}

/**
 * `ESC B 3 2`: the buzzer, three times of 200 ms (Epson-compatible printers: Jaltech, Xprinter). A
 * printer without one ignores it and prints the same.
 */
export const BEEP = [ESC, 0x42, 3, 2] as const

/** The document as bytes for the printer, with feed and cut at the end; `beep` sounds it first. */
export function escpos(
  lines: readonly Line[],
  format: { columns: number; page: CodePage; beep?: boolean },
): Uint8Array {
  const bytes: number[] = [...begin, ...(format.beep ? BEEP : [])]
  const n = CODE_PAGE_NUMBER[format.page]
  if (n !== null) bytes.push(...codePageTable(n))
  for (const line of lines) {
    if ('separator' in line) {
      bytes.push(...align(false), ...size(), ...bold(false), ...reversed(false))
      bytes.push(...Array(format.columns).fill(0x2d), LF)
      continue
    }
    if ('space' in line) {
      bytes.push(LF)
      continue
    }
    if ('image' in line) {
      bytes.push(...align(true), ...raster(line.image), ...align(false))
      continue
    }
    bytes.push(
      ...align(!!line.center),
      ...size(line),
      ...bold(!!line.bold),
      ...reversed(!!line.reversed),
      // Only on a spaced line, and off again before the next: nothing else changes.
      ...(line.spaced ? spacing(SPACING) : []),
      ...encode(line.text, format.page),
      ...(line.spaced ? spacing(0) : []),
      // Turned off before the line feed: reversed mode does not paint the rest of the line black.
      ...reversed(false),
      LF,
    )
  }
  bytes.push(...size(), ...bold(false), ...align(false), ...advance(4), ...cut)
  return Uint8Array.from(bytes)
}

/**
 * `ESC p 0 25 250`: a pulse on pin 2 of the drawer port (the RJ11/RJ12 on the back of the
 * printer), 50 ms on and 500 ms off. It opens the cash drawer wired to it and prints nothing.
 */
export function drawerPulse(): Uint8Array {
  return Uint8Array.from([ESC, 0x70, 0, 25, 250])
}
