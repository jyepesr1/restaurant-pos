import type { AuthorizationRequest, CommandResult } from '@pos/core'

// What this register PC tells the cloud about the panel's actions (task 1.11d, ADR-020): how each
// command ended and the waiters' remote authorization requests, each time they change. Over HTTP
// and retried until the cloud has it; the cloud takes the same thing twice without harm.

export const REPORT_RETRY_DELAYS_MS = [2000, 5000, 15_000, 30_000, 60_000]
export const REPORT_TIMEOUT_MS = 15_000
const CHUNK = 100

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

  stop() {
    this.stopped = true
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
      const results = this.o.source.unreportedResults()
      for (let i = 0; i < results.length; i += CHUNK) {
        const chunk = results.slice(i, i + CHUNK)
        if (await this.post(credential, '/v1/hubs/commands/results', { results: chunk }))
          this.o.source.markResultsReported(chunk.map((r) => r.id))
      }
      const requests = this.o.source.unreportedRequests()
      for (let i = 0; i < requests.length; i += CHUNK) {
        const chunk = requests.slice(i, i + CHUNK)
        if (
          await this.post(credential, '/v1/hubs/authorization-requests', {
            requests: chunk.map((r) => r.request),
          })
        )
          this.o.source.markRequestsReported(
            chunk.map((r) => ({ id: r.request.id, updatedAt: r.updatedAt })),
          )
      }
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
   * True when the cloud took it; false when it refused it for good (400: a version the cloud does
   * not understand; it is marked so it does not block what comes after). Throws `Retry` without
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
        signal: AbortSignal.timeout(this.o.requestTimeoutMs ?? REPORT_TIMEOUT_MS),
      })
    } catch {
      throw new Retry()
    }
    if (r.status === 204 || r.ok) return true
    if (r.status === 400 || r.status === 413) {
      this.o.onFailure?.(new Error(`The cloud refused ${route}: ${r.status}`))
      return true
    }
    throw new Retry()
  }
}
