import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { isFloorView } from '../TablesView'

// Which view of the dining room opens (ADR-025): by the width of the screen, unless the device
// cannot draw in 3D.

afterEach(() => {
  vi.unstubAllGlobals()
  vi.resetModules()
})

async function usual(width: number) {
  vi.stubGlobal('window', { innerWidth: width })
  const { useUsualFloorView } = await import('./ZoneFloor3D')
  // The server snapshot of `useSyncExternalStore` says the device can draw.
  return renderToStaticMarkup(<Probe use={useUsualFloorView} />)
}

function Probe({ use }: { use: () => string }) {
  return <>{use()}</>
}

describe('the usual view', () => {
  it('is the list on a phone and 3D from 768 px', async () => {
    expect(await usual(375)).toBe('list')
    vi.resetModules()
    expect(await usual(767)).toBe('list')
    vi.resetModules()
    expect(await usual(768)).toBe('3d')
  })
})

describe('the remembered view', () => {
  it('takes the three views and nothing else', () => {
    for (const v of ['3d', 'floorPlan', 'list']) expect(isFloorView(v)).toBe(true)
    for (const v of [null, '', 'plan', '3D', 'iso']) expect(isFloorView(v)).toBe(false)
  })

  it('does not take the names every object has', () => {
    for (const v of ['toString', 'constructor', '__proto__']) expect(isFloorView(v)).toBe(false)
  })
})
