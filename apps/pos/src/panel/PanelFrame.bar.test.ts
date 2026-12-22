import { describe, expect, it, vi } from 'vitest'
import { me } from './testing'

vi.mock('../ui/theme', () => ({
  useTheme: () => ({ theme: 'system', dark: false, select: () => {} }),
}))

const { phoneBar, sectionsFor } = await import('./PanelFrame')

// On the phone, whoever edits has «Editar» in the bar (review of 1.11b: a price was four taps away).

const bar = (permissions: string[]) => {
  const { inBar, inMore } = phoneBar(sectionsFor(me(permissions)))
  return { bar: inBar.map((s) => s.name), more: inMore.map((s) => s.name) }
}

describe('phoneBar', () => {
  it('without editing: the usual bar and the rest in «Más»', () => {
    expect(bar(['remote_access', 'view_reports'])).toEqual({
      bar: ['Hoy', 'Salón', 'Cocina', 'Alertas'],
      more: ['Caja', 'Reportes', 'Carta'],
    })
  })

  it('the owner who edits: «Editar» in the bar, «Cocina» moves to «Más»', () => {
    expect(bar(['remote_access', 'view_reports', 'edit_prices', 'manage_users'])).toEqual({
      bar: ['Hoy', 'Salón', 'Alertas', 'Editar'],
      more: ['Cocina', 'Caja', 'Reportes', 'Carta', 'Personal'],
    })
  })

  it('with room in the bar, nothing moves out', () => {
    expect(bar(['remote_access', 'edit_catalog'])).toEqual({
      bar: ['Salón', 'Cocina', 'Editar'],
      more: ['Carta'],
    })
  })

  it('«Inventario» is in «Más», only for whoever manages it', () => {
    const owner = ['remote_access', 'view_reports', 'edit_prices']
    expect(bar([...owner, 'manage_inventory'])).toEqual({
      bar: ['Hoy', 'Salón', 'Alertas', 'Editar'],
      more: ['Cocina', 'Caja', 'Reportes', 'Carta', 'Inventario'],
    })
    expect(bar(owner).more).not.toContain('Inventario')
  })

  it('every section is either in the bar or in «Más», once', () => {
    const all = sectionsFor(me(['remote_access', 'view_reports', 'edit_prices', 'manage_users']))
    const { inBar, inMore } = phoneBar(all)
    expect([...inBar, ...inMore].map((s) => s.route).sort()).toEqual(all.map((s) => s.route).sort())
  })
})
