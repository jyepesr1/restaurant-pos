import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

// Fading text with `opacity-*` takes it under AA (review of 1.11b: `text-muted` on a card at 60 %
// gave 3.7:1 in dark mode and 2.7:1 in light). The colors are measured in contrast.test.ts; this
// checks no screen fades them again. Allowed: a disabled control (WCAG exempts it) and a photo.

const root = new URL('..', import.meta.url).pathname
const screens = ['floor', 'panel', 'ui'].flatMap((dir) =>
  readdirSync(join(root, dir))
    .filter((f) => f.endsWith('.tsx') && !f.includes('.test.'))
    .map((f) => join(dir, f)),
)

describe('no faded text on the screens', () => {
  it.each(screens)('%s', (file) => {
    const faded = readFileSync(join(root, file), 'utf8')
      .split('\n')
      .flatMap((line, i) =>
        [...line.matchAll(/(\S*)opacity-(\d+)/g)]
          .filter(([, prefix]) => !prefix?.includes('disabled:'))
          .filter(([, , value]) => Number(value) < 100)
          // A sold-out product's photo: an image, not text.
          .filter(() => !/<img|object-cover/.test(line))
          .map(() => `${file}:${i + 1}: ${line.trim()}`),
      )
    expect(faded).toEqual([])
  })
})
