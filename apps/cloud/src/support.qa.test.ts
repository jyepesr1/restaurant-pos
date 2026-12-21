import { describe, expect, it } from 'vitest'
import { normalizeWhatsapp, Support } from './support'
import { ADMIN, createWorld } from './testing/world'

// QA of Faro's support number: odd inputs, repeated saves, stored values read back.

describe('normalizeWhatsapp QA', () => {
  it.each([
    ['  +57 300 123 4567  ', '573001234567'],
    ['+57-300-123-4567', '573001234567'],
    ['+57.300.123.4567', '573001234567'],
    ['3001234567', '573001234567'],
    ['573001234567', '573001234567'],
    ['+1 415 555 0100', '14155550100'],
    ['001 415 555 0100', '14155550100'],
  ])('accepts %s', (input, digits) => {
    expect(normalizeWhatsapp(input)).toBe(digits)
  })

  it.each([
    '03001234567',
    '+57+300 123 4567',
    '+57 300 123 456',
    '57 300 123 45678',
    '+57 (300) abc 4567',
    '٣٠٠١٢٣٤٥٦٧',
    '+',
    '00',
    '0057',
    '+57 1 234 5678',
    '\n',
    '+57 300 123 4567; DROP TABLE',
    '+57 300 123 4567\n+57 310 123 4567',
  ])('refuses %j', (input) => {
    expect(normalizeWhatsapp(input)).toBeNull()
  })

  it('is stable: normalizing its own output with a plus gives the same digits', () => {
    for (const input of ['+34 612 34 56 78', '300 123 4567', '+354 555 1234']) {
      const once = normalizeWhatsapp(input)
      expect(once).not.toBeNull()
      expect(normalizeWhatsapp(`+${once}`)).toBe(once)
    }
  })
})

describe('Support QA', () => {
  it('setting twice keeps one row, and a stored value with a plus still reads', async () => {
    const w = await createWorld()
    const s = new Support(w.sql)
    await s.setWhatsapp('573001234567')
    await s.setWhatsapp('573009999999')
    expect(await s.whatsapp()).toBe('573009999999')
    const rows = await w.owner.query(
      "SELECT count(*)::int AS n FROM faro_settings WHERE name = 'support_whatsapp'",
    )
    expect(rows[0]?.n).toBe(1)
    // Someone wrote it by hand with the «+»: reading it should not lose the line silently.
    await w.owner.query(
      "UPDATE faro_settings SET value = '+573001234567' WHERE name = 'support_whatsapp'",
    )
    expect(await s.whatsapp()).toBe('573001234567')
  })

  it('a whitespace-only or null body is refused; an empty string is not a number', async () => {
    const w = await createWorld()
    for (const body of [
      { whatsapp: '   ' },
      { whatsapp: '' },
      { whatsapp: 3001234567 },
      { whatsapp: 'x'.repeat(41) },
      { whatsapp: null, extra: 1 },
    ]) {
      const r = await w.request('POST', '/v1/admin/support', body, ADMIN)
      expect([JSON.stringify(body), r.status]).toEqual([JSON.stringify(body), 400])
    }
  })

  it('the public route does not need a session and says nothing else', async () => {
    const w = await createWorld()
    await w.request('POST', '/v1/admin/support', { whatsapp: '+57 300 123 4567' }, ADMIN)
    const r = await w.request('GET', '/v1/support')
    expect(Object.keys(await r.json())).toEqual(['whatsapp'])
  })
})
