import { test, before, after, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import Fastify from 'fastify'

// PATCH /calendar-events/:id/approve against a local stand-in for PostgREST.
const ROWS = {
  p1: { id: 'p1', status: 'pending', name: 'Mistrzostwa Polski Masters w Biegu Ulicz... Uliczna Mila', date: '2027-05-30', location: 'Chorzów', registration_url: 'https://dostartu.pl/3-uliczna-mila-v17700' },
  p2: { id: 'p2', status: 'pending', name: 'Bieg Zupełnie Inny', date: '2027-05-30', location: 'Radom', registration_url: null },
  a1: { id: 'a1', status: 'active', name: '3. Uliczna Mila / 4. Parkowa Piątka', date: '2027-05-30', location: 'Chorzów', registration_url: 'https://dostartu.pl/permalink-v17700', source: 'dostartu' },
}
let server, app, writes, audits, dismissed, failOn
const eq = (q, col) => q.get(col)?.replace(/^eq\./, '')

before(async () => {
  server = http.createServer(async (req, res) => {
    const { pathname, searchParams: q } = new URL(req.url, 'http://x')
    const table = pathname.split('/').pop()
    let body = ''
    for await (const chunk of req) body += chunk
    const send = (status, json) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(json)) }
    if (failOn?.(table, q, req.method)) return send(400, { message: 'awaria' })
    if (table === 'admin_actions') { audits.push(JSON.parse(body)); return send(201, null) }
    if (table === 'dismissed_duplicates') return send(200, dismissed.filter(d => ['event_id_1', 'event_id_2'].every(c => !q.get(c)?.startsWith('eq.') || d[c] === eq(q, c))))
    if (req.method === 'PATCH') { writes.push(eq(q, 'id')); return send(200, { ...ROWS[eq(q, 'id')], ...JSON.parse(body) }) }
    return send(200, Object.values(ROWS).filter(r => ['id', 'status', 'date'].every(c => !q.get(c) || r[c] === eq(q, c))))
  })
  await new Promise(r => server.listen(0, '127.0.0.1', r))
  process.env.SUPABASE_URL = `http://127.0.0.1:${server.address().port}`
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'test'
  const { calendarEventsRoutes } = await import('../src/routes/calendarEvents.js')
  app = Fastify()
  await app.register(calendarEventsRoutes)
})
after(async () => { await app.close(); server.close() })
beforeEach(() => { writes = []; audits = []; dismissed = []; failOn = null })

const approve = (id, payload) => app.inject({ method: 'PATCH', url: `/calendar-events/${id}/approve`, payload })

test('a race that is live already is refused, with nothing written', async () => {
  const res = await approve('p1')
  assert.equal(res.statusCode, 409)
  assert.equal(res.json().code, 'duplicate')
  assert.deepEqual(res.json().duplicates.map(d => d.id), ['a1'])
  assert.deepEqual([writes, audits], [[], []])
})

test('force approves it', async () => {
  const res = await approve('p1', { force: true })
  assert.equal(res.statusCode, 200)
  assert.equal(res.json().data.status, 'active')
  assert.deepEqual(writes, ['p1'])
})

test('a race with no twin, and a pair dismissed in either order, are approved', async () => {
  assert.equal((await approve('p2')).statusCode, 200)
  for (const pair of [['p1', 'a1'], ['a1', 'p1']]) {
    dismissed = [{ event_id_1: pair[0], event_id_2: pair[1] }]
    assert.equal((await approve('p1')).statusCode, 200)
  }
})

test('a failed check approves nothing', async () => {
  for (const broken of [
    (t, q) => t === 'calendar_events' && q.get('id'),
    (t, q) => t === 'calendar_events' && q.get('status'),
    (t) => t === 'dismissed_duplicates',
  ]) {
    failOn = broken
    assert.equal((await approve('p1')).statusCode, 500)
  }
  failOn = null
  assert.equal((await approve('brak')).statusCode, 404)
  assert.deepEqual(writes, [])
})

test('an edit that sets the status to active is checked too, other edits are not', async () => {
  const edit = (id, payload) => app.inject({ method: 'PATCH', url: `/calendar-events/${id}`, payload })
  assert.equal((await edit('p1', { status: 'active' })).statusCode, 409)
  assert.deepEqual(writes, [])
  assert.equal((await edit('p2', { status: 'active' })).statusCode, 200)
  assert.equal((await edit('a1', { status: 'active' })).statusCode, 200)
  assert.equal((await edit('p1', { price_from: 10 })).statusCode, 200)
  assert.deepEqual(writes, ['p2', 'a1', 'p1'])
})
