import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  cleanSlug,
  preferredRestaurant,
  rememberChosen,
  rememberedRestaurant,
  rememberedRestaurantId,
  rememberRestaurant,
  slugFromPath,
} from './restaurant'

// Which restaurant the panel signs in to: `/r/<slug>` and what is remembered on the phone.

afterEach(() => vi.unstubAllGlobals())

describe('the restaurant of the panel', () => {
  it('reads the slug of /r/<slug>, and nothing from other addresses', () => {
    expect(slugFromPath('/r/la-spritzzeria')).toBe('la-spritzzeria')
    expect(slugFromPath('/r/La-Spritzzeria/')).toBe('la-spritzzeria')
    expect(slugFromPath('/r/La%20Spritzzer%C3%ADa')).toBe('la-spritzzeria')
    expect(slugFromPath('/')).toBeNull()
    expect(slugFromPath('/reports')).toBeNull()
    expect(slugFromPath('/r/')).toBeNull()
    expect(slugFromPath('/r/a/b')).toBeNull()
    expect(slugFromPath('/r/%E0%A4%A')).toBeNull()
  })

  it('what was typed becomes a slug: no accents, capitals or spaces', () => {
    expect(cleanSlug(' La Spritzzería ')).toBe('la-spritzzeria')
    expect(cleanSlug('café  del  parque!')).toBe('cafe-del-parque')
    expect(cleanSlug('---')).toBe('')
    expect(cleanSlug('x'.repeat(80))).toHaveLength(60)
  })

  it('remembers it on the device', () => {
    const saved = new Map<string, string>()
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => saved.get(k) ?? null,
      setItem: (k: string, v: string) => saved.set(k, v),
    })
    expect(rememberedRestaurant()).toBe('')
    rememberRestaurant('la-spritzzeria')
    expect(rememberedRestaurant()).toBe('la-spritzzeria')
  })

  it('without storage (private mode) it neither fails nor remembers', () => {
    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new Error('SecurityError')
      },
      setItem: () => {
        throw new Error('SecurityError')
      },
    })
    expect(() => rememberRestaurant('x')).not.toThrow()
    expect(rememberedRestaurant()).toBe('')
  })
})

describe('the restaurant of an account with several (ADR-019)', () => {
  const R1 = '01HZX0000000000000000000R1'
  const R2 = '01HZX0000000000000000000R2'
  const restaurants = [
    { id: R1, name: 'La Spritzzería', slug: 'la-spritzzeria' },
    { id: R2, name: 'Café del Parque', slug: 'cafe-del-parque' },
  ]

  it('opens the only one, the remembered one, or the one of /r/<slug>; otherwise the person chooses', () => {
    expect(preferredRestaurant([restaurants[0] as never], { id: null, slug: '' })?.id).toBe(R1)
    expect(preferredRestaurant(restaurants, { id: R2, slug: '' })?.id).toBe(R2)
    expect(preferredRestaurant(restaurants, { id: null, slug: 'cafe-del-parque' })?.id).toBe(R2)
    // The remembered id wins over the slug.
    expect(preferredRestaurant(restaurants, { id: R1, slug: 'cafe-del-parque' })?.id).toBe(R1)
    expect(preferredRestaurant(restaurants, { id: null, slug: '' })).toBeNull()
    // A restaurant the account no longer has is not opened.
    expect(
      preferredRestaurant(restaurants, { id: '01HZX0000000000000000000R9', slug: 'otro' }),
    ).toBeNull()
  })

  it('remembers the chosen one by id and slug; an odd id is not trusted', () => {
    const saved = new Map<string, string>()
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => saved.get(k) ?? null,
      setItem: (k: string, v: string) => saved.set(k, v),
    })
    expect(rememberedRestaurantId()).toBeNull()
    rememberChosen(restaurants[1] as never)
    expect(rememberedRestaurantId()).toBe(R2)
    expect(rememberedRestaurant()).toBe('cafe-del-parque')
    saved.set('faro-panel:restaurant-id', 'not-an-id')
    expect(rememberedRestaurantId()).toBeNull()
  })
})
