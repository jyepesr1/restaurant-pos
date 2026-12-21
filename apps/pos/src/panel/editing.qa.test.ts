import { describe, expect, it, vi } from 'vitest'
import { ApiError } from '../floor/api'
import { PanelError, type PanelRecord } from './api'
import {
  cardTerminalsOf,
  kitchenConfigOf,
  locationConfigOf,
  panelSources,
  registerConfigOf,
  staffOf,
} from './editing'

// QA of the panel's settings source: versions under concurrency and failures, listeners, and
// records that are damaged, foreign or sensitive.

const ID = (c: string) => `0${c.repeat(25)}`
const record = (
  entity: string,
  id: string,
  content: Record<string, unknown>,
  location_id: string | null = null,
): PanelRecord => ({ entity, id, location_id, version: 1, content })
const LOCATION = ID('L')

function fakeApi(records: PanelRecord[] = []) {
  let version = 7
  return {
    records: vi.fn(async () => ({ version, location_id: LOCATION, records })),
    edit: vi.fn(
      async (
        _op: string,
        _data: object,
        _after?: number,
      ): Promise<{ result: unknown; version: number; records: PanelRecord[] }> => ({
        result: {},
        version: ++version,
        records: [],
      }),
    ),
    uploadPhoto: vi.fn(async () => ({ photo: 'x.webp' })),
  }
}
const afters = (api: ReturnType<typeof fakeApi>) =>
  api.edit.mock.calls.map((c) => (c.length === 3 ? c[2] : 'none'))

describe('panelSources versions QA', () => {
  it('a save before any read is not checked, and does not invent a version for the next', async () => {
    const api = fakeApi()
    const { settings } = panelSources(api, { restaurantId: ID('R') })
    await settings.quickNotes([])
    await settings.quickNotes([])
    expect(afters(api)).toEqual(['none', 'none'])
  })

  it('two saves started together are both checked (the second must not go unchecked)', async () => {
    const api = fakeApi()
    const { settings } = panelSources(api, { restaurantId: ID('R') })
    await settings.kitchenConfig()
    await Promise.all([settings.quickNotes(['a']), settings.tableLock(true)])
    expect(afters(api)).not.toContain('none')
  })

  it('a failed read keeps the version of the one before', async () => {
    const api = fakeApi()
    const { settings } = panelSources(api, { restaurantId: ID('R') })
    await settings.registerConfig()
    api.records.mockRejectedValueOnce(new Error('offline'))
    await expect(settings.registerConfig()).rejects.toThrow('offline')
    await settings.suggestedTip(500)
    expect(afters(api)).toEqual([7])
    // And the next read works (the failed one is not kept as «reading»).
    await expect(settings.kitchenConfig()).resolves.toBeDefined()
  })

  it('after a conflict the next save still carries the old version until the screen reads again', async () => {
    const api = fakeApi()
    const { settings } = panelSources(api, { restaurantId: ID('R') })
    await settings.registerConfig()
    api.edit.mockRejectedValueOnce(new PanelError('conflict', 'cambió', 409))
    await expect(settings.suggestedTip(1)).rejects.toMatchObject({ code: 'conflict' })
    await settings.suggestedTip(2)
    await settings.registerConfig()
    await settings.suggestedTip(3)
    expect(afters(api)).toEqual([7, 7, 8])
  })

  it('a non-integer version in the answer is not chained', async () => {
    const api = fakeApi()
    const { settings } = panelSources(api, { restaurantId: ID('R') })
    await settings.registerConfig()
    api.edit.mockResolvedValueOnce({ result: {}, version: Number.NaN, records: [] })
    await settings.suggestedTip(1)
    await settings.suggestedTip(2)
    expect(afters(api)).toEqual([7, 'none'])
  })

  it('a conflict listener that throws does not hide the conflict from the editor nor the other listeners', async () => {
    const api = fakeApi()
    const { settings } = panelSources(api, { restaurantId: ID('R') })
    await settings.registerConfig()
    settings.onConflict(() => {
      throw new Error('listener broke')
    })
    const second = vi.fn()
    settings.onConflict(second)
    api.edit.mockRejectedValueOnce(new PanelError('conflict', 'cambió', 409))
    await expect(settings.suggestedTip(1)).rejects.toBeInstanceOf(ApiError)
    expect(second).toHaveBeenCalled()
  })

  it('a card terminal saved whose list read fails still counts as saved for the version', async () => {
    const api = fakeApi()
    const { settings } = panelSources(api, { restaurantId: ID('R') })
    await settings.registerConfig()
    api.records.mockRejectedValueOnce(new Error('offline'))
    await expect(
      settings.saveCardTerminal({ name: 'x', provider: 'bold' } as never),
    ).rejects.toThrow()
    await settings.suggestedTip(1)
    // The save went through (version 8): the next one must carry it, not 7 (that would conflict).
    expect(afters(api)).toEqual([7, 8])
  })

  it('a non-conflict error passes untouched; an unknown error is not wrapped', async () => {
    const api = fakeApi()
    const { settings } = panelSources(api, { restaurantId: ID('R') })
    const boom = new TypeError('network')
    api.edit.mockRejectedValueOnce(boom)
    await expect(settings.quickNotes([])).rejects.toBe(boom)
    const forbidden = new PanelError('forbidden', 'No', 403)
    api.edit.mockRejectedValueOnce(forbidden)
    await expect(settings.quickNotes([])).rejects.toBe(forbidden)
  })

  it('a custom method answer that is not a list gives an empty list', async () => {
    const api = fakeApi()
    const { settings } = panelSources(api, { restaurantId: ID('R') })
    api.edit.mockResolvedValueOnce({ result: { custom_methods: 'x' }, version: 8, records: [] })
    expect(await settings.saveCustomMethod({ name: 'Bono' } as never)).toEqual([])
    api.edit.mockResolvedValueOnce({ result: null, version: 9, records: [] })
    expect(await settings.saveCustomMethod({ name: 'Bono' } as never)).toEqual([])
    api.edit.mockResolvedValueOnce({ result: null, version: 10, records: [] })
    expect(await settings.savePrinter({ name: 'x' } as never)).toBe('')
  })
})

describe('records QA', () => {
  it('ids that are not ULIDs in the configuration are dropped, not shown', () => {
    const c = locationConfigOf(
      [
        record('locations', LOCATION, {
          config: JSON.stringify({
            printer_beep_ids: ['no-es-ulid', ID('P')],
            pre_bill_printer_id: 'xx',
            cash_drawer_printer_id: 42,
          }),
        }),
      ],
      LOCATION,
    )
    expect(c.pre_bill_printer_id).toBeNull()
    expect(c.cash_drawer_printer_id).toBeNull()
    expect(c.printer_beep_ids).not.toContain('no-es-ulid')
  })

  it('another location’s configuration never leaks into this one', () => {
    const other = ID('M')
    const c = locationConfigOf(
      [
        record('locations', other, {
          config: JSON.stringify({ courses_enabled: true, kitchen_red_min: 99 }),
        }),
        record('locations', LOCATION, { config: '{}' }),
      ],
      LOCATION,
    )
    expect(c.courses_enabled).toBe(false)
    expect(c.kitchen_red_min).not.toBe(99)
  })

  it('a location config that is not text (an object stored directly) takes the defaults', () => {
    const c = locationConfigOf(
      [record('locations', LOCATION, { config: { courses_enabled: true } })],
      LOCATION,
    )
    expect(c.courses_enabled).toBe(false)
  })

  it('damaged printers never produce NaN, empty-string ports or unknown widths', () => {
    const k = kitchenConfigOf(
      [
        record('printers', ID('1'), {
          name: 'a',
          port: 'abc',
          width: '58',
          station_ids: '{"a":1}',
          active: 1,
        }),
        record('printers', ID('2'), { name: 'b', port: '', width: 0, active: '1' }),
        record('printers', ID('3'), { active: 1 }),
      ],
      LOCATION,
    )
    for (const p of k.printers) {
      expect(Number.isNaN(p.port as number)).toBe(false)
      expect([58, 80]).toContain(p.width)
      expect(Array.isArray(p.station_ids)).toBe(true)
      expect(typeof p.name).toBe('string')
    }
  })

  it('stations without a name or position still sort and show', () => {
    const k = kitchenConfigOf(
      [
        record('stations', ID('1'), { active: 1 }),
        record('stations', ID('2'), { name: 'Bar', position: 'x', active: 1 }),
      ],
      LOCATION,
    )
    expect(k.stations).toHaveLength(2)
  })

  it('card terminals and register config from an empty or odd list', () => {
    expect(cardTerminalsOf([])).toEqual([])
    expect(registerConfigOf([], LOCATION).cardTerminals).toEqual([])
    expect(cardTerminalsOf([record('card_terminals', ID('1'), {})])[0]).toMatchObject({
      name: '',
      provider: 'other',
      active: false,
    })
  })

  it('staff never carries secrets even if the record has them', () => {
    const s = staffOf([
      record('roles', ID('A'), { name: 'Mesero', active: 1 }),
      record('users', ID('E'), {
        name: 'Ana',
        role_id: ID('A'),
        active: 1,
        pin_hash: 'h',
        pin: '1234',
        salt: 's',
      }),
      record('user_credentials', ID('E'), {
        username: 'ana',
        email: 'a@b.co',
        password_hash: 'p',
        password_verifier: 'v',
        secret: 'x',
        pin_hash: 'h',
        account_link: 'linked',
      }),
    ])
    const text = JSON.stringify(s)
    expect(text).not.toMatch(/pin|hash|verifier|secret|salt|1234/i)
  })

  it('a person of a hidden role is never shown as a person of the roles list; screen users never', () => {
    const s = staffOf([
      record('roles', ID('H'), { name: 'Pantalla', hidden: 1, active: 1 }),
      record('roles', ID('A'), { name: 'Mesero', active: 1 }),
      record('users', ID('K'), { name: 'Pantalla', role_id: ID('H'), active: 1, screen: true }),
      record('users', ID('L'), { name: 'Raro', role_id: ID('H'), active: 1 }),
    ])
    expect(s.people.map((p) => p.name)).not.toContain('Pantalla')
    // A non-screen user whose role is hidden would point to a role the list does not have.
    const known = new Set(s.roles.map((r) => r.id))
    for (const p of s.people) expect(known.has(p.roleId)).toBe(true)
  })

  it('a permission granted to a role that is not listed shows in no role', () => {
    const s = staffOf([
      record('roles', ID('A'), { name: 'Mesero', active: 1 }),
      record('role_permissions', ID('1'), { role_id: ID('A'), permission: 'charge', active: 1 }),
      record('role_permissions', ID('3'), {
        role_id: ID('Z'),
        permission: 'void_items',
        active: 1,
      }),
    ])
    expect(s.roles[0]?.permissions).toEqual(['charge'])
  })
})
