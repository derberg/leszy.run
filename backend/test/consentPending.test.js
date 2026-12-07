// The consent warning at check-in: which participants of an event still wait for their consent
// (registrations confirmed + consent_state 'awaiting', read from Supabase per request, stored
// nowhere) and the office mark (mark_consent_office plus one organizer_actions row).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fetchConsentPending, consentRole, markConsentOffice } from '../src/lib/consentPending.js'

const EVENT = '11111111-2222-4333-8444-555555555555'
const REG_A = 'aaaaaaaa-0000-4000-8000-000000000001'
const REG_C = 'aaaaaaaa-0000-4000-8000-000000000002'
const REG_X = 'aaaaaaaa-0000-4000-8000-000000000003'
const CLUB = 'cccccccc-0000-4000-8000-000000000001'
const OWNER = 'dddddddd-0000-4000-8000-000000000001'

// A recording PostgREST stand-in: every chained call is logged, and the awaited result comes from
// `answer(table, calls)`.
function fakeSupabase(answer, rpcAnswer = () => ({ data: true, error: null })) {
  const log = { queries: [], rpcs: [], inserts: [] }
  const from = (table) => {
    const calls = []
    const q = {}
    for (const m of ['select', 'eq', 'is', 'order', 'range', 'in', 'maybeSingle', 'abortSignal']) {
      q[m] = (...args) => { calls.push([m, ...args.filter(a => !(a instanceof AbortSignal))]); return q }
    }
    q.insert = (row) => { log.inserts.push({ table, row }); calls.push(['insert']); return q }
    q.then = (res, rej) => { log.queries.push({ table, calls }); return Promise.resolve().then(() => answer(table, calls)).then(res, rej) }
    return q
  }
  const rpc = (name, args) => {
    const q = { abortSignal: () => q }
    q.then = (res, rej) => { log.rpcs.push([name, args]); return Promise.resolve().then(() => rpcAnswer(name, args)).then(res, rej) }
    return q
  }
  return { from, rpc, log }
}

test('role: a child by any guardian field, else an adult', () => {
  assert.equal(consentRole({ guardian_named: true }), 'minor')
  assert.equal(consentRole({ guardian_named: false, guardian_profile_id: 'x' }), 'minor')
  assert.equal(consentRole({ guardian_removed_at: '2026-12-01' }), 'minor')
  assert.equal(consentRole({ guardian_name: 'Usunięte konto' }), 'minor')
  assert.equal(consentRole({ guardian_named: false, guardian_name: null, guardian_profile_id: null, guardian_removed_at: null }), 'adult')
})

test('pending: confirmed + awaiting registrations of the event, mapped to the host participants, role only', async () => {
  const sb = fakeSupabase(() => ({
    data: [
      { id: REG_A, guardian_named: false, guardian_name: null, guardian_profile_id: null, guardian_removed_at: null },
      { id: REG_C, guardian_named: true, guardian_name: 'Rodzic', guardian_profile_id: null, guardian_removed_at: null },
      { id: REG_X, guardian_named: false, guardian_name: null, guardian_profile_id: null, guardian_removed_at: null },
    ],
    error: null,
  }))
  const links = [
    { id: 'p-adult', registrationId: REG_A },
    { id: 'p-child', registrationId: REG_C },
    { id: 'p-other', registrationId: 'aaaaaaaa-0000-4000-8000-00000000ffff' },
    { id: 'p-host', registrationId: null },
  ]
  const out = await fetchConsentPending(sb, EVENT, links)
  assert.deepEqual(out, { data: { 'p-adult': { role: 'adult' }, 'p-child': { role: 'minor' } }, online: true })
  const [q] = sb.log.queries
  assert.equal(q.table, 'registrations')
  const sel = q.calls.find(c => c[0] === 'select')[1]
  assert.deepEqual(sel.split(',').map(s => s.trim()).sort(), ['guardian_name', 'guardian_named', 'guardian_profile_id', 'guardian_removed_at', 'id'])
  const eqs = q.calls.filter(c => c[0] === 'eq').map(c => [c[1], c[2]])
  assert.deepEqual(eqs, [['event_id', EVENT], ['status', 'confirmed'], ['consent_state', 'awaiting']])
  assert.ok(q.calls.some(c => c[0] === 'order' && c[1] === 'id'), 'paged reads need a stable order')
  assert.ok(q.calls.some(c => c[0] === 'range'), 'paged past PostgREST’s 1000-row cap')
})

test('pending: offline, no Supabase, a bad id, an error or a hang answer online: false and nothing', async () => {
  assert.deepEqual(await fetchConsentPending(null, EVENT, []), { data: {}, online: false })
  const ok = fakeSupabase(() => ({ data: [], error: null }))
  assert.deepEqual(await fetchConsentPending(ok, 'nope', []), { data: {}, online: false })
  assert.equal(ok.log.queries.length, 0)
  const bad = fakeSupabase(() => ({ data: null, error: { message: 'boom' } }))
  assert.deepEqual(await fetchConsentPending(bad, EVENT, [{ id: 'p', registrationId: REG_A }]), { data: {}, online: false })
  const thrown = fakeSupabase(() => { throw new Error('fetch failed') })
  assert.deepEqual(await fetchConsentPending(thrown, EVENT, []), { data: {}, online: false })
  const hang = fakeSupabase(() => new Promise(() => {}))
  const t0 = Date.now()
  assert.deepEqual(await fetchConsentPending(hang, EVENT, [], { timeoutMs: 50 }), { data: {}, online: false })
  assert.ok(Date.now() - t0 < 1000)
})

test('pending: online with nobody waiting is online: true and empty', async () => {
  const sb = fakeSupabase(() => ({ data: [], error: null }))
  assert.deepEqual(await fetchConsentPending(sb, EVENT, [{ id: 'p', registrationId: REG_A }]), { data: {}, online: true })
})

// Answers for the office mark: the registration, its settings and the club.
const officeAnswers = ({ reg = { id: REG_A, event_id: EVENT }, settings = { club_id: CLUB }, club = { owner_id: OWNER }, auditError = null } = {}) =>
  (table, calls) => {
    if (calls.some(c => c[0] === 'insert')) return { data: null, error: auditError }
    if (table === 'registrations') return { data: reg, error: null }
    if (table === 'registration_settings') return { data: settings, error: null }
    if (table === 'clubs') return { data: club, error: null }
    throw new Error(`unexpected ${table}`)
  }

test('office: calls mark_consent_office as the club owner and logs consent_office via the timing host', async () => {
  const sb = fakeSupabase(officeAnswers())
  const out = await markConsentOffice(sb, { registrationId: REG_A, eventId: EVENT })
  assert.deepEqual(out, { status: 200, body: { data: { consentState: 'office' } } })
  assert.deepEqual(sb.log.rpcs, [['mark_consent_office', { p_registration_id: REG_A, p_actor: OWNER }]])
  assert.deepEqual(sb.log.inserts, [{
    table: 'organizer_actions',
    row: { actor_id: OWNER, club_id: CLUB, event_id: EVENT, action: 'consent_office', target: REG_A, payload: { via: 'timing_host' }, ip: null, user_agent: null },
  }])
  const tables = sb.log.queries.map(q => q.table)
  assert.ok(!tables.includes('consent_acceptances'), 'acceptances are written only by the RPC')
  const regQ = sb.log.queries.find(q => q.table === 'registrations')
  assert.deepEqual(regQ.calls.find(c => c[0] === 'eq'), ['eq', 'id', REG_A])
  const clubQ = sb.log.queries.find(q => q.table === 'clubs')
  assert.deepEqual(clubQ.calls.find(c => c[0] === 'select'), ['select', 'owner_id'])
  assert.deepEqual(clubQ.calls.find(c => c[0] === 'eq'), ['eq', 'id', CLUB])
})

test('office: the RPC saying false (already accepted, signed or not confirmed) is 409 not_awaiting and logs nothing', async () => {
  const sb = fakeSupabase(officeAnswers(), () => ({ data: false, error: null }))
  const out = await markConsentOffice(sb, { registrationId: REG_A, eventId: EVENT })
  assert.equal(out.status, 409)
  assert.equal(out.body.code, 'not_awaiting')
  assert.equal(sb.log.inserts.length, 0)
})

test('office: an unknown registration, another event’s, or one with no registration settings is 404 and calls nothing', async () => {
  for (const opts of [{ reg: null }, { reg: { id: REG_A, event_id: '99999999-2222-4333-8444-555555555555' } }, { settings: null }]) {
    const sb = fakeSupabase(officeAnswers(opts))
    const out = await markConsentOffice(sb, { registrationId: REG_A, eventId: EVENT })
    assert.equal(out.status, 404)
    assert.equal(sb.log.rpcs.length, 0)
    assert.equal(sb.log.inserts.length, 0)
  }
  const sb = fakeSupabase(officeAnswers())
  assert.equal((await markConsentOffice(sb, { registrationId: 'nope', eventId: EVENT })).status, 404)
  assert.equal(sb.log.queries.length, 0)
})

test('office: no Supabase, a read error, a hang or an RPC error is 503 and logs nothing', async () => {
  assert.equal((await markConsentOffice(null, { registrationId: REG_A, eventId: EVENT })).status, 503)
  const readErr = fakeSupabase(() => ({ data: null, error: { message: 'fetch failed' } }))
  assert.equal((await markConsentOffice(readErr, { registrationId: REG_A, eventId: EVENT })).status, 503)
  const hang = fakeSupabase(() => new Promise(() => {}))
  assert.equal((await markConsentOffice(hang, { registrationId: REG_A, eventId: EVENT }, { timeoutMs: 50 })).status, 503)
  const rpcErr = fakeSupabase(officeAnswers(), () => ({ data: null, error: { message: 'x' } }))
  assert.equal((await markConsentOffice(rpcErr, { registrationId: REG_A, eventId: EVENT })).status, 503)
  assert.equal(rpcErr.log.inserts.length, 0)
})

test('office: a club with no owner still records it, with no actor', async () => {
  const sb = fakeSupabase(officeAnswers({ club: { owner_id: null } }))
  const out = await markConsentOffice(sb, { registrationId: REG_A, eventId: EVENT })
  assert.equal(out.status, 200)
  assert.deepEqual(sb.log.rpcs, [['mark_consent_office', { p_registration_id: REG_A, p_actor: null }]])
  assert.equal(sb.log.inserts[0].row.actor_id, null)
})

test('office: a failed audit insert does not undo the answer (as the edge function)', async () => {
  const sb = fakeSupabase(officeAnswers({ auditError: { message: 'x' } }))
  const out = await markConsentOffice(sb, { registrationId: REG_A, eventId: EVENT })
  assert.equal(out.status, 200)
})
