import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { ScrollRow } from './ScrollRow'
import { TabPanel, Tabs } from './Tabs'

// The tabs of «Qué editar» and «Qué ver» are tabs for the screen reader too (review of 1.11b).

const TABS = [
  { key: 'products', name: 'Productos' },
  { key: 'options', name: 'Grupos de opciones' },
  { key: 'categories', name: 'Categorías' },
] as const

type Key = (typeof TABS)[number]['key']

const tabs = (selected: Key, onSelect = vi.fn()) =>
  Tabs<Key>({ label: 'Qué editar', tabs: TABS, selected, onSelect, idBase: 'm' })

/** The `tablist` inside the row that scrolls. */
const tablistOf = (el: ReturnType<typeof tabs>) => el.props.children.props.children

describe('Tabs', () => {
  it('a tablist of tabs, the chosen one selected and pointing to its panel', () => {
    const html = renderToStaticMarkup(
      <>
        {tabs('options')}
        <TabPanel idBase="m" selected="options">
          Grupos
        </TabPanel>
      </>,
    )
    expect(html).toContain('role="tablist" aria-label="Qué editar"')
    expect(html.match(/role="tab"/g)).toHaveLength(3)
    expect(html).toMatch(
      /id="m-tab-options" aria-selected="true" aria-controls="m-panel" tabindex="0"/,
    )
    expect(html).toMatch(/id="m-tab-products" aria-selected="false" tabindex="-1"/)
    expect(html).toContain('role="tabpanel" id="m-panel" aria-labelledby="m-tab-options"')
  })

  it('the arrows, Home and End choose and take the focus along, going round', () => {
    const onSelect = vi.fn()
    const focused: number[] = []
    const press = (selected: Key, key: string) => {
      const list = tablistOf(tabs(selected, onSelect))
      const preventDefault = vi.fn()
      list.props.onKeyDown({
        key,
        preventDefault,
        currentTarget: {
          querySelectorAll: () => [0, 1, 2].map((i) => ({ focus: () => focused.push(i) })),
        },
      })
      return preventDefault.mock.calls.length > 0
    }
    expect(press('products', 'ArrowRight')).toBe(true)
    expect(press('categories', 'ArrowRight')).toBe(true)
    expect(press('products', 'ArrowLeft')).toBe(true)
    expect(press('options', 'Home')).toBe(true)
    expect(press('options', 'End')).toBe(true)
    expect(onSelect.mock.calls.map((c) => c[0])).toEqual([
      'options',
      'products',
      'categories',
      'products',
      'categories',
    ])
    expect(focused).toEqual([1, 0, 2, 0, 2])
    // Any other key is the browser's (Tab leaves the list).
    expect(press('options', 'Tab')).toBe(false)
    expect(onSelect).toHaveBeenCalledTimes(5)
  })
})

describe('ScrollRow', () => {
  it('scrolls sideways, and says nothing extra to the screen reader', () => {
    const html = renderToStaticMarkup(
      <ScrollRow>
        <span>Entradas</span>
      </ScrollRow>,
    )
    expect(html).toContain('overflow-x-auto')
    expect(html).toContain('<span>Entradas</span>')
    // Before measuring there is no hint; when there is, it is aria-hidden.
    expect(html).not.toContain('aria-hidden')
  })
})
