import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// The browser's «atrás» on a screen with unsaved changes (closing of phase 1). There is no DOM in
// these tests: a small fake `window` and `history` stand in, with `back()` firing `popstate` the
// way a browser does.

class FakeWindow extends EventTarget {}

function fakeBrowser() {
  const window = new FakeWindow()
  const stack = ['/plano']
  let at = 0
  const location = {
    get pathname() {
      return (stack[at] as string).split('?')[0] as string
    },
    get search() {
      const q = (stack[at] as string).split('?')[1]
      return q ? `?${q}` : ''
    },
  }
  const history = {
    pushState: (_s: unknown, _t: string, url: string) => {
      stack.splice(at + 1)
      stack.push(url)
      at += 1
    },
    back: () => {
      if (at === 0) return
      at -= 1
      window.dispatchEvent(new Event('popstate'))
    },
  }
  vi.stubGlobal('window', window)
  vi.stubGlobal('location', location)
  vi.stubGlobal('history', history)
  return { window, stack: () => stack.slice(0, at + 1), at: () => stack[at] }
}

async function load() {
  vi.resetModules()
  const browser = fakeBrowser()
  const route = await import('./route')
  return { browser, ...route }
}

beforeEach(() => {
  vi.unstubAllGlobals()
})
afterEach(() => {
  vi.unstubAllGlobals()
})

describe('guardBack', () => {
  it('without a guard, going back is the browser’s: other listeners hear it', async () => {
    const { browser, navigate } = await load()
    navigate('/mesas')
    const heard = vi.fn()
    browser.window.addEventListener('popstate', heard)
    history.back()
    expect(heard).toHaveBeenCalledTimes(1)
    expect(browser.at()).toBe('/plano')
  })

  it('with a guard, going back stays where it is, asks, and nobody else hears it', async () => {
    const { browser, navigate, guardBack } = await load()
    navigate('/plano/editar')
    const heard = vi.fn()
    browser.window.addEventListener('popstate', heard)
    const ask = vi.fn()
    guardBack(ask)
    history.back()
    expect(ask).toHaveBeenCalledTimes(1)
    expect(heard).not.toHaveBeenCalled()
    // The address is the one it was: the screen stays as it is.
    expect(location.pathname).toBe('/plano/editar')
  })

  it('«Salir sin guardar» (proceed) goes back for real, once, and the guard is gone', async () => {
    const { browser, navigate, guardBack } = await load()
    navigate('/plano/editar')
    const heard = vi.fn()
    browser.window.addEventListener('popstate', heard)
    let proceed = () => {}
    const ask = vi.fn((p: () => void) => {
      proceed = p
    })
    guardBack(ask)
    history.back()
    proceed()
    expect(heard).toHaveBeenCalledTimes(1)
    expect(location.pathname).toBe('/plano')
    // Going back again is free.
    navigate('/otra')
    history.back()
    expect(ask).toHaveBeenCalledTimes(1)
    expect(heard).toHaveBeenCalledTimes(2)
  })

  it('«Seguir editando» (never proceeding) leaves the guard, so the next back asks again', async () => {
    const { navigate, guardBack } = await load()
    navigate('/plano/editar')
    const ask = vi.fn()
    guardBack(ask)
    history.back()
    history.back()
    expect(ask).toHaveBeenCalledTimes(2)
    expect(location.pathname).toBe('/plano/editar')
  })

  it('removing the guard (the screen closed) frees the back button', async () => {
    const { browser, navigate, guardBack } = await load()
    navigate('/plano/editar')
    const ask = vi.fn()
    const remove = guardBack(ask)
    remove()
    const heard = vi.fn()
    browser.window.addEventListener('popstate', heard)
    history.back()
    expect(ask).not.toHaveBeenCalled()
    expect(heard).toHaveBeenCalledTimes(1)
  })

  it('an old screen removing its guard does not take off the new screen’s guard', async () => {
    const { navigate, guardBack } = await load()
    navigate('/plano/editar')
    const oldAsk = vi.fn()
    const removeOld = guardBack(oldAsk)
    const newAsk = vi.fn()
    guardBack(newAsk)
    removeOld()
    history.back()
    expect(oldAsk).not.toHaveBeenCalled()
    expect(newAsk).toHaveBeenCalledTimes(1)
  })

  it('proceeding with a guard that was replaced meanwhile does not remove the new one', async () => {
    const { navigate, guardBack } = await load()
    navigate('/plano/editar')
    let proceedOld = () => {}
    guardBack((p) => {
      proceedOld = p
    })
    history.back()
    const newAsk = vi.fn()
    guardBack(newAsk)
    proceedOld()
    // The new screen's guard is still there for the next back.
    navigate('/menu')
    history.back()
    expect(newAsk).toHaveBeenCalledTimes(1)
  })

  it('keeps the query string of the address it guards', async () => {
    const { navigate, guardBack } = await load()
    navigate('/pedido?table=5&order=7')
    guardBack(() => {})
    history.back()
    expect(location.pathname + location.search).toBe('/pedido?table=5&order=7')
  })
})

describe('navigate', () => {
  it('going to the same address does not add a history entry', async () => {
    const { browser, navigate } = await load()
    navigate('/mesas')
    navigate('/mesas')
    expect(browser.stack()).toEqual(['/plano', '/mesas'])
  })

  it('tells the screens through its own event', async () => {
    const { browser, navigate } = await load()
    const heard = vi.fn()
    browser.window.addEventListener('pos-navigate', heard)
    navigate('/mesas')
    expect(heard).toHaveBeenCalledTimes(1)
  })
})
