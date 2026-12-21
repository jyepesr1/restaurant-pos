import { AuthorizationRequest, CommandResult, SignInFailure } from '@pos/core'
import type { PendingSignInFailure, SignInFailureSource } from './sign-in-failures'

// What this register PC tells the cloud about the panel's actions (task 1.11d, ADR-020): how each
// command ended and the waiters' remote authorization requests, each time they change. Also the
// failed sign-ins of this PC, for the panel (cierre de pendientes de la Fase 1). Over HTTP and
// retried until the cloud has it; the cloud takes the same thing twice without harm.

export const REPORT_RETRY_DELAYS_MS = [2000, 5000, 15_000, 30_000, 60_000]
export const REPORT_TIMEOUT_MS = 15_000
const CHUNK = 100
/** Failed sign-ins read at once (they go in chunks of `CHUNK`). */
const FAILURES_READ = 500
/** Rounds of one upload at most: a backlog larger than one read goes in several. */
const MAX_ROUNDS = 50

/** Where the reporter reads what is pending and marks what the cloud took. */
export interface RemoteSource {
  unreportedResults(): CommandResult[]
  markResultsReported(ids: readonly string[]): void
  /** Each request with the `updated_at` it had when read: a newer change goes again. */
  unreportedRequests(): { request: AuthorizationRequest; updatedAt: string }[]
  markRequestsReported(items: readonly { id: string; updatedAt: string }[]): void
}

export interface ReporterOptions {
  url: string
  credential: () => string | null
  source: RemoteSource
  /** The failed sign-ins of this PC (`sign_in_failures`). Without it, they do not go up. */
  signInFailures?: SignInFailureSource
  fetch?: typeof fetch
  onFailure?: (error: unknown) => void
  timers?: { set: (job: () => void, ms: number) => unknown; clear: (handle: unknown) => void }
  retryDelaysMs?: readonly number[]
  requestTimeoutMs?: number
}

class Retry extends Error {}

export class RemoteReporter {
  private readonly o: ReporterOptions
  private readonly fetch: typeof fetch
  private readonly timers: NonNullable<ReporterOptions['timers']>
  private readonly delays: readonly number[]
  private running: Promise<void> | null = null
  private again = false
  private failures = 0
  private timer: unknown = null
  private stopped = false

  constructor(options: ReporterOptions) {
    this.o = options
    this.fetch = options.fetch ?? ((input, init) => globalThis.fetch(input, init))
    this.timers = options.timers ?? {
      set: (job, ms) => {
        const t = setTimeout(job, ms)
        t.unref?.()
        return t
      },
      clear: (handle) => clearTimeout(handle as NodeJS.Timeout),
    }
    this.delays = options.retryDelaysMs ?? REPORT_RETRY_DELAYS_MS
  }

  /** Something changed: it goes up now (or right after the upload in progress). */
  wake() {
    if (this.stopped) return
    if (this.timer !== null) {
      this.timers.clear(this.timer)
      this.timer = null
    }
    if (this.running) {
      this.again = true
      return
    }
    this.running = this.run().finally(() => {
      this.running = null
      if (this.again && !this.stopped) {
        this.again = false
        this.wake()
      }
    })
  }

  /** Cut on stop: closing the hub does not wait for a request to the cloud to time out. */

  private closing = new AbortController()

  stop() {
    this.stopped = true
    this.closing.abort()
    if (this.timer !== null) this.timers.clear(this.timer)
    this.timer = null
  }

  async idle() {
    while (this.running) await this.running
  }

  private async run() {
    const credential = this.o.credential()
    if (!credential) return
    try {
      // The failed sign-ins are a log: if only their route fails, the results and authorization
      // requests (someone is waiting for them) still go up; the log is retried afterwards.
      let failuresError: unknown = null
      // Until nothing is left (each read brings at most a few hundred), or nothing moves.
      for (let round = 0; round < MAX_ROUNDS; round++) {
        const results = this.o.source.unreportedResults()
        const requests = this.o.source.unreportedRequests()
        const failures =
          failuresError === null
            ? (this.o.signInFailures?.unreportedSignInFailures(FAILURES_READ) ?? [])
            : []
        if (results.length === 0 && requests.length === 0 && failures.length === 0) break
        const moved =
          (await this.send(
            credential,
            '/v1/hubs/commands/results',
            results,
            (r) => CommandResult.safeParse(r).success,
            (chunk) => ({ results: chunk }),
            (chunk) => this.o.source.markResultsReported(chunk.map((r) => r.id)),
          )) +
          (await this.send(
            credential,
            '/v1/hubs/authorization-requests',
            requests,
            (r) => AuthorizationRequest.safeParse(r.request).success,
            (chunk) => ({ requests: chunk.map((r) => r.request) }),
            (chunk) =>
              this.o.source.markRequestsReported(
                chunk.map((r) => ({ id: r.request.id, updatedAt: r.updatedAt })),
              ),
          ))
        let movedFailures = 0
        try {
          movedFailures = await this.sendFailures(credential, failures)
        } catch (error) {
          failuresError = error
        }
        if (moved + movedFailures === 0) break
      }
      if (failuresError !== null) throw failuresError
      this.failures = 0
    } catch (error) {
      if (!(error instanceof Retry)) this.o.onFailure?.(error)
      const ms = this.delays[Math.min(this.failures, this.delays.length - 1)] as number
      this.failures += 1
      if (!this.stopped)
        this.timer = this.timers.set(() => {
          this.timer = null
          this.wake()
        }, ms)
    }
  }

  /**
   * Sends in chunks and marks what the cloud took. What does not pass the shared schema is never
   * sent (it is marked and logged: it would be refused forever). A chunk the cloud refuses is
   * split in halves, so one bad record does not take the good ones with it. Returns how many
   * were marked.
   */
  private async send<T>(
    credential: string,
    route: string,
    items: readonly T[],
    valid: (item: T) => boolean,
    body: (chunk: readonly T[]) => unknown,
    mark: (chunk: readonly T[]) => void,
  ): Promise<number> {
    const bad = items.filter((i) => !valid(i))
    if (bad.length > 0) {
      this.o.onFailure?.(new Error(`${bad.length} records for ${route} do not pass the schema`))
      mark(bad)
    }
    let moved = bad.length
    const good = items.filter(valid)
    const deliver = async (chunk: readonly T[]): Promise<void> => {
      if (await this.post(credential, route, body(chunk))) {
        mark(chunk)
        moved += chunk.length
        return
      }
      if (chunk.length === 1) {
        // Refused for good: marked so it does not block what comes after.
        this.o.onFailure?.(new Error(`The cloud refused one record for ${route}`))
        mark(chunk)
        moved += 1
        return
      }
      const half = Math.ceil(chunk.length / 2)
      await deliver(chunk.slice(0, half))
      await deliver(chunk.slice(half))
    }
    for (let i = 0; i < good.length; i += CHUNK) await deliver(good.slice(i, i + CHUNK))
    return moved
  }

  /**
   * The failed sign-ins, in the order of the table: each chunk is a run of consecutive rows, and
   * once the cloud takes it (or refuses it for good) the cursor moves to its last row. So the
   * cursor never passes a row that has not gone up. A row that does not pass the shared schema
   * is left out of the body (logged) but still counts for the cursor: it would be refused forever.
   */
  private async sendFailures(
    credential: string,
    items: readonly PendingSignInFailure[],
  ): Promise<number> {
    const source = this.o.signInFailures
    if (!source || items.length === 0) return 0
    const route = '/v1/hubs/sign-in-failures'
    const bad = items.filter((i) => !SignInFailure.safeParse(i.failure).success).length
    if (bad > 0) this.o.onFailure?.(new Error(`${bad} records for ${route} do not pass the schema`))
    const mark = (chunk: readonly PendingSignInFailure[]) => {
      const last = chunk.at(-1)
      if (last) source.markSignInFailuresReported(last.rowid)
    }
    const deliver = async (chunk: readonly PendingSignInFailure[]): Promise<void> => {
      const failures = chunk.map((i) => i.failure).filter((f) => SignInFailure.safeParse(f).success)
      if (failures.length === 0 || (await this.post(credential, route, { failures }))) {
        mark(chunk)
        return
      }
      if (chunk.length === 1) {
        this.o.onFailure?.(new Error(`The cloud refused one record for ${route}`))
        mark(chunk)
        return
      }
      const half = Math.ceil(chunk.length / 2)
      await deliver(chunk.slice(0, half))
      await deliver(chunk.slice(half))
    }
    for (let i = 0; i < items.length; i += CHUNK) await deliver(items.slice(i, i + CHUNK))
    return items.length
  }

  /**
   * True when the cloud took it; false when it refused it (400 or 413: `send` splits it until the
   * bad record is alone). Throws `Retry` without
   * an answer, with a server error or 429, and when the credential no longer works (401: the
   * uploader says the PC was revoked; a new registration wakes it).
   */
  private async post(credential: string, route: string, body: unknown): Promise<boolean> {
    let r: Response
    try {
      r = await this.fetch(`${this.o.url}${route}`, {
        method: 'POST',
        headers: { authorization: `Bearer ${credential}`, 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.any([
          this.closing.signal,
          AbortSignal.timeout(this.o.requestTimeoutMs ?? REPORT_TIMEOUT_MS),
        ]),
      })
    } catch {
      throw new Retry()
    }
    if (r.status === 204 || r.ok) return true
    if (r.status === 400 || r.status === 413) return false
    throw new Retry()
  }
}
