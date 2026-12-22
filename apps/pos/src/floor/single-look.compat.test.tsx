import 'fake-indexeddb/auto'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { newId } from '@pos/core'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Floor } from './engine'
import { DeviceDatabase } from './store'

// What a device kept from before ADR-024 (the brand in its saved menu, in localStorage and in a
// bookmark to the brand screen) must not break anything.

const DiningRoom = () => <p>THE DINING ROOM</p>
const Nothing = () => null

const databases: DeviceDatabase[] = []
afterEach(async () => {
  vi.doUnmock('./context')
  vi.unstubAllGlobals()
  for (const d of databases.splice(0)) await d.delete()
})

describe('a menu saved with the brand by 0.15', () => {
  it.each(['la-spritzzeria', 'faro', 'a-brand-from-elsewhere', null])(
    'opens with brand %s and keeps the rest',
    async (brand) => {
      const db = new DeviceDatabase(`brand-${newId()}`)
      databases.push(db)
      await db.saveSetting('catalog', {
        version: 3,
        restaurant: { name: 'La Spritzzería', sessionIdleMin: 30, brand },
        stations: [],
        categories: [],
      })
      const floor = new Floor({ db, open: () => ({ send: () => {}, close: () => {} }) })
      await floor.load()
      expect(floor.snapshot().catalog?.restaurant).toMatchObject({
        name: 'La Spritzzería',
        brand,
      })
      expect(floor.snapshot().loaded).toBe(true)
    },
  )
})

describe('localStorage with the old «pos-brand»', () => {
  const inline = () => {
    const html = readFileSync(new URL('../../index.html', import.meta.url), 'utf8')
    return /<script>([\s\S]*?)<\/script>/.exec(html)?.[1] as string
  }
  const boot = () => readFileSync(new URL('../../public-panel/boot.js', import.meta.url), 'utf8')

  it.each([
    ['the register (index.html)', inline],
    ['the panel (boot.js)', boot],
  ])('%s: paints no brand and still follows the chosen mode', (_name, script) => {
    const classes: string[] = []
    const dataset: Record<string, string> = {}
    const stored: Record<string, string> = { 'pos-brand': 'la-spritzzeria', 'pos-theme': 'dark' }
    runInNewContext(script(), {
      localStorage: { getItem: (k: string) => stored[k] ?? null },
      matchMedia: () => ({ matches: false }),
      document: {
        documentElement: { dataset, classList: { add: (c: string) => classes.push(c) } },
      },
    })
    expect(classes).toEqual(['dark'])
    expect(dataset).toEqual({})
  })
})

describe('a bookmark to the old /brand screen', () => {
  it.each([[['manage_users']], [[]]])(
    'shows the dining room, not a blank page (permissions %j)',
    async (permissions) => {
      vi.resetModules()
      vi.doMock('./context', () => ({
        floor: { snapshot: () => ({ session: null }) },
        useFloor: () => ({
          loaded: true,
          otherTab: false,
          hubError: null,
          device: { type: 'register' },
          session: { permissions, mustChangePassword: false },
          catalog: {},
        }),
      }))
      vi.doMock('./Tables', () => ({ Tables: DiningRoom }))
      vi.doMock('./Kitchen', () => ({
        JoinAlert: Nothing,
        ReadyAlert: Nothing,
        KitchenScreen: Nothing,
        OrdersInKitchen: Nothing,
      }))
      const { Operation } = await import('./Operation')
      const html = renderToStaticMarkup(<Operation route="/brand" params={new URLSearchParams()} />)
      expect(html).toBe('<p>THE DINING ROOM</p>')
    },
  )
})
