import type { Me } from './api'

// The panel open in several tabs of the same browser (review 1.15, Codex #10). They share the
// session cookie: when one tab opens another restaurant, signs in, changes the password or signs
// out, the cookie of all of them changes. That tab tells the others, which ask the cloud again who
// they are (`GET /v1/panel/me`) before showing anything else: a report never appears under the
// name of the wrong restaurant. BroadcastChannel where there is one, and the `storage` event too
// (older browsers); a notice that arrives by both ways counts once.

const CHANNEL = 'faro-panel'
const KEY = 'faro-panel:session-changed'

/** What a tab says: its session changed (it carries no data: the others ask the cloud). */
export interface TabNotice {
  tab: string
  at: number
}

interface ChannelLike {
  postMessage(message: unknown): void
  addEventListener(type: 'message', listener: (e: { data: unknown }) => void): void
  removeEventListener(type: 'message', listener: (e: { data: unknown }) => void): void
  close(): void
}

interface StorageLike {
  setItem(key: string, value: string): void
}

const isNotice = (x: unknown): x is TabNotice =>
  !!x &&
  typeof (x as TabNotice).tab === 'string' &&
  typeof (x as TabNotice).at === 'number' &&
  Number.isFinite((x as TabNotice).at)

export function createTabs({
  tab = Math.random().toString(36).slice(2),
  channel = () =>
    typeof BroadcastChannel === 'function'
      ? (new BroadcastChannel(CHANNEL) as unknown as ChannelLike)
      : null,
  storage = () => (typeof localStorage === 'undefined' ? null : localStorage),
  onStorage = (listener: (e: { key: string | null; newValue: string | null }) => void) => {
    if (typeof window === 'undefined') return () => {}
    window.addEventListener('storage', listener)
    return () => window.removeEventListener('storage', listener)
  },
  now = () => Date.now(),
}: {
  tab?: string
  channel?: () => ChannelLike | null
  storage?: () => StorageLike | null
  onStorage?: (listener: (e: { key: string | null; newValue: string | null }) => void) => () => void
  now?: () => number
} = {}) {
  let open: ChannelLike | null | undefined
  const theChannel = () => {
    if (open === undefined) {
      try {
        open = channel()
      } catch {
        open = null
      }
    }
    return open
  }
  return {
    /** This tab's session changed: the others revalidate. */
    announce() {
      const notice: TabNotice = { tab, at: now() }
      try {
        theChannel()?.postMessage(notice)
      } catch {
        // Without the channel, the storage event still tells them.
      }
      try {
        storage()?.setItem(KEY, JSON.stringify(notice))
      } catch {
        // Private mode without storage: the channel told them.
      }
    },
    /** Calls `listener` once per notice of another tab. Returns how to stop. */
    listen(listener: () => void): () => void {
      const seen = new Set<string>()
      const take = (x: unknown) => {
        if (!isNotice(x) || x.tab === tab) return
        const id = `${x.tab}:${x.at}`
        if (seen.has(id)) return
        seen.add(id)
        listener()
      }
      const fromChannel = (e: { data: unknown }) => take(e.data)
      const c = theChannel()
      c?.addEventListener('message', fromChannel)
      const stopStorage = onStorage((e) => {
        if (e.key !== KEY || !e.newValue) return
        try {
          take(JSON.parse(e.newValue))
        } catch {
          // Something else wrote there: not a notice.
        }
      })
      return () => {
        c?.removeEventListener('message', fromChannel)
        stopStorage()
      }
    },
    close() {
      open?.close()
      open = null
    },
  }
}

/**
 * Whether two answers of «who am I» are the same session as the screen shows it: the same
 * restaurant, person and permissions. If not, the screen takes the new one.
 */
export function sameIdentity(a: Me, b: Me): boolean {
  return (
    a.restaurant.id === b.restaurant.id &&
    a.user.id === b.user.id &&
    // Another brand paints the panel again (task 1.11b: it is edited from the panel).
    (a.restaurant.brand ?? null) === (b.restaurant.brand ?? null) &&
    a.user.permissions.length === b.user.permissions.length &&
    a.user.permissions.every((p) => b.user.permissions.includes(p))
  )
}
