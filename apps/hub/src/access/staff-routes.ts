import {
  EditConflict,
  isValidPassword,
  PASSWORD_MIN_LENGTH,
  type StaffMemberResult,
} from '@pos/core'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { z } from 'zod'
import type { CatalogOptions } from '../catalog'
import type { ResetResult } from '../cloud/members'
import { EditRefused, OfflineError } from '../cloud/records'
import { editFailure } from '../printing/routes'
import { catalogVersion } from '../records/local'
import { forbidden } from './service'
import { blockStaffMember, editStaff, readStaff, StaffError, unblockStaffMember } from './staff'

// Staff and roles API (task 1.3b, ADR-019): only with an open session whose role has
// `manage_users`. Passwords go in the body, which Fastify does not write to the log.

const Session = { session_id: z.string().length(26), secret: z.string().min(1).max(100) }
const Id = z.string().length(26)

const Bodies = {
  read: z.strictObject(Session),
  role: z.strictObject({
    ...Session,
    /** The catalog version the screen loaded: a change made after it gives `conflict`. */
    base_version: z.int().min(0).optional(),
    role: z.strictObject({
      id: Id.optional(),
      name: z.string().max(100),
      permissions: z.array(z.string().max(50)).max(100),
      /** The permissions the screen knows: one it does not stays as the role has it. */
      known: z.array(z.string().max(50)).max(100).optional(),
      active: z.boolean().optional(),
    }),
  }),
  person: z.strictObject({
    ...Session,
    base_version: z.int().min(0).optional(),
    person: z.strictObject({
      id: Id.optional(),
      /** The id of a new person, chosen when the form opens: saving twice gives one person. */
      new_id: Id.optional(),
      name: z.string().max(100),
      role_id: Id,
      active: z.boolean().optional(),
      access: z
        .union([
          z.strictObject({ type: z.literal('pin') }),
          z.strictObject({
            type: z.literal('email'),
            email: z.string().max(254),
            password: z.string().max(200).optional(),
          }),
          // Only to keep a username from before ADR-019 (or change its password).
          z.strictObject({
            type: z.literal('password'),
            user: z.string().max(100),
            password: z.string().max(200).optional(),
          }),
        ])
        .optional(),
      regenerate_pin: z.boolean().optional(),
    }),
  }),
  reset: z.strictObject({
    ...Session,
    person_id: Id,
    password: z.string().max(200),
  }),
  block: z.strictObject({ ...Session, person_id: Id, reason: z.string().max(300) }),
  unblock: z.strictObject({ ...Session, person_id: Id }),
}

export async function staffRoutes(
  app: FastifyInstance,
  {
    db,
    restaurantId,
    access,
    onChange,
    members,
    onSessionsClosed,
    records,
    clock = () => new Date().toISOString(),
  }: CatalogOptions,
) {
  /** Who makes the change, or replies with the error. */
  const admin = <T extends z.ZodType<{ session_id: string; secret: string }>>(
    schema: T,
    req: FastifyRequest,
    reply: FastifyReply,
  ) => {
    const [type, token] = (req.headers.authorization ?? '').split(' ')
    const connection = type === 'Bearer' && token ? access.authenticate(token) : null
    if (!connection) {
      reply.code(401).send({
        error: 'invalid_token',
        message: 'Este equipo ya no tiene acceso: vuelve a entrar',
      })
      return null
    }
    const body = schema.safeParse(req.body)
    if (!body.success) {
      reply.code(400).send({ error: 'invalid_data', message: 'Datos con formato inesperado' })
      return null
    }
    const who = access.userWithPermission(
      connection,
      { sessionId: body.data.session_id, secret: body.data.secret },
      'manage_users',
    )
    if (!who.ok) {
      reply.code(forbidden(who.code) ? 403 : 401).send({ error: who.code, message: who.message })
      return null
    }
    return {
      data: body.data as z.infer<T>,
      author: { userId: who.userId, deviceId: connection.deviceId },
    }
  }

  const base = (d: { base_version?: number }) =>
    d.base_version === undefined ? {} : { baseVersion: d.base_version }

  /** Devices fetch the menu again: that is where each person's name goes. */
  const notify = () => {
    const f = db
      .prepare("SELECT value FROM counters WHERE restaurant_id = ? AND name = 'catalog'")
      .get(restaurantId)
    onChange?.(Number(f?.value ?? 0))
  }

  const withErrors = async (reply: FastifyReply, job: () => unknown) => {
    try {
      const r = await job()
      notify()
      return reply.code(200).send(r)
    } catch (e) {
      if (e instanceof StaffError)
        return reply.code(400).send({ error: 'invalid_data', message: e.message })
      if (e instanceof EditConflict)
        return reply.code(409).send({ error: 'conflict', message: e.message })
      if (e instanceof OfflineError || e instanceof EditRefused) {
        const failure = editFailure(e)
        return reply.code(failure.status).send(failure.body)
      }
      throw e
    }
  }

  app.post('/api/staff/read', async (req, reply) => {
    if (!admin(Bodies.read, req, reply)) return reply
    // With the version this screen loaded: a save with it is a conflict if someone saved first.
    return { ...readStaff(db, restaurantId, access), version: catalogVersion(db, restaurantId) }
  })

  app.post('/api/staff/roles', async (req, reply) => {
    const a = admin(Bodies.role, req, reply)
    if (!a) return reply
    return withErrors(reply, async () => {
      const r = await editStaff<{ id: string }>(
        db,
        restaurantId,
        access,
        'staff.role',
        { ...a.data.role, permissions: [...a.data.role.permissions] },
        a.author,
        clock(),
        base(a.data),
        records,
      )
      if (r.sessionIds.length > 0) onSessionsClosed?.(r.sessionIds)
      return { id: r.result.id }
    })
  })

  app.post('/api/staff/people', async (req, reply) => {
    const first = admin(Bodies.person, req, reply)
    if (!first) return reply
    // A new PIN or password costs scrypt: computed off the event loop, only for someone allowed.
    const secrets = await access.prepareEditSecrets(first.data.person)
    // Meanwhile another admin may have taken their permission away: checked again, and from here
    // to the edit nothing else runs (as before, when nothing was awaited in between).
    const a = admin(Bodies.person, req, reply)
    if (!a) return reply
    const p = a.data.person
    return withErrors(reply, async () => {
      const { result, sessionIds } = await editStaff<StaffMemberResult>(
        db,
        restaurantId,
        access,
        'staff.person',
        {
          ...(p.id !== undefined ? { id: p.id } : {}),
          ...(p.new_id !== undefined ? { new_id: p.new_id } : {}),
          name: p.name,
          role_id: p.role_id,
          ...(p.active !== undefined ? { active: p.active } : {}),
          ...(p.access !== undefined ? { access: p.access } : {}),
          ...(p.regenerate_pin !== undefined ? { regenerate_pin: p.regenerate_pin } : {}),
        },
        a.author,
        clock(),
        base(a.data),
        records,
        secrets,
      )
      if (sessionIds.length > 0) onSessionsClosed?.(sessionIds)
      // A new person saved again (the same form, twice) is the one already saved: no PIN again.
      return result.repeated
        ? { id: result.userId, pin: null, repeated: true }
        : { id: result.userId, pin: result.pin }
    })
  })

  // Block and unblock a person (task 1.11d, ADR-020): their sessions close now and they do not
  // sign in, with a PIN or with their email, until unblocked. The reason is required.
  app.post('/api/staff/people/block', async (req, reply) => {
    const a = admin(Bodies.block, req, reply)
    if (!a) return reply
    return withErrors(reply, () => {
      const r = blockStaffMember(
        db,
        restaurantId,
        a.data.person_id,
        a.data.reason,
        a.author,
        clock(),
      )
      onSessionsClosed?.(r.sessionIds)
      return { closed_sessions: r.sessionIds.length }
    })
  })

  app.post('/api/staff/people/unblock', async (req, reply) => {
    const a = admin(Bodies.unblock, req, reply)
    if (!a) return reply
    return withErrors(reply, () => {
      unblockStaffMember(db, restaurantId, a.data.person_id, a.author, clock())
      return {}
    })
  })

  // A temporary password for whoever forgot theirs (ADR-019). With internet it is their Faro
  // password from now on (only if their account is in no other restaurant); without it, it works
  // only on this PC until the cloud is reachable again.
  app.post('/api/staff/people/password', async (req, reply) => {
    const a = admin(Bodies.reset, req, reply)
    if (!a) return reply
    const person = db
      .prepare('SELECT 1 FROM users WHERE restaurant_id = ? AND id = ? AND screen = 0')
      .get(restaurantId, a.data.person_id)
    if (!person || access.emailOf(a.data.person_id) === null)
      return reply
        .code(400)
        .send({ error: 'invalid_data', message: 'Esa persona no entra con correo' })
    if (!isValidPassword(a.data.password))
      return reply.code(400).send({
        error: 'invalid_data',
        message: `La contraseña debe tener al menos ${PASSWORD_MIN_LENGTH} caracteres`,
      })
    // Checked again right before changing anything (Codex, closing of phase 1): hashing takes
    // time, and meanwhile the admin's session or permission may be gone.
    const stillAdmin = () => {
      const connection = access.authenticate(
        (req.headers.authorization ?? '').replace(/^Bearer /, ''),
      )
      return (
        connection !== null &&
        access.userWithPermission(
          connection,
          { sessionId: a.data.session_id, secret: a.data.secret },
          'manage_users',
        ).ok
      )
    }
    const r = members
      ? await members.resetPassword(a.data.person_id, a.data.password, stillAdmin)
      : await access.prehashed([a.data.password], () =>
          stillAdmin()
            ? localReset(a.data.person_id, a.data.password)
            : ({
                ok: false,
                status: 403,
                code: 'no_permission',
                message:
                  'Tu sesión o tu permiso para cambiar contraseñas ya no está: vuelve a intentarlo',
              } as const),
        )
    if (!r.ok) return reply.code(r.status).send({ error: r.code, message: r.message })
    notify()
    return reply.code(200).send({ scope: r.scope })
  })

  /** Without the cloud connected: only for this PC (or, before it went up, the same temporary). */
  const localReset = (userId: string, password: string): ResetResult => {
    if (access.accountOf(userId).link === 'pending') {
      access.setEmail(userId, access.emailOf(userId) as string, password)
      return { ok: true, scope: 'faro' }
    }
    access.setLocalOverride(userId, password)
    return { ok: true, scope: 'this_pc' }
  }
}
