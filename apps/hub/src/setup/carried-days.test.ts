import { describe, expect, it } from 'vitest'
import { carriedDays } from './install'

// What a new PC accepts as the tip pool the cloud carried for the days before its history
// (closing of the Phase 1 money items).

describe('the tip pool days the cloud carries at install', () => {
  it('keeps real days in whole pesos, without the empty ones', () => {
    expect(carriedDays({ '2026-10-20': 5_000, '2026-10-21': 0, '2026-10-22': -300 })).toEqual({
      '2026-10-20': 5_000,
      '2026-10-22': -300,
    })
    expect(carriedDays({})).toEqual({})
  })

  it('keeps a day from the history on: an earlier void of a payment of that day', () => {
    // The payment of the 24th came down; its void of the 23rd did not: the cloud carries -3.000
    // on the 24th so that the pool of the new PC is the same.
    expect(carriedDays({ '2026-10-24': -3_000 })).toEqual({ '2026-10-24': -3_000 })
  })

  it('refuses what is not days and whole pesos', () => {
    for (const raw of [
      null,
      [],
      'x',
      { '24-10-2026': 1 },
      { '2026-10-20': 1.5 },
      { '2026-10-20': '1' },
    ])
      expect(carriedDays(raw)).toBeNull()
  })
})
