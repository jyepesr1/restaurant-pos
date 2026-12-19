import 'fake-indexeddb/auto'
import { newId } from '@pos/core'
import type { Channel } from '@pos/sync'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Floor, type Session } from './engine'
import { DeviceDatabase } from './store'
import { testCatalog } from './testing'

// One way to sign in (task 1.15, ADR-019): the register, administration and reports sign in with
// the email of their Faro account; a temporary password asks for a new one first, which is changed
// in the cloud through the hub (it needs internet). The hub is a fake `fetch`.

const floors: Floor[] = []
afterEach(() => {
  for (const s of floors.splice(0)) s.simulateOffline(true)
  vi.unstubAllGlobals()
})

const noNetwork = (): Channel => ({ send: () => {}, close: () => {} })

const json = (body: unknown, status = 201) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

const answer = (over: Record<string, unknown> = {}) => ({
  device: { device_id: newId(), token: 'token-caja', name: 'Equipo de Carla', type: 'register' },
  type: 'register',
  session_id: newId(),
  secret: 'secret',
  user: { id: newId(), name: 'Carla', role: 'Cajero' },
  permissions: ['take_order', 'record_payment'],
  ...over,
})

type Call = { url: string; body: Record<string, unknown> | null; token: string | null }

/** The fake hub: records each call; the menu always answers, the rest says `respond`. */
function fakeHub(
  respond: (url: string, body: Record<string, unknown> | null) => Response | Promise<Response>,
) {
  const calls: Call[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const token =
        (init?.headers as Record<string, string> | undefined)?.authorization?.replace(
          'Bearer ',
          '',
        ) ?? null
      const body = init?.body ? JSON.parse(String(init.body)) : null
      calls.push({ url, body, token })
      if (url === '/api/catalog') return json(testCatalog(), 200)
      return respond(url, body)
    }),
  )
  return calls
}

async function open() {
  const db = new DeviceDatabase(`prueba-${newId()}`)
  const floor = new Floor({ db, open: noNetwork })
  floors.push(floor)
  await floor.load()
  return { floor, db }
}

describe('signing in with email', () => {
  it('sends the email and password; the session says it was with a password', async () => {
    const calls = fakeHub(() => json(answer()))
    const { floor, db } = await open()
    await floor.signIn({ email: 'carla@spritz.co', password: 'una-clave-larga' })
    expect(calls[0]).toEqual({
      url: '/api/sign-in',
      body: { email: 'carla@spritz.co', password: 'una-clave-larga' },
      token: null,
    })
    expect(floor.snapshot().session).toMatchObject({
      withPassword: true,
      mustChangePassword: false,
    })
    expect(await db.readSetting<Session>('session')).toMatchObject({ withPassword: true })
  })

  it('with a PIN the session is not «with a password»', async () => {
    fakeHub(() => json(answer({ permissions: ['take_order'] })))
    const { floor } = await open()
    await floor.signIn('4821')
    expect(floor.snapshot().session).toMatchObject({
      withPassword: false,
      mustChangePassword: false,
    })
  })

  it('a wrong email or password: nothing is saved, the message and the wait arrive', async () => {
    fakeHub(() =>
      json(
        { error: 'invalid_credentials', message: 'Correo o contraseña incorrectos', wait_ms: 1000 },
        401,
      ),
    )
    const { floor, db } = await open()
    await expect(
      floor.signIn({ email: 'carla@spritz.co', password: 'otra-cosa-xx' }),
    ).rejects.toMatchObject({ code: 'invalid_credentials', waitMs: 1000 })
    expect(floor.snapshot().session).toBeNull()
    expect(await db.readSetting('session')).toBeUndefined()
  })
})

describe('a temporary password', () => {
  it('the session asks for a new one, saved on the device (a reload asks again)', async () => {
    fakeHub(() => json(answer({ must_change_password: true })))
    const { floor, db } = await open()
    await floor.signIn({ email: 'carla@spritz.co', password: 'kfx7-m2pq-9trw' })
    expect(floor.snapshot().session?.mustChangePassword).toBe(true)
    expect(floor.temporaryAtHand).toBe(true)
    expect(await db.readSetting<Session>('session')).toMatchObject({ mustChangePassword: true })

    // After reopening, the temporary one is no longer in memory: it is asked.
    const again = new Floor({ db, open: noNetwork })
    floors.push(again)
    await again.load()
    expect(again.snapshot().session?.mustChangePassword).toBe(true)
    expect(again.temporaryAtHand).toBe(false)
    await expect(again.changePassword('mi-clave-nueva')).rejects.toMatchObject({
      code: 'invalid_data',
    })
  })

  it('the new one goes with the temporary one at hand, and then the app opens', async () => {
    const calls = fakeHub((url) =>
      url === '/api/account/password'
        ? new Response(null, { status: 204 })
        : json(answer({ must_change_password: true })),
    )
    const { floor, db } = await open()
    await floor.signIn({ email: 'carla@spritz.co', password: 'kfx7-m2pq-9trw' })
    const session = floor.snapshot().session as Session
    await floor.changePassword('mi-clave-nueva')
    expect(calls.find((c) => c.url === '/api/account/password')).toEqual({
      url: '/api/account/password',
      body: {
        session_id: session.sessionId,
        secret: session.secret,
        current: 'kfx7-m2pq-9trw',
        password: 'mi-clave-nueva',
      },
      token: 'token-caja',
    })
    expect(floor.snapshot().session?.mustChangePassword).toBe(false)
    expect(floor.temporaryAtHand).toBe(false)
    expect(await db.readSetting<Session>('session')).toMatchObject({ mustChangePassword: false })
  })

  it('without internet the hub says why; the person can go on with the temporary one', async () => {
    fakeHub((url) =>
      url === '/api/account/password'
        ? json(
            {
              error: 'offline',
              message:
                'Cambiar la contraseña necesita internet. Vuelve a intentar cuando haya conexión.',
            },
            503,
          )
        : json(answer({ must_change_password: true })),
    )
    const { floor } = await open()
    await floor.signIn({ email: 'carla@spritz.co', password: 'kfx7-m2pq-9trw' })
    await expect(floor.changePassword('mi-clave-nueva')).rejects.toMatchObject({
      code: 'offline',
      message: expect.stringContaining('necesita internet'),
    })
    // Still asked: nothing changed.
    expect(floor.snapshot().session?.mustChangePassword).toBe(true)
    await floor.postponePasswordChange()
    expect(floor.snapshot().session?.mustChangePassword).toBe(false)
    expect(floor.snapshot().session).not.toBeNull()
  })

  it('closing the session forgets the temporary one', async () => {
    fakeHub(() => json(answer({ must_change_password: true })))
    const { floor } = await open()
    await floor.signIn({ email: 'carla@spritz.co', password: 'kfx7-m2pq-9trw' })
    await floor.exit()
    expect(floor.temporaryAtHand).toBe(false)
  })
})

describe('«Mi cuenta → Cambiar contraseña»', () => {
  it('sends the current one typed; a wrong one keeps the session open', async () => {
    const calls = fakeHub((url) =>
      url === '/api/account/password'
        ? json({ error: 'invalid_credentials', message: 'La contraseña actual no es esa' }, 401)
        : json(answer()),
    )
    const { floor } = await open()
    await floor.signIn({ email: 'carla@spritz.co', password: 'una-clave-larga' })
    await expect(floor.changePassword('mi-clave-nueva', 'otra-cosa')).rejects.toMatchObject({
      code: 'invalid_credentials',
      message: 'La contraseña actual no es esa',
    })
    expect(calls.at(-1)?.body).toMatchObject({ current: 'otra-cosa', password: 'mi-clave-nueva' })
    expect(floor.snapshot().session).not.toBeNull()
  })
})

describe('«Restablecer contraseña»', () => {
  it('sends the person and the temporary password; says if it is Faro’s or only this PC’s', async () => {
    let scope = 'faro'
    const calls = fakeHub((url) =>
      url === '/api/staff/people/password' ? json({ scope }, 200) : json(answer()),
    )
    const { floor } = await open()
    await floor.signIn({ email: 'admin@spritz.co', password: 'una-clave-larga' })
    expect(await floor.resetPassword('P1', 'kfx7-m2pq-9trw')).toBe('faro')
    expect(calls.at(-1)?.body).toMatchObject({ person_id: 'P1', password: 'kfx7-m2pq-9trw' })
    scope = 'this_pc'
    expect(await floor.resetPassword('P1', 'kfx7-m2pq-9trw')).toBe('this_pc')
  })

  it('someone who works in another restaurant: the hub’s message arrives as is', async () => {
    fakeHub((url) =>
      url === '/api/staff/people/password'
        ? json(
            {
              error: 'other_restaurant',
              message:
                'Esta persona también trabaja en otro restaurante: solo Faro le restablece la contraseña.',
            },
            409,
          )
        : json(answer()),
    )
    const { floor } = await open()
    await floor.signIn({ email: 'admin@spritz.co', password: 'una-clave-larga' })
    await expect(floor.resetPassword('P1', 'kfx7-m2pq-9trw')).rejects.toMatchObject({
      code: 'other_restaurant',
      message: expect.stringContaining('solo Faro'),
    })
  })
})

describe('the new password must be another one', () => {
  it('the same as the temporary one is not even sent', async () => {
    const calls = fakeHub(() => json(answer({ must_change_password: true })))
    const { floor } = await open()
    await floor.signIn({ email: 'carla@spritz.co', password: 'kfx7-m2pq-9trw' })
    await expect(floor.changePassword('kfx7-m2pq-9trw')).rejects.toMatchObject({
      code: 'invalid_data',
      message: 'Escoge una contraseña distinta de la actual.',
    })
    expect(calls.some((c) => c.url === '/api/account/password')).toBe(false)
  })
})

describe('review of 1.15: a temporary password with and without internet', () => {
  const cloud = (state: string, reachable = state === 'up_to_date') =>
    json({ state, pending: 0, last_upload_at: null, reachable }, 200)

  it('the hub refuses an action while the password is temporary: back to «Pon tu contraseña nueva»', async () => {
    fakeHub((url) =>
      url === '/api/cloud/status'
        ? json(
            { error: 'must_change_password', message: 'Cambia tu contraseña temporal para seguir' },
            403,
          )
        : json(answer()),
    )
    const { floor, db } = await open()
    await floor.signIn({ email: 'carla@spritz.co', password: 'una-clave-larga' })
    expect(floor.snapshot().session?.mustChangePassword).toBe(false)
    await expect(floor.cloudStatus()).rejects.toMatchObject({ code: 'must_change_password' })
    expect(floor.snapshot().session?.mustChangePassword).toBe(true)
    expect(await db.readSetting<Session>('session')).toMatchObject({ mustChangePassword: true })
  })

  it('went on without internet: when the register PC has internet again, it is asked again', async () => {
    let state = 'offline'
    fakeHub((url) =>
      url === '/api/account/password'
        ? json({ error: 'offline', message: 'Cambiar la contraseña necesita internet.' }, 503)
        : url === '/api/cloud/status'
          ? cloud(state)
          : json(answer({ must_change_password: true })),
    )
    const { floor } = await open()
    await floor.signIn({ email: 'carla@spritz.co', password: 'kfx7-m2pq-9trw' })
    await expect(floor.changePassword('mi-clave-nueva')).rejects.toMatchObject({ code: 'offline' })
    await floor.postponePasswordChange()
    expect(floor.snapshot().session).toMatchObject({
      mustChangePassword: false,
      passwordPostponed: true,
    })
    await floor.cloudStatus()
    expect(floor.snapshot().session?.mustChangePassword).toBe(false)
    state = 'up_to_date'
    await floor.cloudStatus()
    await vi.waitFor(() => expect(floor.snapshot().session?.mustChangePassword).toBe(true))
    expect(floor.snapshot().session?.passwordPostponed).toBe(false)
  })

  it('an upload announced without an answer from the cloud is not internet: only its last answer counts', async () => {
    let status: { state: string; reachable?: boolean } = { state: 'offline', reachable: false }
    fakeHub((url) =>
      url === '/api/account/password'
        ? json({ error: 'offline', message: 'Cambiar la contraseña necesita internet.' }, 503)
        : url === '/api/cloud/status'
          ? json({ pending: 0, last_upload_at: null, ...status }, 200)
          : json(answer({ must_change_password: true })),
    )
    const { floor } = await open()
    await floor.signIn({ email: 'carla@spritz.co', password: 'kfx7-m2pq-9trw' })
    await expect(floor.changePassword('mi-clave-nueva')).rejects.toMatchObject({ code: 'offline' })
    await floor.postponePasswordChange()
    // The hub retries and says «uploading» before knowing whether the cloud answers.
    status = { state: 'uploading', reachable: false }
    await floor.cloudStatus()
    expect(floor.snapshot().session).toMatchObject({
      mustChangePassword: false,
      passwordPostponed: true,
    })
    // A hub from before 1.15 does not say it: taken as no.
    status = { state: 'up_to_date' }
    await floor.cloudStatus()
    expect(floor.snapshot().session?.passwordPostponed).toBe(true)
    // The cloud answered: now it is asked again, uploading or not.
    status = { state: 'uploading', reachable: true }
    await floor.cloudStatus()
    await vi.waitFor(() => expect(floor.snapshot().session?.mustChangePassword).toBe(true))
  })

  it('the change finds that the email already had a Faro account: the session goes to «Liga tu cuenta»', async () => {
    const calls = fakeHub((url) =>
      url === '/api/account/password'
        ? json(
            { error: 'needs_confirmation', message: 'Escribe la contraseña que usas en Faro' },
            401,
          )
        : json(answer({ must_change_password: true })),
    )
    const { floor, db } = await open()
    // Signed in with the temporary one while the account was still to go up.
    await floor.signIn({ email: 'carla@spritz.co', password: 'kfx7-m2pq-9trw' })
    expect(floor.snapshot().session).toMatchObject({
      mustChangePassword: true,
      needsConfirmation: false,
    })
    expect(floor.temporaryAtHand).toBe(true)
    await expect(floor.changePassword('mi-clave-nueva')).rejects.toMatchObject({
      code: 'needs_confirmation',
    })
    // Not signed out, and now it asks for the Faro password instead of resending the temporary one.
    expect(floor.snapshot().session).toMatchObject({
      mustChangePassword: true,
      needsConfirmation: true,
    })
    expect(await db.readSetting<Session>('session')).toMatchObject({ needsConfirmation: true })
    expect(floor.temporaryAtHand).toBe(false)
    expect(calls.filter((c) => c.url === '/api/account/password')).toHaveLength(1)
  })

  it('a late «needs_confirmation» does not fall on the next person who signed in at this register', async () => {
    let release: () => void = () => {}
    const late = new Promise<void>((resolve) => {
      release = resolve
    })
    let signIns = 0
    fakeHub(async (url) => {
      if (url === '/api/account/password') {
        await late
        return json(
          { error: 'needs_confirmation', message: 'Escribe la contraseña que usas en Faro' },
          401,
        )
      }
      signIns++
      return json(
        answer(
          signIns === 1
            ? { must_change_password: true }
            : { user: { id: newId(), name: 'Pedro', role: 'Cajero' } },
        ),
      )
    })
    const { floor, db } = await open()
    await floor.signIn({ email: 'carla@spritz.co', password: 'kfx7-m2pq-9trw' })
    const changing = floor.changePassword('mi-clave-nueva').catch((e: unknown) => e)
    // Carla walks away; Pedro signs in on the same register before the cloud answers.
    await floor.exit()
    await floor.signIn({ email: 'pedro@spritz.co', password: 'clave-de-pedro' })
    const pedro = floor.snapshot().session as Session
    release()
    expect(await changing).toMatchObject({ code: 'needs_confirmation' })
    expect(floor.snapshot().session).toMatchObject({
      sessionId: pedro.sessionId,
      needsConfirmation: false,
      mustChangePassword: false,
    })
    expect(await db.readSetting<Session>('session')).toMatchObject({
      sessionId: pedro.sessionId,
      needsConfirmation: false,
    })
  })

  it('an account still to confirm: «Ligar mi cuenta» sends their Faro password and the app opens', async () => {
    const calls = fakeHub((url) =>
      url === '/api/account/confirm'
        ? json({ must_change_password: false }, 200)
        : json(answer({ must_change_password: true, needs_confirmation: true })),
    )
    const { floor, db } = await open()
    await floor.signIn({ email: 'carla@spritz.co', password: 'temporal-de-caja' })
    expect(floor.snapshot().session).toMatchObject({
      mustChangePassword: true,
      needsConfirmation: true,
    })
    const session = floor.snapshot().session as Session
    await floor.confirmAccount('mi-clave-de-faro')
    expect(calls.find((c) => c.url === '/api/account/confirm')).toEqual({
      url: '/api/account/confirm',
      body: { session_id: session.sessionId, secret: session.secret, password: 'mi-clave-de-faro' },
      token: 'token-caja',
    })
    expect(floor.snapshot().session).toMatchObject({
      mustChangePassword: false,
      needsConfirmation: false,
    })
    expect(await db.readSetting<Session>('session')).toMatchObject({ needsConfirmation: false })
  })

  it('a Faro password that is itself temporary: linked, then the new one with it at hand', async () => {
    fakeHub((url) =>
      url === '/api/account/confirm'
        ? json({ must_change_password: true }, 200)
        : json(answer({ must_change_password: true, needs_confirmation: true })),
    )
    const { floor } = await open()
    await floor.signIn({ email: 'carla@spritz.co', password: 'temporal-de-caja' })
    await floor.confirmAccount('temporal-de-faro')
    expect(floor.snapshot().session).toMatchObject({
      mustChangePassword: true,
      needsConfirmation: false,
    })
    expect(floor.temporaryAtHand).toBe(true)
  })

  it('a wrong Faro password keeps it to confirm; going on with the temporary one is not asked again', async () => {
    fakeHub((url) =>
      url === '/api/account/confirm'
        ? json({ error: 'invalid_credentials', message: 'Esa no es tu contraseña de Faro' }, 401)
        : url === '/api/cloud/status'
          ? cloud('up_to_date')
          : json(answer({ must_change_password: true, needs_confirmation: true })),
    )
    const { floor } = await open()
    await floor.signIn({ email: 'carla@spritz.co', password: 'temporal-de-caja' })
    await expect(floor.confirmAccount('no-es-esta-1')).rejects.toMatchObject({
      code: 'invalid_credentials',
    })
    expect(floor.snapshot().session?.needsConfirmation).toBe(true)
    await floor.postponePasswordChange()
    await floor.cloudStatus()
    expect(floor.snapshot().session).toMatchObject({
      mustChangePassword: false,
      passwordPostponed: false,
      needsConfirmation: true,
    })
  })
})
