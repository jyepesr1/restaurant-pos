import { existsSync } from 'node:fs'
import fastifyStatic from '@fastify/static'
import Fastify, { type FastifyInstance, type FastifyReply } from 'fastify'
import { z } from 'zod'
import {
  type Choice,
  type Installed,
  type InstallOptions,
  install,
  readPending,
  resume,
  type SetupCloud,
  SetupError,
  type SignedIn,
} from './install'

// The hub before it has a restaurant (task 1.12): it serves the app, which shows the installation
// screen, and only the routes to install from the cloud. Only from this same PC: whoever installs
// the register sits at it (a phone on the network sees that it is not ready yet).

export interface SetupServerOptions extends InstallOptions {
  cloud: SetupCloud
  /** Folder with the built app. */
  appDir?: string
  /** Called once the hub has its restaurant: the hub starts serving normally. */
  onInstalled: (installed: Installed) => void
  isLocal?: (ip: string) => boolean
  logger?: boolean
}

const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1'])

const SignIn = z.strictObject({
  email: z.string().trim().min(3).max(254),
  password: z.string().min(1).max(200),
})
const NewPassword = z.strictObject({ password: z.string().min(1).max(200) })
const Install = z.strictObject({
  restaurant_id: z.string().length(26),
  location_id: z.string().length(26).nullable(),
  location_name: z.string().trim().max(60).optional(),
  replace: z.boolean().default(false),
})

const ONLY_HERE =
  'Instala Faro desde el PC de caja: abre Faro con el ícono del escritorio de ese PC y entra con tu correo.'

/** Whether the Host header names this PC (`localhost`, `127.0.0.1` or `[::1]`, with any port). */
export const localHost = (host: string | undefined) =>
  host !== undefined && /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(host)

export function createSetupServer(o: SetupServerOptions): FastifyInstance {
  const app = Fastify({ logger: o.logger ?? false })
  const isLocal = o.isLocal ?? ((ip: string) => LOOPBACK.has(ip))
  // Who signed in on this PC: the cloud's ticket never goes to the browser.
  let session: SignedIn | null = null
  let busy = false
  let installed: Installed | null = null

  const fail = (reply: FastifyReply, error: unknown) => {
    if (error instanceof SetupError) {
      // The ticket expired: they have to sign in again.
      if (error.code === 'invalid_ticket') session = null
      return reply
        .code(error.status)
        .send({ error: error.code, message: error.message, ...error.extra })
    }
    app.log.error(error)
    return reply
      .code(500)
      .send({ error: 'internal', message: 'Algo falló al instalar. Vuelve a intentar.' })
  }

  const signedIn = (s: SignedIn) => ({
    account: s.account,
    must_change_password: s.must_change_password,
    restaurants: s.restaurants,
  })

  app.get('/api/setup', async (req) => {
    const pending = readPending(o.dataDir)
    return {
      state: installed ? 'installed' : 'setup',
      local: isLocal(req.ip),
      // `sign_in`: it was cut while registering, so it goes on after signing in again.
      pending: pending
        ? { restaurant: pending.restaurant.name, sign_in: pending.stage === 'claim' }
        : null,
      session: session && isLocal(req.ip) ? signedIn(session) : null,
    }
  })

  app.addHook('onRequest', async (req, reply) => {
    const route = req.url.split('?')[0] ?? ''
    if (route === '/api/setup' || !route.startsWith('/api/')) return
    if (route.startsWith('/api/setup/')) {
      // From this PC only, and from a page of this PC: a web page opened here that points its own
      // name at 127.0.0.1 (DNS rebinding) carries another Host and does not get in.
      if (!isLocal(req.ip) || !localHost(req.headers.host))
        return reply.code(403).send({ error: 'only_here', message: ONLY_HERE })
      return
    }
    // Everything else waits for the installation.
    if (route !== '/api/health')
      return reply.code(503).send({
        error: 'setup_required',
        message: 'Este PC de caja todavía no está instalado.',
      })
  })

  // Faro's support number, for the screens that say «avisa a Faro»: asked once it is needed, and
  // kept once the cloud says it (an unset one is asked again next time).
  let support: string | null = null
  app.get('/api/setup/support', async () => {
    support ??= await o.cloud.support()
    return { whatsapp: support }
  })

  app.post('/api/setup/sign-in', async (req, reply) => {
    const data = SignIn.safeParse(req.body)
    if (!data.success)
      return reply
        .code(400)
        .send({ error: 'invalid_data', message: 'Escribe tu correo y tu contraseña.' })
    try {
      session = await o.cloud.signIn(data.data.email, data.data.password)
      return signedIn(session)
    } catch (error) {
      return fail(reply, error)
    }
  })

  app.post('/api/setup/password', async (req, reply) => {
    const data = NewPassword.safeParse(req.body)
    if (!data.success || !session)
      return reply
        .code(session ? 400 : 401)
        .send(
          session
            ? { error: 'invalid_data', message: 'Escribe la contraseña nueva.' }
            : { error: 'invalid_ticket', message: 'Vuelve a entrar con tu correo.' },
        )
    try {
      session = await o.cloud.changePassword(session.ticket, data.data.password)
      return signedIn(session)
    } catch (error) {
      return fail(reply, error)
    }
  })

  const finish = (result: Installed) => {
    installed = result
    session = null
    // After the answer has left: the normal hub takes the port.
    setImmediate(() => o.onInstalled(result))
    return result
  }

  app.post('/api/setup/install', async (req, reply) => {
    const data = Install.safeParse(req.body)
    if (!data.success)
      return reply
        .code(400)
        .send({ error: 'invalid_data', message: 'Elige el restaurante y la sede.' })
    if (!session)
      return reply.code(401).send({
        error: 'invalid_ticket',
        message: 'La sesión venció. Vuelve a entrar con tu correo.',
      })
    if (session.must_change_password)
      return reply
        .code(409)
        .send({ error: 'must_change_password', message: 'Primero cambia tu contraseña.' })
    if (busy || installed)
      return reply.code(409).send({ error: 'busy', message: 'La instalación ya está en curso.' })
    busy = true
    const choice: Choice = {
      restaurantId: data.data.restaurant_id,
      locationId: data.data.location_id,
      locationName: data.data.location_name,
      replace: data.data.replace,
      restaurantName: session.restaurants.find((r) => r.id === data.data.restaurant_id)?.name,
    }
    try {
      return finish(await install(o, session.ticket, choice))
    } catch (error) {
      return fail(reply, error)
    } finally {
      busy = false
    }
  })

  app.post('/api/setup/resume', async (_req, reply) => {
    if (busy || installed)
      return reply.code(409).send({ error: 'busy', message: 'La instalación ya está en curso.' })
    if (session?.must_change_password)
      return reply
        .code(409)
        .send({ error: 'must_change_password', message: 'Primero cambia tu contraseña.' })
    busy = true
    try {
      return finish(await resume(o, session?.ticket))
    } catch (error) {
      return fail(reply, error)
    } finally {
      busy = false
    }
  })

  app.get('/api/health', { logLevel: 'silent' }, async () => ({
    status: 'setup',
    service: 'hub',
    time: new Date().toISOString(),
  }))

  if (o.appDir && existsSync(o.appDir)) {
    app.register(fastifyStatic, { root: o.appDir })
    app.setNotFoundHandler((req, reply) => {
      const route = req.url.split('?')[0] ?? ''
      const isFile = /\.[a-z0-9]+$/i.test(route)
      if ((req.method === 'GET' || req.method === 'HEAD') && !route.startsWith('/api') && !isFile)
        return reply.sendFile('index.html')
      return reply.code(404).send({ error: 'No encontrado' })
    })
  }
  return app
}
