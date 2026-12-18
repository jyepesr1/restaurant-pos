import {
  CHANNEL_PING,
  CHANNEL_PONG,
  CHANNEL_REPLACED,
  CHANNEL_REVOKED,
  RemoteCommand,
} from '@pos/core'

// The cloud → hub channel (task 1.11d, ADR-020, docs/SYNC.md#camino-nube--hub-tarea-111d): this
// register PC opens a WebSocket to its location's Durable Object in the cloud (outbound: no port
// to open in the restaurant's router) and receives the panel's actions there as commands. Each
// command is stored before it is acknowledged; its result goes back over HTTP (`RemoteReporter`).
// It reconnects on its own with a growing wait, and a heartbeat notices a connection that died
// without closing.

/** The heartbeat: a «ping» every 30 s; without the «pong» within 10 s the connection is dead. */
export const PING_EVERY_MS = 30_000
export const PONG_WITHIN_MS = 10_000
/** Waits before reconnecting after each failure in a row; the last one repeats. */
export const RECONNECT_DELAYS_MS = [1000, 2000, 5000, 10_000, 30_000, 60_000]
/** Without a credential (not connected to the cloud yet) it looks again this often. */
export const NO_CREDENTIAL_RETRY_MS = 60_000

/** What the channel needs of a WebSocket (Node's global one, or a fake in the tests). */
export interface ChannelSocket {
  send(data: string): void
  close(code?: number, reason?: string): void
  onopen: (() => void) | null
  onmessage: ((event: { data: unknown }) => void) | null
  onclose: ((event: { code: number; reason: string }) => void) | null
  onerror: ((event: unknown) => void) | null
}

export type SocketFactory = (url: string, headers: Record<string, string>) => ChannelSocket

/** Node 24's WebSocket (undici) takes headers: the credential goes in `Authorization`. */
const nodeSocket: SocketFactory = (url, headers) =>
  new (
    globalThis.WebSocket as unknown as new (
      url: string,
      options: { headers: Record<string, string> },
    ) => ChannelSocket
  )(url, { headers })

export interface ChannelOptions {
  /** The cloud's address (`https://…`); the channel uses `wss://…/v1/hubs/channel`. */
  url: string
  credential: () => string | null
  /**
   * A command arrived. Returns true once it is stored (then it is acknowledged); false if it
   * could not be stored (it is not acknowledged: the cloud sends it again on reconnecting).
   */
  onCommand: (command: RemoteCommand) => boolean
  /** Connected (the cloud said «welcome») or not, each time it changes. */
  onState?: (connected: boolean) => void
  onFailure?: (error: unknown) => void
  socket?: SocketFactory
  timers?: { set: (job: () => void, ms: number) => unknown; clear: (handle: unknown) => void }
  /** 0 to 1, for the jitter of the waits (tests fix it). */
  random?: () => number
}

export class CloudChannel {
  private readonly o: ChannelOptions
  private readonly timers: NonNullable<ChannelOptions['timers']>
  private readonly socketFactory: SocketFactory
  private readonly random: () => number
  private socket: ChannelSocket | null = null
  private isConnected = false
  private failures = 0
  private reconnectTimer: unknown = null
  private pingTimer: unknown = null
  private pongTimer: unknown = null
  private stopped = true
  /** The cloud revoked this PC: it does not reconnect until it is registered again. */
  private revoked = false

  constructor(options: ChannelOptions) {
    this.o = options
    this.timers = options.timers ?? {
      set: (job, ms) => {
        const t = setTimeout(job, ms)
        t.unref?.()
        return t
      },
      clear: (handle) => clearTimeout(handle as NodeJS.Timeout),
    }
    this.socketFactory = options.socket ?? nodeSocket
    this.random = options.random ?? Math.random
  }

  /** Whether the cloud's channel is open now (the panel can act on this location). */
  connected(): boolean {
    return this.isConnected
  }

  start() {
    if (!this.stopped) return
    this.stopped = false
    this.open()
  }

  /** Stops for good (closing the hub). */
  stop() {
    this.stopped = true
    this.clearTimers()
    const s = this.socket
    this.socket = null
    this.setConnected(false)
    if (s) this.quietly(() => s.close(1000, 'stopping'))
  }

  /**
   * The cloud said this PC was revoked (the uploader heard a 401): the channel closes now and does
   * not reconnect until a new registration (`restart`). No command is applied meanwhile.
   */
  revoke() {
    this.revoked = true
    this.clearTimers()
    const s = this.socket
    this.socket = null
    this.setConnected(false)
    if (s) this.quietly(() => s.close(1000, 'revoked'))
  }

  /** A new registration (or the credential changed): it connects again from scratch. */
  restart() {
    this.revoked = false
    this.failures = 0
    const wasStopped = this.stopped
    this.stop()
    if (!wasStopped) this.start()
  }

  private open() {
    if (this.stopped || this.revoked || this.socket) return
    const credential = this.o.credential()
    if (!credential) {
      this.schedule(NO_CREDENTIAL_RETRY_MS)
      return
    }
    const url = `${this.o.url.replace(/^http/, 'ws')}/v1/hubs/channel`
    let socket: ChannelSocket
    try {
      socket = this.socketFactory(url, { authorization: `Bearer ${credential}` })
    } catch (error) {
      this.o.onFailure?.(error)
      this.retry()
      return
    }
    this.socket = socket
    socket.onopen = () => {
      if (this.socket !== socket) return
      this.quietly(() => socket.send(JSON.stringify({ type: 'hello' })))
      this.heartbeat(socket)
    }
    socket.onmessage = (event) => {
      if (this.socket === socket) this.message(socket, event.data)
    }
    socket.onerror = () => {
      // The close that follows says what to do.
    }
    socket.onclose = (event) => {
      if (this.socket !== socket) return
      this.socket = null
      this.clearHeartbeat()
      this.setConnected(false)
      if (event.code === CHANNEL_REVOKED) {
        this.revoked = true
        return
      }
      // Another socket with this PC's credential took the place (a second copy of the hub running
      // with the same data folder): it comes back only after the longest wait, so they do not
      // take turns every second.
      if (event.code === CHANNEL_REPLACED) this.failures = RECONNECT_DELAYS_MS.length - 1
      this.retry()
    }
  }

  private message(socket: ChannelSocket, raw: unknown) {
    if (raw === CHANNEL_PONG) {
      if (this.pongTimer !== null) this.timers.clear(this.pongTimer)
      this.pongTimer = null
      return
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(String(raw))
    } catch {
      return
    }
    // `null`, a number, a list: junk like any other.
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return
    const m = parsed as { type?: unknown; command?: unknown }
    if (m.type === 'welcome') {
      this.failures = 0
      this.setConnected(true)
      return
    }
    if (m.type !== 'command') return
    // Revoked while the socket was open, or the credential is gone: nothing is applied, and
    // without an ack the cloud keeps it for whichever PC is active.
    if (this.revoked || !this.o.credential()) {
      this.revoke()
      return
    }
    const command = RemoteCommand.safeParse(m.command)
    if (!command.success) return
    let stored = false
    try {
      stored = this.o.onCommand(command.data as RemoteCommand)
    } catch (error) {
      this.o.onFailure?.(error)
    }
    if (stored)
      this.quietly(() => socket.send(JSON.stringify({ type: 'ack', id: command.data.id })))
  }

  /** «ping» now and every 30 s; a missing «pong» closes it (and it reconnects). */
  private heartbeat(socket: ChannelSocket) {
    const beat = () => {
      if (this.socket !== socket) return
      this.quietly(() => socket.send(CHANNEL_PING))
      if (this.pongTimer === null)
        this.pongTimer = this.timers.set(() => {
          this.pongTimer = null
          if (this.socket !== socket) return
          // Dead without closing (the internet dropped): it is treated as closed.
          this.socket = null
          this.clearHeartbeat()
          this.setConnected(false)
          this.quietly(() => socket.close(4000, 'no heartbeat'))
          this.retry()
        }, PONG_WITHIN_MS)
      this.pingTimer = this.timers.set(beat, PING_EVERY_MS)
    }
    beat()
  }

  private retry() {
    const delays = RECONNECT_DELAYS_MS
    const base = delays[Math.min(this.failures, delays.length - 1)] as number
    this.failures += 1
    // Up to a fifth more, so the PCs of every restaurant do not all come back at the same instant.
    this.schedule(Math.round(base * (1 + this.random() * 0.2)))
  }

  private schedule(ms: number) {
    if (this.stopped) return
    if (this.reconnectTimer !== null) this.timers.clear(this.reconnectTimer)
    this.reconnectTimer = this.timers.set(() => {
      this.reconnectTimer = null
      this.open()
    }, ms)
  }

  private setConnected(connected: boolean) {
    if (this.isConnected === connected) return
    this.isConnected = connected
    this.o.onState?.(connected)
  }

  private clearHeartbeat() {
    if (this.pingTimer !== null) this.timers.clear(this.pingTimer)
    if (this.pongTimer !== null) this.timers.clear(this.pongTimer)
    this.pingTimer = null
    this.pongTimer = null
  }

  private clearTimers() {
    this.clearHeartbeat()
    if (this.reconnectTimer !== null) this.timers.clear(this.reconnectTimer)
    this.reconnectTimer = null
  }

  private quietly(job: () => void) {
    try {
      job()
    } catch {}
  }
}
