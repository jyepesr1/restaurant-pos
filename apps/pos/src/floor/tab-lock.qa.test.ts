import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ANSWER_MS, broadcastLocks, HEARTBEAT_MS } from './tab-lock'

// QA of the BroadcastChannel tab lock: three tabs, take-overs mixed with beats, a holder that lets
// go, and the page coming back to the front.

type Tab = { listeners: ((e: { data: unknown }) => void)[]; busy: boolean; queued: unknown[] }

function browser() {
  const tabs: Tab[] = []
  const posted: unknown[] = []
  const open = () => {
    const tab: Tab = { listeners: [], busy: false, queued: [] }
    tabs.push(tab)
    const deliver = (data: unknown) => {
      for (const l of tab.listeners) l({ data })
    }
    const channel = {
      postMessage: (data: unknown) => {
        if (tab.busy) return
        posted.push(data)
        for (const other of tabs)
          if (other !== tab)
            setTimeout(() => {
              if (other.busy) other.queued.push(data)
              else for (const l of other.listeners) l({ data })
            }, 0)
      },
      addEventListener: (_: string, l: (e: { data: unknown }) => void) => {
        tab.listeners.push(l)
      },
    } as unknown as BroadcastChannel
    const setBusy = (busy: boolean, lost = false) => {
      tab.busy = busy
      const missed = busy ? [] : tab.queued.splice(0)
      if (!lost) for (const data of missed) deliver(data)
    }
    return Object.assign(channel, { setBusy })
  }
  return { open, posted }
}

/** A page whose visibility and events the test drives. */
function fakePage(state: 'visible' | 'hidden' = 'visible') {
  const listeners = new Map<string, (() => void)[]>()
  const page = {
    visibilityState: state as DocumentVisibilityState,
    addEventListener: (e: string, l: () => void) => {
      listeners.set(e, [...(listeners.get(e) ?? []), l])
    },
  }
  return { page, fire: (e: string) => listeners.get(e)?.forEach((l) => void l()) }
}

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

const never = () => new Promise<void>(() => {})

/** Takes it and tracks whether it was lost. */
function claim(
  locks: LockManager,
  options: LockOptions,
  job = (l: object | null) => (l ? never() : undefined),
) {
  const state = { got: false, lost: false, ended: false }
  const p = locks.request('faro-floor', options, (lock) => {
    state.got = lock !== null
    return job(lock)
  })
  p.then(
    () => {
      state.ended = true
    },
    () => {
      state.lost = true
    },
  )
  return state
}
const settle = (ms = ANSWER_MS + 10) => vi.advanceTimersByTimeAsync(ms)

describe('broadcastLocks QA', () => {
  it('three tabs taking over one after another: only the last one keeps it, also after many beats', async () => {
    const b = browser()
    let t = 1000
    const [a, bb, c] = [0, 1, 2].map(() => broadcastLocks(b.open(), () => t))
    const first = claim(a as LockManager, { steal: true })
    t = 2000
    const second = claim(bb as LockManager, { steal: true })
    await settle(10)
    t = 3000
    const third = claim(c as LockManager, { steal: true })
    await settle(10)
    expect([first.lost, second.lost, third.lost]).toEqual([true, true, false])
    await settle(HEARTBEAT_MS * 4)
    expect([first.lost, second.lost, third.lost]).toEqual([true, true, false])
    // And nobody else gets it now.
    const late = claim(a as LockManager, { ifAvailable: true })
    await settle()
    expect(late.got).toBe(false)
  })

  it('a take-over of an older owner while a newer one beats: the beat of the older one does not unseat the newer', async () => {
    const b = browser()
    let t = 1000
    const aCh = b.open()
    const a = broadcastLocks(aCh, () => t)
    const bb = broadcastLocks(b.open(), () => t)
    const first = claim(a, { ifAvailable: true })
    await settle()
    expect(first.got).toBe(true)
    aCh.setBusy(true)
    t = 5000
    const second = claim(bb, { ifAvailable: true })
    await settle()
    expect(second.got).toBe(true)
    // Many beats of the newer owner while A is busy: A is not dropped (it hears nothing yet).
    await settle(HEARTBEAT_MS * 3)
    expect(first.lost).toBe(false)
    aCh.setBusy(false)
    await settle(10)
    expect(first.lost).toBe(true)
    expect(second.lost).toBe(false)
  })

  it('an owner whose job ends lets go: no more beats, and another tab gets it at once', async () => {
    const b = browser()
    const a = broadcastLocks(b.open(), () => 1000)
    const other = broadcastLocks(b.open(), () => 2000)
    let finish: () => void = () => {}
    const first = claim(a, { ifAvailable: true }, (l) =>
      l ? new Promise<void>((r) => (finish = r)) : undefined,
    )
    await settle()
    expect(first.got).toBe(true)
    finish()
    await settle(10)
    expect(first.ended).toBe(true)
    const heldBefore = b.posted.filter((m) => (m as { t: string }).t === 'held').length
    await settle(HEARTBEAT_MS * 3)
    expect(b.posted.filter((m) => (m as { t: string }).t === 'held').length).toBe(heldBefore)
    const second = claim(other, { ifAvailable: true })
    await settle()
    expect(second.got).toBe(true)
    // The new owner is not unseated by the one that let go.
    await settle(HEARTBEAT_MS * 2)
    expect(second.lost).toBe(false)
  })

  it('a broken owner stops its beats (nothing is announced after losing it)', async () => {
    const b = browser()
    let t = 1000
    const a = broadcastLocks(b.open(), () => t)
    const c = broadcastLocks(b.open(), () => t)
    const first = claim(a, { ifAvailable: true })
    await settle()
    t = 2000
    claim(c, { steal: true })
    await settle(10)
    expect(first.lost).toBe(true)
    const before = b.posted.length
    await settle(HEARTBEAT_MS * 2)
    // Only the new owner's beats (two) appear.
    expect(b.posted.length - before).toBe(2)
  })

  it('the page coming back says it holds it at once, so a frozen older owner lets go without waiting a beat', async () => {
    const b = browser()
    let t = 1000
    const aCh = b.open()
    const pageA = fakePage()
    const a = broadcastLocks(aCh, () => t, pageA.page)
    const bb = broadcastLocks(b.open(), () => t)
    const first = claim(a, { ifAvailable: true })
    await settle()
    aCh.setBusy(true, true)
    t = 2000
    const second = claim(bb, { ifAvailable: true })
    await settle()
    expect(second.got).toBe(true)
    aCh.setBusy(false, true)
    expect(first.lost).toBe(false)
    pageA.fire('pageshow')
    await settle(10)
    expect(first.lost).toBe(true)
    expect(second.lost).toBe(false)
  })

  it('a page still hidden does not announce on visibilitychange', async () => {
    const b = browser()
    const pageA = fakePage('hidden')
    const a = broadcastLocks(b.open(), () => 1000, pageA.page)
    claim(a, { ifAvailable: true })
    await settle()
    const before = b.posted.length
    pageA.fire('visibilitychange')
    pageA.fire('resume')
    expect(b.posted.length).toBe(before)
    pageA.page.visibilityState = 'visible'
    pageA.fire('visibilitychange')
    expect(b.posted.length).toBe(before + 1)
    expect(b.posted.at(-1)).toMatchObject({ t: 'held' })
  })

  it('a tab without a lock does not announce when the page comes back', async () => {
    const b = browser()
    const pageA = fakePage()
    broadcastLocks(b.open(), () => 1000, pageA.page)
    pageA.fire('visibilitychange')
    expect(b.posted).toEqual([])
  })

  it('same instant for two take-overs: exactly one keeps it, whatever the ids', async () => {
    for (const ids of [
      [0.1, 0.9],
      [0.9, 0.1],
    ]) {
      const b = browser()
      const rnd = vi.spyOn(Math, 'random')
      rnd.mockReturnValueOnce(ids[0] as number).mockReturnValueOnce(ids[1] as number)
      const a = broadcastLocks(b.open(), () => 1000)
      const c = broadcastLocks(b.open(), () => 1000)
      const one = claim(a, { steal: true })
      const two = claim(c, { steal: true })
      await settle(10)
      await settle(HEARTBEAT_MS * 2)
      expect([one.lost, two.lost].filter(Boolean)).toHaveLength(1)
      rnd.mockRestore()
    }
  })

  it('a late «mine» to a tab that holds it makes the older owner let go', async () => {
    const b = browser()
    let t = 1000
    const aCh = b.open()
    const a = broadcastLocks(aCh, () => t)
    const bb = broadcastLocks(b.open(), () => t)
    const first = claim(a, { ifAvailable: true })
    await settle()
    aCh.setBusy(true)
    t = 3000
    const second = claim(bb, { ifAvailable: true })
    await settle()
    expect(second.got).toBe(true)
    aCh.setBusy(false)
    await settle(10)
    expect(first.lost).toBe(true)
    expect(second.lost).toBe(false)
  })
})
