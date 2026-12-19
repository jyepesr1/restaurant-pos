import { beforeEach, describe, expect, it, vi } from 'vitest'
import { hooks, mount, walk } from '../floor/hook-runtime'
import type { Me } from './api'
import { me } from './testing'

// «Editar» in the panel (closing of phase 1): it opens on the last tab used, and the editor on view
// is always one the session may open, also when the session loses a permission meanwhile. Runs on
// the tiny hook runtime (no DOM), reading the element tree.

vi.mock('react', async () => ({
  ...(await vi.importActual<object>('react')),
  ...hooks,
  useId: () => 'edit',
}))
vi.mock('../ui/theme', () => ({
  useTheme: () => ({ theme: 'system', dark: false, select: () => {} }),
}))

const { PanelEdit } = await import('./PanelEdit')

let storage: Map<string, string>
beforeEach(() => {
  storage = new Map()
  vi.stubGlobal('sessionStorage', {
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => void storage.set(k, v),
  })
})

const api = {
  records: vi.fn(async () => ({ version: 1, location_id: 'L', records: [] })),
  edit: vi.fn(),
  uploadPhoto: vi.fn(),
}

function open(first: Me) {
  let current = first
  const m = mount(() => PanelEdit({ api: api as never, me: current }))
  const shown = () =>
    [...walk(m.tree)].find((e) => typeof e.props.tab === 'string' && !('tabs' in e.props))?.props
      .tab
  const tabs = () =>
    (
      [...walk(m.tree)].find((e) => Array.isArray(e.props.tabs))?.props.tabs as { key: string }[]
    )?.map((t) => t.key) ?? []
  return {
    m,
    shown,
    tabs,
    async become(next: Me) {
      current = next
      await m.act(() => {})
    },
  }
}

const OWNER = ['remote_access', 'edit_catalog', 'manage_devices', 'manage_users']

describe('PanelEdit', () => {
  it('shows the tabs the role may open, each editor for its permission', () => {
    const e = open(me(OWNER))
    expect(e.tabs()).toEqual(['menu', 'floor_plan', 'kitchen', 'register', 'staff', 'brand'])
    expect(e.shown()).toBe('menu')
    expect(open(me(['remote_access', 'manage_devices'])).tabs()).toEqual(['kitchen', 'register'])
  })

  it('opens where it was left in this browser tab, if the role may open it', () => {
    storage.set('faro.panel.edit-tab', 'floor_plan')
    expect(open(me(OWNER)).shown()).toBe('floor_plan')
    storage.set('faro.panel.edit-tab', 'staff')
    expect(open(me(['remote_access', 'edit_catalog'])).shown()).toBe('menu')
    storage.set('faro.panel.edit-tab', 'algo-viejo')
    expect(open(me(OWNER)).shown()).toBe('menu')
  })

  it('a permission lost meanwhile takes its editor off at once', async () => {
    storage.set('faro.panel.edit-tab', 'staff')
    const e = open(me(OWNER))
    expect(e.shown()).toBe('staff')
    await e.become(me(['remote_access', 'edit_catalog', 'manage_devices']))
    expect(e.shown()).toBe('menu')
    expect(e.tabs()).not.toContain('staff')
  })

  it('without anything to edit, it says so', () => {
    const e = open(me(['remote_access', 'view_reports']))
    expect(e.shown()).toBeUndefined()
  })
})
