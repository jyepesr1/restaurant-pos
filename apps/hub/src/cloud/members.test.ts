import { applyMigrations, MIGRATIONS } from '@pos/db'
import { openDatabase } from '@pos/db/node'
import { describe, expect, it } from 'vitest'
import { Attempts } from '../access/attempts'
import { ensureRestaurant, ensureRoles } from '../access/initial'
import { passwordHash, passwordMatches } from '../access/secrets'
import { AccessService } from '../access/service'
import { type AccessSetup, setupAccess } from '../access/setup'
import { MEMBERS_HEADER, MembersSync } from './members'

// `MembersSync` against a pretend cloud (task 1.15, ADR-019): people created here go up, the
// passwords come down, an existing account is never linked by its email alone, and cuts halfway
// are repeated. The pretend cloud follows the contract the hub uses (`apps/hub/src/cloud/members.ts`).

interface Account {
  verifier: string
  changedAt: string
  mustChange: boolean
  /** credential → the user id of this account in that restaurant. */
  links: Map<string, string>
}

type Fault = 'cut' | 'lost_answer'

class PretendCloud {
  accounts = new Map<string, Account>()
  stamp = 1
  calls: { credential: string; method: string; route: string; body: Record<string, unknown> }[] = []
  private rules: {
    match: (route: string, method: string, body: Record<string, unknown>) => boolean
    fault: Fault
    left: number
  }[] = []
  private clockMs = Date.parse('2026-10-24T12:00:00.000Z')
  /** Everything fails as if there were no internet. */
  down = false

  now() {
    this.clockMs += 60_000
    return new Date(this.clockMs).toISOString()
  }

  fail(
    match: (route: string, method: string, body: Record<string, unknown>) => boolean,
    fault: Fault = 'cut',
    times = 1,
  ) {
    this.rules.push({ match, fault, left: times })
  }

  /** An account that already exists in Faro (the person works elsewhere). */
  existing(email: string, password: string, restaurantCredential?: string, userId?: string) {
    const links = new Map<string, string>()
    if (restaurantCredential && userId) links.set(restaurantCredential, userId)
    const account: Account = {
      verifier: passwordHash(password, 1),
      changedAt: this.now(),
      mustChange: false,
      links,
    }
    this.accounts.set(email, account)
    return account
  }

  /** The password changed in the panel. */
  changePassword(email: string, password: string, mustChange = false) {
    const a = this.accounts.get(email) as Account
    a.verifier = passwordHash(password, 1)
    a.changedAt = this.now()
    a.mustChange = mustChange
    this.stamp += 1
  }

  private member(email: string, credential: string) {
    const a = this.accounts.get(email) as Account
    return {
      user_id: a.links.get(credential) as string,
      email,
      verifier: a.verifier,
      password_changed_at: a.changedAt,
      must_change_password: a.mustChange,
    }
  }

  /** The `fetch` of a hub with that credential. */
  fetchFor = (credential: string): typeof fetch =>
    (async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input))
      const route = url.pathname
      const method = init?.method ?? 'GET'
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {}
      const rule = this.rules.find((r) => r.left > 0 && r.match(route, method, body))
      if (this.down) throw new TypeError('network down')
      if (rule) rule.left -= 1
      if (rule?.fault === 'cut') throw new TypeError('connection cut')
      this.calls.push({ credential, method, route, body })
      const answer = this.handle(credential, method, route, body)
      if (rule?.fault === 'lost_answer') throw new TypeError('answer lost')
      return new Response(JSON.stringify(answer.body), {
        status: answer.status,
        headers: { [MEMBERS_HEADER]: String(this.stamp) },
      })
    }) as typeof fetch

  private handle(credential: string, method: string, route: string, b: Record<string, unknown>) {
    const ok = (status: number, body: unknown) => ({ status, body })
    if (route === '/v1/hubs/members' && method === 'GET') {
      const members = [...this.accounts.entries()]
        .filter(([, a]) => a.links.has(credential))
        .map(([email]) => this.member(email, credential))
      return ok(200, { members, stamp: String(this.stamp) })
    }
    const email = String(b.email)
    const account = this.accounts.get(email)
    if (route === '/v1/hubs/members') {
      if (!account) {
        this.accounts.set(email, {
          verifier: String(b.verifier),
          changedAt: this.now(),
          mustChange: true,
          links: new Map([[credential, String(b.user_id)]]),
        })
        this.stamp += 1
        return ok(201, { status: 'linked', member: this.member(email, credential) })
      }
      // The same person asking again (a lost answer): the same answer.
      if (account.links.get(credential) === b.user_id)
        return ok(200, { status: 'linked', member: this.member(email, credential) })
      // An account that exists: never linked by its email alone, and nothing of it is given.
      return ok(200, { status: 'needs_confirmation' })
    }
    if (route === '/v1/hubs/members/confirm') {
      if (!account || !passwordMatches(String(b.password), account.verifier))
        return ok(401, { error: 'invalid_credentials' })
      account.links.set(credential, String(b.user_id))
      this.stamp += 1
      return ok(200, { member: this.member(email, credential) })
    }
    if (route === '/v1/hubs/members/reset') {
      if (!account) return ok(404, { error: 'not_found' })
      const others = [...account.links.keys()].filter((c) => c !== credential)
      if (others.length > 0)
        return ok(409, {
          error: 'other_restaurant',
          message: 'Solo Faro le restablece la contraseña.',
        })
      if (!account.links.has(credential)) return ok(404, { error: 'not_found' })
      account.verifier = String(b.verifier)
      account.changedAt = this.now()
      account.mustChange = true
      this.stamp += 1
      return ok(200, { member: this.member(email, credential) })
    }
    if (route === '/v1/hubs/members/password') {
      if (!account || !passwordMatches(String(b.current_password), account.verifier))
        return ok(401, { error: 'invalid_credentials', message: 'La contraseña actual no es esa' })
      account.verifier = passwordHash(String(b.new_password), 1)
      account.changedAt = this.now()
      account.mustChange = false
      this.stamp += 1
      return ok(200, { member: this.member(email, credential) })
    }
    return ok(404, {})
  }
}

function hubWith(
  cloud: PretendCloud,
  credential: string | null = 'cred-a',
  m: AccessSetup = setupAccess(),
  onStampChanged?: () => void,
) {
  const failures: unknown[] = []
  const sync = new MembersSync({
    onStampChanged,
    url: 'https://cloud.test',
    db: m.db,
    restaurantId: m.restaurantId,
    access: m.access,
    credential: () => credential,
    fetch: cloud.fetchFor(credential ?? 'none'),
    onFailure: (e) => failures.push(e),
    passwordCost: 1,
  })
  return { m, sync, failures }
}

const addPerson = (m: AccessSetup, email: string, password = 'temporal-12345', name = email) =>
  m.access.createUser({ name, roleId: m.roles.cashier, email, password }).userId

const link = (m: AccessSetup, userId: string) => m.access.accountOf(userId).link
const hashOf = (m: AccessSetup, userId: string) =>
  String(
    m.db.prepare('SELECT password_hash AS h FROM user_credentials WHERE user_id = ?').get(userId)
      ?.h,
  )

describe('people created here go up', () => {
  it('an email without an account gets one with the temporary password, and the person stays signed in', async () => {
    const cloud = new PretendCloud()
    const { m, sync } = hubWith(cloud)
    const id = addPerson(m, 'nueva@spritz.test')
    const reg = m.pair('register')
    const s = m.access.signIn(
      { email: 'nueva@spritz.test', password: 'temporal-12345' },
      reg.connection,
      '10.0.0.1',
    )
    if (!s.ok) throw new Error(s.message)

    await sync.sync()

    expect(link(m, id)).toBe('linked')
    expect(m.access.accountOf(id).mustChange).toBe(true)
    // The cloud now holds that very password's verifier: the same password opens both.
    const account = cloud.accounts.get('nueva@spritz.test') as Account
    expect(passwordMatches('temporal-12345', account.verifier)).toBe(true)
    // Nothing changed for them here, so they were not signed out.
    expect(
      m.access.sessionUser(reg.connection, { sessionId: s.sessionId, secret: s.secret }),
    ).toMatchObject({ ok: true })
    expect(
      m.access.signIn({ email: 'nueva@spritz.test', password: 'temporal-12345' }, null, '10.0.0.2'),
    ).toMatchObject({ ok: true })
  })

  it('only active people created here go up: waiters, archived and already linked ones do not', async () => {
    const cloud = new PretendCloud()
    const { m, sync } = hubWith(cloud)
    const archived = addPerson(m, 'baja@spritz.test')
    m.access.archiveUser(archived)
    await sync.sync()
    // The admin, manager and cashier of the setup are pending too (created with email).
    const uploaded = cloud.calls.filter((c) => c.method === 'POST').map((c) => c.body.email)
    expect(uploaded).not.toContain('baja@spritz.test')
    expect(uploaded).toEqual(
      expect.arrayContaining(['admin@spritz.test', 'gloria@spritz.test', 'carlos@spritz.test']),
    )
    expect(uploaded.some((e) => String(e).includes('ana'))).toBe(false)
    const before = cloud.calls.length
    await sync.sync()
    // Nothing is pending now: only the list is read (and only if the stamp is unknown).
    expect(cloud.calls.slice(before).filter((c) => c.method === 'POST')).toEqual([])
  })

  it('an email that already had an account waits for the person to confirm: its verifier never arrives', async () => {
    const cloud = new PretendCloud()
    const faro = cloud.existing('ana@otro.co', 'su-clave-de-faro')
    const { m, sync } = hubWith(cloud)
    const id = addPerson(m, 'ana@otro.co')
    const localHash = hashOf(m, id)

    await sync.sync()

    expect(link(m, id)).toBe('needs_confirmation')
    // This PC never saw the Faro password's verifier, anywhere in its database.
    expect(hashOf(m, id)).toBe(localHash)
    expect(JSON.stringify(m.db.prepare('SELECT * FROM user_credentials').all())).not.toContain(
      faro.verifier,
    )
    // The temporary password keeps working here, the Faro one does not (it is not here yet).
    expect(
      m.access.signIn({ email: 'ana@otro.co', password: 'temporal-12345' }, null, '10.0.1.1'),
    ).toMatchObject({ ok: true })
    expect(
      m.access.signIn({ email: 'ana@otro.co', password: 'su-clave-de-faro' }, null, '10.0.1.2'),
    ).toMatchObject({ ok: false })
    // Syncing again neither links it nor asks again.
    const before = cloud.calls.length
    await sync.sync()
    await sync.sync()
    expect(link(m, id)).toBe('needs_confirmation')
    expect(
      cloud.calls.slice(before).filter((c) => c.method === 'POST' && c.route === '/v1/hubs/members')
        .length,
    ).toBe(0)
    expect(hashOf(m, id)).toBe(localHash)
  })

  it('the first sign-in with the Faro password confirms it: the verifier comes, the old temporary one dies, sessions close', async () => {
    const cloud = new PretendCloud()
    cloud.existing('ana@otro.co', 'su-clave-de-faro')
    const { m, sync } = hubWith(cloud)
    const id = addPerson(m, 'ana@otro.co')
    await sync.sync()
    const reg = m.pair('register')
    const s = m.access.signIn(
      { email: 'ana@otro.co', password: 'temporal-12345' },
      reg.connection,
      '10.0.2.1',
    )
    if (!s.ok) throw new Error(s.message)

    // A wrong password does not confirm anything.
    expect(await sync.refresh('ana@otro.co', 'no-es-su-clave')).toBe(false)
    expect(link(m, id)).toBe('needs_confirmation')
    // The right one does.
    expect(await sync.refresh(' ANA@otro.co ', 'su-clave-de-faro')).toBe(true)
    expect(link(m, id)).toBe('linked')
    expect(
      m.access.signIn({ email: 'ana@otro.co', password: 'su-clave-de-faro' }, null, '10.0.2.2'),
    ).toMatchObject({ ok: true, mustChangePassword: false })
    expect(
      m.access.signIn({ email: 'ana@otro.co', password: 'temporal-12345' }, null, '10.0.2.3'),
    ).toMatchObject({ ok: false })
    expect(
      m.access.sessionUser(reg.connection, { sessionId: s.sessionId, secret: s.secret }),
    ).toMatchObject({ ok: false, code: 'invalid_session' })
  })

  it('confirmation answered for another person is not applied', async () => {
    const cloud = new PretendCloud()
    cloud.existing('ana@otro.co', 'su-clave-de-faro')
    const { m, sync } = hubWith(cloud)
    const id = addPerson(m, 'ana@otro.co')
    await sync.sync()
    // The cloud links a different id for that email (a mix-up): the hub must not take it.
    const account = cloud.accounts.get('ana@otro.co') as Account
    const original = cloud.fetchFor('cred-a')
    const lying: typeof fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const r = await original(input, init)
      if (String(input).endsWith('/confirm')) {
        const body = (await r.json()) as { member: Record<string, unknown> }
        return new Response(
          JSON.stringify({ member: { ...body.member, user_id: 'X'.repeat(26) } }),
          { status: 200 },
        )
      }
      return r
    }) as typeof fetch
    const hub = new MembersSync({
      url: 'https://cloud.test',
      db: m.db,
      restaurantId: m.restaurantId,
      access: m.access,
      credential: () => 'cred-a',
      fetch: lying,
      passwordCost: 1,
    })
    expect(await hub.refresh('ana@otro.co', 'su-clave-de-faro')).toBe(false)
    expect(link(m, id)).toBe('needs_confirmation')
    expect(account.links.size).toBe(1)
  })
})

describe('passwords come down', () => {
  async function linked(cloud: PretendCloud, hub = hubWith(cloud)) {
    const id = addPerson(hub.m, 'cajera@spritz.test')
    await hub.sync.sync()
    return { ...hub, id }
  }

  it("a password changed in the panel replaces the verifier and closes that person's sessions, not others'", async () => {
    const cloud = new PretendCloud()
    const { m, sync, id } = await linked(cloud)
    const reg = m.pair('register')
    const mine = m.access.signIn(
      { email: 'cajera@spritz.test', password: 'temporal-12345' },
      reg.connection,
      '10.1.0.1',
    )
    const other = m.pair('register')
    const others = m.access.signIn(
      { email: 'gloria@spritz.test', password: 'clave-de-gloria' },
      other.connection,
      '10.1.0.2',
    )
    if (!mine.ok || !others.ok) throw new Error('sign in')

    cloud.changePassword('cajera@spritz.test', 'la-nueva-clave-1')
    // The notice comes in the header of any answer to this hub.
    sync.notice(new Headers({ [MEMBERS_HEADER]: String(cloud.stamp) }))
    await sync.idle()

    expect(
      m.access.sessionUser(reg.connection, { sessionId: mine.sessionId, secret: mine.secret }),
    ).toMatchObject({ ok: false })
    expect(
      m.access.sessionUser(other.connection, {
        sessionId: others.sessionId,
        secret: others.secret,
      }),
    ).toMatchObject({ ok: true })
    expect(
      m.access.signIn(
        { email: 'cajera@spritz.test', password: 'temporal-12345' },
        null,
        '10.1.0.3',
      ),
    ).toMatchObject({ ok: false })
    expect(
      m.access.signIn(
        { email: 'cajera@spritz.test', password: 'la-nueva-clave-1' },
        null,
        '10.1.0.4',
      ),
    ).toMatchObject({ ok: true, mustChangePassword: false })
    expect(link(m, id)).toBe('linked')
  })

  it('each new stamp downloaded (the first one too) asks to send the members list again', async () => {
    const cloud = new PretendCloud()
    let asked = 0
    const hub = hubWith(cloud, 'cred-a', setupAccess(), () => {
      asked++
    })
    await hub.sync.sync()
    expect(asked).toBe(1)
    // The same stamp again: nothing.
    hub.sync.notice(new Headers({ [MEMBERS_HEADER]: String(cloud.stamp) }))
    await hub.sync.idle()
    expect(asked).toBe(1)
    // Someone confirmed elsewhere: the stamp changes and the list goes up again.
    cloud.stamp += 1
    hub.sync.notice(new Headers({ [MEMBERS_HEADER]: String(cloud.stamp) }))
    await hub.sync.idle()
    expect(asked).toBe(2)
  })

  it('the same notice twice reads nothing more; a different one reads the list again', async () => {
    const cloud = new PretendCloud()
    const { sync } = await linked(cloud)
    sync.notice(new Headers({ [MEMBERS_HEADER]: String(cloud.stamp) }))
    await sync.idle()
    const reads = () => cloud.calls.filter((c) => c.method === 'GET').length
    const before = reads()
    sync.notice(new Headers({ [MEMBERS_HEADER]: String(cloud.stamp) }))
    sync.notice(new Headers())
    await sync.idle()
    expect(reads()).toBe(before)
    sync.notice(new Headers({ [MEMBERS_HEADER]: String(cloud.stamp + 5) }))
    await sync.idle()
    expect(reads()).toBe(before + 1)
  })

  it('a stale list (older change than what this PC has) does not bring an old password back', async () => {
    const cloud = new PretendCloud()
    const { m, sync } = await linked(cloud)
    cloud.changePassword('cajera@spritz.test', 'clave-del-lunes-1')
    cloud.changePassword('cajera@spritz.test', 'clave-del-martes-1')
    await sync.refresh('cajera@spritz.test', 'x')
    // Now a replica that is behind answers with Monday's password.
    const account = cloud.accounts.get('cajera@spritz.test') as Account
    const tuesday = { verifier: account.verifier, changedAt: account.changedAt }
    account.verifier = passwordHash('clave-del-lunes-1', 1)
    account.changedAt = '2026-10-24T11:00:00.000Z'
    sync.notice(new Headers({ [MEMBERS_HEADER]: 'stale' }))
    await sync.idle()
    expect(
      m.access.signIn(
        { email: 'cajera@spritz.test', password: 'clave-del-martes-1' },
        null,
        '10.1.1.1',
      ),
    ).toMatchObject({ ok: true })
    expect(
      m.access.signIn(
        { email: 'cajera@spritz.test', password: 'clave-del-lunes-1' },
        null,
        '10.1.1.2',
      ),
    ).toMatchObject({ ok: false })
    Object.assign(account, tuesday)
  })

  it('a list entry for someone this PC does not have as linked, with another id or another email, is ignored', async () => {
    const cloud = new PretendCloud()
    const { m, sync } = hubWith(cloud)
    const waiter = m.people.waiter.userId
    const cashier = m.people.cashier.userId
    // The cloud's list claims a verifier for the waiter (no email), for a made-up id, and for the
    // cashier's id under another email.
    const fake = passwordHash('clave-impuesta-1', 1)
    cloud.accounts.set('ana@spritz.test', {
      verifier: fake,
      changedAt: cloud.now(),
      mustChange: false,
      links: new Map([['cred-a', waiter]]),
    })
    cloud.accounts.set('fantasma@spritz.test', {
      verifier: fake,
      changedAt: cloud.now(),
      mustChange: false,
      links: new Map([['cred-a', 'F'.repeat(26)]]),
    })
    cloud.accounts.set('otro@spritz.test', {
      verifier: fake,
      changedAt: cloud.now(),
      mustChange: false,
      links: new Map([['cred-a', cashier]]),
    })
    await sync.sync()
    for (const [email, who] of [
      ['ana@spritz.test', waiter],
      ['otro@spritz.test', cashier],
    ] as const) {
      expect(
        m.access.signIn({ email, password: 'clave-impuesta-1' }, null, '10.1.2.1'),
        email,
      ).toMatchObject({ ok: false })
      expect(hashOf(m, who)).not.toBe(fake)
      m.advance(70_000)
    }
    expect(m.access.emailOf(waiter)).toBeNull()
    expect(link(m, waiter)).toBe('local')
  })

  it('a malformed list entry (no verifier, bad date, wrong type) is skipped without breaking the others', async () => {
    const cloud = new PretendCloud()
    const { m, failures } = await linked(cloud)
    const original = cloud.fetchFor('cred-a')
    const broken: typeof fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const r = await original(input, init)
      if (!String(input).endsWith('/v1/hubs/members') || (init?.method ?? 'GET') !== 'GET') return r
      const body = (await r.json()) as { members: Record<string, unknown>[]; stamp: string }
      const good = body.members.find((x) => x.email === 'cajera@spritz.test') as Record<
        string,
        unknown
      >
      return new Response(
        JSON.stringify({
          stamp: 'z',
          members: [
            { ...good, verifier: 'plaintext' },
            { ...good, password_changed_at: 'ayer' },
            { ...good, must_change_password: 'no' },
            null,
            7,
            {
              ...good,
              verifier: passwordHash('despues-de-roto-1', 1),
              password_changed_at: '2099-01-01T00:00:00.000Z',
            },
          ],
        }),
        { status: 200 },
      )
    }) as typeof fetch
    const hub = new MembersSync({
      url: 'https://cloud.test',
      db: m.db,
      restaurantId: m.restaurantId,
      access: m.access,
      credential: () => 'cred-a',
      fetch: broken,
      passwordCost: 1,
    })
    await hub.sync()
    expect(failures).toEqual([])
    expect(
      m.access.signIn(
        { email: 'cajera@spritz.test', password: 'despues-de-roto-1' },
        null,
        '10.1.3.1',
      ),
    ).toMatchObject({ ok: true })
  })
})

describe('the temporary password of this PC dies when the cloud is reachable', () => {
  it('set without internet it works here (and so does the old one); reconnecting forgets it', async () => {
    const cloud = new PretendCloud()
    const { m, sync } = hubWith(cloud)
    const id = addPerson(m, 'cajera@spritz.test')
    await sync.sync()
    cloud.down = true
    expect(await sync.resetPassword(id, 'solo-este-pc-12')).toEqual({ ok: true, scope: 'this_pc' })
    expect(m.access.accountOf(id).onlyThisPc).toBe(true)
    expect(
      m.access.signIn(
        { email: 'cajera@spritz.test', password: 'solo-este-pc-12' },
        null,
        '10.2.0.1',
      ),
    ).toMatchObject({ ok: true, mustChangePassword: true })
    expect(
      m.access.signIn(
        { email: 'cajera@spritz.test', password: 'temporal-12345' },
        null,
        '10.2.0.2',
      ),
    ).toMatchObject({ ok: true })

    cloud.down = false
    await sync.sync()
    expect(m.access.accountOf(id).onlyThisPc).toBe(false)
    // The override went up as the Faro password (the account is only in this restaurant).
    expect(
      m.access.signIn(
        { email: 'cajera@spritz.test', password: 'solo-este-pc-12' },
        null,
        '10.2.0.3',
      ),
    ).toMatchObject({ ok: true })
    expect(
      m.access.signIn(
        { email: 'cajera@spritz.test', password: 'temporal-12345' },
        null,
        '10.2.0.4',
      ),
    ).toMatchObject({ ok: false })
  })

  it("if the account also works at another restaurant, the PC's temporary password is forgotten, not promoted", async () => {
    const cloud = new PretendCloud()
    const a = hubWith(cloud, 'cred-a')
    const b = hubWith(cloud, 'cred-b')
    const idA = addPerson(a.m, 'contadora@estudio.co', 'temporal-A-123')
    await a.sync.sync()
    const idB = addPerson(b.m, 'contadora@estudio.co', 'temporal-B-123')
    await b.sync.sync()
    expect(link(b.m, idB)).toBe('needs_confirmation')
    // She confirms at B with her Faro password: now the account is linked in both restaurants.
    expect(await b.sync.refresh('contadora@estudio.co', 'temporal-A-123')).toBe(true)

    cloud.down = true
    // Hub A, offline, sets a temporary password for her.
    expect(await a.sync.resetPassword(idA, 'solo-pc-de-A-12')).toEqual({
      ok: true,
      scope: 'this_pc',
    })
    cloud.down = false
    await a.sync.sync()
    expect(a.m.access.accountOf(idA).onlyThisPc).toBe(false)
    // It was not made her Faro password (409 from the cloud).
    const account = cloud.accounts.get('contadora@estudio.co') as Account
    expect(passwordMatches('solo-pc-de-A-12', account.verifier)).toBe(false)
  })

  it('a reset with internet is the Faro password; with an account elsewhere only Faro can do it', async () => {
    const cloud = new PretendCloud()
    const { m, sync } = hubWith(cloud)
    const id = addPerson(m, 'cajera@spritz.test')
    await sync.sync()
    expect(await sync.resetPassword(id, 'temporal-nueva-1')).toEqual({ ok: true, scope: 'faro' })
    expect(m.access.accountOf(id)).toMatchObject({
      link: 'linked',
      mustChange: true,
      onlyThisPc: false,
    })
    // Another restaurant now has her too.
    ;(cloud.accounts.get('cajera@spritz.test') as Account).links.set('cred-b', 'B'.repeat(26))
    expect(await sync.resetPassword(id, 'otra-temporal-12')).toMatchObject({
      ok: false,
      status: 409,
      code: 'other_restaurant',
    })
    expect(m.access.accountOf(id).onlyThisPc).toBe(false)
  })

  it('resetting someone not yet up changes the pending password and goes up with it; a person without email is refused', async () => {
    const cloud = new PretendCloud()
    cloud.down = true
    const { m, sync } = hubWith(cloud)
    const id = addPerson(m, 'nueva@spritz.test')
    expect(await sync.resetPassword(id, 'temporal-nueva-1')).toEqual({ ok: true, scope: 'faro' })
    await sync.idle()
    cloud.down = false
    await sync.sync()
    const account = cloud.accounts.get('nueva@spritz.test') as Account
    expect(passwordMatches('temporal-nueva-1', account.verifier)).toBe(true)
    expect(passwordMatches('temporal-12345', account.verifier)).toBe(false)
    expect(await sync.resetPassword(m.people.waiter.userId, 'lo-que-sea-1234')).toMatchObject({
      ok: false,
      status: 400,
    })
  })
})

describe('a reset whose admin is gone while it is prepared (Codex, closing of phase 1)', () => {
  it('nothing changes, nor goes to the cloud, when they are no longer allowed', async () => {
    for (const down of [false, true]) {
      const cloud = new PretendCloud()
      const { m, sync } = hubWith(cloud)
      const id = addPerson(m, 'cajera@spritz.test')
      await sync.sync()
      cloud.down = down
      const before = hashOf(m, id)
      const resets = () => cloud.calls.filter((c) => c.route.endsWith('/members/reset')).length
      const asked = resets()
      expect(await sync.resetPassword(id, 'temporal-nueva-1', () => false)).toMatchObject({
        ok: false,
        status: 403,
        code: 'no_permission',
      })
      expect(hashOf(m, id)).toEqual(before)
      expect(m.access.accountOf(id).onlyThisPc).toBe(false)
      expect(resets()).toBe(asked)
    }
  })

  it('someone not yet up: their pending password stays', async () => {
    const cloud = new PretendCloud()
    cloud.down = true
    const { m, sync } = hubWith(cloud)
    const id = addPerson(m, 'nueva@spritz.test')
    const before = hashOf(m, id)
    expect(await sync.resetPassword(id, 'temporal-nueva-1', () => false)).toMatchObject({
      ok: false,
      code: 'no_permission',
    })
    expect(hashOf(m, id)).toEqual(before)
  })
})

describe('cuts halfway and retries', () => {
  it('a cut upload leaves the person pending; the retry links them, once', async () => {
    const cloud = new PretendCloud()
    const { m, sync } = hubWith(cloud)
    const id = addPerson(m, 'cajera@spritz.test')
    cloud.fail((route, method) => method === 'POST' && route === '/v1/hubs/members', 'cut', 100)
    await sync.sync()
    expect(link(m, id)).toBe('pending')
    expect(cloud.accounts.size).toBe(0)
    cloud.down = false
    cloud.fail(() => false)
    ;(cloud as unknown as { rules: unknown[] }).rules.length = 0
    await sync.sync()
    expect(link(m, id)).toBe('linked')
    expect(cloud.accounts.get('cajera@spritz.test')?.links.size).toBe(1)
  })

  it('the cloud did it but the answer was lost: the retry finds the same account, no duplicate, no needs_confirmation', async () => {
    const cloud = new PretendCloud()
    const { m, sync } = hubWith(cloud)
    const id = addPerson(m, 'cajera@spritz.test')
    cloud.fail(
      (route, method, body) =>
        method === 'POST' && route === '/v1/hubs/members' && body.email === 'cajera@spritz.test',
      'lost_answer',
      1,
    )
    await sync.sync()
    expect(link(m, id)).toBe('pending')
    expect(cloud.accounts.has('cajera@spritz.test')).toBe(true)
    await sync.sync()
    expect(link(m, id)).toBe('linked')
    expect(cloud.accounts.size).toBe(4)
  })

  it('a cut in the middle of several people: the ones done stay linked, the rest go on the next try', async () => {
    const cloud = new PretendCloud()
    const { m } = hubWith(cloud)
    const ids = ['a', 'b', 'c', 'd'].map((n) => addPerson(m, `${n}@spritz.test`))
    // The setup already has 3 emailed people; cut the 5th upload.
    let posts = 0
    const original = cloud.fetchFor('cred-a')
    const cutAt5: typeof fetch = ((input: string | URL | Request, init?: RequestInit) => {
      if ((init?.method ?? 'GET') === 'POST' && String(input).endsWith('/v1/hubs/members')) {
        posts += 1
        if (posts === 5) throw new TypeError('cut')
      }
      return original(input, init)
    }) as typeof fetch
    const hub = new MembersSync({
      url: 'https://cloud.test',
      db: m.db,
      restaurantId: m.restaurantId,
      access: m.access,
      credential: () => 'cred-a',
      fetch: cutAt5,
      passwordCost: 1,
    })
    await hub.sync()
    const states = ids.map((id) => link(m, id))
    expect(states.filter((s) => s === 'linked')).toHaveLength(1)
    expect(states.filter((s) => s === 'pending')).toHaveLength(3)
    await hub.sync()
    expect(ids.map((id) => link(m, id))).toEqual(['linked', 'linked', 'linked', 'linked'])
  })

  it('a server error (500) is treated as no answer', async () => {
    const cloud = new PretendCloud()
    const { m, failures } = hubWith(cloud)
    const id = addPerson(m, 'cajera@spritz.test')
    const hub = new MembersSync({
      url: 'https://cloud.test',
      db: m.db,
      restaurantId: m.restaurantId,
      access: m.access,
      credential: () => 'cred-a',
      fetch: (async () => new Response('boom', { status: 500 })) as typeof fetch,
      passwordCost: 1,
    })
    await hub.sync()
    expect(link(m, id)).toBe('pending')
    expect(failures).toEqual([])
  })

  it('a 200 whose body is not JSON (a captive portal) is treated as no answer, not a crash', async () => {
    const cloud = new PretendCloud()
    const { m } = hubWith(cloud)
    const id = addPerson(m, 'cajera@spritz.test')
    const hub = new MembersSync({
      url: 'https://cloud.test',
      db: m.db,
      restaurantId: m.restaurantId,
      access: m.access,
      credential: () => 'cred-a',
      fetch: (async () => new Response('<html>portal</html>', { status: 200 })) as typeof fetch,
      passwordCost: 1,
    })
    await expect(hub.sync()).resolves.toBeUndefined()
    expect(link(m, id)).toBe('pending')
  })

  it('without a credential (not connected, or revoked) nothing is called', async () => {
    const cloud = new PretendCloud()
    const { m, sync } = hubWith(cloud, null)
    addPerson(m, 'cajera@spritz.test')
    await sync.sync()
    sync.check()
    await sync.idle()
    expect(cloud.calls).toEqual([])
    expect(await sync.refresh('cajera@spritz.test', 'x')).toBe(false)
  })

  it('a cut while reading the list is retried: the stamp stays unknown until it works', async () => {
    const cloud = new PretendCloud()
    const { m, sync } = hubWith(cloud)
    const id = addPerson(m, 'cajera@spritz.test')
    await sync.sync()
    cloud.changePassword('cajera@spritz.test', 'clave-nueva-123')
    cloud.fail((route, method) => method === 'GET' && route === '/v1/hubs/members', 'cut', 1)
    sync.notice(new Headers({ [MEMBERS_HEADER]: String(cloud.stamp) }))
    await sync.idle()
    expect(
      m.access.signIn(
        { email: 'cajera@spritz.test', password: 'clave-nueva-123' },
        null,
        '10.3.0.1',
      ),
    ).toMatchObject({ ok: false })
    // The next answer from the cloud brings the same notice: it is read again.
    sync.notice(new Headers({ [MEMBERS_HEADER]: String(cloud.stamp) }))
    await sync.idle()
    expect(
      m.access.signIn(
        { email: 'cajera@spritz.test', password: 'clave-nueva-123' },
        null,
        '10.3.0.2',
      ),
    ).toMatchObject({ ok: true })
    expect(link(m, id)).toBe('linked')
  })

  it('a stopped sync does nothing more', async () => {
    const cloud = new PretendCloud()
    const { m, sync } = hubWith(cloud)
    addPerson(m, 'cajera@spritz.test')
    sync.stop()
    sync.check()
    await sync.idle()
    expect(cloud.calls).toEqual([])
  })

  it('many checks while one runs end in a single follow-up pass', async () => {
    const cloud = new PretendCloud()
    const { sync } = hubWith(cloud)
    for (let i = 0; i < 20; i++) sync.check()
    await sync.idle()
    expect(cloud.calls.filter((c) => c.method === 'GET').length).toBeLessThanOrEqual(2)
  })
})

describe('changing the password from the register', () => {
  it('needs internet: with none, 503 and nothing changes', async () => {
    const cloud = new PretendCloud()
    const { m, sync } = hubWith(cloud)
    const id = addPerson(m, 'cajera@spritz.test')
    await sync.sync()
    cloud.down = true
    const r = await sync.changePassword({
      userId: id,
      current: 'temporal-12345',
      password: 'mi-clave-nueva-1',
      sessionId: 'S'.repeat(26),
    })
    expect(r).toMatchObject({ ok: false, status: 503, code: 'offline' })
    expect(
      m.access.signIn(
        { email: 'cajera@spritz.test', password: 'temporal-12345' },
        null,
        '10.4.0.1',
      ),
    ).toMatchObject({ ok: true })
    // No credential at all is also "offline".
    const none = hubWith(cloud, null, m)
    expect(
      await none.sync.changePassword({
        userId: id,
        current: 'a',
        password: 'b',
        sessionId: 'S'.repeat(26),
      }),
    ).toMatchObject({ status: 503 })
  })

  it("with internet the cloud changes it, this PC keeps that session and closes the person's others", async () => {
    const cloud = new PretendCloud()
    const { m, sync } = hubWith(cloud)
    const id = addPerson(m, 'cajera@spritz.test')
    await sync.sync()
    const a = m.pair('register')
    const b = m.pair('register')
    const sa = m.access.signIn(
      { email: 'cajera@spritz.test', password: 'temporal-12345' },
      a.connection,
      '10.4.1.1',
    )
    const sb = m.access.signIn(
      { email: 'cajera@spritz.test', password: 'temporal-12345' },
      b.connection,
      '10.4.1.2',
    )
    if (!sa.ok || !sb.ok) throw new Error('sign in')
    expect(
      await sync.changePassword({
        userId: id,
        current: 'temporal-12345',
        password: 'mi-clave-nueva-1',
        sessionId: sa.sessionId,
      }),
    ).toEqual({ ok: true })
    expect(
      m.access.sessionUser(a.connection, { sessionId: sa.sessionId, secret: sa.secret }),
    ).toMatchObject({ ok: true })
    expect(
      m.access.sessionUser(b.connection, { sessionId: sb.sessionId, secret: sb.secret }),
    ).toMatchObject({ ok: false })
    expect(m.access.accountOf(id).mustChange).toBe(false)
    expect(
      m.access.signIn(
        { email: 'cajera@spritz.test', password: 'mi-clave-nueva-1' },
        null,
        '10.4.1.3',
      ),
    ).toMatchObject({ ok: true })
  })

  it('a wrong current password is a 401 and a person without email is a 400', async () => {
    const cloud = new PretendCloud()
    const { m, sync } = hubWith(cloud)
    const id = addPerson(m, 'cajera@spritz.test')
    await sync.sync()
    expect(
      await sync.changePassword({
        userId: id,
        current: 'no-es-esa-123',
        password: 'mi-clave-nueva-1',
        sessionId: 'S'.repeat(26),
      }),
    ).toMatchObject({ ok: false, status: 401 })
    expect(
      await sync.changePassword({
        userId: m.people.waiter.userId,
        current: 'x',
        password: 'mi-clave-nueva-1',
        sessionId: 'S'.repeat(26),
      }),
    ).toMatchObject({ ok: false, status: 400 })
  })

  it('an account to confirm is linked first with the current (Faro) password; a wrong one changes nothing', async () => {
    const cloud = new PretendCloud()
    cloud.existing('ana@otro.co', 'su-clave-de-faro')
    const { m, sync } = hubWith(cloud)
    const id = addPerson(m, 'ana@otro.co')
    await sync.sync()
    expect(link(m, id)).toBe('needs_confirmation')
    expect(
      await sync.changePassword({
        userId: id,
        current: 'temporal-12345',
        password: 'mi-clave-nueva-1',
        sessionId: 'S'.repeat(26),
      }),
    ).toMatchObject({ ok: false, status: 401 })
    expect(link(m, id)).toBe('needs_confirmation')
    expect(
      await sync.changePassword({
        userId: id,
        current: 'su-clave-de-faro',
        password: 'mi-clave-nueva-1',
        sessionId: 'S'.repeat(26),
      }),
    ).toEqual({ ok: true })
    expect(link(m, id)).toBe('linked')
  })
})

describe('one person in two restaurants', () => {
  it('one password for both; changing it in one closes the sessions in the other when it hears', async () => {
    const cloud = new PretendCloud()
    const a = hubWith(cloud, 'cred-a')
    const b = hubWith(cloud, 'cred-b')
    const idA = addPerson(a.m, 'contadora@estudio.co', 'temporal-A-123')
    await a.sync.sync()
    // At B she is a different person (another id) with the same email: B waits for her password.
    const idB = addPerson(b.m, 'contadora@estudio.co', 'temporal-B-123')
    await b.sync.sync()
    expect(link(a.m, idA)).toBe('linked')
    expect(link(b.m, idB)).toBe('needs_confirmation')
    expect(idA).not.toBe(idB)

    // Her first sign-in at B with her Faro password (the one from A, the temporary).
    const regB = b.m.pair('register')
    expect(await b.sync.refresh('contadora@estudio.co', 'temporal-A-123')).toBe(true)
    const sb = b.m.access.signIn(
      { email: 'contadora@estudio.co', password: 'temporal-A-123' },
      regB.connection,
      '10.5.0.1',
    )
    expect(sb).toMatchObject({ ok: true })
    // At B the PC's own temporary password stopped working: the Faro one rules.
    expect(
      b.m.access.signIn(
        { email: 'contadora@estudio.co', password: 'temporal-B-123' },
        null,
        '10.5.0.2',
      ),
    ).toMatchObject({ ok: false })

    // She changes it at A.
    const regA = a.m.pair('register')
    const sa = a.m.access.signIn(
      { email: 'contadora@estudio.co', password: 'temporal-A-123' },
      regA.connection,
      '10.5.0.3',
    )
    if (!sa.ok || !sb.ok) throw new Error('sign in')
    expect(
      await a.sync.changePassword({
        userId: idA,
        current: 'temporal-A-123',
        password: 'clave-para-las-dos-1',
        sessionId: sa.sessionId,
      }),
    ).toEqual({ ok: true })
    // B hears through the header of its next answer.
    b.sync.notice(new Headers({ [MEMBERS_HEADER]: String(cloud.stamp) }))
    await b.sync.idle()
    expect(
      b.m.access.sessionUser(regB.connection, { sessionId: sb.sessionId, secret: sb.secret }),
    ).toMatchObject({ ok: false })
    for (const hub of [a, b])
      expect(
        hub.m.access.signIn(
          { email: 'contadora@estudio.co', password: 'clave-para-las-dos-1' },
          null,
          '10.5.0.9',
        ),
      ).toMatchObject({ ok: true })
    // And the old one is dead in both.
    for (const [i, hub] of [a, b].entries())
      expect(
        hub.m.access.signIn(
          { email: 'contadora@estudio.co', password: 'temporal-A-123' },
          null,
          `10.5.1.${i}`,
        ),
      ).toMatchObject({ ok: false })
  })

  it("each hub only sees its own restaurant's people: the other restaurant's ids never enter", async () => {
    const cloud = new PretendCloud()
    const a = hubWith(cloud, 'cred-a')
    const b = hubWith(cloud, 'cred-b')
    addPerson(a.m, 'solo-a@spritz.test')
    await a.sync.sync()
    await b.sync.sync()
    const emails = b.m.db
      .prepare('SELECT email FROM user_credentials WHERE email IS NOT NULL')
      .all()
      .map((f) => String(f.email))
    expect(emails).not.toContain('solo-a@spritz.test')
    expect(
      cloud.calls
        .filter((c) => c.credential === 'cred-b' && c.method === 'POST')
        .every((c) => String(c.body.email) !== 'solo-a@spritz.test'),
    ).toBe(true)
  })
})

describe('review of 1.15, second pass (Codex)', () => {
  it('a recovery of reset-admin never goes up: after a restart with internet the Faro password stays', async () => {
    const cloud = new PretendCloud()
    const first = hubWith(cloud)
    const { m } = first
    const id = addPerson(m, 'duena@spritz.test')
    await first.sync.sync()
    expect(link(m, id)).toBe('linked')
    const faro = cloud.accounts.get('duena@spritz.test')?.verifier
    // `pnpm reset-admin`, with the hub closed: a password for this PC alone.
    m.access.setLocalOverride(id, 'recuperacion-local-1', 'recovery')
    // The hub starts again, connected: whatever is pending goes up and the list is read.
    const restarted = hubWith(cloud, 'cred-a', m)
    await restarted.sync.sync()
    expect(cloud.calls.filter((c) => c.route === '/v1/hubs/members/reset')).toEqual([])
    expect(cloud.accounts.get('duena@spritz.test')?.verifier).toBe(faro)
    // The cloud is reachable: the recovery is forgotten and the Faro password counts.
    expect(m.access.accountOf(id).onlyThisPc).toBe(false)
    expect(
      m.access.signIn(
        { email: 'duena@spritz.test', password: 'recuperacion-local-1' },
        null,
        '10.2.9.1',
      ),
    ).toMatchObject({ ok: false })
    // A temporary password given from the staff screen without internet still goes up.
    m.access.setLocalOverride(id, 'temporal-de-staff-1', 'staff')
    await hubWith(cloud, 'cred-a', m).sync.sync()
    expect(cloud.calls.filter((c) => c.route === '/v1/hubs/members/reset')).toHaveLength(1)
  })

  it('«Liga tu cuenta»: the Faro password links it and keeps this session; a wrong one changes nothing', async () => {
    const cloud = new PretendCloud()
    cloud.existing('ana@otro.co', 'su-clave-de-faro')
    const { m, sync } = hubWith(cloud)
    const id = addPerson(m, 'ana@otro.co')
    await sync.sync()
    expect(link(m, id)).toBe('needs_confirmation')
    const signedIn = m.access.signIn(
      { email: 'ana@otro.co', password: 'temporal-12345' },
      null,
      '10.2.9.2',
    )
    if (!signedIn.ok) throw new Error(signedIn.message)
    expect(signedIn.needsConfirmation).toBe(true)
    // With the temporary one as «current», changing the password asks for the Faro one.
    expect(
      await sync.changePassword({
        userId: id,
        current: 'temporal-12345',
        password: 'mi-clave-nueva-1',
        sessionId: signedIn.sessionId,
      }),
    ).toMatchObject({ ok: false, status: 401, code: 'needs_confirmation' })
    expect(
      await sync.confirmAccount({
        userId: id,
        password: 'no-es-esta-1',
        sessionId: signedIn.sessionId,
      }),
    ).toMatchObject({ ok: false, status: 401, code: 'invalid_credentials' })
    expect(link(m, id)).toBe('needs_confirmation')
    expect(
      await sync.confirmAccount({
        userId: id,
        password: 'su-clave-de-faro',
        sessionId: signedIn.sessionId,
      }),
    ).toEqual({ ok: true, mustChange: false })
    expect(link(m, id)).toBe('linked')
    // The session where it was linked stays open.
    const connection = m.access.authenticate(signedIn.device?.token as string)
    expect(
      connection &&
        m.access.sessionUser(connection, {
          sessionId: signedIn.sessionId,
          secret: signedIn.secret,
        }),
    ).toEqual({ ok: true, userId: id })
    // Without internet it says so.
    cloud.down = true
    const other = addPerson(m, 'beto@otro.co')
    m.access.markNeedsConfirmation(other)
    expect(
      await sync.confirmAccount({ userId: other, password: 'x', sessionId: signedIn.sessionId }),
    ).toMatchObject({ ok: false, status: 503, code: 'offline' })
  })
})

describe('review of 1.15, third pass (Codex)', () => {
  it('a hub updated from version 4 with a temporary password of reset-admin never uploads it', async () => {
    // A register PC still on version 4 of the database: the admin, linked to their Faro account,
    // got a password for this PC alone from `pnpm reset-admin` (it wrote `local_override`, with no
    // origin: the column did not exist).
    const db = openDatabase(':memory:')
    applyMigrations(db, MIGRATIONS.slice(0, 4))
    const clock = () => '2026-10-24T20:00:00.000Z'
    const restaurantId = ensureRestaurant(db, clock())
    const roles = ensureRoles(db, restaurantId, clock())
    const access = new AccessService({
      db,
      restaurantId,
      key: Buffer.alloc(32, 7),
      clock,
      attempts: new Attempts(() => Date.parse(clock())),
      passwordCost: 1,
    })
    const id = access.createUser({
      name: 'Dueña',
      roleId: roles.admin,
      email: 'duena@spritz.test',
      password: 'temporal-12345',
    }).userId
    const cloud = new PretendCloud()
    const faro = cloud.existing('duena@spritz.test', 'su-clave-de-faro', 'cred-a', id)
    db.prepare(
      `UPDATE user_credentials SET account_link = 'linked', password_hash = ?, local_override = ?
       WHERE user_id = ?`,
    ).run(faro.verifier, passwordHash('recuperacion-v4-1', 1), id)

    // The update, and the first start with internet.
    expect(applyMigrations(db)).toEqual(MIGRATIONS.map((x) => x.version).filter((v) => v >= 5))
    const sync = new MembersSync({
      url: 'https://cloud.test',
      db,
      restaurantId,
      access,
      credential: () => 'cred-a',
      fetch: cloud.fetchFor('cred-a'),
      passwordCost: 1,
    })
    await sync.sync()

    // It never went up: the Faro password stays, and the recovery is forgotten.
    expect(cloud.calls.filter((c) => c.route === '/v1/hubs/members/reset')).toEqual([])
    expect(cloud.accounts.get('duena@spritz.test')?.verifier).toBe(faro.verifier)
    expect(access.accountOf(id).onlyThisPc).toBe(false)
    expect(
      access.signIn(
        { email: 'duena@spritz.test', password: 'recuperacion-v4-1' },
        null,
        '10.3.0.1',
      ),
    ).toMatchObject({ ok: false })
    expect(
      access.signIn({ email: 'duena@spritz.test', password: 'su-clave-de-faro' }, null, '10.3.0.2'),
    ).toMatchObject({ ok: true })
  })

  it('the sessions opened with a recovery of this PC close when it is forgotten; one opened with the Faro password stays', async () => {
    const cloud = new PretendCloud()
    const { m, sync } = hubWith(cloud)
    const id = addPerson(m, 'duena@spritz.test')
    await sync.sync()
    // Her Faro password, then a recovery of reset-admin for this PC.
    cloud.changePassword('duena@spritz.test', 'su-clave-de-faro')
    await hubWith(cloud, 'cred-a', m).sync.sync()
    m.access.setLocalOverride(id, 'recuperacion-local-1', 'recovery')
    const withFaro = m.pair('register')
    const faro = m.access.signIn(
      { email: 'duena@spritz.test', password: 'su-clave-de-faro' },
      withFaro.connection,
      '10.4.0.1',
    )
    const withRecovery = m.pair('register')
    const recovery = m.access.signIn(
      { email: 'duena@spritz.test', password: 'recuperacion-local-1' },
      withRecovery.connection,
      '10.4.0.2',
    )
    if (!faro.ok || !recovery.ok) throw new Error('no session')
    expect(recovery.mustChangePassword).toBe(true)
    const open = (c: typeof withFaro, s: typeof faro) =>
      m.access.sessionUser(c.connection, { sessionId: s.sessionId, secret: s.secret })
    // The hub starts again with internet: the recovery is forgotten.
    await hubWith(cloud, 'cred-a', m).sync.sync()
    expect(m.access.accountOf(id).onlyThisPc).toBe(false)
    expect(open(withRecovery, recovery)).toMatchObject({ ok: false, code: 'invalid_session' })
    expect(open(withFaro, faro)).toEqual({ ok: true, userId: id })
  })

  it('a staff temporary password refused by the cloud (another restaurant) closes the sessions opened with it', async () => {
    const cloud = new PretendCloud()
    const a = hubWith(cloud, 'cred-a')
    const idA = addPerson(a.m, 'contadora@estudio.co', 'temporal-A-123')
    await a.sync.sync()
    ;(cloud.accounts.get('contadora@estudio.co') as Account).links.set('cred-b', 'B'.repeat(26))
    cloud.down = true
    expect(await a.sync.resetPassword(idA, 'solo-pc-de-A-12')).toEqual({
      ok: true,
      scope: 'this_pc',
    })
    const reg = a.m.pair('register')
    const s = a.m.access.signIn(
      { email: 'contadora@estudio.co', password: 'solo-pc-de-A-12' },
      reg.connection,
      '10.4.1.1',
    )
    if (!s.ok) throw new Error(s.message)
    // Without internet she works with it.
    expect(
      a.m.access.userWithPermission(
        reg.connection,
        { sessionId: s.sessionId, secret: s.secret },
        a.m.access.permissionsOf(idA)[0] as Parameters<
          AccessSetup['access']['userWithPermission']
        >[2],
      ),
    ).toMatchObject({ ok: true })
    cloud.down = false
    await a.sync.sync()
    expect(a.m.access.accountOf(idA).onlyThisPc).toBe(false)
    // Refused: her session never proved the Faro password, so it ends.
    expect(
      a.m.access.sessionUser(reg.connection, { sessionId: s.sessionId, secret: s.secret }),
    ).toMatchObject({ ok: false, code: 'invalid_session' })
  })

  it('whoever came in with the temporary password of this PC and links their account keeps that session', async () => {
    const cloud = new PretendCloud()
    cloud.existing('ana@otro.co', 'su-clave-de-faro')
    const { m, sync } = hubWith(cloud)
    const id = addPerson(m, 'ana@otro.co')
    await sync.sync()
    expect(link(m, id)).toBe('needs_confirmation')
    // She forgot the first temporary one: a new one, for this PC only.
    expect(await sync.resetPassword(id, 'otra-temporal-12')).toEqual({ ok: true, scope: 'this_pc' })
    const reg = m.pair('register')
    const s = m.access.signIn(
      { email: 'ana@otro.co', password: 'otra-temporal-12' },
      reg.connection,
      '10.4.2.1',
    )
    if (!s.ok) throw new Error(s.message)
    // She proves her Faro password in that session: it stays, as an ordinary one.
    expect(
      await sync.confirmAccount({
        userId: id,
        password: 'su-clave-de-faro',
        sessionId: s.sessionId,
      }),
    ).toMatchObject({ ok: true })
    m.access.clearLocalOverride(id)
    expect(
      m.access.sessionUser(reg.connection, { sessionId: s.sessionId, secret: s.secret }),
    ).toEqual({ ok: true, userId: id })
  })
})
