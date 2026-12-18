import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { Group, Option } from './Options'

// Options chosen by tapping (review 1.15, UX 9): a toggle where several can be on, and a radio
// inside a named radiogroup where exactly one is chosen («Rol», «Cómo entra»).

describe('options', () => {
  it('by default a toggle button, as the filters use it', () => {
    const page = renderToStaticMarkup(
      <Group label="Qué ver">
        <Option selected onChoose={() => {}}>
          Personas
        </Option>
      </Group>,
    )
    expect(page).toContain('<fieldset')
    expect(page).toContain('aria-pressed="true"')
    expect(page).not.toContain('role="radio"')
  })

  it('a single choice: radios with aria-checked inside a radiogroup with its name', () => {
    const page = renderToStaticMarkup(
      <Group label="Rol" single>
        <Option radio selected onChoose={() => {}}>
          Cajero
        </Option>
        <Option radio selected={false} onChoose={() => {}}>
          Mesero
        </Option>
      </Group>,
    )
    expect(page).toMatch(
      /role="radiogroup"[^>]*aria-label="Rol"|aria-label="Rol"[^>]*role="radiogroup"/,
    )
    expect(page.match(/role="radio"/g)).toHaveLength(2)
    expect(page).toMatch(/role="radio" aria-checked="true"/)
    expect(page).toMatch(/role="radio" aria-checked="false"/)
    expect(page).not.toContain('aria-pressed')
  })
})
