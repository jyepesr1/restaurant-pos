import {
  CHANNEL_REPLACED,
  CHANNEL_REVOKED,
  COMMAND_TTL_MS,
  newId,
  type RemoteCommand,
} from '@pos/core'
import { describe, expect, it } from 'vitest'
import {
  type ChannelSocket,
  CloudChannel,
  PING_EVERY_MS,
  PONG_WITHIN_MS,
  RECONNECT_DELAYS_MS,
} from './channel'
import { manualTimers } from './testing'

// The register PC's channel to the cloud (task 1.11d, ADR-020) with a fake WebSocket and timers
// fired by hand: «hello» on opening, ack only once the command is stored, the heartbeat that
// notices a dead connection, reconnecting with a growing wait, and a revoked PC that stops.

class FakeSocket implements ChannelSocket {
  sent: string[] = []
  closed: { code?: number } | null = null
  onopen: (() => void) | null = null
  onmessage: ((event: { data: unknown }) => void) | null = null
  onclose: ((event: { code: number; reason: string }) => void) | null = null
  onerror: ((event: unknown) => void) | null = null
  readonly url: string
  readonly headers: Record<string, string>
  constructor(url: string, headers: Record<string, string>) {
    this.url = url
    this.headers = headers
  }
  send(data: string) {
    this.sent.push(data)
  }
  close(code?: number) {
    this.closed = { code }
  }
  open() {
    this.onopen?.()
  }
  receive(data: unknown) {
    this.onmessage?.({ data: typeof data === 'string' ? data : JSON.stringify(data) })
  }
  drop(code = 1006) {
    this.onclose?.({ code, reason: '' })
  }
}

function setup(options: { credential?: string | null; store?: boolean } = {}) {
  const t = manualTimers()
  const sockets: FakeSocket[] = []
  const commands: RemoteCommand[] = []
  const states: boolean[] = []
  let credential = options.credential === undefined ? 'credencial' : options.credential
  const channel = new CloudChannel({
    url: 'https://cloud.faro.test',
    credential: () => credential,
    onCommand: (c) => {
      commands.push(c)
      return options.store ?? true
    },
    onState: (s) => states.push(s),
    socket: (url, headers) => {
      const s = new FakeSocket(url, headers)
      sockets.push(s)
      return s
    },
    timers: t.timers,
    random: () => 0,
  })
  return {
    t,
    channel,
    sockets,
    commands,
    states,
    last: () => sockets.at(-1) as FakeSocket,
    setCredential: (c: string | null) => {
      credential = c
    },
  }
}

const command = (): RemoteCommand => ({
  id: newId(),
  kind: 'close_sessions',
  data: { user_id: newId() },
  by: { user_id: newId(), name: 'Ana' },
  issued_at: new Date().toISOString(),
  expires_at: new Date(Date.now() + COMMAND_TTL_MS).toISOString(),
})

const json = (s: FakeSocket) => s.sent.filter((x) => x !== 'ping').map((x) => JSON.parse(x))

describe('CloudChannel', () => {
  it('opens wss with the credential in a header, says hello, and is connected on «welcome»', () => {
    const w = setup()
    w.channel.start()
    const s = w.last()
    expect(s.url).toBe('wss://cloud.faro.test/v1/hubs/channel')
    expect(s.headers).toEqual({ authorization: 'Bearer credencial' })
    s.open()
    expect(json(s)).toEqual([{ type: 'hello' }])
    expect(w.channel.connected()).toBe(false)
    s.receive({ type: 'welcome' })
    expect(w.channel.connected()).toBe(true)
    expect(w.states).toEqual([true])
  })

  it('acknowledges a command only once it is stored', () => {
    const w = setup()
    w.channel.start()
    w.last().open()
    const c = command()
    w.last().receive({ type: 'command', command: c })
    expect(w.commands).toEqual([c])
    expect(json(w.last()).at(-1)).toEqual({ type: 'ack', id: c.id })

    const notStored = setup({ store: false })
    notStored.channel.start()
    notStored.last().open()
    notStored.last().receive({ type: 'command', command: command() })
    expect(json(notStored.last()).map((m) => m.type)).toEqual(['hello'])
  })

  it('ignores a malformed command and other junk without closing', () => {
    const w = setup()
    w.channel.start()
    w.last().open()
    w.last().receive({ type: 'command', command: { ...command(), kind: 'drop' } })
    w.last().receive('no-json')
    expect(w.commands).toEqual([])
    expect(w.last().closed).toBeNull()
  })

  it('pings every 30 s; without «pong» in 10 s the connection is dead and it reconnects', () => {
    const w = setup()
    w.channel.start()
    const first = w.last()
    first.open()
    first.receive({ type: 'welcome' })
    expect(first.sent).toContain('ping')
    expect(w.t.waits().sort((a, b) => a - b)).toEqual([PONG_WITHIN_MS, PING_EVERY_MS])
    // The pong arrives: only the next ping waits.
    first.receive('pong')
    expect(w.t.waits()).toEqual([PING_EVERY_MS])
    w.t.fire()
    expect(first.sent.filter((x) => x === 'ping')).toHaveLength(2)
    // This time no pong: the pong wait ends and it reconnects after the first delay.
    const pongWait = w.t.waits()
    expect(pongWait).toContain(PONG_WITHIN_MS)
    w.t.fire()
    expect(first.closed?.code).toBe(4000)
    expect(w.channel.connected()).toBe(false)
    expect(w.t.waits()).toEqual([RECONNECT_DELAYS_MS[0]])
    w.t.fire()
    expect(w.sockets).toHaveLength(2)
  })

  it('reconnects with a growing wait, and starts over after a good connection', () => {
    const w = setup()
    w.channel.start()
    const seen: number[] = []
    for (let i = 0; i < 8; i++) {
      w.last().drop()
      seen.push(...w.t.waits())
      w.t.fire()
    }
    expect(seen).toEqual([
      ...RECONNECT_DELAYS_MS,
      RECONNECT_DELAYS_MS.at(-1),
      RECONNECT_DELAYS_MS.at(-1),
    ])
    w.last().open()
    w.last().receive({ type: 'welcome' })
    w.last().drop()
    expect(w.t.waits()).toContain(RECONNECT_DELAYS_MS[0])
  })

  it('a revoked PC (4403) stops until it is registered again', () => {
    const w = setup()
    w.channel.start()
    w.last().open()
    w.last().receive({ type: 'welcome' })
    w.last().drop(CHANNEL_REVOKED)
    expect(w.channel.connected()).toBe(false)
    expect(w.t.count()).toBe(0)
    w.channel.restart()
    expect(w.sockets).toHaveLength(2)
  })

  it('revoked as the uploader heard it: closes now, applies nothing, and waits for a new registration', () => {
    const w = setup()
    w.channel.start()
    w.last().open()
    w.last().receive({ type: 'welcome' })
    w.channel.revoke()
    expect(w.last().closed?.code).toBe(1000)
    expect(w.channel.connected()).toBe(false)
    expect(w.t.count()).toBe(0)
    // A late frame of the old socket applies nothing.
    w.last().receive({ type: 'command', command: command() })
    expect(w.commands).toEqual([])
    w.channel.restart()
    expect(w.sockets).toHaveLength(2)
  })

  it('a command arriving once the credential is gone is not applied nor acknowledged', () => {
    const w = setup()
    w.channel.start()
    const s = w.last()
    s.open()
    s.receive({ type: 'welcome' })
    w.setCredential(null)
    s.receive({ type: 'command', command: command() })
    expect(w.commands).toEqual([])
    expect(json(s).map((m) => m.type)).toEqual(['hello'])
    expect(s.closed?.code).toBe(1000)
    expect(w.t.count()).toBe(0)
  })

  it('replaced by another copy with the same credential: comes back only after the longest wait', () => {
    const w = setup()
    w.channel.start()
    w.last().drop(CHANNEL_REPLACED)
    expect(w.t.waits()).toEqual([RECONNECT_DELAYS_MS.at(-1)])
  })

  it('without a credential it does not connect, and looks again later', () => {
    const w = setup({ credential: null })
    w.channel.start()
    expect(w.sockets).toHaveLength(0)
    w.setCredential('nueva')
    w.t.fire()
    expect(w.last().headers.authorization).toBe('Bearer nueva')
  })

  it('stop closes the socket and nothing is scheduled', () => {
    const w = setup()
    w.channel.start()
    w.last().open()
    w.channel.stop()
    expect(w.last().closed?.code).toBe(1000)
    w.last().drop()
    expect(w.t.count()).toBe(0)
  })
})
