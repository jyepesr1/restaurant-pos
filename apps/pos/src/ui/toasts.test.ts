import { expect, it, vi } from 'vitest'
import { hooks, mount, walk } from '../floor/hook-runtime'

vi.mock('react', async () => ({ ...(await vi.importActual<object>('react')), ...hooks }))
const { ToastProvider } = await import('./toasts')

it('a notice can be taken away before its time, and only that one', async () => {
  const m = mount(() => ToastProvider({ children: null }))
  const notify = (m.tree as { props: { value: (text: string) => () => void } }).props.value
  const shown = () =>
    [...walk(m.tree)].flatMap((e) =>
      'alert' in e.props ? [(e.props.alert as { text: string }).text] : [],
    )
  let dismiss = () => {}
  await m.act(() => {
    dismiss = notify('Quitaste Harina')
    notify('Guardaste Pizza')
  })
  expect(shown()).toEqual(['Quitaste Harina', 'Guardaste Pizza'])
  await m.act(() => dismiss())
  expect(shown()).toEqual(['Guardaste Pizza'])
})
