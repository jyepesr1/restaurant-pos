import { describe, expect, it } from 'vitest'
import { categoryIcon } from './category-icon'

describe('the icon of a product without a photo, by its category', () => {
  it('the pilot categories get an icon of their own', () => {
    expect(categoryIcon('Dolci', 'Cocina')).toBe('dessert')
    expect(categoryIcon('Vini', 'Barra')).toBe('wine')
    expect(categoryIcon('Hamburger', 'Cocina')).toBe('burger')
    expect(categoryIcon('Al Forno', 'Cocina')).toBe('pizza')
    expect(categoryIcon('Bibite', 'Barra')).toBe('bottle')
    expect(categoryIcon('Analcolici', 'Barra')).toBe('bottle')
    expect(categoryIcon('Spritz', 'Barra')).toBe('glass')
    expect(categoryIcon('Postres', 'Cocina')).toBe('dessert')
    expect(categoryIcon('Café', 'Barra')).toBe('coffee')
  })

  it('a name that says nothing goes by its station', () => {
    expect(categoryIcon('Antipasti', 'Cocina')).toBe('dish')
    expect(categoryIcon('Especiales', 'Barra')).toBe('glass')
    expect(categoryIcon('Especiales', '')).toBe('dish')
  })
})
