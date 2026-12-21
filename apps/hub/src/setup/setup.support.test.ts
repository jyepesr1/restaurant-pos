import { createWorld, type World } from '@pos/cloud/testing'
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import { admin, cleanFolders, Net, newPc } from './testing'

// The installation screens show «Escribir a Faro por WhatsApp» where they say «avísale a Faro»
// (closing of phase 1): this PC asks the cloud for the number when the screen needs it.

let world: World
beforeAll(async () => {
  world = await createWorld()
})
afterEach(cleanFolders)

describe('Faro’s number while installing', () => {
  it('is null until Faro sets it; once said, it is kept without asking again', async () => {
    const net = new Net(world)
    const pc = newPc(net)
    await admin(world, '/v1/admin/support', { whatsapp: null })
    expect((await pc.call('GET', '/api/setup/support')).body).toEqual({ whatsapp: null })
    await admin(world, '/v1/admin/support', { whatsapp: '+57 300 123 4567' })
    expect((await pc.call('GET', '/api/setup/support')).body).toEqual({ whatsapp: '573001234567' })
    const asked = net.calls.length
    expect((await pc.call('GET', '/api/setup/support')).body).toEqual({ whatsapp: '573001234567' })
    expect(net.calls.length).toBe(asked)
  })

  it('without internet it answers null, and asks again later', async () => {
    const net = new Net(world)
    const pc = newPc(net)
    await admin(world, '/v1/admin/support', { whatsapp: '573001234567' })
    net.up = false
    expect((await pc.call('GET', '/api/setup/support')).body).toEqual({ whatsapp: null })
    net.up = true
    expect((await pc.call('GET', '/api/setup/support')).body).toEqual({ whatsapp: '573001234567' })
  })

  it('only from this PC', async () => {
    const pc = newPc(new Net(world))
    const r = await pc.call('GET', '/api/setup/support', undefined, '10.0.0.5')
    expect(r.status).toBe(403)
  })
})
