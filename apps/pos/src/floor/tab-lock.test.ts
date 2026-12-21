import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ANSWER_MS, broadcastLocks, HEARTBEAT_MS } from './tab-lock'

// The tab lock over BroadcastChannel (closing of phase 1): on the restaurant's http:// address
// there are no Web Locks, and two tabs must still not sync the same data at once.

type Tab = {
  listeners: ((e: { data: unknown }) => void)[]
  /** A busy or frozen tab: what reaches it waits until it runs again. */
  busy: boolean
  queued: unknown[]
}

/** Tabs of one browser: what one posts the others hear (not itself), as BroadcastChannel does. */
function browser() {
  const tabs: Tab[] = []
  const deliver = (tab: Tab, data: unknown) => {
    for (const l of tab.listeners) l({ data })
  }
  const open = () => {
    const tab: Tab = { listeners: [], busy: false, queued: [] }
    tabs.push(tab)
    const channel = {
      postMessage: (data: unknown) => {
        // A busy tab does not post either: it runs nothing until it is free.
        if (tab.busy) return
        for (const other of tabs)
          if (other !== tab)
            setTimeout(() => (other.busy ? other.queued.push(data) : deliver(other, data)), 0)
      },
      addEventListener: (_: string, l: (e: { data: unknown }) => void) => {
        tab.listeners.push(l)
      },
    } as unknown as BroadcastChannel
    /**
     * The tab is busy (true) or runs again (false) and handles what it missed; `lost`: a frozen
     * page whose messages were dropped meanwhile.
     */
    const setBusy = (busy: boolean, lost = false) => {
      tab.busy = busy
      const missed = busy ? [] : tab.queued.splice(0)
      if (!lost) for (const data of missed) deliver(tab, data)
    }
    return Object.assign(channel, { setBusy })
  }
  return open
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

  it('an owner too busy to answer in time: once it runs again, only one keeps it', async () => {
    const tab = browser()
    let t = 1000
    const aChannel = tab()
    const a = broadcastLocks(aChannel, () => t)
    const b = broadcastLocks(tab(), () => t)
    const first = await take(a, { ifAvailable: true })
    expect(first.got).toBe(true)
    // A is busy: B asks, hears nothing in time, and takes it.
    aChannel.setBusy(true)
    t = 2000
    const second = await take(b, { ifAvailable: true })
    expect(second.got).toBe(true)
    let bLost = false
    second.lost.catch(() => {
      bLost = true
    })
    // A runs again: it answers the old «who» late. The newer owner (B) keeps it; A lets go.
    aChannel.setBusy(false)
    await vi.advanceTimersByTimeAsync(10)
    await expect(first.lost).rejects.toMatchObject({ name: 'AbortError' })
    expect(bLost).toBe(false)
  })

  it('an owner that missed everything while frozen lets go at the next beat', async () => {
    const tab = browser()
    let t = 1000
    const aChannel = tab()
    const a = broadcastLocks(aChannel, () => t)
    const b = broadcastLocks(tab(), () => t)
    const first = await take(a, { ifAvailable: true })
    // A is frozen and what was posted to it while frozen is lost (not queued).
    aChannel.setBusy(true)
    t = 2000
    const second = await take(b, { ifAvailable: true })
    expect(second.got).toBe(true)
    let bLost = false
    second.lost.catch(() => {
      bLost = true
    })
    // It runs again having missed everything: it learns only from the beats.
    aChannel.setBusy(false, true)
    await vi.advanceTimersByTimeAsync(10)
    let aLost = false
    first.lost.catch(() => {
      aLost = true
    })
    await vi.advanceTimersByTimeAsync(10)
    expect(aLost).toBe(false)
    await vi.advanceTimersByTimeAsync(HEARTBEAT_MS + 10)
    await expect(first.lost).rejects.toMatchObject({ name: 'AbortError' })
    expect(bLost).toBe(false)
  })

  it('alone in the browser it gets it at once', async () => {
    const tab = browser()
    expect((await take(broadcastLocks(tab()), { ifAvailable: true })).got).toBe(true)
  })
})
