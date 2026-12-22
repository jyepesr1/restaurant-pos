import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

// The rules of the single look (ADR-024, apps/pos/DESIGN.md) that the token tests do not cover: the
// pairs the screens use through inheritance, the text size, colors only from the tokens, and the
// font bundled for both builds and allowed by the panel's CSP.

const root = new URL('..', import.meta.url).pathname
const app = join(root, '..')
const read = (path: string) => readFileSync(join(app, path), 'utf8')
const css = read('src/styles.css').replace(/\/\*[\s\S]*?\*\//g, '')

const files = (dir: string): string[] =>
  readdirSync(join(root, dir), { withFileTypes: true }).flatMap((f) => {
    const path = join(dir, f.name)
    if (f.isDirectory()) return files(path)
    return /\.tsx?$/.test(f.name) && !/\.test\./.test(f.name) ? [path] : []
  })
const sources = files('.')

function variables(dark: boolean): Record<string, string> {
  const applying = [':root', ...(dark ? [':root.dark'] : [])]
  const v: Record<string, string> = {}
  for (const b of css.matchAll(/([^{};]+)\{([^{}]*)\}/g))
    if ((b[1] ?? '').split(',').some((x) => applying.includes(x.trim())))
      for (const m of (b[2] ?? '').matchAll(/--([a-z0-9-]+):\s*(#[0-9a-f]{6})/gi))
        v[m[1] as string] = m[2] as string
  return v
}
function contrast(a: string, b: string): number {
  const luminance = (hex: string) =>
    [1, 3, 5].reduce((sum, i, n) => {
      const c = Number.parseInt(hex.slice(i, i + 2), 16) / 255
      const linear = c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
      return sum + linear * ([0.2126, 0.7152, 0.0722][n] as number)
    }, 0)
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p) as [number, number]
  return (x + 0.05) / (y + 0.05)
}

const BACKGROUNDS = ['background', 'surface', 'surface-2', 'sidebar']
const SOFT = ['action-soft', 'free-soft', 'progress-soft', 'alert-soft', 'neutral-soft']

describe.each([
  ['light', false],
  ['dark', true],
] as const)('inherited text colors read (AA): %s', (_name, dark) => {
  const v = variables(dark)
  // Error and state texts sit on any layer; the plain and muted ones also inside soft boxes and a
  // chosen tile («Tecla F2»).
  it.each(['foreground', 'muted', 'action-text', 'free-text', 'progress-text', 'alert-text'])(
    '%s on every layer and soft box',
    (text) => {
      for (const background of [...BACKGROUNDS, ...SOFT])
        expect(
          contrast(v[text] as string, v[background] as string),
          `${text} on ${background}`,
        ).toBeGreaterThanOrEqual(4.5)
    },
  )

  it('the focus ring of a notice’s buttons shows on the notice (3:1, WCAG 1.4.11)', () => {
    // The notice is dark in light mode and light in dark mode, and red when it is an error: the
    // usual ring gets lost on it, so it takes the color of the notice's own text.
    const source = readFileSync(join(root, 'ui/toasts.tsx'), 'utf8')
    const rings = [...source.matchAll(/focus-visible:outline-([a-z-]+)/g)].map((m) => m[1])
    expect(rings.length).toBeGreaterThan(0)
    expect(new Set(rings)).toEqual(new Set(['current']))
    expect(source).toContain('bg-neutral-text text-surface')
    expect(source).toContain('bg-alert-strong text-white')
    // The text itself needs more (4.5:1), and the ring is the same color.
    expect(contrast(v.surface as string, v['neutral-text'] as string)).toBeGreaterThanOrEqual(4.5)
    expect(contrast('#ffffff', v['alert-strong'] as string)).toBeGreaterThanOrEqual(4.5)
  })
})

describe('text size and colors', () => {
  it('no screen writes text under 14 px', () => {
    const small = sources.filter((f) =>
      /\btext-xs\b|text-\[(?:[0-9]|1[0-3])px\]|text-\[0?\.[0-8]\d*rem\]|fontSize(?::|=\{?)\s*(?:[0-9]|1[0-3])\b/.test(
        readFileSync(join(root, f), 'utf8'),
      ),
    )
    expect(small).toEqual([])
  })

  it('no class takes a color from outside the tokens', () => {
    const palette =
      /\b(?:bg|text|border|ring|fill|stroke|outline|shadow|divide|accent|decoration)-(?:slate|gray|zinc|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose|neutral)-\d{2,3}\b|\b(?:bg|text|border)-\[#|font-heading|brand-signature/
    const found = sources.filter((f) => palette.test(readFileSync(join(root, f), 'utf8')))
    expect(found).toEqual([])
  })
})

describe('the font travels with the app', () => {
  it.each(['src/main.tsx', 'src/panel/main.tsx'])(
    '%s bundles Inter and no other family',
    (file) => {
      const imports = [...read(file).matchAll(/import '(@fontsource[^']*)'/g)].map((m) => m[1])
      expect(imports).toEqual(['@fontsource-variable/inter'])
    },
  )

  it('nothing asks the internet for a font or a style', () => {
    for (const file of ['index.html', 'panel.html', 'src/styles.css', 'public-panel/boot.js'])
      expect(read(file), file).not.toMatch(/https?:\/\/|fonts\.g|@import url/)
    expect(css).toMatch(/--font-body:\s*"Inter Variable"/)
  })

  it('the panel’s CSP allows its own fonts and only those', () => {
    const policy = /Content-Security-Policy: (.*)/.exec(read('public-panel/_headers'))?.[1] ?? ''
    expect(policy).toContain("font-src 'self'")
    expect(policy).toContain("default-src 'self'")
  })
})
