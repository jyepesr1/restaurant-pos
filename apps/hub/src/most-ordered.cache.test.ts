import { describe, expect, it, vi } from 'vitest'
import { cachedMostOrdered, daysBefore, MOST_ORDERED_TTL_MS } from './most-ordered'

// The cache of «Lo más pedido»: the list is reused for 10 minutes and recomputed after, or if the
// clock goes backwards. The database is a stub that counts how many times it was read.

function fakeDb() {
  const reads = { n: 0 }
  const db = {
    prepare: (sql: string) => ({
      get: () => {
        reads.n++
        return { config: '{}', time_zone: 'America/Bogota' }
      },
      all: () => [],
      run: () => ({}),
      sql,
    }),
    exec: vi.fn(),
  }
  return { db: db as never, reads }
}

describe('cachedMostOrdered', () => {
  it('reuses the list inside the TTL and recomputes at it', () => {
    const { db, reads } = fakeDb()
    let now = Date.parse('2026-10-24T15:00:00.000Z')
    const get = cachedMostOrdered(db, 'r', () => new Date(now).toISOString())
    get()
    const first = reads.n
    expect(first).toBeGreaterThan(0)
    now += MOST_ORDERED_TTL_MS - 1
    get()
    expect(reads.n).toBe(first)
    now += 1
    get()
    expect(reads.n).toBeGreaterThan(first)
  })

  it('a clock that goes backwards recomputes instead of serving a list from the future', () => {
    const { db, reads } = fakeDb()
    let now = Date.parse('2026-10-24T15:00:00.000Z')
    const get = cachedMostOrdered(db, 'r', () => new Date(now).toISOString())
    get()
    const first = reads.n
    now -= 60_000
    get()
    expect(reads.n).toBeGreaterThan(first)
  })
})

describe('daysBefore edges', () => {
  it('zero days is the same day; across a leap day and a year', () => {
    expect(daysBefore('2026-10-24', 0)).toBe('2026-10-24')
    expect(daysBefore('2028-03-01', 1)).toBe('2028-02-29')
    expect(daysBefore('2026-01-01', 1)).toBe('2025-12-31')
  })
})
