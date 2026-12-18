import type { ApiEnv } from '../api'
import { HubChannel } from '../hub-channel'
import type { HubChannels } from '../hub-channel-protocol'
import { type FakeSocket, FakeState, type RuntimeResponse } from './durable-object'

// The hub channel's rooms for the API tests (task 1.11d): one real `HubChannel` per room over the
// fake Workers runtime (`stubRuntime()` must be installed first), as the Worker reaches them.

export interface Channels {
  channels: HubChannels
  /** The environment with the channels and a `waitUntil` that `settle` waits for. */
  environment: Partial<ApiEnv>
  /** The sockets each room accepted (closed ones stay in the list, with `closed` set). */
  sockets(room: string): FakeSocket[]
  state(room: string): FakeState
  object(room: string): HubChannel
  settle(): Promise<void>
  /** The runtime evicted the object: a new instance over the same sockets and storage. */
  wake(room: string): HubChannel
}

export function realChannels(): Channels {
  const states = new Map<string, FakeState>()
  const objects = new Map<string, HubChannel>()
  const pending: Promise<unknown>[] = []
  const state = (room: string) => {
    let s = states.get(room)
    if (!s) {
      s = new FakeState()
      states.set(room, s)
    }
    return s
  }
  const object = (room: string) => {
    let o = objects.get(room)
    if (!o) {
      o = new HubChannel(state(room), {})
      objects.set(room, o)
    }
    return o
  }
  const channels: HubChannels = {
    connect: async (room, request) =>
      (await object(room).fetch(request)) as unknown as RuntimeResponse as unknown as Response,
    send: (room, command, activeHubId) => object(room).send(command, activeHubId),
    status: (room, activeHubId) => object(room).status(activeHubId),
    closeHub: (room, hubId) => object(room).closeHub(hubId),
    closeOthers: (room, hubId) => object(room).closeOthers(hubId),
  }
  return {
    channels,
    environment: { channels, waitUntil: (p) => void pending.push(p) },
    sockets: (room) => states.get(room)?.sockets ?? [],
    state,
    object,
    settle: async () => {
      while (pending.length > 0) await Promise.all(pending.splice(0))
    },
    wake: (room) => {
      const o = new HubChannel(state(room), {})
      objects.set(room, o)
      return o
    },
  }
}
