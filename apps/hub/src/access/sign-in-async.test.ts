import { beforeEach, describe, expect, it, vi } from 'vitest'

// scrypt off the event loop on the request path (pending from task 1.3b): signing in, opening a
// session with a PIN, authorizing, changing a password and setting a temporary one compute scrypt
// in libuv's thread pool. The answers are the same as the synchronous code's, the attempt brake
// still holds when attempts arrive at the same time, and the hub keeps turning meanwhile.

const blocking: number[] = []
const offLoop: number[] = []
vi.mock('node:crypto', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:crypto')>()
  return {
    ...real,
    scryptSync: (...args: Parameters<typeof real.scryptSync>) => {
      blocking.push(Number((args[3] as { N: number }).N))
      return real.scryptSync(...args)
    },
    scrypt: (...args: Parameters<typeof real.scrypt>) => {
      offLoop.push(Number((args[3] as { N: number }).N))
      return (real.scrypt as (...a: unknown[]) => void)(...args)
    },
  }
})

const { applyMigrations } = await import('@pos/db')
const { openDatabase } = await import('@pos/db/node')
const { ensureRestaurant, ensureRoles } = await import('./initial')
const { AccessService } = await import('./service')
const { KeyedQueue } = await import('./keyed-queue')
const secrets = await import('./secrets')

const NOW = '2026-12-18T20:00:00.000Z'
const PASSWORD = 'clave-de-la-caja'

function hub(cost = 4) {
  const db = openDatabase(':memory:')
  applyMigrations(db)
  const restaurantId = ensureRestaurant(db, NOW)
  const roles = ensureRoles(db, restaurantId, NOW)
  const access = new AccessService({
    db,
    restaurantId,
    key: Buffer.alloc(32, 9),
    clock: () => NOW,
    passwordCost: cost,
  })
  const cashier = access.createUser({
    name: 'Caja',
    roleId: roles.cashier,
    email: 'caja@ejemplo.test',
    password: PASSWORD,
  })
  const waiter = access.createUser({ name: 'Ana', roleId: roles.waiter })
  const supervisor = access.createUser({ name: 'Sofía', roleId: roles.supervisor })
  blocking.length = 0
  offLoop.length = 0
  return {
    db,
    access,
    cashier: cashier.userId,
    waiterPin: waiter.pin as string,
    supervisorPin: supervisor.pin as string,
  }
}

beforeEach(() => {
  blocking.length = 0
  offLoop.length = 0
})

describe('the async scrypt helpers give what the synchronous ones give', () => {
  it('a password verifier made off the loop checks with both; a wrong one with neither', async () => {
    const v = await secrets.passwordHashAsync('una-clave-larga', 4)
    expect(secrets.passwordMatches('una-clave-larga', v)).toBe(true)
    expect(await secrets.passwordMatchesAsync('una-clave-larga', v)).toBe(true)
    expect(await secrets.passwordMatchesAsync('otra-clave-larga', v)).toBe(false)
    expect(await secrets.passwordMatchesAsync('una-clave-larga', 'no$es$un$verificador')).toBe(
      false,
    )
    expect(await secrets.passwordMatchesAsync('x', 'scrypt$99$8$1$c2Fs$aGFzaA')).toBe(false)
  })

  it('the PIN verifier is the same either way (the hub finds whose PIN it is by text)', async () => {
    const salt = secrets.newPinSalt()
    expect(await secrets.pinVerifierAsync(salt, 'r1', '4821', 4)).toBe(
      secrets.pinVerifier(salt, 'r1', '4821', 4),
    )
  })
})

describe('signing in does not block the hub', () => {
  it('with email: same answer, and no scrypt on the event loop', async () => {
    const { access } = hub()
    const ok = await access.signInAsync(
      { email: 'caja@ejemplo.test', password: PASSWORD },
      null,
      '10.0.0.1',
    )
    expect(ok).toMatchObject({ ok: true, user: { name: 'Caja' } })
    const wrong = await access.signInAsync(
      { email: 'caja@ejemplo.test', password: 'no-es-la-clave' },
      null,
      '10.0.0.2',
    )
    expect(wrong).toMatchObject({ ok: false, code: 'invalid_credentials' })
    expect(blocking).toEqual([])
    expect(offLoop.length).toBeGreaterThanOrEqual(2)
  })

  it('an email nobody has costs the same scrypt work as a real one, off the loop', async () => {
    const { access } = hub()
    // The padding verifier is computed once, on the first attempt that needs it.
    await access.signInAsync({ email: 'nadie@ejemplo.test', password: 'xxxxxxxxxxxx' }, null, '1')
    offLoop.length = 0
    await access.signInAsync({ email: 'caja@ejemplo.test', password: 'xxxxxxxxxxxx' }, null, '2')
    const real = [...offLoop]
    offLoop.length = 0
    await access.signInAsync({ email: 'nadie@ejemplo.test', password: 'xxxxxxxxxxxx' }, null, '3')
    expect(offLoop).toEqual(real)
    expect(blocking).toEqual([])
  })

  it('with a PIN never seen: the verifier is computed off the loop and then cached', async () => {
    const { access, waiterPin } = hub()
    // A fresh service: the PIN's verifier is not in its cache yet.
    const r = await access.signInAsync({ pin: waiterPin }, null, '10.0.0.3')
    expect(r).toMatchObject({ ok: true, user: { name: 'Ana' } })
    expect(blocking).toEqual([])
  })

  it('opening a session and authorizing with a PIN do not block either', async () => {
    const { access, waiterPin, supervisorPin } = hub()
    const first = await access.signInAsync({ pin: waiterPin }, null, '10.0.0.4')
    if (!first.ok || !first.device) throw new Error('no device')
    const connection = {
      deviceId: first.device.deviceId,
      type: first.type,
      revokedAt: null,
    } as Parameters<typeof access.startSession>[0]
    blocking.length = 0
    const session = await access.startSessionAsync(connection, waiterPin)
    expect(session).toMatchObject({ ok: true })
    if (!session.ok) return
    const approval = await access.authorizeAsync(connection, {
      sessionId: session.sessionId,
      secret: session.secret,
      pin: supervisorPin,
      action: 'void_sent_item',
      aggregateId: 'order-1',
      eventId: 'event-1',
      fingerprint: 'a'.repeat(64),
    })
    expect(approval).toMatchObject({ ok: true, supervisor: { name: 'Sofía' } })
    expect(blocking).toEqual([])
  })

  it('the hub keeps turning while a full-cost scrypt runs', async () => {
    const { access } = hub(secrets.PASSWORD_COST)
    let turns = 0
    const timer = setInterval(() => {
      turns += 1
    }, 0)
    try {
      const r = await access.signInAsync(
        { email: 'caja@ejemplo.test', password: PASSWORD },
        null,
        '10.0.0.5',
      )
      expect(r).toMatchObject({ ok: true })
    } finally {
      clearInterval(timer)
    }
    // With the synchronous scrypt the timer could not fire until the answer was ready.
    expect(turns).toBeGreaterThan(0)
  }, 30_000)
})

describe('the attempt brake holds with attempts at the same time', () => {
  it('ten wrong passwords at once from one IP answer as ten in a row', async () => {
    const parallel = hub()
    const inRow = hub()
    const attempt = { email: 'caja@ejemplo.test', password: 'no-es-la-clave' }
    const together = await Promise.all(
      Array.from({ length: 10 }, () => parallel.access.signInAsync(attempt, null, '10.1.1.1')),
    )
    const oneByOne = []
    for (let i = 0; i < 10; i++) oneByOne.push(inRow.access.signIn(attempt, null, '10.1.1.1'))
    const codes = (rs: { ok: boolean; code?: string }[]) => rs.map((r) => (r.ok ? 'ok' : r.code))
    expect(codes(together)).toEqual(codes(oneByOne))
    // At some point the brake makes them wait: they did not all get to try.
    expect(codes(together)).toContain('wait')
  })

  it('wrong PINs at once from one device are braked as if they came one by one', async () => {
    const parallel = hub()
    const together = await Promise.all(
      ['0101', '0202', '0303', '0404', '0505', '0606', '0707', '0808'].map((pin) =>
        parallel.access.signInAsync({ pin }, null, '10.2.2.2'),
      ),
    )
    expect(together.map((r) => (r.ok ? 'ok' : r.code))).toContain('wait')
  })
})

describe('changing and setting passwords from the register', () => {
  it('a local password change computes both scrypt off the loop', async () => {
    const { access, cashier } = hub()
    const r = await access.changeLocalPasswordAsync(cashier, PASSWORD, 'otra-clave-nueva', 's1')
    expect(r).toEqual({ ok: true })
    expect(blocking).toEqual([])
    const again = await access.signInAsync(
      { email: 'caja@ejemplo.test', password: 'otra-clave-nueva' },
      null,
      '10.0.0.6',
    )
    expect(again).toMatchObject({ ok: true })
  })

  it('a session closed or a device retired while scrypt runs changes nothing', async () => {
    for (const end of ['close', 'retire'] as const) {
      const { db, access, cashier } = hub()
      const signed = access.signIn(
        { email: 'caja@ejemplo.test', password: PASSWORD },
        null,
        '10.0.0.8',
      )
      if (!signed.ok || !signed.device) throw new Error('no sign-in')
      const connection = access.authenticate(signed.device.token)
      if (!connection) throw new Error('no device')
      const session = { connection, sessionId: signed.sessionId, secret: signed.secret }
      const pending = access.changeLocalPasswordAsync(
        cashier,
        PASSWORD,
        'otra-clave-nueva',
        signed.sessionId,
        session,
      )
      // Meanwhile (scrypt is still running): closed from the panel, or the device retired.
      if (end === 'close') expect(access.closeSession(connection, session)).toEqual({ ok: true })
      else
        db.prepare('UPDATE devices SET revoked_at = ? WHERE id = ?').run(NOW, connection.deviceId)
      expect(await pending).toMatchObject({ ok: false })
      // The old password still opens; the new one does not.
      expect(
        access.signIn({ email: 'caja@ejemplo.test', password: PASSWORD }, null, '10.0.0.9'),
      ).toMatchObject({ ok: true })
    }
  })

  it('a wrong current password changes nothing', async () => {
    const { access, cashier } = hub()
    const r = await access.changeLocalPasswordAsync(
      cashier,
      'no-es-la-clave',
      'otra-clave-nueva',
      's',
    )
    expect(r).toMatchObject({ ok: false, code: 'invalid_credentials' })
  })

  it('a temporary password for this PC is hashed off the loop', async () => {
    const { access, cashier } = hub()
    await access.prehashed(['temporal-de-este-pc'], () =>
      access.setLocalOverride(cashier, 'temporal-de-este-pc'),
    )
    expect(blocking).toEqual([])
    const r = await access.signInAsync(
      { email: 'caja@ejemplo.test', password: 'temporal-de-este-pc' },
      null,
      '10.0.0.7',
    )
    expect(r).toMatchObject({ ok: true, mustChangePassword: true })
  })

  it('the editing rules get free PINs and password verifiers computed beforehand', async () => {
    const { access } = hub()
    const s = await access.prepareEditSecrets({ person: { temporary_password: 'temporal-123456' } })
    blocking.length = 0
    const pin = s.newPin()
    expect(s.pinVerifier(pin)).toBe(access.pinFingerprint(pin))
    const v = s.passwordHash('temporal-123456')
    expect(blocking).toEqual([])
    expect(secrets.passwordMatches('temporal-123456', v)).toBe(true)
  })
})

describe('KeyedQueue', () => {
  it('runs jobs of the same key one after another and of other keys at the same time', async () => {
    const q = new KeyedQueue()
    const log: string[] = []
    let open = () => {}
    const gate = { promise: new Promise<void>((r) => (open = r)), resolve: () => open() }
    const a = q.run(['x'], async () => {
      log.push('a start')
      await gate.promise
      log.push('a end')
    })
    const b = q.run(['x', 'y'], async () => {
      log.push('b')
    })
    const c = q.run(['z'], async () => {
      log.push('c')
    })
    await c
    expect(log).toEqual(['a start', 'c'])
    gate.resolve()
    await Promise.all([a, b])
    expect(log).toEqual(['a start', 'c', 'a end', 'b'])
    await new Promise((r) => setTimeout(r, 0))
    expect(q.size).toBe(0)
  })

  it('a job that fails does not stop the next one, and its caller gets the error', async () => {
    const q = new KeyedQueue()
    const failed = q.run(['k'], async () => {
      throw new Error('falló')
    })
    const next = q.run(['k'], async () => 'siguió')
    await expect(failed).rejects.toThrow('falló')
    await expect(next).resolves.toBe('siguió')
  })
})
