import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const css = readFileSync(new URL('../styles.css', import.meta.url), 'utf8')

// AA contrast (4.5:1) of the design system color pairs, in light and dark mode
// (brief §5, rule 11). Read from styles.css: if someone changes a color, this test measures it.

/** The sheet's `selectors { variables }` blocks (without comments), in order. */
const withoutComments = css.replace(/\/\*[\s\S]*?\*\//g, '')
const blocks = [...withoutComments.matchAll(/([^{};]+)\{([^{}]*)\}/g)].map((m) => ({
  selectors: (m[1] ?? '').split(',').map((x) => x.trim()),
  variables: Object.fromEntries(
    [...(m[2] ?? '').matchAll(/--([a-z0-9-]+):\s*(#[0-9a-f]{6})/gi)].map((v) => [v[1], v[2]]),
  ),
}))

/** The colors that apply in that mode, applying the cascade in sheet order. */
function variables(dark: boolean): Record<string, string> {
  const applying = [':root', ...(dark ? [':root.dark'] : [])]
  const v: Record<string, string> = {}
  for (const b of blocks)
    if (b.selectors.some((x) => applying.includes(x))) Object.assign(v, b.variables)
  return v
}

function luminance(hex: string): number {
  const channel = (i: number) => {
    const c = Number.parseInt(hex.slice(i, i + 2), 16) / 255
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5)
}

function contrast(a: string, b: string): number {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p) as [number, number]
  return (x + 0.05) / (y + 0.05)
}

const TONES = ['action', 'free', 'progress', 'alert', 'neutral']

describe.each([
  ['light', false],
  ['dark', true],
] as const)('AA contrast: %s', (_name, dark) => {
  const v = variables(dark)

  it('defines all the colors', () => {
    for (const name of [
      'background',
      'surface',
      'surface-2',
      'border',
      'foreground',
      'muted',
      'focus',
    ])
      expect(v[name], name).toBeDefined()
    for (const tone of TONES)
      for (const variant of ['strong', 'soft', 'text'])
        expect(v[`${tone}-${variant}`], `${tone}-${variant}`).toBeDefined()
  })

  it('text is readable on the background and the surfaces', () => {
    for (const background of ['background', 'surface', 'surface-2'])
      for (const text of ['foreground', 'muted'])
        expect(
          contrast(v[text] as string, v[background] as string),
          `${text} over ${background}`,
        ).toBeGreaterThanOrEqual(4.5)
  })

  it('the controls border stands out from its background (3:1, WCAG 1.4.11)', () => {
    for (const background of ['background', 'surface', 'surface-2'])
      expect(
        contrast(v.border as string, v[background] as string),
        `border over ${background}`,
      ).toBeGreaterThanOrEqual(3)
  })

  it('the focus ring is visible on any background (3:1)', () => {
    for (const background of ['background', 'surface', 'surface-2'])
      expect(contrast(v.focus as string, v[background] as string)).toBeGreaterThanOrEqual(3)
  })

  it('the action color is enough to mark what is chosen (3:1)', () => {
    // The underline of a tab and the border of a chosen option.
    for (const background of ['background', 'surface'])
      expect(
        contrast(v['action-text'] as string, v[background] as string),
        `action-text over ${background}`,
      ).toBeGreaterThanOrEqual(4.5)
  })

  it('text and soft text are readable on the sidebar', () => {
    for (const text of ['foreground', 'muted'])
      expect(contrast(v[text] as string, v.sidebar as string), text).toBeGreaterThanOrEqual(4.5)
  })

  it('the notice (surface text on a neutral background) is readable', () => {
    expect(contrast(v.surface as string, v['neutral-text'] as string)).toBeGreaterThanOrEqual(4.5)
  })

  it.each(TONES)('%s: white text on the strong tone and its text on the soft one', (tone) => {
    expect(contrast('#ffffff', v[`${tone}-strong`] as string)).toBeGreaterThanOrEqual(4.5)
    expect(
      contrast(v[`${tone}-text`] as string, v[`${tone}-soft`] as string),
    ).toBeGreaterThanOrEqual(4.5)
  })
})

describe('one look for every restaurant (ADR-024)', () => {
  it('no rule of the sheet depends on a brand', () => {
    expect(css).not.toMatch(/data-brand|--brand/)
  })
})
