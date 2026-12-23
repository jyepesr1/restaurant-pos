import type { NewEvent, OrderEvent, OrderState, TipDays } from '@pos/core'
import {
  type CloudStatus,
  DeviceMessage,
  type DeviceType,
  type EventResult,
  type HubMessage,
  type PrinterStatus,
} from '../protocol'
import type { Connection, HubSync } from './hub'

/** Validates a device's token (task 0.7). `null` if it is not valid. */
export type Authenticator = (token: string) => Connection | null

interface Participant {
  connection: Connection | null
  send: (message: HubMessage) => void
}

/**
 * The open connections with the hub: translates messages into `HubSync` calls and broadcasts each
 * accepted event to every connected device (including the one that sent it, which discards it
 * by id).
 */
export class FloorSync {
  private readonly hub: HubSync
  private readonly authenticate: Authenticator
  private readonly participants = new Set<Participant>()
  /** Latest known printer status: told to each device that connects. */
  private printers: PrinterStatus[] = []
  /** Latest known status of the upload to the cloud (task 1.11), likewise. */
  private cloud: CloudStatus | null = null

  constructor(hub: HubSync, authenticate: Authenticator) {
    this.hub = hub
    this.authenticate = authenticate
  }

  /** Opens a connection. Returns how to hand it the device's messages and how to close it. */
  connect(send: (message: HubMessage) => void): {
    receive: (raw: unknown) => void
    close: () => void
  } {
    const participant: Participant = { connection: null, send }
    this.participants.add(participant)
    return {
      receive: (raw) => this.receive(participant, raw),
      close: () => this.participants.delete(participant),
    }
  }

  /**
   * A device changed type (closing of phase 1): its open connections receive what the new type
   * sees from the next event on. One that becomes a register pulls the rest from 0 by itself.
   */
  deviceTypeChanged(deviceId: string, type: DeviceType) {
    for (const p of this.participants)
      if (p.connection?.deviceId === deviceId) p.connection = { ...p.connection, type }
  }

  /**
   * A device was revoked: its open connections stop receiving the floor right away and it is
   * notified. It can still deliver whatever it has pending (it goes to quarantine).
   */
  revoke(deviceId: string, revokedAt: string) {
    for (const p of this.participants) {
      if (p.connection?.deviceId !== deviceId) continue
      p.connection = { ...p.connection, revokedAt }
      try {
        p.send({
          type: 'error',
          code: 'revoked_token',
          message: 'Este equipo fue retirado del restaurante',
        })
      } catch {
        this.participants.delete(p)
      }
    }
  }

  /** Whether the table has an open order. */
  hasOpenOrder(tableId: string): boolean {
    return this.hub.hasOpenOrder(tableId)
  }

  /** Heartbeat for all connections (docs/SYNC.md: every 5 s). */
  beat() {
    for (const p of this.participants) if (p.connection) p.send({ type: 'heartbeat' })
  }

  /**
   * The catalog was edited: connected devices fetch it again
   * (docs/SYNC.md#catálogo-y-configuración).
   */
  notifyCatalog(version: number) {
    for (const p of this.participants)
      if (p.connection && !p.connection.revokedAt) p.send({ type: 'catalog', version })
  }

  /** The status of a ticket printer changed (ADR-015): all connected devices see it. */
  notifyPrinters(printers: PrinterStatus[]) {
    this.printers = printers
    for (const p of this.participants)
      if (p.connection && !p.connection.revokedAt) this.safeSend(p, { type: 'printers', printers })
  }

  /** The upload to the cloud changed (task 1.11): all connected devices see it. */
  notifyCloud(cloud: CloudStatus) {
    this.cloud = cloud
    for (const p of this.participants)
      if (p.connection && !p.connection.revokedAt) this.safeSend(p, { type: 'cloud', cloud })
  }

  /**
   * Events the hub itself creates for someone acting from outside the local network (the owner's
   * panel, task 1.11d): they go through the same checks as a device's (`receiveBatch`) and every
   * connected device sees the accepted ones.
   */
  submit(connection: Connection, events: readonly unknown[]): EventResult[] {
    const { results, acceptedEvents } = this.hub.receiveBatch(connection, events)
    this.broadcast(acceptedEvents)
    return results
  }

  /**
   * A sensitive action the hub did for someone (`ActionAudited`): saved like any event and every
   * connected device sees it.
   */
  audit(event: NewEvent): OrderEvent {
    const saved = this.hub.recordAudit(event)
    this.broadcast([saved])
    return saved
  }

  /** The tip pool's balance now (DINERO.md#fondo-de-propinas). */
  tipPool(): number {
    return this.hub.tipPool()
  }

  /** What each business day still has to pay out of the tip pool. */
  tipPoolDays(): TipDays {
    return this.hub.tipPoolDays()
  }

  /** The order as the hub has it now (task 1.11d: a remote request is described from it). */
  order(id: string): OrderState | null {
    return this.hub.order(id)
  }

  /** Sessions were closed: the devices that have one of them leave it now (task 1.11d). */
  closeSessions(sessionIds: readonly string[]) {
    if (sessionIds.length === 0) return
    for (const p of this.participants)
      if (p.connection && !p.connection.revokedAt)
        this.safeSend(p, { type: 'sessions_closed', session_ids: [...sessionIds] })
  }

  /** A remote authorization changed: only the device that asked for it hears it. */
  notifyAuthorization(deviceId: string, id: string, status: string) {
    for (const p of this.participants)
      if (p.connection?.deviceId === deviceId && !p.connection.revokedAt)
        this.safeSend(p, { type: 'remote_authorization', id, status })
  }

  private broadcast(acceptedEvents: readonly OrderEvent[]) {
    for (const event of acceptedEvents) {
      // `previous_until` depends on what each type sees: worked out once per type and event.
      const previous = new Map<DeviceType, number>()
      for (const other of this.participants) {
        const c = other.connection
        if (!c || c.revokedAt || !this.hub.sees(c.type, event)) continue
        try {
          let before = previous.get(c.type)
          if (before === undefined) {
            before = this.hub.previousUntil(event, c.type)
            previous.set(c.type, before)
          }
          other.send(this.hub.fresh(event, c.deviceId, c.type, before))
        } catch {
          // A broken connection must not leave the others without the event; it will catch up.
          this.participants.delete(other)
        }
      }
    }
  }

  private safeSend(participant: Participant, message: HubMessage) {
    try {
      participant.send(message)
    } catch {
      this.participants.delete(participant)
    }
  }

  private receive(participant: Participant, raw: unknown) {
    const parsed = DeviceMessage.safeParse(raw)
    if (!parsed.success) {
      participant.send({
        type: 'error',
        code: 'invalid_message',
        message: 'Mensaje con formato inesperado',
      })
      return
    }
    const message = parsed.data

    if (message.type === 'hello') {
      const connection = this.authenticate(message.token)
      if (!connection) {
        participant.send({
          type: 'error',
          code: 'invalid_token',
          message: 'Este equipo ya no tiene acceso al restaurante: hay que entrar otra vez',
        })
        return
      }
      participant.connection = connection
      participant.send(this.hub.welcomeMessage())
      if (this.printers.length > 0 && !connection.revokedAt)
        participant.send({ type: 'printers', printers: this.printers })
      if (this.cloud && !connection.revokedAt)
        participant.send({ type: 'cloud', cloud: this.cloud })
      return
    }
    if (message.type === 'ping') {
      participant.send({ type: 'pong', stamp: message.stamp })
      return
    }
    const connection = participant.connection
    if (!connection) {
      participant.send({
        type: 'error',
        code: 'invalid_token',
        message: 'Primero hay que saludar',
      })
      return
    }

    if (message.type === 'pull') {
      // A revoked device can deliver whatever it has pending (it goes to quarantine), but it no
      // longer reads anything from the floor.
      if (connection.revokedAt) {
        participant.send({
          type: 'error',
          code: 'revoked_token',
          message: 'Este equipo fue retirado del restaurante',
        })
        return
      }
      participant.send(this.hub.pull(message.from, connection.type, connection.deviceId))
      return
    }

    const { results, acceptedEvents } = this.hub.receiveBatch(
      connection,
      message.events,
      new Set(message.resent),
    )
    participant.send({ type: 'result', batch_id: message.batch_id, results })
    this.broadcast(acceptedEvents)
  }
}
