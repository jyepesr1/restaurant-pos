import { describe, expect, it, vi } from 'vitest'
import { guardLeave, leaveThen } from './route'

// Leaving a screen with unsaved changes from the panel's own navigation (review of 1.11b).

describe('guardLeave and leaveThen', () => {
  it('without a guard it goes at once', () => {
    const go = vi.fn()
    leaveThen(go)
    expect(go).toHaveBeenCalledTimes(1)
  })

  it('with a guard it asks first, and goes only if the screen lets it', () => {
    let proceed: (() => void) | null = null
    const stop = guardLeave((p) => {
      proceed = p
    })
    const go = vi.fn()
    leaveThen(go)
    expect(go).not.toHaveBeenCalled()
    ;(proceed as unknown as () => void)()
    expect(go).toHaveBeenCalledTimes(1)
    stop()
    leaveThen(go)
    expect(go).toHaveBeenCalledTimes(2)
  })

  it('removing an old guard does not remove the screen’s new one', () => {
    const stopOld = guardLeave((p) => p())
    const ask = vi.fn()
    const stopNew = guardLeave(ask)
    stopOld()
    leaveThen(() => {})
    expect(ask).toHaveBeenCalledTimes(1)
    stopNew()
  })
})
