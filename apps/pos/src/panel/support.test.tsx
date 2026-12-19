import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { PanelSupport, supportNumber } from './support'

// The panel asks the cloud for Faro's number only when a screen needs it (closing of phase 1).

const answer = (status: number, body: unknown) =>
  (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch

describe('supportNumber', () => {
  it('reads the number, and null when unset, refused, odd or without internet', async () => {
    expect(await supportNumber(answer(200, { whatsapp: '573001234567' }))).toBe('573001234567')
    expect(await supportNumber(answer(200, { whatsapp: null }))).toBeNull()
    expect(await supportNumber(answer(200, { whatsapp: 573001234567 }))).toBeNull()
    expect(await supportNumber(answer(404, { error: 'not_found' }))).toBeNull()
    const offline = (async () => {
      throw new TypeError('fetch failed')
    }) as unknown as typeof fetch
    expect(await supportNumber(offline)).toBeNull()
  })

  it('asks the public route of this same cloud', async () => {
    const asked: string[] = []
    await supportNumber((async (input: string) => {
      asked.push(String(input))
      return new Response('{"whatsapp":null}')
    }) as unknown as typeof fetch)
    expect(asked).toEqual(['/v1/support'])
  })
})

describe('PanelSupport', () => {
  it('shows nothing until the cloud answers (no invented number)', () => {
    const html = renderToStaticMarkup(<PanelSupport load={async () => '573001234567'} />)
    expect(html).toBe('')
  })
})
