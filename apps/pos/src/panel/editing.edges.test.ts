import { describe, expect, it, vi } from 'vitest'
import { ApiError } from '../floor/api'
import { PanelError, type PanelRecord, panelApi } from './api'
import { panelSource } from './editing'

// The panel's editing source against the cloud's answers (task 1.11b): a conflict, a refusal for
// lack of permission, a dead session, a lost connection, and when the version a screen loaded is
// armed and spent.

const ID = (c: string) => c.repeat(26)
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  })

const RECORDS: PanelRecord[] = [
  { entity: 'products', id: ID('B'), location_id: null, version: 4, content: { name: 'Pizza' } },
]

/** The panel's real client over a fake `fetch` that answers each route. */
function cloud(answers: Record<string, () => Response | Error>) {
  const calls: { route: string; body: Record<string, unknown> | null }[] = []
  const onUnauthorized = vi.fn()
  const fetchCloud = vi.fn(async (route: string, init?: RequestInit) => {
    calls.push({ route, body: init?.body ? JSON.parse(String(init.body)) : null })
    const r = answers[route]?.() ?? json({ error: 'not_found' }, 404)
    if (r instanceof Error) throw r
    return r
  })
  const api = panelApi({ fetch: fetchCloud as unknown as typeof fetch, onUnauthorized })
  return {
    api,
    calls,
    onUnauthorized,
    edits: () => calls.filter((c) => c.route === '/v1/panel/edits'),
  }
}

const records = () => json({ version: 9, location_id: ID('L'), records: RECORDS })
const change = [{ entity: 'products' as const, id: ID('B'), data: { price: 31_000 } }]

describe('the panel’s answers of the cloud', () => {
  it('a 409 reaches the editors as a conflict with the cloud’s words, and the next save is still checked', async () => {
    const c = cloud({
      '/v1/panel/records': records,
      '/v1/panel/edits': () =>
        json(
          {
            error: 'conflict',
            message: 'Otra persona guardó antes. Revisa lo que cambió y toca Guardar de nuevo.',
            records: [],
          },
          409,
        ),
    })
    const source = panelSource(c.api, { restaurantId: ID('R') })
    await source.catalogForEditing()
    const attempt = source.editCatalog(change)
    await expect(attempt).rejects.toBeInstanceOf(ApiError)
    await expect(attempt).rejects.toMatchObject({
      code: 'conflict',
      message: 'Otra persona guardó antes. Revisa lo que cambió y toca Guardar de nuevo.',
    })
    await source.editCatalog(change).catch(() => {})
    expect(c.edits().map((e) => e.body?.after)).toEqual([9, 9])
  })

  it('a 403 keeps the cloud’s words and is not mistaken for a conflict; the screen is not logged out', async () => {
    const c = cloud({
      '/v1/panel/records': records,
      '/v1/panel/edits': () =>
        json({ error: 'no_permission', message: 'Tu rol no permite hacer este cambio' }, 403),
    })
    const source = panelSource(c.api, { restaurantId: ID('R') })
    await source.catalogForEditing()
    const error = await source.editCatalog(change).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(PanelError)
    expect(error).not.toBeInstanceOf(ApiError)
    expect((error as PanelError).kind).toBe('forbidden')
    expect((error as PanelError).message).toBe('Tu rol no permite hacer este cambio')
    expect(c.onUnauthorized).not.toHaveBeenCalled()
  })

  it('a dead session (401) sends the panel back to sign in; a lost connection says there is no internet', async () => {
    const dead = cloud({
      '/v1/panel/edits': () => json({ error: 'unauthorized', message: 'Tu sesión se cerró' }, 401),
    })
    await expect(dead.api.edit('settings.tip', { points: 1 })).rejects.toMatchObject({
      kind: 'unauthorized',
    })
    expect(dead.onUnauthorized).toHaveBeenCalledTimes(1)
    const down = cloud({ '/v1/panel/edits': () => new TypeError('fetch failed') })
    await expect(down.api.edit('settings.tip', { points: 1 })).rejects.toMatchObject({
      kind: 'offline',
    })
  })

  it('a refusal of the rules (400) shows its message; a page that is not the cloud’s counts as offline', async () => {
    const refused = cloud({
      '/v1/panel/edits': () =>
        json(
          { error: 'invalid_data', message: '«Muy demorada» debe llegar después de «demorada»' },
          400,
        ),
    })
    await expect(refused.api.edit('settings.timers', { yellow: 2, red: 1 })).rejects.toMatchObject({
      message: '«Muy demorada» debe llegar después de «demorada»',
    })
    const portal = cloud({
      '/v1/panel/edits': () => new Response('<html>wifi</html>', { status: 200 }),
    })
    await expect(portal.api.edit('settings.tip', { points: 1 })).rejects.toMatchObject({
      kind: 'offline',
    })
  })

  // The 413 and 503 of the photo upload keep the cloud's message.
  it('a photo the cloud will not take (no bucket, too big) surfaces its message and does not touch the product', async () => {
    const c = cloud({
      '/v1/panel/records': records,
      '/v1/panel/photos': () =>
        json({ error: 'too_large', message: 'La foto pesa más de 1 MB' }, 413),
    })
    const source = panelSource(c.api, { restaurantId: ID('R') })
    await expect(source.uploadPhoto(ID('B'), 'data:image/png;base64,AAAA')).rejects.toMatchObject({
      message: 'La foto pesa más de 1 MB',
    })
    expect(c.edits()).toEqual([])
  })
})

describe('when the version a screen loaded is armed', () => {
  it('without loading there is nothing to check; a checked save goes on with the version it gave', async () => {
    let version = 9
    const c = cloud({
      '/v1/panel/records': () => json({ version, location_id: ID('L'), records: RECORDS }),
      '/v1/panel/edits': () => json({ result: {}, version: version + 1, records: [] }),
    })
    const source = panelSource(c.api, { restaurantId: ID('R') })
    await source.editCatalog(change)
    await source.catalogForEditing()
    await source.editCatalog(change)
    await source.editCatalog(change)
    version = 12
    await source.catalogForEditing()
    await source.editCatalog(change)
    expect(c.edits().map((e) => e.body?.after)).toEqual([undefined, 9, 10, 12])
  })

  it('another screen’s save in between spends it: the load of one editor is not another’s', async () => {
    // Two editors of one source (menu and brand): the brand's save does not consume the menu's version.
    const c = cloud({
      '/v1/panel/records': records,
      '/v1/panel/edits': () => json({ result: {}, version: 10, records: [] }),
    })
    const source = panelSource(c.api, { restaurantId: ID('R') })
    await source.catalogForEditing()
    await source.changeBrand('faro')
    await source.editCatalog(change)
    expect(c.edits().map((e) => e.body?.after)).toEqual([undefined, 9])
  })
})
