import fc from 'fast-check'

/**
 * Any Unicode code point, lone surrogates included: the same characters as `unit: 'binary'`,
 * built from integers. `binary` costs ~60 times more to generate and pushed the property tests
 * past Vitest's 5 s timeout on a loaded CI runner.
 */
export const anyCodePoint = fc
  .integer({ min: 0, max: 0x10ffff })
  .map((n) => String.fromCodePoint(n))
