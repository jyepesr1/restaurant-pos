import { beforeEach, describe, expect, it, vi } from 'vitest'
import { hooks, mount, textOf, walk } from '../floor/hook-runtime'
import { me } from './testing'

// The panel without the «Marca» tab (ADR-024): whoever only manages the staff, and a phone that
// remembers «brand» as the last tab of «Editar».

vi.mock('react', async () => ({
  ...(await vi.importActual<object>('react')),
  ...hooks,
  useId: () => 'edit',
}))
vi.mock('../ui/theme', () => ({
  useTheme: () => ({ theme: 'system', dark: false, select: () => {} }),
}))

const { PanelEdit, editTabsFor, lastTab } = await import('./PanelEdit')
let storage: Map<string, string>
beforeEach(() => {
  storage = new Map([['faro.panel.edit-tab', 'brand']])
  vi.stubGlobal('sessionStorage', {
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => void storage.set(k, v),
  })
})

const api = { records: vi.fn(), edit: vi.fn(), uploadPhoto: vi.fn() }
const open = (permissions: string[]) => {
  const who = me(permissions)
  return mount(() => PanelEdit({ api: api as never, me: who }))
}
const tabList = (tree: unknown) => [...walk(tree)].find((e) => Array.isArray(e.props.tabs))
/** The `EditorOf` element says which editor is on view. */
const shown = (tree: unknown) =>
  [...walk(tree)].find((e) => typeof e.props.tab === 'string')?.props.tab

describe('«Editar» without the brand', () => {
  it('with only manage_users: one editor, the staff, without tabs', () => {
    expect(editTabsFor(['manage_users']).map((t) => t.tab)).toEqual(['staff'])
    const m = open(['manage_users'])
    expect(tabList(m.tree)).toBeUndefined()
    expect(shown(m.tree)).toBe('staff')
    expect(textOf(m.tree)).not.toContain('Marca')
  })

  it('a remembered «brand» tab opens the first one the role has, and is forgotten', () => {
    expect(lastTab()).toBeNull()
    const m = open(['edit_catalog', 'manage_devices', 'manage_users'])
    expect(shown(m.tree)).toBe('menu')
    expect(
      (tabList(m.tree)?.props.tabs as { key: string }[] | undefined)?.map((t) => t.key),
    ).toEqual(['menu', 'floor_plan', 'kitchen', 'register', 'staff'])
    expect(storage.get('faro.panel.edit-tab')).toBe('menu')
  })

  it('without any permission to edit says so', () => {
    const m = open([])
    expect(textOf(m.tree)).toContain('Tu rol no puede editar')
  })
})
