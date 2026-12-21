import type { SqliteDatabase } from '@pos/db'

// Faro's WhatsApp number for «Escribir a Faro por WhatsApp» (closing of phase 1). The cloud sends
// it in every answer to this PC (`x-faro-support`); the PC keeps the last one in `hub_settings`, so
// without internet, or after a restart without it, the register still shows the button. An answer
// without the header (an older cloud, a failed read there) leaves the kept one as it is.

export const SUPPORT_HEADER = 'x-faro-support'
const SETTING = 'support_whatsapp'

/** wa.me's form: country code and number, digits only. */
const DIGITS = /^[1-9]\d{7,14}$/

export class SupportNumber {
  private value: string | null
  private readonly db: SqliteDatabase
  private readonly restaurantId: string

  constructor(db: SqliteDatabase, restaurantId: string) {
    this.db = db
    this.restaurantId = restaurantId
    const saved = db
      .prepare('SELECT value FROM hub_settings WHERE restaurant_id = ? AND name = ?')
      .get(restaurantId, SETTING)
    const value = saved ? String(saved.value) : ''
    this.value = DIGITS.test(value) ? value : null
  }

  /** The number kept, or null while Faro has not set one. */
  current(): string | null {
    return this.value
  }

  /** Reads the header of an answer of the cloud; returns whether the number changed. */
  notice(headers: Headers): boolean {
    const raw = headers.get(SUPPORT_HEADER)
    if (raw === null) return false
    const value = raw.trim()
    // Something that is not a number is not shown nor kept: the one there was stays.
    if (value !== '' && !DIGITS.test(value)) return false
    const next = value === '' ? null : value
    if (next === this.value) return false
    this.db
      .prepare(
        `INSERT INTO hub_settings (restaurant_id, name, value) VALUES (?, ?, ?)
         ON CONFLICT (restaurant_id, name) DO UPDATE SET value = excluded.value`,
      )
      .run(this.restaurantId, SETTING, next ?? '')
    this.value = next
    return true
  }
}
