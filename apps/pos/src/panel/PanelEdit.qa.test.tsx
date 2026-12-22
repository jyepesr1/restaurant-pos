import { beforeEach, describe, expect, it, vi } from 'vitest'
import { hooks, mount, walk } from '../floor/hook-runtime'
import { me } from './testing'

// QA of «Editar» in the panel: the guards the editors register (browser back and the panel's own
// navigation) go away when the editor does, and the tabs follow the role's permissions.

vi.mock('react', async () => ({
  ...(await vi.importActual<object>('react')),
  ...hooks,
  useId: () => 'edit',
}))
vi.mock('../ui/theme', () => ({
  useTheme: () => ({ theme: 'system', dark: false, select: () => {} }),
}))

// A browser that is just enough for `route.ts`: popstate goes to the listeners when going back.
class FakeWindow extends EventTarget {}
const fakeWindow = new FakeWindow()
const stack: string[] = ['/panel']
let at = 0
const fakeHistory = {
  pushState: (_s: unknown, _t: string, url: string) => {
    stack.splice(at + 1)
    stack.push(url)
    at++
  },
  back: () => {
    if (at === 0) return
    at--
    fakeWindow.dispatchEvent(new Event('popstate'))
  },
}
vi.stubGlobal('window', fakeWindow)
vi.stubGlobal('history', fakeHistory)
vi.stubGlobal('location', {
  get pathname() {
    return stack[at]
  },
  search: '',
})

const { editTabsFor, PanelEdit } = await import('./PanelEdit')
const { leaveThen } = await import('../ui/route')

let storage: Map<string, string>
beforeEach(() => {
  storage = new Map()
  vi.stubGlobal('sessionStorage', {
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => void storage.set(k, v),
  })
  stack.splice(0, stack.length, '/panel/editar')
  at = 0
})

type Frame = (p: { guardExit?: (proceed: () => void) => void; children?: unknown }) => unknown
const api = {
  records: vi.fn(async () => ({ version: 1, location_id: 'L', records: [] })),
  edit: vi.fn(),
  uploadPhoto: vi.fn(),
}

/** The `Frame` the panel gives its editors. */
function frameOf(): Frame {
  const m = mount(() => PanelEdit({ api: api as never, me: me(['remote_access', 'edit_catalog']) }))
  for (const e of walk(m.tree)) {
    const v = e.props.value as { Frame?: Frame } | undefined
    if (v?.Frame) return v.Frame
  }
  throw new Error('No Frame in the provider')
}

describe('the editors’ guards', () => {
  it('an editor with a guard asks before the panel navigates, and not after it unmounts', async () => {
    const Frame = frameOf()
    const ask = vi.fn()
    const editor = mount(() => Frame({ guardExit: ask }))
    const go = vi.fn()
    leaveThen(go)
    expect(ask).toHaveBeenCalledTimes(1)
    expect(go).not.toHaveBeenCalled()
    editor.unmount()
    leaveThen(go)
    expect(go).toHaveBeenCalledTimes(1)
  })

  it('an editor without a guard does not hold the navigation', () => {
    const Frame = frameOf()
    mount(() => Frame({}))
    const go = vi.fn()
    leaveThen(go)
    expect(go).toHaveBeenCalledTimes(1)
  })

  it('the guard the editor gives later is the one asked (no stale closure)', async () => {
    const Frame = frameOf()
    const first = vi.fn()
    const second = vi.fn()
    let current = first
    const editor = mount(() => Frame({ guardExit: (p) => current(p) }))
    current = second
    await editor.act(() => {})
    leaveThen(() => {})
    expect(second).toHaveBeenCalledTimes(1)
    expect(first).not.toHaveBeenCalled()
    editor.unmount()
  })

  it('the browser back is asked while the editor is open, stays on the screen if refused, and goes after unmount', async () => {
    const Frame = frameOf()
    stack.splice(0, stack.length, '/panel', '/panel/editar')
    at = 1
    let proceed: (() => void) | null = null
    const editor = mount(() =>
      Frame({
        guardExit: (p) => {
          proceed = p
        },
      }),
    )
    fakeHistory.back()
    expect(proceed).not.toBeNull()
    // Still on the editor's address (the question is open).
    expect(stack[at]).toBe('/panel/editar')
    // The person says «Salir»: now it goes back for real.
    ;(proceed as unknown as () => void)()
    expect(stack[at]).toBe('/panel')
    editor.unmount()
  })

  it('after unmount the browser back is not held', () => {
    const Frame = frameOf()
    stack.splice(0, stack.length, '/panel', '/panel/editar')
    at = 1
    const ask = vi.fn()
    const editor = mount(() => Frame({ guardExit: ask }))
    editor.unmount()
    fakeHistory.back()
    expect(ask).not.toHaveBeenCalled()
    expect(stack[at]).toBe('/panel')
  })

  it('a guard that is taken away (guardExit becomes undefined) stops holding', async () => {
    const Frame = frameOf()
    let guard: ((p: () => void) => void) | undefined = vi.fn()
    const editor = mount(() => Frame({ guardExit: guard }))
    guard = undefined
    await editor.act(() => {})
    const go = vi.fn()
    leaveThen(go)
    expect(go).toHaveBeenCalledTimes(1)
  })
})

describe('the tabs follow the permissions', () => {
  const tabKeys = (m: ReturnType<typeof mount>) =>
    (
      [...walk(m.tree)].find((e) => Array.isArray(e.props.tabs))?.props.tabs as
        | { key: string }[]
        | undefined
    )?.map((t) => t.key) ?? []

  it('only edit_prices opens the menu and nothing else', () => {
    const m = mount(() =>
      PanelEdit({ api: api as never, me: me(['remote_access', 'edit_prices']) }),
    )
    const shown = [...walk(m.tree)].find(
      (e) => typeof e.props.tab === 'string' && !('tabs' in e.props),
    )
    expect(shown?.props.tab).toBe('menu')
    expect(tabKeys(m)).not.toContain('floor_plan')
  })

  it('manage_users opens staff alone, and one tab needs no row of tabs', () => {
    expect(editTabsFor(['remote_access', 'manage_users']).map((t) => t.tab)).toEqual(['staff'])
    const m = mount(() =>
      PanelEdit({ api: api as never, me: me(['remote_access', 'manage_users']) }),
    )
    expect(tabKeys(m)).toEqual([])
  })

  it('a storage that throws (private mode) does not break opening or choosing', () => {
    vi.stubGlobal('sessionStorage', {
      getItem: () => {
        throw new Error('denied')
      },
      setItem: () => {
        throw new Error('denied')
      },
    })
    const m = mount(() =>
      PanelEdit({ api: api as never, me: me(['remote_access', 'edit_catalog']) }),
    )
    expect(tabKeys(m)).toEqual(['menu', 'floor_plan'])
  })

  it('a lost permission while a guard is registered still lets the panel navigate after unmount', async () => {
    let current = me(['remote_access', 'edit_catalog'])
    const m = mount(() => PanelEdit({ api: api as never, me: current }))
    current = me(['remote_access'])
    await m.act(() => {})
    const go = vi.fn()
    leaveThen(go)
    expect(go).toHaveBeenCalledTimes(1)
    m.unmount()
  })
})
