import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import {
  AUTHORIZABLE_PERMISSIONS,
  CONFIG_PERMISSIONS,
  DEFAULT_ROLES,
  EMAIL_PERMISSIONS,
  isEmail,
  isValidPassword,
  normalizeEmail,
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
  ROLE_KEYS,
} from './permissions'

// Properties of the ADR-019 sign-in rules: emails as stored and passwords as accepted.

const local = fc.stringMatching(/^[a-z0-9][a-z0-9._-]{0,20}$/)
const domain = fc.stringMatching(/^[a-z0-9]{1,10}\.[a-z]{2,5}$/)
const email = fc.tuple(local, domain).map(([l, d]) => `${l}@${d}`)

describe('emails as stored', () => {
  it('is idempotent and its result is accepted by isEmail', () => {
    fc.assert(
      fc.property(email, (e) => {
        const n = normalizeEmail(e)
        expect(n).not.toBeNull()
        expect(normalizeEmail(n as string)).toBe(n)
        expect(isEmail(n)).toBe(true)
      }),
    )
  })

  it('case and surrounding whitespace never change who the email is', () => {
    const space = fc.stringMatching(/^[ \t\n]{0,4}$/)
    fc.assert(
      fc.property(email, space, space, (e, before, after) => {
        expect(normalizeEmail(`${before}${e.toUpperCase()}${after}`)).toBe(e)
      }),
    )
  })

  it('whatever it returns is lowercase, trimmed, has no spaces and fits 254', () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 300 }), (s) => {
        const n = normalizeEmail(s)
        if (n === null) return
        expect(n).toBe(n.toLowerCase())
        expect(n).toBe(n.trim())
        expect(/\s/.test(n)).toBe(false)
        expect(n.length).toBeLessThanOrEqual(254)
        expect(n.split('@')).toHaveLength(2)
      }),
      { numRuns: 500 },
    )
  })

  it('an email with an inner space or two @ is never valid', () => {
    fc.assert(
      fc.property(local, local, domain, (a, b, d) => {
        expect(normalizeEmail(`${a} ${b}@${d}`)).toBeNull()
        expect(normalizeEmail(`${a}@${b}@${d}`)).toBeNull()
      }),
    )
  })

  it('isEmail is false for anything that is not already in stored form', () => {
    fc.assert(
      fc.property(email, (e) => {
        expect(isEmail(` ${e}`)).toBe(false)
        expect(isEmail(e.toUpperCase())).toBe(e.toUpperCase() === e)
      }),
    )
    for (const v of [null, undefined, 3, {}, []]) expect(isEmail(v)).toBe(false)
  })
})

describe('passwords as accepted', () => {
  it('the length is counted after NFC, between the minimum and the maximum', () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 260 }), (s) => {
        const n = s.normalize('NFC').length
        expect(isValidPassword(s)).toBe(n >= PASSWORD_MIN_LENGTH && n <= PASSWORD_MAX_LENGTH)
      }),
      { numRuns: 500 },
    )
  })

  it('NFC and NFD spellings of the same password are both valid or both not', () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 40 }), (s) => {
        expect(isValidPassword(s.normalize('NFD'))).toBe(isValidPassword(s.normalize('NFC')))
      }),
    )
  })

  it('the boundaries: 9 no, 10 yes, 200 yes, 201 no', () => {
    expect(isValidPassword('a'.repeat(9))).toBe(false)
    expect(isValidPassword('a'.repeat(10))).toBe(true)
    expect(isValidPassword('a'.repeat(200))).toBe(true)
    expect(isValidPassword('a'.repeat(201))).toBe(false)
  })
})

describe('who authorizes and who needs an email, by role', () => {
  it('no role that signs in with PIN (supervisor, waiter) has a permission that needs an email', () => {
    for (const key of ['supervisor', 'waiter'] as const)
      for (const p of DEFAULT_ROLES[key].permissions)
        expect(EMAIL_PERMISSIONS.has(p), `${key} has ${p}`).toBe(false)
  })

  it('the supervisor holds every authorizable permission and configures nothing', () => {
    const has = new Set(DEFAULT_ROLES.supervisor.permissions)
    for (const p of AUTHORIZABLE_PERMISSIONS) expect(has.has(p)).toBe(true)
    for (const p of CONFIG_PERMISSIONS) expect(has.has(p)).toBe(false)
  })

  it('the waiter authorizes nothing', () => {
    for (const p of DEFAULT_ROLES.waiter.permissions)
      expect(AUTHORIZABLE_PERMISSIONS.has(p), p).toBe(false)
  })

  it('configuring is a subset of what needs an email', () => {
    for (const p of CONFIG_PERMISSIONS) expect(EMAIL_PERMISSIONS.has(p)).toBe(true)
  })

  it('every built-in role has a name, they are all different and the keys are unique', () => {
    expect(new Set(ROLE_KEYS).size).toBe(ROLE_KEYS.length)
    const names = ROLE_KEYS.map((k) => DEFAULT_ROLES[k].name)
    expect(new Set(names).size).toBe(names.length)
  })
})
