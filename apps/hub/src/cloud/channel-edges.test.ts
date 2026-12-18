import { CHANNEL_REPLACED, COMMAND_TTL_MS, newId, type RemoteCommand } from '@pos/core'
import { describe, expect, it } from 'vitest'
import {
  type ChannelSocket,
  CloudChannel,
  PING_EVERY_MS,
  PONG_WITHIN_MS,
  RECONNECT_DELAYS_MS,
} from './channel'
import { manualTimers } from './testing'

// Odd traffic on the register PC's channel to the cloud (task 1.11d, ADR-020): junk and binary
// frames, a command delivered twice, an old socket speaking after a new one opened, a store that
// fails, a send that throws, and the 4409 «replaced» wait.

class Socket implements ChannelSocket {
  sent: string[] = []
  closed: { code?: number } | null = null
  failSends = false
  onopen: (() => void) | null = null
  onmessage: ((event: { data: unknown }) => void) | null = null
  onclose: ((event: { code: number; reason: string }) => void) | null = null
  onerror: ((event: unknown) => void) | null = null
  send(data: string) {
    if (this.failSends) throw new Error('socket is closing')
    this.sent.push(data)
  }
  close(code?: number) {
    this.closed = { code }
  }
  receive(data: unknown) {
    this.onmessage?.({ data: typeof data === 'string' ? data : JSON.stringify(data) })
  }
  drop(code = 1006) {
    this.onclose?.({ code, reason: '' })
  }
}

function setup(onCommand: (c: RemoteCommand) => boolean = () => true) {
  const t = manualTimers()
  const sockets: Socket[] = []
  const failures: unknown[] = []
  const states: boolean[] = []
  const channel = new CloudChannel({
    url: 'https://cloud.faro.test',
    credential: () => 'credencial',
    onCommand,
    onState: (s) => states.push(s),
    onFailure: (e) => failures.push(e),
    socket: () => {
      const s = new Socket()
      sockets.push(s)
      return s
    },
    timers: t.timers,
    random: () => 0,
  })
  const connect = () => {
    channel.start()
    const s = sockets.at(-1) as Socket
    s.onopen?.()
    s.receive({ type: 'welcome' })
    return s
  }
  return { t, channel, sockets, failures, states, connect }
}

const command = (): RemoteCommand => ({
  id: newId(),
  kind: 'close_sessions',
  data: { user_id: newId() },
  by: { user_id: newId(), name: 'Ana' },
  issued_at: new Date().toISOString(),
  expires_at: new Date(Date.now() + COMMAND_TTL_MS).toISOString(),
})
const acks = (s: Socket) =>
  s.sent.map((x) => (x === 'ping' ? null : JSON.parse(x))).filter((m) => m?.type === 'ack')

describe('CloudChannel with odd traffic', () => {
  it('frames that are binary, not objects, with unknown types or a bad command change nothing', () => {
    const stored: RemoteCommand[] = []
    const w = setup((c) => {
      stored.push(c)
      return true
    })
    const s = w.connect()
    for (const junk of [
      new ArrayBuffer(8),
      new Uint8Array([1, 2]),
      '[]',
      '42',
      '"command"',
      { type: 'shutdown' },
      { type: 'welcome', extra: 1 },
      { type: 'command' },
      { type: 'command', command: null },
      { type: 'command', command: { ...command(), expires_at: 'mañana' } },
      { type: 'command', command: { ...command(), kind: 'authorization_decision', data: {} } },
    ])
      s.receive(junk)
    expect(stored).toEqual([])
    expect(acks(s)).toEqual([])
    expect(s.closed).toBeNull()
    expect(w.channel.connected()).toBe(true)
  })

  it('a frame that is the JSON «null» is ignored like any other junk (it must not throw in the handler)', () => {
    const w = setup()
    const s = w.connect()
    expect(() => s.receive('null')).not.toThrow()
    expect(w.channel.connected()).toBe(true)
  })

  it('the same command twice is handed on twice and acknowledged each time (the hub stores it once)', () => {
    const seen: string[] = []
    const w = setup((c) => {
      seen.push(c.id)
      return true
    })
    const s = w.connect()
    const c = command()
    s.receive({ type: 'command', command: c })
    s.receive({ type: 'command', command: c })
    expect(seen).toEqual([c.id, c.id])
    expect(acks(s)).toEqual([
      { type: 'ack', id: c.id },
      { type: 'ack', id: c.id },
    ])
  })

  it('a store that throws is reported, not acknowledged, and the channel keeps working', () => {
    let fail = true
    const w = setup(() => {
      if (fail) throw new Error('disk full')
      return true
    })
    const s = w.connect()
    const c = command()
    s.receive({ type: 'command', command: c })
    expect(w.failures).toHaveLength(1)
    expect(acks(s)).toEqual([])
    // The cloud sends it again after reconnecting; this time it is stored.
    fail = false
    s.receive({ type: 'command', command: c })
    expect(acks(s)).toEqual([{ type: 'ack', id: c.id }])
  })

  it('a socket that throws on send does not break the channel or the pending reconnect', () => {
    const w = setup()
    const s = w.connect()
    s.failSends = true
    s.receive({ type: 'command', command: command() })
    expect(() => w.t.fire()).not.toThrow()
    s.drop()
    expect(w.t.waits()).toEqual([RECONNECT_DELAYS_MS[0]])
  })

  it('an old socket cannot speak after a newer one opened', () => {
    const stored: RemoteCommand[] = []
    const w = setup((c) => {
      stored.push(c)
      return true
    })
    const old = w.connect()
    old.drop()
    w.t.fire()
    const fresh = w.sockets.at(-1) as Socket
    expect(fresh).not.toBe(old)
    old.receive({ type: 'command', command: command() })
    old.receive({ type: 'welcome' })
    old.drop(1001)
    expect(stored).toEqual([])
    expect(w.channel.connected()).toBe(false)
    // The old one's late close did not cancel the new connection or schedule another.
    expect(w.sockets).toHaveLength(2)
    expect(w.t.count()).toBe(0)
  })

  it('«replaced» (4409) waits the longest time, and a good welcome after that starts over', () => {
    const w = setup()
    const s = w.connect()
    s.drop(CHANNEL_REPLACED)
    expect(w.states).toEqual([true, false])
    expect(w.t.waits()).toEqual([RECONNECT_DELAYS_MS.at(-1)])
    w.t.fire()
    const next = w.sockets.at(-1) as Socket
    next.onopen?.()
    next.receive({ type: 'welcome' })
    next.drop()
    expect(w.t.waits()).toEqual([RECONNECT_DELAYS_MS[0]])
  })

  it('heartbeat: a pong that comes late (after the wait ended) does not revive the old socket', () => {
    const w = setup()
    const s = w.connect()
    const timers = w.t.waits()
    expect(timers).toContain(PONG_WITHIN_MS)
    w.t.fire()
    expect(s.closed?.code).toBe(4000)
    // «pong» and «welcome» from the dead socket are ignored; the channel stays not connected.
    s.receive('pong')
    s.receive({ type: 'welcome' })
    expect(w.channel.connected()).toBe(false)
    expect(w.t.waits()).toEqual([RECONNECT_DELAYS_MS[0]])
  })

  it('heartbeat: a pong in time keeps it alive through many rounds', () => {
    const w = setup()
    const s = w.connect()
    for (let i = 0; i < 5; i++) {
      s.receive('pong')
      expect(w.t.waits()).toEqual([PING_EVERY_MS])
      w.t.fire()
    }
    expect(s.sent.filter((x) => x === 'ping').length).toBeGreaterThanOrEqual(6)
    expect(s.closed).toBeNull()
    expect(w.channel.connected()).toBe(true)
  })

  it('a connection that fails before opening retries with a growing wait; a factory that throws too', () => {
    const t = manualTimers()
    let calls = 0
    const channel = new CloudChannel({
      url: 'https://cloud.faro.test',
      credential: () => 'c',
      onCommand: () => true,
      socket: () => {
        calls += 1
        if (calls <= 2) throw new Error('bad url')
        return new Socket()
      },
      timers: t.timers,
      random: () => 0,
    })
    channel.start()
    expect(t.waits()).toEqual([RECONNECT_DELAYS_MS[0]])
    t.fire()
    expect(t.waits()).toEqual([RECONNECT_DELAYS_MS[1]])
    t.fire()
    expect(calls).toBe(3)
    expect(t.count()).toBe(0)
  })

  it('the reconnect wait gets up to a fifth of jitter and never less than the base', () => {
    const t = manualTimers()
    const sockets: Socket[] = []
    const channel = new CloudChannel({
      url: 'https://cloud.faro.test',
      credential: () => 'c',
      onCommand: () => true,
      socket: () => {
        const s = new Socket()
        sockets.push(s)
        return s
      },
      timers: t.timers,
      random: () => 0.999,
    })
    channel.start()
    sockets[0]?.drop()
    const [wait] = t.waits()
    expect(wait).toBeGreaterThanOrEqual(RECONNECT_DELAYS_MS[0] as number)
    expect(wait).toBeLessThanOrEqual((RECONNECT_DELAYS_MS[0] as number) * 1.2)
  })

  it('restart while connected reports not connected, then connects again with a fresh failure count', () => {
    const w = setup()
    const s = w.connect()
    s.drop()
    w.t.fire()
    ;(w.sockets.at(-1) as Socket).drop()
    w.channel.restart()
    expect(w.channel.connected()).toBe(false)
    expect(w.t.count()).toBe(0)
    const n = w.sockets.length
    ;(w.sockets.at(-1) as Socket).drop()
    expect(w.sockets.length).toBe(n)
    expect(w.t.waits()).toEqual([RECONNECT_DELAYS_MS[0]])
  })
})
