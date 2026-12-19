import { describe, expect, it } from 'vitest'
import { normalizeWhatsapp, SUPPORT_HEADER, Support } from './support'
import { ADMIN, batch, createWorld } from './testing/world'

// Faro's support line (closing of phase 1): the WhatsApp number is set in the cloud, never in the
// code. The screens ask for it (`GET /v1/support`) and every answer to a hub carries it.

describe('normalizeWhatsapp', () => {
  it.each([
    ['+57 300 123 4567', '573001234567'],
    ['573001234567', '573001234567'],
    ['300 123 4567', '573001234567'],
    ['(300) 123-4567', '573001234567'],
    ['0057 300 123 4567', '573001234567'],
    ['+1 (415) 555-0100', '14155550100'],
    ['+34 612 34 56 78', '34612345678'],
  ])('%s → %s', (input, digits) => {
    expect(normalizeWhatsapp(input)).toBe(digits)
  })

  it.each([
    '',
    'none',
    '+57 300 123',
    '+57 300 123 45678',
    '12345',
    '+0 300 123 4567',
    '1234567890123456',
    'https://wa.me/573001234567',
    '300-123-4567 ext 2',
  ])('refuses «%s»', (input) => {
    expect(normalizeWhatsapp(input)).toBeNull()
  })
})

describe('the support number in the cloud', () => {
  it('is not set until the admin sets it, and the admin can clear it', async () => {
    const w = await createWorld()
    expect(await (await w.request('GET', '/v1/support')).json()).toEqual({ whatsapp: null })

    const set = await w.request('POST', '/v1/admin/support', { whatsapp: '300 123 4567' }, ADMIN)
    expect(set.status).toBe(200)
    expect(await set.json()).toEqual({ whatsapp: '573001234567' })
    // Public: no session nor credential needed.
    expect(await (await w.request('GET', '/v1/support')).json()).toEqual({
      whatsapp: '573001234567',
    })

    const cleared = await w.request('POST', '/v1/admin/support', { whatsapp: null }, ADMIN)
    expect(await cleared.json()).toEqual({ whatsapp: null })
    expect(await (await w.request('GET', '/v1/support')).json()).toEqual({ whatsapp: null })
  })

  it('only the admin token changes it, and only to a phone number', async () => {
    const w = await createWorld()
    const body = { whatsapp: '+57 300 123 4567' }
    expect((await w.request('POST', '/v1/admin/support', body)).status).toBe(401)
    expect((await w.request('POST', '/v1/admin/support', body, 'otro-token')).status).toBe(401)
    const bad = await w.request('POST', '/v1/admin/support', { whatsapp: 'escríbenos' }, ADMIN)
    expect(bad.status).toBe(400)
    expect((await bad.json()).message).toContain('indicativo')
    expect((await w.request('POST', '/v1/admin/support', {}, ADMIN)).status).toBe(400)
    expect(await new Support(w.sql).whatsapp()).toBeNull()
  })

  it('an international number that starts with 3 reads back as it was saved', async () => {
    const w = await createWorld()
    // Iceland: +354 and seven digits, ten digits in all, like a Colombian mobile without its 57.
    const set = await w.request('POST', '/v1/admin/support', { whatsapp: '+354 555 1234' }, ADMIN)
    expect(await set.json()).toEqual({ whatsapp: '3545551234' })
    expect(await (await w.request('GET', '/v1/support')).json()).toEqual({ whatsapp: '3545551234' })
  })

  it('a value stored by hand that is not a number never reaches a screen', async () => {
    const w = await createWorld()
    await w.owner.query(
      "INSERT INTO faro_settings (name, value, updated_at) VALUES ('support_whatsapp', 'javascript:alert(1)', now())",
    )
    expect(await (await w.request('GET', '/v1/support')).json()).toEqual({ whatsapp: null })
  })

  it('every answer to the hub carries it, empty while unset', async () => {
    const w = await createWorld()
    const { credential } = await w.newHub()
    const last = await w.request('GET', '/v1/events/last', undefined, credential)
    expect(last.headers.get(SUPPORT_HEADER)).toBe('')
    await w.request('POST', '/v1/admin/support', { whatsapp: '+57 300 123 4567' }, ADMIN)
    const again = await w.request('GET', '/v1/events/last', undefined, credential)
    expect(again.headers.get(SUPPORT_HEADER)).toBe('573001234567')
    const upload = await w.request('POST', '/v1/events', { events: batch(1, 1) }, credential)
    expect(upload.status).toBe(200)
    expect(upload.headers.get(SUPPORT_HEADER)).toBe('573001234567')
  })

  it('a failed read leaves the header out, so the hub keeps the number it had', async () => {
    const w = await createWorld()
    const { credential } = await w.newHub()
    await w.owner.query('REVOKE SELECT ON faro_settings FROM faro_data')
    const last = await w.request('GET', '/v1/events/last', undefined, credential)
    expect(last.status).toBe(200)
    expect(last.headers.has(SUPPORT_HEADER)).toBe(false)
  })
})
