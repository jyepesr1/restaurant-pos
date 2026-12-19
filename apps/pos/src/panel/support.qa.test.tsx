import { describe, expect, it, vi } from 'vitest'
import { supportNumber } from './support'

// QA of how the panel reads Faro's number: every failure is «no number», never an error.

const answer = (body: unknown, ok = true) =>
  vi.fn(async () => ({ ok, json: async () => body }) as unknown as Response)

describe('supportNumber QA', () => {
  it('a bad body, a non-string number, a JSON failure or a throw all give null', async () => {
    expect(await supportNumber(answer(null) as never)).toBeNull()
    expect(await supportNumber(answer([]) as never)).toBeNull()
    expect(await supportNumber(answer({ whatsapp: 573001234567 }) as never)).toBeNull()
    expect(await supportNumber(answer({ whatsapp: null }) as never)).toBeNull()
    expect(
      await supportNumber(
        (async () =>
          ({
            ok: true,
            json: async () => Promise.reject(new Error('x')),
          }) as unknown as Response) as never,
      ),
    ).toBeNull()
    expect(
      await supportNumber((async () => Promise.reject(new TypeError('offline'))) as never),
    ).toBeNull()
    expect(await supportNumber(answer({ whatsapp: '573001234567' }, false) as never)).toBeNull()
  })

  it('asks the public route without credentials and with a timeout', async () => {
    const f = answer({ whatsapp: '573001234567' })
    expect(await supportNumber(f as never)).toBe('573001234567')
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('/v1/support')
    expect(init.signal).toBeDefined()
    expect(init.credentials).toBeUndefined()
  })

  it('a string that is not digits still comes through here (the link refuses it later)', async () => {
    expect(await supportNumber(answer({ whatsapp: 'javascript:1' }) as never)).toBe('javascript:1')
  })
})
