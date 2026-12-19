// SVG logos (closing of phase 1): the file is rebuilt keeping only drawing elements and attributes
// from a fixed list, before the browser draws it to turn it into the black-and-white logo. Only
// that raster is saved, never the SVG; even so, nothing that runs or loads anything goes through:
// no scripts, no `on…` handlers, no links outside the file, no `foreignObject`, no DOCTYPE.

const ELEMENTS = new Set(
  [
    'svg',
    'g',
    'path',
    'rect',
    'circle',
    'ellipse',
    'line',
    'polyline',
    'polygon',
    'text',
    'tspan',
    'defs',
    'lineargradient',
    'radialgradient',
    'stop',
    'clippath',
    'mask',
    'use',
    'symbol',
    'title',
    'desc',
  ].map((x) => x.toLowerCase()),
)

/** What is dropped with everything inside it. */
const WITH_CONTENT = new Set(['script', 'style', 'foreignobject', 'iframe', 'object', 'embed'])

const ATTRIBUTES = new Set(
  [
    'xmlns',
    'version',
    'id',
    'class',
    'viewbox',
    'width',
    'height',
    'x',
    'y',
    'x1',
    'y1',
    'x2',
    'y2',
    'cx',
    'cy',
    'r',
    'rx',
    'ry',
    'd',
    'points',
    'transform',
    'fill',
    'fill-rule',
    'fill-opacity',
    'stroke',
    'stroke-width',
    'stroke-linecap',
    'stroke-linejoin',
    'stroke-miterlimit',
    'stroke-dasharray',
    'stroke-dashoffset',
    'stroke-opacity',
    'opacity',
    'clip-path',
    'clip-rule',
    'clippathunits',
    'mask',
    'offset',
    'stop-color',
    'stop-opacity',
    'gradientunits',
    'gradienttransform',
    'fx',
    'fy',
    'preserveaspectratio',
    'font-family',
    'font-size',
    'font-weight',
    'font-style',
    'text-anchor',
    'dominant-baseline',
    'letter-spacing',
    'dx',
    'dy',
    'style',
    'href',
    'xlink:href',
    'xmlns:xlink',
    'display',
    'visibility',
  ].map((x) => x.toLowerCase()),
)

const TAG =
  /<(\/?)([A-Za-z][\w:.-]*)((?:\s+[^\s=/>]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'>]+))?)*)\s*(\/?)>/y
const ATTRIBUTE = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g

const quoted = (v: string) =>
  v.replace(/&(?!(?:#\d+|#x[\da-f]+|amp|lt|gt|quot|apos);)/gi, '&amp;').replace(/"/g, '&quot;')

/** A value that could load or run something: `javascript:`, a link outside, `url(` outside. */
function dangerous(name: string, value: string): boolean {
  // A CSS escape (`\75rl(`) or an entity (`&#117;rl(`) can spell what is checked below once the
  // browser decodes it: a drawing attribute never needs them, so it goes (QA, closing of phase 1).
  if (/[\\&]/.test(value)) return true
  // Spaces and control characters do not hide a `java script:` (they are taken out first).
  const plain = [...value]
    .filter((c) => c.charCodeAt(0) > 0x20)
    .join('')
    .toLowerCase()
  if (name === 'href' || name === 'xlink:href') return !plain.startsWith('#')
  if (/javascript:|expression\(|@import|<|>/.test(plain)) return true
  // References inside the file (`url(#gradient)`) are fine; to anything else, no.
  for (const m of plain.matchAll(/url\(([^)]*)\)/g))
    if (!(m[1] ?? '').replace(/["']/g, '').startsWith('#')) return true
  return false
}

export class InvalidSvg extends Error {
  override name = 'InvalidSvg'
}

/**
 * The SVG rebuilt with only what draws. Throws `InvalidSvg` if it is not one (no `<svg>` root, or
 * text that cannot be read as tags). Without a size, it takes it from the `viewBox`.
 */
export function sanitizeSvg(source: string): string {
  // The XML declaration, comments, CDATA and DOCTYPE (where entities that blow up live) go away.
  const text = source
    .replace(/^\uFEFF/, '')
    .replace(/<\?[\s\S]*?\?>/g, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<!\[CDATA\[[\s\S]*?\]\]>/g, '')
    .replace(/<!DOCTYPE[^[>]*(\[[\s\S]*?\])?\s*>/gi, '')
  let out = ''
  let i = 0
  let dropping = 0
  const open: { name: string; kept: boolean }[] = []
  let sawRoot = false
  while (i < text.length) {
    const lt = text.indexOf('<', i)
    const chunk = lt === -1 ? text.slice(i) : text.slice(i, lt)
    if (dropping === 0 && open.some((t) => t.kept)) out += chunk.replace(/>/g, '&gt;')
    if (lt === -1) break
    TAG.lastIndex = lt
    const m = TAG.exec(text)
    if (!m) throw new InvalidSvg('No pudimos leer ese SVG')
    i = TAG.lastIndex
    const closing = m[1] === '/'
    const name = (m[2] ?? '').toLowerCase()
    const selfClosing = m[4] === '/'
    if (closing) {
      const last = open.pop()
      if (!last || last.name !== name) throw new InvalidSvg('No pudimos leer ese SVG')
      if (WITH_CONTENT.has(name) && dropping > 0) dropping--
      else if (last.kept && dropping === 0) out += `</${m[2]}>`
      continue
    }
    if (!sawRoot) {
      if (name !== 'svg') throw new InvalidSvg('Ese archivo no es un SVG')
      sawRoot = true
    }
    const kept = dropping === 0 && ELEMENTS.has(name)
    if (WITH_CONTENT.has(name) && !selfClosing) dropping++
    if (!selfClosing) open.push({ name, kept })
    if (!kept) continue
    const attributes: [string, string][] = []
    for (const a of (m[3] ?? '').matchAll(ATTRIBUTE)) {
      const attr = (a[1] ?? '').toLowerCase()
      const value = a[2] ?? a[3] ?? a[4] ?? ''
      if (!ATTRIBUTES.has(attr) || attr.startsWith('on') || dangerous(attr, value)) continue
      attributes.push([a[1] ?? attr, value])
    }
    if (name === 'svg' && open.length === 1) sized(attributes)
    out += `<${m[2]}${attributes.map(([k, v]) => ` ${k}="${quoted(v)}"`).join('')}${selfClosing ? '/' : ''}>`
  }
  if (!sawRoot || open.length > 0) throw new InvalidSvg('No pudimos leer ese SVG')
  return out
}

/** The root gets its namespace and, if it has none, the size of its `viewBox` (or 600 × 600). */
function sized(attributes: [string, string][]) {
  const get = (k: string) => attributes.find(([x]) => x.toLowerCase() === k)?.[1]
  if (!get('xmlns')) attributes.unshift(['xmlns', 'http://www.w3.org/2000/svg'])
  const box = (get('viewbox') ?? '')
    .trim()
    .split(/[\s,]+/)
    .map(Number)
  const number = (v: string | undefined) => {
    const n = Number.parseFloat(v ?? '')
    return Number.isFinite(n) && n > 0 && !/%/.test(v ?? '') ? n : null
  }
  const width =
    number(get('width')) ?? (box.length === 4 && (box[2] ?? 0) > 0 ? box[2] : null) ?? 600
  const height =
    number(get('height')) ?? (box.length === 4 && (box[3] ?? 0) > 0 ? box[3] : null) ?? 600
  const without = attributes.filter(([k]) => !['width', 'height'].includes(k.toLowerCase()))
  attributes.length = 0
  attributes.push(...without, ['width', String(width)], ['height', String(height)])
}

/** Whether the chosen file is an SVG (by its type or, if the browser does not say, its name). */
export const isSvg = (file: { type: string; name: string }) =>
  file.type === 'image/svg+xml' || /\.svg$/i.test(file.name)
