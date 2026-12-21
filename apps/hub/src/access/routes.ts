import type { Connection } from '@pos/sync'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { z } from 'zod'
import type { MembersCloud } from '../cloud/members'
import type { AccessCode, AccessError, AccessService } from './service'

// Hub access API. The device token goes in `Authorization: Bearer …`. Fastify does not log
// request bodies: neither the PIN nor the password is written anywhere.

export interface AccessRoutesOptions {
  access: AccessService
  /** The people's Faro accounts in the cloud (ADR-019); without it, only what this PC has. */
  members?: MembersCloud
  /** After a device changes what it is (a screen that stops being one): the others are told. */
  onDevicesChange?: () => void
}

const STATUS: Record<AccessCode, number> = {
  wrong_pin: 401,
  invalid_credentials: 401,
  invalid_session: 401,
  unpaired_device: 401,
  invalid_code: 400,
  invalid_data: 400,
  wait: 429,
  no_permission: 403,
  self_authorization: 403,
  revoked_device: 403,
  must_change_password: 403,
  already_authorized: 409,
  blocked: 403,
  not_pending: 409,
  offline: 503,
}

const Id = z.string().length(26)
const Pin = z.string().max(20)
const Secret = z.string().min(1).max(100)

const Bodies = {
  confirm: z.strictObject({ session_id: Id, secret: Secret, password: z.string().max(200) }),
  pairing: z.strictObject({
    session_id: Id,
    secret: Secret,
    name: z.string().max(100),
    type: z.string().max(20),
  }),
  pair: z.strictObject({ code: z.string().max(20) }),
  session: z.strictObject({ pin: Pin }),
  signIn: z.union([
    z.strictObject({ pin: Pin }),
    z.strictObject({ email: z.string().max(254), password: z.string().max(200) }),
    // Only while someone from before ADR-019 still has a username (the hub decides).
    z.strictObject({ user: z.string().max(100), password: z.string().max(200) }),
  ]),
  leaveScreen: z.strictObject({ email: z.string().max(254), password: z.string().max(200) }),
  close: z.strictObject({ session_id: Id, secret: Secret }),
  closeLater: z.strictObject({ session_id: Id, proof: z.string().regex(/^[0-9a-f]{64}$/) }),
  authorization: z.strictObject({
    session_id: Id,
    secret: Secret,
    pin: Pin,
    action: z.string().max(50),
    aggregate_id: Id,
    event_id: Id,
    fingerprint: z.string().max(64),
  }),
  revoke: z.strictObject({ session_id: Id, secret: Secret }),
  password: z.strictObject({
    session_id: Id,
    secret: Secret,
    current: z.string().max(200),
    password: z.string().max(200),
  }),
}

export function sendError(reply: FastifyReply, e: AccessError) {
  if (e.waitMs) reply.header('retry-after', Math.ceil(e.waitMs / 1000))
  return reply.code(STATUS[e.code]).send({
    error: e.code,
    message: e.message,
    ...(e.waitMs ? { wait_ms: e.waitMs } : {}),
  })
}

function read<T>(schema: z.ZodType<T>, req: FastifyRequest, reply: FastifyReply): T | null {
  const r = schema.safeParse(req.body)
  if (r.success) return r.data
  reply.code(400).send({ error: 'invalid_data', message: 'Datos con formato inesperado' })
  return null
}

export async function accessRoutes(
  app: FastifyInstance,
  { access, members, onDevicesChange }: AccessRoutesOptions,
) {
  const fromToken = (req: FastifyRequest): Connection | null => {
    const [schema, token] = (req.headers.authorization ?? '').split(' ')
    return schema === 'Bearer' && token ? access.authenticate(token) : null
  }

  /** The token's device, or replies 401. */
  const device = (req: FastifyRequest, reply: FastifyReply): Connection | null => {
    const connection = fromToken(req)
    if (!connection)
      reply.code(401).send({
        error: 'invalid_token',
        message: 'Este equipo ya no tiene acceso: vuelve a entrar',
      })
    return connection
  }

  app.post('/api/pairings', async (req, reply) => {
    const body = read(Bodies.pairing, req, reply)
    if (!body) return reply
    // Since ADR-013 phones and the register sign in without pairing (`/api/sign-in`): this remains
    // only for the kitchen screen (task 1.4), approved from a device that is already registered.
    const connection = device(req, reply)
    if (!connection) return reply
    if (body.type !== 'kds')
      return reply.code(400).send({
        error: 'invalid_data',
        message: 'Celulares y cajas no se emparejan: entran con PIN o con correo y contraseña',
      })
    const r = access.createPairing(
      { sessionId: body.session_id, secret: body.secret, name: body.name, type: body.type },
      connection,
    )
    if (!r.ok) return sendError(reply, r)
    return reply.code(201).send({ code: r.code, expires_at: r.expiresAt })
  })

  app.post('/api/pair', async (req, reply) => {
    const body = read(Bodies.pair, req, reply)
    if (!body) return reply
    const r = access.pair(body.code, req.ip)
    if (!r.ok) return sendError(reply, r)
    return reply
      .code(201)
      .send({ device_id: r.deviceId, token: r.token, name: r.name, type: r.type })
  })

  // Sign in from any browser on the network (ADR-013). Without a token, on success the hub
  // registers the browser as a device and returns its token, which is shown only this once.
  // «Dejar de ser pantalla» from the kitchen tablet itself (closing of phase 1): whoever manages the
  // devices signs in there with email and password, and it becomes a register or a phone again.
  app.post('/api/screens/leave', async (req, reply) => {
    const connection = device(req, reply)
    if (!connection) return reply
    const body = read(Bodies.leaveScreen, req, reply)
    if (!body) return reply
    const r = await access.signInAsync(body, connection, req.ip, { leaveScreen: true })
    if (!r.ok && r.code === 'invalid_credentials' && members)
      void members.refresh(body.email, body.password).catch(() => false)
    if (!r.ok) return sendError(reply, r)
    onDevicesChange?.()
    return reply.code(201).send({
      device: null,
      type: r.type,
      session_id: r.sessionId,
      secret: r.secret,
      user: r.user,
      permissions: r.permissions,
      must_change_password: r.mustChangePassword,
      needs_confirmation: r.needsConfirmation,
    })
  })

  app.post('/api/sign-in', async (req, reply) => {
    const authorization = req.headers.authorization
    const connection = authorization ? device(req, reply) : null
    if (authorization && !connection) return reply
    const body = read(Bodies.signIn, req, reply)
    if (!body) return reply
    const r = await access.signInAsync(body, connection, req.ip)
    // Not what this PC has: maybe the password changed in Faro, or it is the person's first sign-in
    // with their Faro password (ADR-019). The cloud is asked in the background, without waiting:
    // every failure answers the same and in the same time, so nobody learns which emails exist
    // here. If the cloud brings something, the next try gets in.
    if (!r.ok && r.code === 'invalid_credentials' && 'email' in body && members)
      void members.refresh(body.email, body.password).catch(() => false)
    if (!r.ok) return sendError(reply, r)
    return reply.code(201).send({
      device: r.device && {
        device_id: r.device.deviceId,
        token: r.device.token,
        name: r.device.name,
        type: r.device.type,
      },
      type: r.type,
      session_id: r.sessionId,
      secret: r.secret,
      user: r.user,
      permissions: r.permissions,
      must_change_password: r.mustChangePassword,
      needs_confirmation: r.needsConfirmation,
    })
  })

  app.post('/api/sessions', async (req, reply) => {
    const connection = device(req, reply)
    if (!connection) return reply
    const body = read(Bodies.session, req, reply)
    if (!body) return reply
    const r = await access.startSessionAsync(connection, body.pin)
    if (!r.ok) return sendError(reply, r)
    return reply.code(201).send({
      session_id: r.sessionId,
      secret: r.secret,
      user: r.user,
      permissions: r.permissions,
    })
  })

  // A session closed on the device without connection (closing of phase 1): the device forgot
  // its secret and proves it with the SHA-256 the hub keeps, which only closes it.
  app.post('/api/sessions/close-later', async (req, reply) => {
    const connection = device(req, reply)
    if (!connection) return reply
    const body = read(Bodies.closeLater, req, reply)
    if (!body) return reply
    const r = access.closeSessionLater(connection, {
      sessionId: body.session_id,
      proof: body.proof,
    })
    if (!r.ok) return sendError(reply, r)
    return reply.code(204).send()
  })

  app.post('/api/sessions/close', async (req, reply) => {
    const connection = device(req, reply)
    if (!connection) return reply
    const body = read(Bodies.close, req, reply)
    if (!body) return reply
    const r = access.closeSession(connection, {
      sessionId: body.session_id,
      secret: body.secret,
    })
    if (!r.ok) return sendError(reply, r)
    return reply.code(204).send()
  })

  // The device asks, on reconnecting, whether its session is still open (task 1.11d).
  app.post('/api/sessions/check', async (req, reply) => {
    const connection = device(req, reply)
    if (!connection) return reply
    const body = read(Bodies.close, req, reply)
    if (!body) return reply
    const r = access.checkSession(connection, { sessionId: body.session_id, secret: body.secret })
    if (!r.ok) return sendError(reply, r)
    // The permissions now (closing of phase 1): a role changed while the person works reaches
    // their screen without signing in again.
    return { permissions: access.permissionsOf(r.userId) }
  })

  app.post('/api/authorizations', async (req, reply) => {
    const connection = device(req, reply)
    if (!connection) return reply
    const c = read(Bodies.authorization, req, reply)
    if (!c) return reply
    const r = await access.authorizeAsync(connection, {
      sessionId: c.session_id,
      secret: c.secret,
      pin: c.pin,
      action: c.action,
      aggregateId: c.aggregate_id,
      eventId: c.event_id,
      fingerprint: c.fingerprint,
    })
    if (!r.ok) return sendError(reply, r)
    return reply.code(201).send({ authorization_id: r.authorizationId, supervisor: r.supervisor })
  })

  // «Mi cuenta → Cambiar contraseña» (ADR-019): the Faro password changes in the cloud, and from
  // then on it is the one that works here too. It needs internet; a password that lives only on
  // this PC (a username from before, or an account that has not gone up) changes here.
  app.post('/api/account/password', async (req, reply) => {
    const connection = device(req, reply)
    if (!connection) return reply
    const body = read(Bodies.password, req, reply)
    if (!body) return reply
    const who = access.sessionUser(connection, {
      sessionId: body.session_id,
      secret: body.secret,
    })
    if (!who.ok) return sendError(reply, who)
    const local =
      access.emailOf(who.userId) === null ||
      (!members && access.accountOf(who.userId).link === 'pending')
    if (local) {
      const r = await access.changeLocalPasswordAsync(
        who.userId,
        body.current,
        body.password,
        body.session_id,
        { connection, sessionId: body.session_id, secret: body.secret },
      )
      if (!r.ok) return sendError(reply, r)
      return reply.code(204).send()
    }
    if (!members)
      return reply.code(503).send({
        error: 'offline',
        message:
          'Este PC de caja no está conectado a la nube: tu contraseña se cambia desde el panel.',
      })
    const r = await members.changePassword({
      userId: who.userId,
      current: body.current,
      password: body.password,
      sessionId: body.session_id,
    })
    if (!r.ok) return reply.code(r.status).send({ error: r.code, message: r.message })
    return reply.code(204).send()
  })

  // Whoever must still confirm their Faro account (ADR-019: the email already had one) and came in
  // with the temporary password of this PC links it here with their Faro password. Needs internet.
  app.post('/api/account/confirm', async (req, reply) => {
    const connection = device(req, reply)
    if (!connection) return reply
    const body = read(Bodies.confirm, req, reply)
    if (!body) return reply
    const who = access.sessionUser(connection, {
      sessionId: body.session_id,
      secret: body.secret,
    })
    if (!who.ok) return sendError(reply, who)
    if (access.accountOf(who.userId).link !== 'needs_confirmation')
      return reply
        .code(400)
        .send({ error: 'invalid_data', message: 'Tu cuenta de Faro ya está ligada' })
    if (!members)
      return reply.code(503).send({
        error: 'offline',
        message: 'Este PC de caja no está conectado a la nube: sigue con la contraseña temporal.',
      })
    const r = await members.confirmAccount({
      userId: who.userId,
      password: body.password,
      sessionId: body.session_id,
    })
    if (!r.ok) {
      if (r.waitMs) reply.header('retry-after', Math.ceil(r.waitMs / 1000))
      return reply.code(r.status).send({ error: r.code, message: r.message })
    }
    return reply.code(200).send({ must_change_password: r.mustChange })
  })

  app.post<{ Params: { id: string } }>('/api/devices/:id/revoke', async (req, reply) => {
    const connection = device(req, reply)
    if (!connection) return reply
    const body = read(Bodies.revoke, req, reply)
    if (!body) return reply
    const r = access.revokeDevice(connection, {
      sessionId: body.session_id,
      secret: body.secret,
      deviceId: req.params.id,
    })
    if (!r.ok) return sendError(reply, r)
    return reply.send({ revoked_at: r.revokedAt })
  })
}
