// One tab of this browser syncs at a time (closing of phase 1). Web Locks only exist on secure
// pages, and the phones open the hub by `http://192.168…`: there the tabs agree over a
// BroadcastChannel instead. It only offers what the engine uses: take it if free, or take it over.
//
// A busy or suspended owner may answer «who» after `ANSWER_MS`, when the asking tab already took
// it: two owners (Codex, closing). So whoever holds it keeps saying so (on taking it, every
// `HEARTBEAT_MS`, when the page comes back, and when a late «mine» arrives), and of two owners the
// newer claim keeps it, as with two take-overs: the older one lets go.

type Job = (lock: object | null) => Promise<void> | undefined
type Options = { ifAvailable?: boolean; steal?: boolean }
/** Each claim carries when it was made and a random id: the newest steal and the oldest ask win. */
type Claim = { at: number; id: string }
type Message =
  | ({ t: 'who' } & Claim)
  | { t: 'mine' }
  | ({ t: 'steal' } & Claim)
  | ({ t: 'held' } & Claim)

/** How long a tab waits for another one to say the app is its own. */
export const ANSWER_MS = 250
/** How often the owner says it holds it, so a second owner (see above) does not last. */
export const HEARTBEAT_MS = 5_000

/** The page coming back to the front or out of a freeze (`document`, where there is one). */
type Page = {
  readonly visibilityState: string
  addEventListener(type: string, listener: () => void): void
}

/** a goes before b: earlier, or at the same time with the smaller id. */
const before = (a: Claim, b: Claim) => a.at < b.at || (a.at === b.at && a.id < b.id)

/** A `LockManager` for one lock name between tabs of the same origin, over BroadcastChannel. */
export function broadcastLocks(
  channel: Pick<BroadcastChannel, 'postMessage' | 'addEventListener'>,
  now: () => number = Date.now,
  page: Page | null = null,
): LockManager {
  let held: ({ reject: (e: unknown) => void } & Claim) | null = null
  /** A tab asking right now, and whether someone else already has it (or asked first). */
  let asking: (Claim & { lost: boolean }) | null = null
  let beat: ReturnType<typeof setInterval> | null = null
  const claim = (): Claim => ({ at: now(), id: Math.random().toString(36).slice(2) })
  const stopBeat = () => {
    if (beat !== null) clearInterval(beat)
    beat = null
  }
  const announce = () => {
    if (held) channel.postMessage({ t: 'held', at: held.at, id: held.id } satisfies Message)
  }
  const drop = () => {
    const lost = held
    held = null
    stopBeat()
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
    if (m?.t === 'mine') {
      if (asking) asking.lost = true
      // A late answer to a «who» this tab stopped waiting for: there are two owners. Saying so
      // makes the older one let go.
      else if (held) announce()
    }
    if (m?.t === 'steal') {
      // A later take-over wins; one that arrives after this tab's own (older) is ignored.
      if (held && before(held, m)) drop()
      if (asking) asking.lost = true
    }
    if (m?.t === 'held') {
      if (asking) asking.lost = true
      // Two owners: the newer claim keeps it. The newer one answers, so the older one hears it
      // even if it missed the first announcement (it was busy or frozen).
      if (held && held.id !== m.id) {
        if (before(held, m)) drop()
        else announce()
      }
    }
  })
  // Back from the background or a freeze: say it at once, without waiting for the next beat.
  const resumed = () => {
    if (page?.visibilityState !== 'hidden') announce()
  }
  for (const event of ['visibilitychange', 'resume', 'pageshow'])
    page?.addEventListener(event, resumed)
  const hold = (job: Job, c: Claim) =>
    new Promise<void>((resolve, reject) => {
      const mine = { reject, ...c }
      held = mine
      announce()
      stopBeat()
      beat = setInterval(announce, HEARTBEAT_MS)
      void job({})?.then(() => {
        // Let go by its job (not taken): it no longer holds it.
        if (held === mine) {
          held = null
          stopBeat()
        }
        resolve()
      }, reject)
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
  // `visibilitychange` and `resume` reach the document; `pageshow` (back from the back-forward
  // cache) reaches the window.
  const page =
    typeof document === 'undefined'
      ? null
      : {
          get visibilityState() {
            return document.visibilityState
          },
          addEventListener: (type: string, listener: () => void) =>
            (type === 'pageshow' ? globalThis : document).addEventListener(type, listener),
        }
  return broadcastLocks(new BroadcastChannel('faro-floor-tabs'), Date.now, page)
}
