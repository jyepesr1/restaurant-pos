import { afterEach, describe, expect, it } from 'vitest'
import { createTabs, sameIdentity } from './tabs'
import { me } from './testing'

// The panel open in several tabs (review 1.15, Codex #10): one tab opens another restaurant and the
// others, which share its cookie, ask the cloud again who they are before showing anything else.

const closing: (() => void)[] = []
afterEach(() => {
  for (const c of closing.splice(0)) c()
})

/** Two tabs of the same browser: a real BroadcastChannel (Node has one) and a shared storage. */
function twoTabs() {
  const storageListeners = new Set<(e: { key: string | null; newValue: string | null }) => void>()
  const storageOf = (_tab: string) => ({
    setItem: (key: string, value: string) => {
      // The storage event reaches the other tabs only, as in the browser.
      for (const l of storageListeners) l({ key, newValue: value })
    },
  })
  const make = (tab: string) => {
    const t = createTabs({
      tab,
      storage: () => storageOf(tab),
      onStorage: (l) => {
        storageListeners.add(l)
        return () => storageListeners.delete(l)
      },
    })
    closing.push(() => t.close())
    return t
  }
  return { a: make('a'), b: make('b') }
}

const settle = () => new Promise((r) => setTimeout(r, 20))

describe('the other tabs', () => {
  it('a tab that changes its session tells the others once, not itself', async () => {
    const { a, b } = twoTabs()
    let inA = 0
    let inB = 0
    closing.push(a.listen(() => inA++))
    closing.push(b.listen(() => inB++))
    a.announce()
    await settle()
    // It arrived by the channel and by the storage event: it counts once.
    expect(inB).toBe(1)
    expect(inA).toBe(0)
    b.announce()
    await settle()
    expect(inA).toBe(1)
  })

  it('without BroadcastChannel the storage event still tells them; odd values are ignored', async () => {
    const listeners = new Set<(e: { key: string | null; newValue: string | null }) => void>()
    const onStorage = (l: (e: { key: string | null; newValue: string | null }) => void) => {
      listeners.add(l)
      return () => listeners.delete(l)
    }
    const send = (key: string, newValue: string) => {
      for (const l of listeners) l({ key, newValue })
    }
    const a = createTabs({
      tab: 'a',
      channel: () => null,
      storage: () => ({ setItem: send }),
      onStorage,
    })
    const b = createTabs({ tab: 'b', channel: () => null, storage: () => null, onStorage })
    let heard = 0
    closing.push(b.listen(() => heard++))
    a.announce()
    send('faro-panel:session-changed', 'no es json')
    send('otra-clave', JSON.stringify({ tab: 'x', at: 1 }))
    expect(heard).toBe(1)
  })

  it('the same restaurant, person and permissions is the same session; anything else replaces it', () => {
    const here = me()
    expect(sameIdentity(here, me())).toBe(true)
    expect(
      sameIdentity(here, {
        ...here,
        restaurant: { ...here.restaurant, id: '01HZX0000000000000000000R2' },
      }),
    ).toBe(false)
    expect(sameIdentity(here, { ...here, user: { ...here.user, id: 'otra' } })).toBe(false)
    expect(sameIdentity(here, { ...here, user: { ...here.user, permissions: [] } })).toBe(false)
  })
})
