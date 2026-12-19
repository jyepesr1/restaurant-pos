import type { Sql } from './sql'

// How a restaurant reaches Faro (owner's decision of 18-dic-2026): a «Escribir a Faro por WhatsApp»
// button wherever a screen says «avisa a Faro». The number is Faro's own, the same for every
// restaurant, and set in the cloud (`admin support-whatsapp`), never written in the code; while
// it is not set, the screens only say «avisa a Faro». It is public on purpose: it is a support
// line, and the screens before signing in (the panel, installing a register PC) show it too.

/** The setting's name in `faro_settings` (migration 12). */
export const SUPPORT_WHATSAPP = 'support_whatsapp'

/** The header with the number in every answer to a hub (empty: not set). */
export const SUPPORT_HEADER = 'x-faro-support'

/**
 * The number as wa.me takes it: country code and number, digits only (E.164 without the «+»).
 * A Colombian mobile written without its code (10 digits starting with 3) gets 57. Null if it is
 * not a phone number.
 */
export function normalizeWhatsapp(input: string): string | null {
  const trimmed = input.trim()
  if (!/^\+?[\d\s().-]+$/.test(trimmed)) return null
  let digits = trimmed.replace(/\D/g, '')
  if (!trimmed.startsWith('+') && digits.startsWith('00')) digits = digits.slice(2)
  if (!trimmed.startsWith('+') && /^3\d{9}$/.test(digits)) digits = `57${digits}`
  // E.164: up to 15 digits, the country code never starts with 0; 8 covers the shortest plans.
  if (!/^[1-9]\d{7,14}$/.test(digits)) return null
  // A Colombian number is 57 and ten digits.
  if (digits.startsWith('57') && digits.length !== 12) return null
  return digits
}

export class Support {
  private readonly sql: Sql
  private readonly clock: () => Date

  constructor(sql: Sql, clock: () => Date = () => new Date()) {
    this.sql = sql
    this.clock = clock
  }

  /** Faro's WhatsApp number (digits only), or null while it is not set. */
  async whatsapp(): Promise<string | null> {
    const rows = await this.sql.query<{ value: string }>(
      'SELECT value FROM faro_settings WHERE name = $1',
      [SUPPORT_WHATSAPP],
    )
    const value = rows[0]?.value ?? ''
    // What is stored is checked again (a value that is not a number never reaches a screen), as
    // the international number it already is: without the «+», a ten-digit one starting with 3
    // (Iceland, +354…) must not be taken for a Colombian mobile and get 57.
    return value === '' ? null : normalizeWhatsapp(`+${value.trim().replace(/^\+/, '')}`)
  }

  /** Sets the number (already normalized) or clears it with null. */
  async setWhatsapp(digits: string | null): Promise<void> {
    await this.sql.query(
      `INSERT INTO faro_settings (name, value, updated_at) VALUES ($1, $2, $3)
       ON CONFLICT (name) DO UPDATE SET value = EXCLUDED.value, updated_at = EXCLUDED.updated_at`,
      [SUPPORT_WHATSAPP, digits ?? '', this.clock().toISOString()],
    )
  }
}
