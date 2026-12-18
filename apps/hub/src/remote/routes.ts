import type { Connection } from '@pos/sync'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { z } from 'zod'
import { sendError } from '../access/routes'
import type { AccessService } from '../access/service'
import type { RemoteActions } from './actions'

// The device asks for a remote authorization (task 1.11d, ADR-020): where today it asks for a
// supervisor's PIN, «Pedir autorización a distancia». The session goes in the body (never in the
// address); the device token in `Authorization: Bearer …`.

export interface RemoteRoutesOptions {
  access: AccessService
  remote: RemoteActions
}

const Id = z.string().length(26)
const Secret = z.string().min(1).max(100)

const Bodies = {
  request: z.strictObject({
    session_id: Id,
    secret: Secret,
    action: z.string().max(50),
    aggregate_id: Id,
    event_id: Id,
    fingerprint: z.string().max(64),
    summary: z.unknown(),
  }),
  one: z.strictObject({ session_id: Id, secret: Secret, id: Id }),
}

export async function remoteRoutes(app: FastifyInstance, { access, remote }: RemoteRoutesOptions) {
  const device = (req: FastifyRequest, reply: FastifyReply): Connection | null => {
    const [schema, token] = (req.headers.authorization ?? '').split(' ')
    const connection = schema === 'Bearer' && token ? access.authenticate(token) : null
    if (!connection)
      reply.code(401).send({
        error: 'invalid_token',
        message: 'Este equipo ya no tiene acceso: vuelve a entrar',
      })
    return connection
  }
  const read = <T>(schema: z.ZodType<T>, req: FastifyRequest, reply: FastifyReply): T | null => {
    const r = schema.safeParse(req.body)
    if (r.success) return r.data
    reply.code(400).send({ error: 'invalid_data', message: 'Datos con formato inesperado' })
    return null
  }

  app.post('/api/authorizations/remote', async (req, reply) => {
    const connection = device(req, reply)
    if (!connection) return reply
    const body = read(Bodies.request, req, reply)
    if (!body) return reply
    const r = remote.request(connection, {
      sessionId: body.session_id,
      secret: body.secret,
      action: body.action,
      aggregateId: body.aggregate_id,
      eventId: body.event_id,
      fingerprint: body.fingerprint,
      summary: body.summary,
    })
    if (!r.ok) return sendError(reply, r)
    return reply.code(201).send(r.state)
  })

  app.post('/api/authorizations/remote/state', async (req, reply) => {
    const connection = device(req, reply)
    if (!connection) return reply
    const body = read(Bodies.one, req, reply)
    if (!body) return reply
    const r = remote.state(connection, {
      sessionId: body.session_id,
      secret: body.secret,
      id: body.id,
    })
    if (!r.ok) return sendError(reply, r)
    return reply.code(200).send(r.state)
  })

  app.post('/api/authorizations/remote/cancel', async (req, reply) => {
    const connection = device(req, reply)
    if (!connection) return reply
    const body = read(Bodies.one, req, reply)
    if (!body) return reply
    const r = remote.cancel(connection, {
      sessionId: body.session_id,
      secret: body.secret,
      id: body.id,
    })
    if (!r.ok) return sendError(reply, r)
    return reply.code(200).send(r.state)
  })
}
