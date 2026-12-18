// Which restaurant the panel opens (docs/PANEL.md, ADR-019). One signs in with the Faro account,
// without naming the restaurant; an account with several restaurants chooses one, and the choice is
// remembered on this phone (its id). The address `/r/<slug>` still leaves a restaurant written in,
// as a preference. Storage may be missing (private mode): then it is only asked again.

import type { PanelRestaurant } from './api'

const KEY = 'faro-panel:restaurant'
const ID_KEY = 'faro-panel:restaurant-id'

/** The slug of `/r/<slug>`, in lowercase; null for any other address. */
export function slugFromPath(path: string): string | null {
  const match = /^\/r\/([^/]+)\/?$/.exec(path)
  if (!match?.[1]) return null
  let slug: string
  try {
    slug = decodeURIComponent(match[1])
  } catch {
    return null
  }
  const clean = cleanSlug(slug)
  return clean || null
}

/** What was typed, as a slug: «La Spritzzería » → «la-spritzzeria». */
export function cleanSlug(text: string): string {
  return text
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
}

export function rememberedRestaurant(): string {
  try {
    return localStorage.getItem(KEY) ?? ''
  } catch {
    return ''
  }
}

export function rememberRestaurant(slug: string) {
  try {
    localStorage.setItem(KEY, slug)
  } catch {
    // Without storage it is asked again next time.
  }
}

/** The id of the restaurant chosen last time on this phone, if it looks like one (a ULID). */
export function rememberedRestaurantId(): string | null {
  try {
    const id = localStorage.getItem(ID_KEY)
    return id && /^[0-9A-Z]{26}$/.test(id) ? id : null
  } catch {
    return null
  }
}

/** Remembers the chosen restaurant: its id and its slug (for `/r/<slug>`). */
export function rememberChosen(restaurant: PanelRestaurant) {
  try {
    localStorage.setItem(ID_KEY, restaurant.id)
    if (restaurant.slug) localStorage.setItem(KEY, restaurant.slug)
  } catch {
    // Without storage it is asked again next time.
  }
}

/**
 * The restaurant to open among the account's, without asking: the only one, or the one remembered
 * on this phone (by id, or by the slug of `/r/<slug>`). Null: the person chooses.
 */
export function preferredRestaurant(
  restaurants: readonly PanelRestaurant[],
  remembered: { id: string | null; slug: string },
): PanelRestaurant | null {
  if (restaurants.length === 1) return restaurants[0] ?? null
  return (
    restaurants.find((r) => remembered.id !== null && r.id === remembered.id) ??
    restaurants.find((r) => remembered.slug !== '' && r.slug === remembered.slug) ??
    null
  )
}
