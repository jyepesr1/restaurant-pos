// One tab of this browser syncs at a time (closing of phase 1). Web Locks only exist on secure
// pages, and the phones open the hub by `http://192.168…`: there the tabs agree over a
// BroadcastChannel instead. It only offers what the engine uses: take it if free, or take it over.

type Job = (lock: object | null) => Promise<void> | undefined
type Options = { ifAvailable?: boolean; steal?: boolean }
type Message = { t: 'who' } | { t: 'mine' } | { t: 'steal' }

/** How long a tab waits for another one to say the app is its own. */
export const ANSWER_MS = 250

/** A `LockManager` for one lock name between tabs of the same origin, over BroadcastChannel. */
export function broadcastLocks(
  channel: Pick<BroadcastChannel, 'postMessage' | 'addEventListener'>,
): LockManager {
  let held: { reject: (e: unknown) => void } | null = null
  let answered = false
  channel.addEventListener('message', (e) => {
    const m = (e as MessageEvent<Message>).data
    if (m?.t === 'who' && held) channel.postMessage({ t: 'mine' } satisfies Message)
    if (m?.t === 'mine') answered = true
    if (m?.t === 'steal' && held) {
      const lost = held
      held = null
      lost.reject(new DOMException('Lock broken by another tab', 'AbortError'))
    }
  })
  const hold = (job: Job) =>
    new Promise<void>((resolve, reject) => {
      held = { reject }
      void job({})?.then(resolve, reject)
    })
  return {
    request: async (_name: string, options: Options, job: Job) => {
      if (options.steal) {
        channel.postMessage({ t: 'steal' } satisfies Message)
        return hold(job)
      }
      answered = false
      channel.postMessage({ t: 'who' } satisfies Message)
      await new Promise((r) => setTimeout(r, ANSWER_MS))
      if (answered || held) {
        await job(null)
        return
      }
      return hold(job)
    },
  } as unknown as LockManager
}

/** The lock of the tabs: Web Locks where the page is secure, else BroadcastChannel, else none. */
export function tabLocks(): LockManager | null {
  const navigatorLocks = (globalThis.navigator as Navigator | undefined)?.locks
  if (navigatorLocks) return navigatorLocks
  if (typeof BroadcastChannel === 'undefined') return null
  return broadcastLocks(new BroadcastChannel('faro-floor-tabs'))
}
