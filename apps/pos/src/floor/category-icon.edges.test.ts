import { describe, expect, it } from 'vitest'
import { categoryIcon } from './category-icon'

// More names for the icon of a product without a photo (closing of phase 1): accents, case, the
// station as fallback, and words that look like another category.

describe('categoryIcon edges', () => {
  it('ignores case and takes accents or none', () => {
    expect(categoryIcon('CAFÉ', 'Barra')).toBe('coffee')
    expect(categoryIcon('cafe', 'Barra')).toBe('coffee')
    expect(categoryIcon('Cócteles', 'Barra')).toBe('glass')
    expect(categoryIcon('Cocteles de autor', 'Barra')).toBe('glass')
  })

  it('the Italian «Caffè» (double f) is coffee like the Spanish one', () => {
    expect(categoryIcon('Caffè', 'Barra')).toBe('coffee')
    expect(categoryIcon('Caffetteria', 'Barra')).toBe('coffee')
  })

  it('wine in Spanish, in Italian, and the plural', () => {
    // The wine rule comes before the coffee one: «Vino tinto» is wine, not «tinto» (coffee).
    expect(categoryIcon('Vino tinto', 'Barra')).toBe('wine')
    expect(categoryIcon('Vinos', 'Barra')).toBe('wine')
    expect(categoryIcon('Vino', 'Barra')).toBe('wine')
    expect(categoryIcon('Wine list', 'Barra')).toBe('wine')
  })

  it('the first rule that matches wins: sweets before drinks', () => {
    expect(categoryIcon('Postres y bebidas', 'Barra')).toBe('dessert')
    expect(categoryIcon('Helados', 'Cocina')).toBe('dessert')
    expect(categoryIcon('Gelato', 'Cocina')).toBe('dessert')
  })

  it('a word that only contains another does not match: «Pizzería» is a pizza, «Bar» a glass', () => {
    expect(categoryIcon('Pizzas', 'Cocina')).toBe('pizza')
    expect(categoryIcon('Bar', 'Cocina')).toBe('glass')
    expect(categoryIcon('Barbacoa', 'Cocina')).toBe('dish')
  })

  it('empty and odd names go by the station and never throw', () => {
    expect(categoryIcon('', '')).toBe('dish')
    expect(categoryIcon('   ', 'Barra')).toBe('glass')
    expect(categoryIcon('???', 'Bebidas')).toBe('glass')
    expect(categoryIcon('🍕', 'Cocina')).toBe('dish')
    expect(categoryIcon('x'.repeat(10_000), 'Cocina')).toBe('dish')
  })
})
