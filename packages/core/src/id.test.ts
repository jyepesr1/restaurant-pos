import { describe, expect, it } from 'vitest'
import { idTime, isValidId, newId } from './id'

describe('newId', () => {
  it('generates valid 26-character ULIDs', () => {
    const id = newId()
    expect(id).toHaveLength(26)
    expect(isValidId(id)).toBe(true)
  })

  it('never repeats and keeps the order even when created in the same millisecond', () => {
    const ids = Array.from({ length: 10_000 }, () => newId())
    expect(new Set(ids).size).toBe(ids.length)
    expect([...ids].sort()).toEqual(ids)
  })

  it('rejects values that are not ULIDs', () => {
    expect(isValidId('mesa-5')).toBe(false)
    expect(isValidId('')).toBe(false)
  })

  it('rejects lowercase or out-of-range ULIDs', () => {
    const id = newId()
    expect(isValidId(id.toLowerCase())).toBe(false)
    expect(isValidId(`8${id.slice(1)}`)).toBe(false)
  })
})

describe('idTime', () => {
  it('says when the id was made', () => {
    const before = Date.now()
    const at = idTime(newId())
    expect(at).toBeGreaterThanOrEqual(before)
    expect(at).toBeLessThanOrEqual(Date.now() + 1)
    expect(idTime('01ARZ3NDEKTSV4RRFFQ69G5FAV')).toBe(1_469_922_850_259)
  })

  it('of something else, nothing (it compares with no date)', () => {
    expect(idTime('hub-1')).toBeNaN()
    expect(idTime('')).toBeNaN()
  })
})
