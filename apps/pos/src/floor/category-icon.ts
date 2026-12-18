import type { IconName } from '../ui/icons'

// The icon of a product without a photo (closing of phase 1): by its category's name, in Spanish
// or in the Italian of the pilot's menu; if the name says nothing, by its station (bar or kitchen).

const BY_NAME: [RegExp, IconName][] = [
  [/dolc|postre|dessert|helad|torta|gelat/i, 'dessert'],
  [/vin[oi]\b|vinos|wine/i, 'wine'],
  [/caf+[eéè]|coffee|tinto|espresso/i, 'coffee'],
  [/hamburg|burger/i, 'burger'],
  [/pizz|forno/i, 'pizza'],
  [/soda|bibit|gaseos|refresc|analcol|jugo|agua|limonad/i, 'bottle'],
  [
    /spritz|c[oó]ctel|cocktail|classic|firma|sangr|licor|liquor|trago|cervez|bebida|bar\b/i,
    'glass',
  ],
]

export function categoryIcon(category: string, station: string): IconName {
  for (const [pattern, icon] of BY_NAME) if (pattern.test(category)) return icon
  return /barra|bar\b|bebida/i.test(station) ? 'glass' : 'dish'
}
