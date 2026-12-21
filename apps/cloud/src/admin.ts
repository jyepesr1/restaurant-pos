import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { openDatabase } from '@pos/db/node'
import { secret } from './console'

// `pnpm --filter @pos/cloud admin <command>`: what the Faro admin does in the cloud (task 1.10).
// Reads the restaurant from this machine's hub database (with the hub stopped) so it gets the
// same id in the cloud.
//
//   restaurant [slug] creates this hub's restaurant in the cloud, with the short name the panel
//                     asks for (by default from its name: `La Spritzzería` → `la-spritzzeria`)
//   new-restaurant "<name>" [slug]
//                     creates a restaurant with no hub yet (task 1.12): its first register PC is
//                     installed by signing in with the account
//   account <email> "<name>" [restaurant_id]
//                     creates the account of whoever administers the restaurant (this hub's if no
//                     id is given) and shows its temporary password once; an email that already has
//                     an account only gets the restaurant
//   reset-password <email>
//                     a new temporary password for whoever forgot theirs (shown once)
//   code             gives a code to register the register PC (single use, 24 hours)
//   revoke <hub>     voids a register PC's credential
//   rebuild-reports [restaurant_id]
//                     computes again every business day's report summary of the restaurant (this
//                     hub's if no id is given; task 1.11c-3)
//   support-whatsapp <number|none>
//                     Faro's WhatsApp number for «Escribir a Faro por WhatsApp» on every screen that
//                     says «avisa a Faro» (with the country code: +57 300 123 4567); `none` removes it
//   review-menu [restaurant_id]
//                     reviews the restaurant's menu with the editor's rules (after merging two
//                     locations, before opening a second one): fixes what has a single right answer
//                     (a product with variants costs its cheapest one) and lists the rest
//
// Needs CLOUD_URL (the Worker's address) and the admin token (asks for it without showing it).

const [command, argument, second, third] = process.argv.slice(2)
const COMMANDS = [
  'restaurant',
  'new-restaurant',
  'account',
  'reset-password',
  'code',
  'revoke',
  'rebuild-reports',
  'support-whatsapp',
  'review-menu',
]
const cloud = process.env.CLOUD_URL?.replace(/\/$/, '')
if (!cloud || !COMMANDS.includes(command ?? '')) {
  console.error(
    [
      'Usage: CLOUD_URL=https://faro-api.<your-account>.workers.dev pnpm --filter @pos/cloud admin <command>',
      '  restaurant [slug]',
      '  new-restaurant "<name>" [slug]',
      '  account <email> "<name>" [restaurant_id]',
      '  reset-password <email>',
      '  code',
      '  revoke <hub_id>',
      '  rebuild-reports [restaurant_id]',
      '  support-whatsapp <number|none>',
      '  review-menu [restaurant_id]',
    ].join('\n'),
  )
  process.exit(1)
}
if (command === 'new-restaurant' && !argument) {
  console.error('Missing the name: admin new-restaurant "<name>" [slug]')
  process.exit(1)
}
if (command === 'account' && (!argument || !second)) {
  console.error('Missing the email or the name: admin account <email> "<name>" [restaurant_id]')
  process.exit(1)
}
if (command === 'support-whatsapp' && !argument) {
  console.error(
    'Missing the number: admin support-whatsapp "+57 300 123 4567" (or none to remove it)',
  )
  process.exit(1)
}
if (command === 'reset-password' && !argument) {
  console.error('Missing the email: admin reset-password <email>')
  process.exit(1)
}

/** The restaurant in this machine's hub database. */
function localRestaurant(): { id: string; name: string } {
  const dir = process.env.DATA_DIR || fileURLToPath(new URL('../../hub/data', import.meta.url))
  const db = openDatabase(join(dir, 'pos.sqlite'))
  try {
    const row = db.prepare('SELECT id, name FROM restaurants LIMIT 1').get()
    if (!row) throw new Error(`The hub database in ${dir} has no restaurant. Run pnpm seed first.`)
    return { id: String(row.id), name: String(row.name) }
  } finally {
    db.close()
  }
}

const token = await secret('TOKEN_ADMIN', 'Cloud admin token: ')
const request = async (route: string, body: object) => {
  const r = await fetch(`${cloud}${route}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  })
  const data = r.status === 204 ? null : await r.json().catch(() => null)
  if (!r.ok) {
    console.error(`The cloud responded with ${r.status}: ${data?.message ?? 'no detail'}`)
    process.exit(1)
  }
  return data
}

if (command === 'restaurant') {
  const rest = localRestaurant()
  const r = await request('/v1/admin/restaurants', {
    ...rest,
    ...(argument ? { slug: argument.trim().toLowerCase() } : {}),
  })
  console.log(
    r.status === 'created'
      ? `Done: "${rest.name}" was created in the cloud (id ${rest.id}).`
      : `"${rest.name}" was already in the cloud (id ${rest.id}). Nothing was changed.`,
  )
  console.log(
    r.slug
      ? `Slug to sign in to the panel: ${r.slug}`
      : 'This restaurant has no slug for the panel yet.',
  )
} else if (command === 'new-restaurant') {
  const r = await request('/v1/admin/restaurants', {
    name: argument,
    ...(second ? { slug: second.trim().toLowerCase() } : {}),
  })
  console.log(`Done: "${argument}" was created in the cloud (id ${r.id}).`)
  console.log(`Slug to sign in to the panel: ${r.slug}`)
  console.log(
    `Next: pnpm --filter @pos/cloud admin account <email> "<name>" ${r.id}, and install its register PC signing in with that email.`,
  )
} else if (command === 'account') {
  const restaurantId = third ?? localRestaurant().id
  const r = await request('/v1/admin/accounts', {
    email: argument,
    name: second,
    restaurant_id: restaurantId,
  })
  if (r.status === 'created') {
    console.log(
      `Done: the account ${argument} was created and administers restaurant ${restaurantId}.`,
    )
    console.log(`Temporary password: ${r.temporary_password}`)
    console.log(
      'Give it to the person: they will choose their own the first time they sign in. It is not shown again.',
    )
  } else
    console.log(
      r.status === 'linked'
        ? `Done: the account ${argument} already existed and now also administers restaurant ${restaurantId}.`
        : `The account ${argument} already administered restaurant ${restaurantId}. Nothing was changed.`,
    )
} else if (command === 'reset-password') {
  const r = await request('/v1/admin/accounts/reset', { email: argument })
  console.log(`New temporary password for ${argument}: ${r.temporary_password}`)
  console.log(
    'The old one no longer works. They will choose their own the next time they sign in. It is not shown again.',
  )
} else if (command === 'code') {
  const rest = localRestaurant()
  const r = await request('/v1/admin/codes', { restaurant_id: rest.id })
  const expiry = new Intl.DateTimeFormat('en-US', {
    dateStyle: 'long',
    timeStyle: 'short',
    timeZone: 'America/Bogota',
  }).format(new Date(r.expires_at))
  console.log(`Code to register the cash register PC for "${rest.name}": ${r.code}`)
  console.log(`It can be used only once and expires on ${expiry}.`)
} else if (command === 'support-whatsapp') {
  const none = argument?.trim().toLowerCase() === 'none'
  const r = await request('/v1/admin/support', { whatsapp: none ? null : argument })
  console.log(
    r.whatsapp
      ? `Done: the screens show «Escribir a Faro por WhatsApp» to +${r.whatsapp}. The register PCs get it in a few minutes.`
      : 'Done: no WhatsApp number; the screens only say «avisa a Faro».',
  )
} else if (command === 'rebuild-reports') {
  const restaurantId = argument ?? localRestaurant().id
  const r = await request('/v1/admin/reports/rebuild', { restaurant_id: restaurantId })
  console.log(`${r.days} business days of restaurant ${restaurantId} marked to compute again.`)
  // A few weeks per request, until none is left.
  for (let left = Number.POSITIVE_INFINITY; left > 0; ) {
    const p = await request('/v1/admin/reports/prepare', { restaurant_id: restaurantId })
    left = Number(p.remaining)
    console.log(`${p.computed} days computed, ${left} left.`)
    if (p.computed === 0 && left > 0) {
      console.error('Nothing could be computed in the last request: try again later.')
      process.exit(1)
    }
  }
  console.log('Done: the reports of every period are up to date.')
} else if (command === 'review-menu') {
  const restaurantId = argument ?? localRestaurant().id
  const r = await request('/v1/admin/menu/review', { restaurant_id: restaurantId })
  const problems = r.problems as {
    entity: string
    id: string
    name: string | null
    problem: string
  }[]
  console.log(`${r.fixed} menu records of restaurant ${restaurantId} fixed.`)
  if (problems.length === 0) console.log('Nothing else to fix: the menu follows the rules.')
  else {
    console.log(`${problems.length} to fix by hand in the menu editor (panel or register):`)
    for (const p of problems) console.log(`  ${p.entity} ${p.id} «${p.name ?? ''}»: ${p.problem}`)
  }
} else {
  if (!argument) {
    console.error('Missing the hub id: pnpm --filter @pos/cloud admin revoke <hub_id>')
    process.exit(1)
  }
  await request('/v1/admin/hubs/revoke', { hub_id: argument })
  console.log(`Done: hub ${argument} can no longer upload anything to the cloud.`)
}
