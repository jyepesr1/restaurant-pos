import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { hooks, mount, walk } from '../floor/hook-runtime'

// The second tap of a double tap on what opened the panel.

vi.mock('react', async () => ({
  ...(await vi.importActual<object>('react')),
  ...hooks,
  useId: () => 'id',
}))
vi.mock('react-dom', () => ({ createPortal: (children: unknown) => children }))
const { DOUBLE_TAP_MS, SidePanel } = await import('./SidePanel')

type El = { type: unknown; props: Record<string, unknown> }
let clock = 0
beforeEach(() => {
  clock = 10_000
  vi.spyOn(performance, 'now').mockImplementation(() => clock)
  vi.stubGlobal('window', { addEventListener: () => {}, removeEventListener: () => {} })
  vi.stubGlobal('document', {
    activeElement: null,
    body: { style: { overflow: '' } },
    getElementById: () => ({
      setAttribute: () => {},
      removeAttribute: () => {},
    }),
  })
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function open(ignoreDoubleTap: boolean) {
  const onClose = vi.fn()
  const m = mount(() =>
    SidePanel({ opened: true, title: 'Cobrar', onClose, ignoreDoubleTap, children: null }),
  )
  const backdrop = ([...walk(m.tree)] as El[]).find((e) => e.props['aria-hidden'] === 'true') as El
  const x = ([...walk(m.tree)] as El[]).find((e) => e.props['aria-label'] === 'Cerrar') as El
  return {
    onClose,
    tapOutside: () => (backdrop.props.onClick as () => void)(),
    pressX: (detail: number) => (x.props.onClick as (e: object) => void)({ detail }),
  }
}

it('on the charge, the second tap of a double tap does not close what the first one opened', () => {
  const p = open(true)
  clock += DOUBLE_TAP_MS - 1
  p.tapOutside()
  p.pressX(1)
  expect(p.onClose).not.toHaveBeenCalled()
  clock += 1
  p.tapOutside()
  expect(p.onClose).toHaveBeenCalledOnce()
})

it('any other panel closes at once with a tap outside', () => {
  const p = open(false)
  p.tapOutside()
  expect(p.onClose).toHaveBeenCalledOnce()
})

it('the X with the keyboard closes at once, also on the charge', () => {
  const p = open(true)
  p.pressX(0)
  expect(p.onClose).toHaveBeenCalledOnce()
})
