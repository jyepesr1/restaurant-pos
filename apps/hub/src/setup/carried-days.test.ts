import { describe, expect, it } from 'vitest'
import { carriedDays } from './install'

// What a new PC accepts as the tip pool the cloud carried for the days before its history
// (closing of the Phase 1 money items).

describe('the tip pool days the cloud carries at install', () => {
  it('keeps real days before the history, in whole pesos, without the empty ones', () => {
    expect(
      carriedDays({ '2026-10-20': 5_000, '2026-10-21': 0, '2026-10-22': -300 }, '2026-10-24'),
    ).toEqual({
      '2026-10-20': 5_000,
      '2026-10-22': -300,
    })
    expect(carriedDays({}, '2026-10-24')).toEqual({})
  })

  it('refuses a day from the history on: its events came down too, it would count twice', () => {
    expect(carriedDays({ '2026-10-24': 3_000 }, '2026-10-24')).toBeNull()
    expect(carriedDays({ '2026-10-20': 1_000, '2026-10-25': 3_000 }, '2026-10-24')).toBeNull()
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
      expect(carriedDays(raw, '2026-10-24')).toBeNull()
  })
})
