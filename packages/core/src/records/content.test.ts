import { describe, expect, it } from 'vitest'
import { contentOf, sameContent, splitConfig, withoutSecrets } from './content'

// A hub row as a cloud record and back (task 1.11b): what is the hub's alone stays out, and the
// configuration is split between the restaurant's keys and the location's.

describe('splitConfig', () => {
  it('puts the printer choices in the location and the rest in the restaurant', () => {
    expect(
      splitConfig(
        JSON.stringify({
          suggested_tip: 1000,
          pre_bill_printer_id: 'P',
          cash_drawer_printer_id: null,
        }),
      ),
    ).toEqual({
      restaurant: { suggested_tip: 1000 },
      location: { pre_bill_printer_id: 'P', cash_drawer_printer_id: null },
    })
  })

  it('a missing, broken or non-object configuration is empty', () => {
    const empty = { restaurant: {}, location: {} }
    expect(splitConfig(undefined)).toEqual(empty)
    expect(splitConfig('{broken')).toEqual(empty)
    expect(splitConfig('[1,2]')).toEqual(empty)
    expect(splitConfig('null')).toEqual(empty)
  })
})

describe('contentOf', () => {
  it('drops the id, the restaurant, the version and what is the hub’s alone', () => {
    expect(
      contentOf('users', {
        id: 'U',
        restaurant_id: 'R',
        version: 7,
        name: 'Ana',
        blocked_at: 'x',
        blocked_by: 'y',
        blocked_reason: 'z',
        description: undefined,
      }),
    ).toEqual({ name: 'Ana', description: null })
  })

  it('splits the restaurant’s configuration and gives the location its keys', () => {
    const config = JSON.stringify({ b: 1, a: 2, pre_bill_printer_id: 'P' })
    expect(contentOf('restaurants', { id: 'R', name: 'X', config }).config).toBe('{"a":2,"b":1}')
    expect(
      contentOf('locations', { id: 'L', name: 'S' }, { pre_bill_printer_id: 'P' }).config,
    ).toBe('{"pre_bill_printer_id":"P"}')
    expect(contentOf('locations', { id: 'L', name: 'S' })).not.toHaveProperty('config')
  })

  it('a credential keeps only its fields; an email person’s password is their account’s', () => {
    const email = contentOf('user_credentials', {
      user_id: 'U',
      email: 'ana@x.co',
      password_hash: 'scrypt$…',
      password_changed_at: 'T',
      account_link: 'linked',
      local_override: 'secret',
    })
    expect(email).toEqual({
      pin_hash: null,
      pin_generated_at: null,
      username: null,
      password_hash: null,
      password_changed_at: null,
      email: 'ana@x.co',
      account_link: 'linked',
    })
    expect(contentOf('user_credentials', { user_id: 'U', email: 'b@x.co' }).account_link).toBe(
      'needs_confirmation',
    )
    const pin = contentOf('user_credentials', {
      user_id: 'U',
      pin_hash: 'v',
      pin_generated_at: 'T',
    })
    expect(pin).toMatchObject({ pin_hash: 'v', account_link: 'local', email: null })
  })
})

describe('sameContent', () => {
  it('ignores the order of the keys, also inside the configuration', () => {
    expect(sameContent({ a: 1, b: 2 }, { b: 2, a: 1 })).toBe(true)
    expect(sameContent({ config: '{"a":1,"b":2}' }, { config: '{"b":2,"a":1}' })).toBe(true)
    expect(sameContent({ config: '{"a":1}' }, { config: '{"a":2}' })).toBe(false)
    expect(sameContent({ config: '{broken' }, { config: '{broken' })).toBe(true)
  })
})

describe('withoutSecrets', () => {
  it('the panel never sees verifiers nor the PIN salt', () => {
    expect(withoutSecrets('restaurants', { name: 'X', pin_salt: 's' })).toEqual({ name: 'X' })
    expect(
      withoutSecrets('user_credentials', { pin_hash: 'v', password_hash: null, email: null }),
    ).toEqual({
      email: null,
      has_pin: 1,
    })
    expect(withoutSecrets('user_credentials', { pin_hash: null })).toEqual({ has_pin: 0 })
    expect(withoutSecrets('products', { name: 'P' })).toEqual({ name: 'P' })
  })
})
