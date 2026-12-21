// One tab of this browser syncs at a time (closing of phase 1). Web Locks only exist on secure
// pages, and the phones open the hub by `http://192.168…`: there the tabs agree over a
// BroadcastChannel instead. It only offers what the engine uses: take it if free, or take it over.

type Job = (lock: object | null) => Promise<void> | undefined
type Options = { ifAvailable?: boolean; steal?: boolean }
/** Each claim carries when it was made and a random id: the newest steal and the oldest ask win. */
type Claim = { at: number; id: string }
type Message = ({ t: 'who' } & Claim) | { t: 'mine' } | ({ t: 'steal' } & Claim)

/** How long a tab waits for another one to say the app is its own. */
export const ANSWER_MS = 250

/** a goes before b: earlier, or at the same time with the smaller id. */
const before = (a: Claim, b: Claim) => a.at < b.at || (a.at === b.at && a.id < b.id)

/** A `LockManager` for one lock name between tabs of the same origin, over BroadcastChannel. */
export function broadcastLocks(
  channel: Pick<BroadcastChannel, 'postMessage' | 'addEventListener'>,
  now: () => number = Date.now,
): LockManager {
  let held: ({ reject: (e: unknown) => void } & Claim) | null = null
  /** A tab asking right now, and whether someone else already has it (or asked first). */
  let asking: (Claim & { lost: boolean }) | null = null
  const claim = (): Claim => ({ at: now(), id: Math.random().toString(36).slice(2) })
  const drop = () => {
    const lost = held
    held = null
    lost?.reject(new DOMException('Lock broken by another tab', 'AbortError'))
  }
  channel.addEventListener('message', (e) => {
    const m = (e as MessageEvent<Message>).data
    if (m?.t === 'who') {
      // Whoever has it says so; two asking at once: the one who asked first keeps asking.
      if (held || (asking && before(asking, m)))
        channel.postMessage({ t: 'mine' } satisfies Message)
      else if (asking) asking.lost = true
    }
    if (m?.t === 'mine' && asking) asking.lost = true
    if (m?.t === 'steal') {
      // A later take-over wins; one that arrives after this tab's own (older) is ignored.
      if (held && before(held, m)) drop()
      if (asking) asking.lost = true
    }
  })
  const hold = (job: Job, c: Claim) =>
    new Promise<void>((resolve, reject) => {
      held = { reject, ...c }
      void job({})?.then(resolve, reject)
    })
  return {
    request: async (_name: string, options: Options, job: Job) => {
      const c = claim()
      if (options.steal) {
        channel.postMessage({ t: 'steal', ...c } satisfies Message)
        return hold(job, c)
      }
      if (held) {
        await job(null)
        return
      }
      const mine = { ...c, lost: false }
      asking = mine
      channel.postMessage({ t: 'who', ...c } satisfies Message)
      await new Promise((r) => setTimeout(r, ANSWER_MS))
      if (asking === mine) asking = null
      if (mine.lost || held) {
        await job(null)
        return
      }
      return hold(job, c)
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
