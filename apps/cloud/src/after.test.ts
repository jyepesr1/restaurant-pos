import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AFTER_LIMIT_MS, settledWithin } from './after'

beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

describe('what goes on after the answer', () => {
  it('waits for every job, also the ones that fail, and leaves no timer behind', async () => {
    let release = () => {}
    const slow = new Promise<void>((done) => {
      release = done
    })
    let closed = false
    const waiting = settledWithin([Promise.reject(new Error('broken')), slow]).then(() => {
      closed = true
    })
    await vi.advanceTimersByTimeAsync(AFTER_LIMIT_MS - 1)
    expect(closed).toBe(false)
    release()
    await waiting
    expect(closed).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('one that hangs holds the connection only until the limit', async () => {
    let closed = false
    void settledWithin([new Promise(() => {})]).then(() => {
      closed = true
    })
    await vi.advanceTimersByTimeAsync(AFTER_LIMIT_MS)
    expect(closed).toBe(true)
  })

  it('with nothing left to do it closes at once', async () => {
    await settledWithin([])
    expect(vi.getTimerCount()).toBe(0)
  })
})
