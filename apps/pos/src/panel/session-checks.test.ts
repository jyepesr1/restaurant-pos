import { describe, expect, it } from 'vitest'
import { checkMe, sessionChecks } from './session-checks'

// Who the panel's session is, asked from several places (review 1.15, third pass, Codex #7): the
// newest answer decides; an older one that arrives last, or one for a stopped live connection,
// changes nothing.

/** A request whose answer the test gives when it wants. */
function deferred<T>() {
  let resolve: (value: T) => void = () => {}
  let reject: (error: unknown) => void = () => {}
  const promise = new Promise<T>((ok, fail) => {
    resolve = ok
    reject = fail
  })
  return { promise, resolve, reject }
}

const settle = () => new Promise((r) => setTimeout(r, 0))

describe('checks of the panel session', () => {
  it('two restaurant switches at once: the first answer arriving last does not bring it back', async () => {
    const checks = sessionChecks()
    const shown: string[] = []
    const first = deferred<string>()
    const second = deferred<string>()
    const a = checkMe(checks, () => first.promise, { me: (r) => shown.push(r) })
    const b = checkMe(checks, () => second.promise, { me: (r) => shown.push(r) })
    second.resolve('restaurante B')
    await b
    first.resolve('restaurante A')
    await a
    expect(shown).toEqual(['restaurante B'])
  })

  it('a change made in this tab makes every check in flight old', async () => {
    const checks = sessionChecks()
    const shown: string[] = []
    const failures: unknown[] = []
    const late = deferred<string>()
    const closed = deferred<string>()
    const a = checkMe(checks, () => late.promise, { me: (r) => shown.push(r) })
    const b = checkMe(checks, () => closed.promise, {
      me: (r) => shown.push(r),
      failed: (e) => failures.push(e),
    })
    // This tab switched restaurant (or signed in again) meanwhile.
    checks.changed()
    late.resolve('restaurante de antes')
    closed.reject(new Error('unauthorized'))
    await a
    // An old «session closed» signs nobody out: no answer.
    await expect(b).resolves.toBeNull()
    expect(shown).toEqual([])
    expect(failures).toEqual([])
  })

  it('the newest one applies, also its failure', async () => {
    const checks = sessionChecks()
    const shown: string[] = []
    const failures: unknown[] = []
    await checkMe(checks, () => Promise.resolve('restaurante A'), { me: (r) => shown.push(r) })
    const error = new Error('unauthorized')
    await expect(
      checkMe(checks, () => Promise.reject(error), {
        me: (r) => shown.push(r),
        failed: (e) => failures.push(e),
      }),
    ).rejects.toBe(error)
    expect(shown).toEqual(['restaurante A'])
    expect(failures).toEqual([error])
  })

  it('a stopped live connection does not say who the tab is, nor signs it out', async () => {
    const checks = sessionChecks()
    let stopped = false
    const shown: string[] = []
    const answer = deferred<string>()
    const failing = deferred<string>()
    const ok = checkMe(checks, () => answer.promise, {
      wanted: () => !stopped,
      me: (r) => shown.push(r),
    })
    stopped = true
    answer.resolve('restaurante de antes')
    await ok
    expect(shown).toEqual([])
    const out = checkMe(checks, () => failing.promise, {
      wanted: () => !stopped,
      me: (r) => shown.push(r),
    })
    failing.reject(new Error('unauthorized'))
    await expect(out).resolves.toBeNull()
    await settle()
    expect(shown).toEqual([])
  })
})
