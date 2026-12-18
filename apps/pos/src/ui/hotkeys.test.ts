import { beforeEach, describe, expect, it, vi } from 'vitest'

// Keyboard shortcuts (closing of phase 1). No DOM here: React's hooks are replaced by plain
// functions (effects run at once), and `window`, `document` and `HTMLElement` are small fakes.

const effects: (() => unknown)[] = []
vi.mock('react', () => ({
  useRef: <T>(value: T) => ({ current: value }),
  useState: <T>(init: T | (() => T)) => [
    typeof init === 'function' ? (init as () => T)() : init,
    () => {},
  ],
  useEffect: (fn: () => unknown) => {
    effects.push(fn)
  },
}))

class FakeElement {
  readonly tag: string
  readonly editable: boolean
  constructor(tag: string, editable = false) {
    this.tag = tag
    this.editable = editable
  }
  closest(selector: string) {
    const wanted = selector.split(',').map((s) => s.trim())
    if (wanted.includes(this.tag) || (this.editable && wanted.includes('[contenteditable="true"]')))
      return this
    return null
  }
}

let dialogOpen = false
const keydowns: ((e: KeyboardEvent) => void)[] = []

beforeEach(() => {
  effects.length = 0
  keydowns.length = 0
  dialogOpen = false
  vi.stubGlobal('HTMLElement', FakeElement)
  vi.stubGlobal('window', {
    addEventListener: (type: string, fn: (e: KeyboardEvent) => void) => {
      if (type === 'keydown') keydowns.push(fn)
    },
    removeEventListener: (type: string, fn: (e: KeyboardEvent) => void) => {
      if (type === 'keydown') keydowns.splice(keydowns.indexOf(fn), 1)
    },
  })
  vi.stubGlobal('document', { querySelector: () => (dialogOpen ? {} : null) })
})

async function mount(keys: Record<string, (() => void) | null | undefined>) {
  vi.resetModules()
  const register = (await import('./hotkeys')).useHotkeys
  register(keys)
  // The hook registered its listener inside an effect.
  const cleanup = effects.map((e) => e()).find((c) => typeof c === 'function') as
    | (() => void)
    | undefined
  return { cleanup }
}

function press(
  key: string,
  extra: Partial<Omit<KeyboardEvent, 'target'>> & { target?: unknown } = {},
) {
  const event = {
    key,
    repeat: false,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    defaultPrevented: false,
    target: null,
    preventDefault: vi.fn(),
    ...extra,
  }
  for (const listener of [...keydowns]) listener(event as unknown as KeyboardEvent)
  return event
}

describe('useHotkeys', () => {
  it('runs the action of a key, case-insensitively for letters, and stops the browser from using it', async () => {
    const d = vi.fn()
    await mount({ d })
    const e = press('D')
    expect(d).toHaveBeenCalledTimes(1)
    expect(e.preventDefault).toHaveBeenCalled()
    press('d')
    expect(d).toHaveBeenCalledTimes(2)
  })

  it('F keys and digits match by their exact name', async () => {
    const f6 = vi.fn()
    const one = vi.fn()
    await mount({ F6: f6, '1': one })
    press('F6')
    press('1')
    press('F7')
    press('f6')
    expect(f6).toHaveBeenCalledTimes(1)
    expect(one).toHaveBeenCalledTimes(1)
  })

  it('a key without an action, or with a null one, does nothing and is not prevented', async () => {
    await mount({ a: null, b: undefined })
    expect(press('a').preventDefault).not.toHaveBeenCalled()
    expect(press('b').preventDefault).not.toHaveBeenCalled()
    expect(press('z').preventDefault).not.toHaveBeenCalled()
  })

  it('does nothing with Ctrl, ⌘ or Alt (those are the browser’s), when held down, or if someone handled it', async () => {
    const d = vi.fn()
    await mount({ d })
    press('d', { ctrlKey: true })
    press('d', { metaKey: true })
    press('d', { altKey: true })
    press('d', { repeat: true })
    press('d', { defaultPrevented: true })
    expect(d).not.toHaveBeenCalled()
  })

  it('letters and numbers do nothing while typing in a field, but F keys do', async () => {
    const d = vi.fn()
    const f6 = vi.fn()
    await mount({ d, F6: f6 })
    for (const tag of ['input', 'textarea', 'select']) press('d', { target: new FakeElement(tag) })
    press('d', { target: new FakeElement('div', true) })
    expect(d).not.toHaveBeenCalled()
    press('F6', { target: new FakeElement('input') })
    expect(f6).toHaveBeenCalledTimes(1)
    // A button is not a field.
    press('d', { target: new FakeElement('button') })
    expect(d).toHaveBeenCalledTimes(1)
  })

  it('does nothing while a dialog is open over the screen, F keys included', async () => {
    const d = vi.fn()
    const f6 = vi.fn()
    await mount({ d, F6: f6 })
    dialogOpen = true
    press('d')
    press('F6')
    expect(d).not.toHaveBeenCalled()
    expect(f6).not.toHaveBeenCalled()
    dialogOpen = false
    press('d')
    expect(d).toHaveBeenCalledTimes(1)
  })

  it('a target that is not an element (the window itself) is not «typing»', async () => {
    const d = vi.fn()
    await mount({ d })
    press('d', { target: {} })
    press('d', { target: null })
    expect(d).toHaveBeenCalledTimes(2)
  })

  it('the listener is registered once and removed on cleanup', async () => {
    const { cleanup } = await mount({ d: () => {} })
    expect(keydowns).toHaveLength(1)
    cleanup?.()
    expect(keydowns).toHaveLength(0)
  })

  it('the keys are announced only where there is a fine pointer (mouse and keyboard)', async () => {
    vi.resetModules()
    vi.stubGlobal('matchMedia', (q: string) => ({ matches: q === '(pointer: fine)' }))
    const { useWithKeyboard } = await import('./hotkeys')
    expect(useWithKeyboard()).toBe(true)
    vi.resetModules()
    vi.stubGlobal('matchMedia', () => ({ matches: false }))
    expect((await import('./hotkeys')).useWithKeyboard()).toBe(false)
    vi.resetModules()
    vi.stubGlobal('matchMedia', undefined)
    expect((await import('./hotkeys')).useWithKeyboard()).toBe(false)
  })
})
