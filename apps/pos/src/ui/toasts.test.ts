import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { hooks, mount, walk } from '../floor/hook-runtime'
import type { Notify } from './toasts'

vi.mock('react', async () => ({
  ...(await vi.importActual<object>('react')),
  ...hooks,
  useId: () => 'id',
}))
const { ERROR_DURATION_MS, TOAST_DURATION_MS, ToastProvider } = await import('./toasts')
const { SidePanel } = await import('./SidePanel')

type El = { type: unknown; props: Record<string, unknown> }
type Shown = { text: string; tone: string }

function open() {
  const m = mount(() => ToastProvider({ children: null }))
  const all = () => [...walk(m.tree)] as El[]
  const cards = () => all().filter((e) => 'alert' in e.props)
  return {
    m,
    all,
    cards,
    notify: (m.tree as unknown as { props: { value: Notify } }).props.value,
    shown: () => cards().map((e) => (e.props.alert as Shown).text),
    /** What a card draws, by its text. */
    drawn: (text: string) => {
      const card = cards().find((e) => (e.props.alert as Shown).text === text) as El
      const tree = mount(() => (card.type as (p: unknown) => unknown)(card.props)).tree
      return [...walk(tree)] as El[]
    },
  }
}

it('a notice can be taken away before its time, and only that one', async () => {
  const { m, notify, shown } = open()
  let dismiss = () => {}
  await m.act(() => {
    dismiss = notify('Quitaste Harina')
    notify('Guardaste Pizza')
  })
  expect(shown()).toEqual(['Quitaste Harina', 'Guardaste Pizza'])
  await m.act(() => dismiss())
  expect(shown()).toEqual(['Guardaste Pizza'])
})

describe('a notice of something that failed', () => {
  const icon = (els: El[]) => els.find((e) => 'name' in e.props)?.props.name

  it('is an alert, red and with the warning icon; the one of something done is not', async () => {
    const t = open()
    await t.m.act(() => {
      t.notify('Pago registrado')
      t.notify.error('No se pudo cobrar')
    })
    const failed = t.drawn('No se pudo cobrar')
    expect(failed[0]?.props.role).toBe('alert')
    expect(failed[0]?.props.className).toContain('bg-alert-strong')
    expect(icon(failed)).toBe('warning')
    const done = t.drawn('Pago registrado')
    expect(done[0]?.props.role).toBeUndefined()
    expect(done[0]?.props.className).not.toContain('alert')
    expect(icon(done)).toBe('check')
  })

  it('is outside the polite region, so it is not read twice', async () => {
    const t = open()
    await t.m.act(() => {
      t.notify('Pago registrado')
      t.notify.error('No se pudo cobrar')
    })
    const polite = t.all().find((e) => e.props['aria-live'] === 'polite')
    const inside = [...walk(polite?.props.children)].flatMap((e) =>
      'alert' in e.props ? [(e.props.alert as Shown).text] : [],
    )
    expect(inside).toEqual(['Pago registrado'])
    expect(t.shown()).toContain('No se pudo cobrar')
  })

  it('keeps its action and can be taken away like the others', async () => {
    const t = open()
    const run = vi.fn()
    let dismiss = () => {}
    await t.m.act(() => {
      dismiss = t.notify.error('Tiene descuento', { label: 'Ver descuentos', run })
    })
    const button = t.drawn('Tiene descuento').find((e) => e.type === 'button')
    ;(button?.props.onClick as (() => void) | undefined)?.()
    expect(run).toHaveBeenCalledOnce()
    await t.m.act(() => dismiss())
    expect(t.shown()).toEqual([])
  })
})

describe('both kinds at once', () => {
  it('what is done does not push an error out, nor an error a «Deshacer»', async () => {
    const t = open()
    await t.m.act(() => {
      t.notify.error('No se pudo cobrar')
      for (const n of [1, 2, 3, 4]) t.notify(`Hecho ${n}`)
    })
    expect(t.shown()).toEqual(['Hecho 2', 'Hecho 3', 'Hecho 4', 'No se pudo cobrar'])
    await t.m.act(() => {
      t.notify.error('Error 2')
      t.notify.error('Error 3')
    })
    expect(t.shown()).toEqual(['Hecho 2', 'Hecho 3', 'Hecho 4', 'Error 2', 'Error 3'])
  })

  it('«Deshacer» runs once and takes only its notice away', async () => {
    const t = open()
    const undo = vi.fn()
    await t.m.act(() => {
      t.notify('Quitaste Gin', undo)
      t.notify.error('Gin está agotado')
    })
    const button = t.drawn('Quitaste Gin').find((e) => e.type === 'button')
    await t.m.act(() => (button?.props.onClick as (() => void) | undefined)?.())
    expect(undo).toHaveBeenCalledOnce()
    expect(t.shown()).toEqual(['Gin está agotado'])
  })

  it('an error has no «Deshacer»', async () => {
    const t = open()
    await t.m.act(() => t.notify.error('No se pudo cobrar'))
    expect(t.drawn('No se pudo cobrar').filter((e) => e.type === 'button')).toEqual([])
  })

  it('`notify` stays the same between renders, so effects that use it do not run again', async () => {
    const t = open()
    const value = () => (t.m.tree as unknown as { props: { value: Notify } }).props.value
    await t.m.act(() => t.notify.error('No se pudo'))
    expect(value()).toBe(t.notify)
  })
})

describe('the time of a notice', () => {
  afterEach(() => vi.useRealTimers())

  it('an error leaves by itself, and its time does not run while it is being touched', async () => {
    vi.useFakeTimers()
    const t = open()
    await t.m.act(() => t.notify.error('No se pudo cobrar'))
    const card = t.cards()[0] as El
    const drawn = mount(() => (card.type as (p: unknown) => unknown)(card.props))
    const root = () => (drawn.tree as El).props
    const fire = (name: string) => drawn.act(() => (root()[name] as () => void)())
    vi.advanceTimersByTime(ERROR_DURATION_MS - 1000)
    await fire('onPointerEnter')
    vi.advanceTimersByTime(ERROR_DURATION_MS * 2)
    await t.m.act(() => {})
    expect(t.shown()).toEqual(['No se pudo cobrar'])
    await fire('onPointerLeave')
    vi.advanceTimersByTime(999)
    await t.m.act(() => {})
    expect(t.shown()).toEqual(['No se pudo cobrar'])
    vi.advanceTimersByTime(1)
    await t.m.act(() => {})
    expect(t.shown()).toEqual([])
  })
})

it('an error stays longer than what was done', () => {
  expect(ERROR_DURATION_MS).toBeGreaterThan(TOAST_DURATION_MS)
})

it('the notices hang from the body, so an open panel does not make them inert', () => {
  const body = { nodeType: 1 }
  vi.stubGlobal('document', { body })
  const t = mount(() => ToastProvider({ children: null }))
  const portals = (t.tree as unknown as { props: { children: unknown[] } }).props.children
  expect(portals[1]).toMatchObject({ containerInfo: body })
  vi.unstubAllGlobals()
})

it('on the phone they sit above the bar, higher when it has two rows', () => {
  const css = readFileSync(new URL('../styles.css', import.meta.url), 'utf8')
  expect(css).toMatch(/--toast-bottom: 6rem;/)
  expect(css).toMatch(/:root:has\(\[data-tall-bar\]\) \{\s*--toast-bottom: 10rem;/)
})

it('with a panel open, only the «Deshacer» of that same panel stays within reach', async () => {
  const t = open()
  const run = () => {}
  /** Opens a real panel; what it returns closes it. The page only exists while that happens. */
  const inPage = (change: () => void) =>
    t.m.act(() => {
      vi.stubGlobal('document', { body: { nodeType: 1, style: {} }, getElementById: () => null })
      vi.stubGlobal('window', { addEventListener: () => {}, removeEventListener: () => {} })
      change()
      vi.unstubAllGlobals()
    })
  const openPanel = async () => {
    let panel = { unmount: () => {} }
    await inPage(() => {
      panel = mount(() =>
        SidePanel({ opened: true, title: 'Pedido', onClose: run, children: null }),
      )
    })
    return () => inPage(() => panel.unmount())
  }
  const buttons = (text: string) => t.drawn(text).filter((e) => e.type === 'button').length

  await t.m.act(() => t.notify('Entregado', run))
  expect(buttons('Entregado')).toBe(1)
  const closeOrder = await openPanel()
  await t.m.act(() => {
    t.notify('Quitaste Harina', run)
    t.notify.error('Tiene descuento', { label: 'Ver descuentos', run })
  })
  expect(['Entregado', 'Quitaste Harina', 'Tiene descuento'].map(buttons)).toEqual([0, 1, 0])
  // Another one on top: what was done in the first is behind it.
  const closeNote = await openPanel()
  expect(buttons('Quitaste Harina')).toBe(0)
  await closeNote()
  expect(buttons('Quitaste Harina')).toBe(1)
  await closeOrder()
  expect(['Entregado', 'Quitaste Harina', 'Tiene descuento'].map(buttons)).toEqual([1, 1, 1])
})

it('no screen tells a caught error as something done', () => {
  const root = new URL('..', import.meta.url).pathname
  const files = (dir: string): string[] =>
    readdirSync(join(root, dir), { withFileTypes: true }).flatMap((f) => {
      const path = join(dir, f.name)
      if (f.isDirectory()) return files(path)
      return /\.tsx?$/.test(f.name) && !/\.test\./.test(f.name) ? [path] : []
    })
  const wrong = files('.').filter((f) =>
    /\bnotify\(\s*(?:message\(e|e instanceof Error|why\b|`?No se |'No (?:se|hay|pud))/.test(
      readFileSync(join(root, f), 'utf8'),
    ),
  )
  expect(wrong).toEqual([])
})
