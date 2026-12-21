import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    // Seeded property tests over every width and code page: alone they take about a second, but
    // with the other packages running at once (pnpm check, CI) some pass the default 5 s.
    testTimeout: 30_000,
  },
})
