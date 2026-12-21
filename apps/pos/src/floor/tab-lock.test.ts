import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ANSWER_MS, broadcastLocks } from './tab-lock'

// The tab lock over BroadcastChannel (closing of phase 1): on the restaurant's http:// address
// there are no Web Locks, and two tabs must still not sync the same data at once.

/** Tabs of one browser: what one posts the others hear (not itself), as BroadcastChannel does. */
function browser() {
  const tabs: { listeners: ((e: { data: unknown }) => void)[] }[] = []
  return () => {
    const tab = { listeners: [] as ((e: { data: unknown }) => void)[] }
    tabs.push(tab)
    return {
      postMessage: (data: unknown) => {
        for (const other of tabs)
          if (other !== tab) for (const l of other.listeners) setTimeout(() => l({ data }), 0)
      },
      addEventListener: (_: string, l: (e: { data: unknown }) => void) => {
        tab.listeners.push(l)
      },
    } as unknown as BroadcastChannel
  }
}

// Time is fake: the wait for an answer from another tab does not depend on how loaded the machine is.
beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
})

const take = async (locks: LockManager, options: LockOptions) => {
  let got = false
  // A steal calls the job right away, before `request` returns: nothing in it reads `lost`.
  const lost = locks.request('faro-floor', options, (lock) => {
    got = lock !== null
    return lock ? new Promise<void>(() => {}) : undefined
  })
  lost.catch(() => {})
  await vi.advanceTimersByTimeAsync(ANSWER_MS + 10)
  return { got, lost }
}

describe('broadcastLocks', () => {
  it('the first tab gets it; the second waits; taking it over breaks the first one', async () => {
    const tab = browser()
    const a = broadcastLocks(tab())
    const b = broadcastLocks(tab())
    const first = await take(a, { ifAvailable: true })
    expect(first.got).toBe(true)
    const second = await take(b, { ifAvailable: true })
    expect(second.got).toBe(false)
    const over = await take(b, { steal: true })
    expect(over.got).toBe(true)
    await expect(first.lost).rejects.toMatchObject({ name: 'AbortError' })
    // Now the first one asks again: the second has it.
    expect((await take(a, { ifAvailable: true })).got).toBe(false)
  })

  it('two tabs opened at the same moment: exactly one gets it', async () => {
    const tab = browser()
    const a = broadcastLocks(tab(), () => 1000)
    const b = broadcastLocks(tab(), () => 1000)
    const results: boolean[] = []
    for (const locks of [a, b])
      void locks.request('faro-floor', { ifAvailable: true }, (lock) => {
        results.push(lock !== null)
        return lock ? new Promise<void>(() => {}) : undefined
      })
    await vi.advanceTimersByTimeAsync(ANSWER_MS + 10)
    expect(results.sort()).toEqual([false, true])
  })

  it('two take-overs at once: the later one keeps it, the earlier one loses it', async () => {
    const tab = browser()
    let t = 1000
    const a = broadcastLocks(tab(), () => t)
    const b = broadcastLocks(tab(), () => t)
    const first = a.request('faro-floor', { steal: true }, () => new Promise<void>(() => {}))
    first.catch(() => {})
    t = 1001
    const second = b.request('faro-floor', { steal: true }, () => new Promise<void>(() => {}))
    second.catch(() => {})
    await vi.advanceTimersByTimeAsync(10)
    await expect(first).rejects.toMatchObject({ name: 'AbortError' })
    let settled = false
    second.then(
      () => (settled = true),
      () => (settled = true),
    )
    await vi.advanceTimersByTimeAsync(10)
    expect(settled).toBe(false)
  })

  it('alone in the browser it gets it at once', async () => {
    const tab = browser()
    expect((await take(broadcastLocks(tab()), { ifAvailable: true })).got).toBe(true)
  })
})
