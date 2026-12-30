// api/event-page.js as /events/<slug>/sklep reaches it: the shop's preview only while /api/event says
// the shop sells something, else the race's ordinary one, never indexed.
import { it } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createHandler } from '../../api/event-page.js'
import { SHOP_FLAG } from '../../src/lib/shopFeatures.js'

const shell = readFileSync(new URL('../../index.html', import.meta.url), 'utf8')
const LIVE = { VITE_SUPABASE_URL: 'http://127.0.0.1:54521', REGISTRATION_MONEY_TEST: 'on' }
const PRODUCTION = { VITE_SUPABASE_URL: 'https://abc.supabase.co' }
const race = (over = {}) => ({
  name: 'NieboCross 2027', eventDate: '2099-04-18', town: { label: 'Nieborowice' }, description: 'Las.', listed: true, state: 'published', competitions: [],
  extras: [{ id: 'x', shopEnabled: true, orderUntil: '2099-04-01', variants: [] }],
  shopPickup: { place: 'Nieborowice', hours: [], date: '2099-04-18' }, ...over,
})

async function page(query, { registration = null, rows = [], env = LIVE, headers = {} } = {}) {
  const rowsQuery = { select: () => rowsQuery, eq: () => rowsQuery, limit: async () => ({ data: rows, error: null }) }
  const client = () => ({ rpc: async () => ({ data: registration, error: null }), from: () => rowsQuery })
  const res = { headers: {}, setHeader(k, v) { this.headers[k] = v }, end(body) { this.body = body } }
  await createHandler({ readShell: () => shell, client, env })({ url: `/api/event-page?${query}`, headers }, res)
  const attr = (re) => re.exec(res.body)?.[1]
  return {
    status: res.statusCode, title: attr(/<title>([^<]*)</), robots: attr(/<meta name="robots" content="([^"]*)"/),
    description: attr(/<meta property="og:description" content="([^"]*)"/), url: attr(/<meta property="og:url" content="([^"]*)"/),
  }
}
const RACE = {
  status: 200, title: 'NieboCross 2027 — 18 kwietnia 2099 — Leszy.run', robots: 'noindex, follow',
  description: 'NieboCross 2027 — Nieborowice — 18 kwietnia 2099. Las.', url: 'https://www.leszy.run/events/niebocross-2027',
}
const SHOP = 'slug=niebocross-2027&shop=1'

it('SH-88 an open shop has the shop\'s preview, sold out too', async () => {
  const p = await page(SHOP, { registration: race() })
  assert.equal(p.title, 'Sklepik — NieboCross 2027 — Leszy.run')
  assert.match(p.description, /Tylko odbiór na miejscu\. Nie wysyłamy zamówień\./)
  assert.equal(p.url, 'https://www.leszy.run/events/niebocross-2027/sklep')
  assert.equal(p.robots, 'noindex, follow')
})

it('SH-88 with the shop off, nothing on sale, no pickup or a closed race: the race\'s own preview, noindex', async () => {
  if (!SHOP_FLAG) assert.deepEqual(await page(SHOP, { registration: race(), env: PRODUCTION }), RACE)
  if (!SHOP_FLAG) assert.deepEqual(await page(SHOP, { registration: race(), headers: { 'x-registration-money': 'off' } }), RACE)
  for (const over of [{ extras: [] }, { extras: [{ ...race().extras[0], shopEnabled: false }] },
    { extras: [{ ...race().extras[0], orderUntil: '2026-01-01' }] }, { shopPickup: null }, { state: 'closed' }]) {
    assert.deepEqual(await page(SHOP, { registration: race(over) }), RACE, JSON.stringify(over))
  }
})

it('SH-88 a race without online registration: its own preview, noindex; an unknown one: 404', async () => {
  const rows = [{ name: 'Stary bieg', date: '2026-04-12', location: 'Rudy', visibility: 'public' }]
  const p = await page(SHOP, { rows })
  assert.equal(p.title, 'Stary bieg — 12 kwietnia 2026 — Leszy.run')
  assert.equal(p.robots, 'noindex, follow')
  assert.equal((await page(SHOP)).status, 404)
})

it('SH-88 the race page itself stays indexed, whatever its shop', async () => {
  assert.deepEqual(await page('slug=niebocross-2027', { registration: race() }), { ...RACE, robots: 'index, follow' })
})
