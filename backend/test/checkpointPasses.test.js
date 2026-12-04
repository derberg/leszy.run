import { test } from 'node:test'
import assert from 'node:assert/strict'
import Fastify from 'fastify'
import { fetchCheckpointPasses, attachRunners, everyPassCheckpointIds } from '../src/lib/checkpointPasses.js'
import { teamLapsRoutes } from '../src/routes/teamLaps.js'

const mk = (n, o = 0) => Array.from({ length: n }, (_, i) => ({ id: `r${o + i}`, checkpoint_id: 'c1', bib_number: 1, observed_at: '2026-12-04T10:00:00Z' }))

function fakePages(pages) {
  const calls = { gte: [], range: [], from: [], in: [], order: [] }
  let n = 0
  const q = {
    select() { return q }, in(k, v) { calls.in.push([k, v]); return q },
    gte(k, v) { calls.gte.push([k, v]); return q }, order(c) { calls.order.push(c); return q },
    range(a, b) { calls.range.push([a, b]); return Promise.resolve(pages[n++]) },
  }
  return { calls, from(t) { calls.from.push(t); return q } }
}

test('reads passes of the given checkpoints since the gun, paged', async () => {
  const sb = fakePages([{ data: mk(1000), error: null }, { data: mk(3, 1000), error: null }])
  const out = await fetchCheckpointPasses(sb, { checkpointIds: ['c1'], since: '2026-12-04T09:00:00Z' })
  assert.equal(out.online, true)
  assert.equal(out.rows.length, 1003)
  assert.deepEqual(sb.calls.gte, [['observed_at', '2026-12-04T09:00:00Z'], ['observed_at', '2026-12-04T09:00:00Z']])
  assert.deepEqual(sb.calls.range, [[0, 999], [1000, 1999]])
  assert.deepEqual(sb.calls.from, ['checkpoint_passes', 'checkpoint_passes'])
  assert.deepEqual(sb.calls.order.slice(0, 2), ['observed_at', 'id'])
})

test('offline, error or timeout give online false', async () => {
  const args = { checkpointIds: ['c1'], since: 'x' }
  const off = { online: false, rows: [] }
  assert.deepEqual(await fetchCheckpointPasses(null, args), off)
  assert.deepEqual(await fetchCheckpointPasses(fakePages([{ data: null, error: { message: 'boom' } }]), args), off)
  const thrower = { from() { throw new Error('offline') } }
  assert.deepEqual(await fetchCheckpointPasses(thrower, args), off)
  const hang = new Promise(() => {})
  const q = { select: () => q, in: () => q, gte: () => q, order: () => q, range: () => hang }
  assert.deepEqual(await fetchCheckpointPasses({ from: () => q }, { ...args, timeoutMs: 20 }), off)
})

test('no checkpoints makes no call', async () => {
  const sb = fakePages([])
  assert.deepEqual(await fetchCheckpointPasses(sb, { checkpointIds: [], since: 'x' }), { online: true, rows: [] })
  assert.deepEqual(sb.calls.from, [])
  assert.deepEqual(await fetchCheckpointPasses(null, { checkpointIds: [], since: 'x' }), { online: false, rows: [] })
})

test('attachRunners: own category kept, another category dropped, unknown bib kept with null', () => {
  const rows = [
    { id: 'a', checkpoint_id: 'c1', bib_number: 7, observed_at: 't1' },
    { id: 'b', checkpoint_id: 'c1', bib_number: 99, observed_at: 't2' },
    { id: 'c', checkpoint_id: 'c1', bib_number: 8, observed_at: 't3' },
  ]
  const ps = [{ id: 'p7', bibNumber: 7, categoryId: 'cat' }, { id: 'p8', bibNumber: 8, categoryId: 'other' }]
  assert.deepEqual(attachRunners(rows, ps, 'cat'), [
    { id: 'a', checkpointId: 'c1', bibNumber: 7, participantId: 'p7', observedAt: 't1' },
    { id: 'b', checkpointId: 'c1', bibNumber: 99, participantId: null, observedAt: 't2' },
  ])
})

test('every-pass checkpoints apply when unlinked or linked to the category', () => {
  const cps = [
    { id: 'all', recordEveryPass: true, checkpointCategories: [] },
    { id: 'mine', recordEveryPass: true, checkpointCategories: [{ categoryId: 'cat' }] },
    { id: 'other', recordEveryPass: true, checkpointCategories: [{ categoryId: 'x' }] },
    { id: 'plain', recordEveryPass: false, checkpointCategories: [] },
  ]
  assert.deepEqual(everyPassCheckpointIds(cps, 'cat'), ['all', 'mine'])
})

const RUN = '11111111-2222-4333-8444-555555555555'
async function appFor(run, cps = []) {
  const db = {
    query: {
      raceRuns: { findFirst: async () => run },
      checkpoints: { findMany: async () => cps },
    },
    select: () => ({ from: () => ({ where: async () => [] }) }),
  }
  const app = Fastify()
  app.decorate('db', db)
  await app.register(async (api) => { await api.register(teamLapsRoutes) }, { prefix: '/api' })
  return app
}

test('route: 404 for an unknown or malformed run', async () => {
  for (const id of [RUN, 'nope']) {
    const res = await (await appFor(undefined)).inject({ method: 'GET', url: `/api/races/${id}/checkpoint-passes` })
    assert.equal(res.statusCode, 404)
    assert.deepEqual(res.json(), { error: 'Race run not found' })
  }
})

test('route: no gun or no every-pass checkpoint for the category answers empty and online', async () => {
  const run = { id: RUN, categoryId: 'cat', startedAt: new Date(), category: { eventId: 'e' } }
  const noGun = await (await appFor({ ...run, startedAt: null })).inject({ method: 'GET', url: `/api/races/${RUN}/checkpoint-passes` })
  assert.deepEqual(noGun.json(), { data: [], online: true, enabled: false })
  const cps = [{ id: 'o', recordEveryPass: true, checkpointCategories: [{ categoryId: 'x' }] }]
  const none = await (await appFor(run, cps)).inject({ method: 'GET', url: `/api/races/${RUN}/checkpoint-passes` })
  assert.deepEqual(none.json(), { data: [], online: true, enabled: false })
  // enabled even with no gun yet
  const cpOk = [{ id: 'k', recordEveryPass: true, checkpointCategories: [] }]
  const early = await (await appFor({ ...run, startedAt: null }, cpOk)).inject({ method: 'GET', url: `/api/races/${RUN}/checkpoint-passes` })
  assert.deepEqual(early.json(), { data: [], online: true, enabled: true })
})
