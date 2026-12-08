// GET /api/events/:eventId/consent-pending and POST /api/participants/:id/consent-office against a
// stub db, without Supabase configured (the host offline): what each answers before it would ask
// Supabase. The Supabase side is in consentPending.test.js.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import Fastify from 'fastify'
import { PgDialect } from 'drizzle-orm/pg-core'
import { getTableName } from 'drizzle-orm'
import { participantsRoutes } from '../src/routes/participants.js'
import { consentLinks } from '../src/lib/consentPending.js'

const EVENT = '11111111-2222-4333-8444-555555555555'
const PART = 'bbbbbbbb-0000-4000-8000-000000000001'
const REG = 'aaaaaaaa-0000-4000-8000-000000000001'
const dialect = new PgDialect()

async function appFor({ participant = null, links = [] } = {}) {
  const log = { selects: [] }
  const db = {
    select: (cols) => {
      const c = {}
      c.from = (t) => { c.table = getTableName(t); return c }
      c.where = (w) => { c.cond = w; return c }
      c.then = (res, rej) => {
        log.selects.push({ table: c.table, cols: Object.keys(cols || {}), sql: dialect.sqlToQuery(c.cond).sql })
        return Promise.resolve(links).then(res, rej)
      }
      return c
    },
    query: { participants: { findFirst: async () => participant } },
  }
  const app = Fastify()
  app.decorate('db', db)
  await app.register(async (api) => { await api.register(participantsRoutes) }, { prefix: '/api' })
  return { app, log }
}

const saved = { url: process.env.SUPABASE_URL, key: process.env.SUPABASE_SERVICE_ROLE_KEY }
delete process.env.SUPABASE_URL
delete process.env.SUPABASE_SERVICE_ROLE_KEY
test.after(() => {
  if (saved.url !== undefined) process.env.SUPABASE_URL = saved.url
  if (saved.key !== undefined) process.env.SUPABASE_SERVICE_ROLE_KEY = saved.key
})

test('consent-pending offline answers nothing and online: false', async () => {
  const { app } = await appFor({ links: [{ id: PART, registrationId: REG }] })
  const res = await app.inject({ method: 'GET', url: `/api/events/${EVENT}/consent-pending` })
  assert.equal(res.statusCode, 200)
  assert.deepEqual(res.json(), { data: {}, online: false })
})

test('the host side reads only the ids of the event’s live participants that have a registration', async () => {
  const links = [{ id: PART, registrationId: REG }]
  const { app, log } = await appFor({ links })
  assert.deepEqual(await consentLinks(app.db, EVENT), links)
  const sel = log.selects.find(s => s.table === 'participants')
  assert.deepEqual(sel.cols.sort(), ['id', 'registrationId'])
  assert.match(sel.sql, /"event_id" = \$1/)
  assert.match(sel.sql, /"removed_at" is null/)
  assert.match(sel.sql, /"deleted_at" is null/)
  assert.match(sel.sql, /"registration_id" is not null/)
})

test('consent-pending: a bad event id answers nothing', async () => {
  const { app } = await appFor()
  const res = await app.inject({ method: 'GET', url: '/api/events/nope/consent-pending' })
  assert.deepEqual(res.json(), { data: {}, online: false })
})

test('consent-office: an unknown participant, a removed one, or one without a registration is 404', async () => {
  for (const participant of [null, { id: PART, eventId: EVENT, registrationId: REG, removedAt: new Date() }, { id: PART, eventId: EVENT, registrationId: null }]) {
    const { app } = await appFor({ participant })
    const res = await app.inject({ method: 'POST', url: `/api/participants/${PART}/consent-office` })
    assert.equal(res.statusCode, 404)
  }
})

test('consent-office without Supabase is 503', async () => {
  const { app } = await appFor({ participant: { id: PART, eventId: EVENT, registrationId: REG, removedAt: null } })
  const res = await app.inject({ method: 'POST', url: `/api/participants/${PART}/consent-office` })
  assert.equal(res.statusCode, 503)
})
