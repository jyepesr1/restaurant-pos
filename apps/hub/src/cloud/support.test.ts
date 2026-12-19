import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { CloudStatus } from '@pos/sync'
import { afterEach, describe, expect, it } from 'vitest'
import { setupAccess } from '../access/setup'
import { CloudConnection } from './connection'
import { saveLink } from './link'
import { SUPPORT_HEADER, SupportNumber } from './support'
import { jsonResponse, manualTimers } from './testing'

// Faro's WhatsApp number on the register PC (closing of phase 1): the cloud says it in every
// answer, the PC keeps the last one (also across a restart without internet) and gives it to the
// devices with the cloud's status.

const folders: string[] = []
afterEach(() => {
  for (const c of folders.splice(0)) rmSync(c, { recursive: true, force: true })
})

const headers = (value?: string) =>
  new Headers(value === undefined ? {} : { [SUPPORT_HEADER]: value })

describe('SupportNumber', () => {
  it('keeps the number the cloud says, also for the next start', () => {
    const m = setupAccess()
    const support = new SupportNumber(m.db, m.restaurantId)
    expect(support.current()).toBeNull()
    expect(support.notice(headers('573001234567'))).toBe(true)
    expect(support.current()).toBe('573001234567')
    // The same again changes nothing.
    expect(support.notice(headers('573001234567'))).toBe(false)
    expect(new SupportNumber(m.db, m.restaurantId).current()).toBe('573001234567')
  })

  it('an empty header clears it; no header (an older cloud) leaves it', () => {
    const m = setupAccess()
    const support = new SupportNumber(m.db, m.restaurantId)
    support.notice(headers('573001234567'))
    expect(support.notice(headers())).toBe(false)
    expect(support.current()).toBe('573001234567')
    expect(support.notice(headers(''))).toBe(true)
    expect(support.current()).toBeNull()
    expect(new SupportNumber(m.db, m.restaurantId).current()).toBeNull()
  })

  it('something that is not a number is neither kept nor shown', () => {
    const m = setupAccess()
    const support = new SupportNumber(m.db, m.restaurantId)
    support.notice(headers('573001234567'))
    for (const odd of ['javascript:alert(1)', '+573001234567', '0573001234567', '12345', 'x'])
      expect(support.notice(headers(odd))).toBe(false)
    expect(support.current()).toBe('573001234567')
    // A value spoiled by hand in the database is not shown either.
    m.db
      .prepare(
        "UPDATE hub_settings SET value = 'https://evil.test' WHERE restaurant_id = ? AND name = 'support_whatsapp'",
      )
      .run(m.restaurantId)
    expect(new SupportNumber(m.db, m.restaurantId).current()).toBeNull()
  })
})

describe('the number reaches the devices with the cloud status', () => {
  it('a new number in an answer of the upload is announced at once', async () => {
    const m = setupAccess()
    const dir = mkdtempSync(join(tmpdir(), 'hub-support-'))
    folders.push(dir)
    saveLink(dir, {
      hubId: '01JC0000000000000000000000',
      credential: 'credencial',
      registeredAt: '2026-10-29T15:00:00.000Z',
    })
    const t = manualTimers()
    const statuses: CloudStatus[] = []
    const cloud = { support: '573001234567' as string | null }
    const connection = new CloudConnection({
      db: m.db,
      restaurantId: m.restaurantId,
      dataDir: dir,
      instance: 'i',
      url: 'https://cloud.faro.test',
      uploader: { timers: t.timers },
      onStatus: (s) => statuses.push(s),
      fetch: async (input) => {
        const route = new URL(String(input)).pathname
        if (route !== '/v1/events/last') return jsonResponse({ error: 'not_found' }, 404)
        const r = jsonResponse({ last_sequence: 0 })
        if (cloud.support !== null) r.headers.set(SUPPORT_HEADER, cloud.support)
        return r
      },
    })
    expect(connection.status().support_whatsapp).toBeUndefined()
    connection.uploader.wake()
    await connection.idle()
    expect(connection.status()).toMatchObject({
      state: 'up_to_date',
      support_whatsapp: '573001234567',
    })
    expect(statuses.at(-1)?.support_whatsapp).toBe('573001234567')

    // Faro clears it: the devices hear it too.
    cloud.support = ''
    connection.uploader.restart()
    await connection.idle()
    expect(connection.status()).not.toHaveProperty('support_whatsapp')
    expect(statuses.at(-1)).not.toHaveProperty('support_whatsapp')
    cloud.support = '14155550100'
    connection.uploader.restart()
    await connection.idle()
    connection.stop()

    // After a restart without internet, the last one is still there.
    const again = new CloudConnection({
      db: m.db,
      restaurantId: m.restaurantId,
      dataDir: dir,
      instance: 'i',
      url: 'https://cloud.faro.test',
      uploader: { timers: t.timers },
      fetch: async () => {
        throw new TypeError('fetch failed')
      },
    })
    expect(again.status().support_whatsapp).toBe('14155550100')
    again.stop()
  })
})
