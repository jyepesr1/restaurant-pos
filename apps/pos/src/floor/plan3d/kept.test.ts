import { beforeEach, describe, expect, it, vi } from 'vitest'

// The scene that outlives its screen (ADR-025), with a stand-in for the one that draws.

const state = { fails: false }
class FakeScene {
  lost = false
  disposed = 0
  constructor() {
    if (state.fails) throw new Error('No graphics chip')
  }
  dispose() {
    this.disposed++
  }
}
vi.mock('./scene', () => ({ RoomScene: FakeScene }))
vi.stubGlobal('document', { createElement: () => ({ className: '', remove: () => {} }) })

beforeEach(() => {
  vi.resetModules()
  state.fails = false
})

const make = async (kept: typeof import('./kept')) => {
  const d = await kept.makeDrawing(false)
  if (!d) throw new Error('no drawing')
  return { d, scene: d.scene as unknown as FakeScene }
}

describe('the 3D scene kept between screens', () => {
  it('goes to the next screen, once', async () => {
    const kept = await import('./kept')
    expect(kept.takeKept()).toBeNull()
    const { d, scene } = await make(kept)
    kept.giveBack(d)
    expect(kept.takeKept()).toBe(d)
    expect(kept.takeKept()).toBeNull()
    expect(scene.disposed).toBe(0)
  })

  it('is closed when another one waits already, or when the system took the chip away', async () => {
    const kept = await import('./kept')
    const [a, b] = [await make(kept), await make(kept)]
    kept.giveBack(a.d)
    kept.giveBack(b.d)
    expect(b.scene.disposed).toBe(1)
    a.scene.lost = true
    expect(kept.takeKept()).toBeNull()
    expect(a.scene.disposed).toBe(1)
  })

  it('remembers a device that cannot draw, tells who listens and keeps no scene', async () => {
    const kept = await import('./kept')
    const { d, scene } = await make(kept)
    const heard = vi.fn()
    const stop = kept.watchCannotDraw3D(heard)
    state.fails = true
    expect(await kept.makeDrawing(false)).toBeNull()
    expect(kept.cannotDraw3D()).toBe(true)
    expect(heard).toHaveBeenCalledTimes(1)
    stop()
    kept.giveBack(d)
    expect(scene.disposed).toBe(1)
  })
})
