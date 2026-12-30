// consent_log: the regulamin acceptance of the first login and the cookie choices of a logged-in person,
// filed by the log-consent function. The people here are accounts as the app makes them, a profile without
// an auth.users row. LOCAL stack only; every address is random.
import { beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { localEnv, resetThrottle, sessionFor } from './helpers/stack.js'
import { callFn } from './helpers/registrationFixtures.js'
import { fetchEdge } from './helpers/retiredWorkerRetry.js'
import { db, runnerEmail } from './helpers/orders.js'
import { POLICY_VERSION } from '../../public/src/lib/policyVersion.js'

beforeEach(resetThrottle)

async function newPerson() {
  const email = runnerEmail('logzgody')
  return { email, ...(await sessionFor(email)) }
}

const send = (session, over = {}) => callFn('log-consent', session, { decision: 'accepted', policyVersion: POLICY_VERSION, ...over })

async function logOk(session, over) {
  const r = await send(session, over)
  assert.equal(r.status, 200, JSON.stringify(r.body))
  assert.deepEqual(r.body, { logged: true })
}

async function rows(profileId) {
  const { data, error } = await db().from('consent_log').select('*').eq('user_id', profileId).order('created_at')
  assert.ifError(error)
  return data
}

test('an account without an auth.users row logs both kinds, each under its own profile and version', async () => {
  const p = await newPerson()
  const other = await newPerson()
  const { data: authUser } = await db().auth.admin.getUserById(p.profileId)
  assert.equal(authUser.user, null)
  await logOk(p, { kind: 'terms', user_id: other.profileId })
  await logOk(p, { kind: 'cookies', decision: 'rejected', policyVersion: '2026-12-31' })
  assert.deepEqual((await rows(p.profileId)).map((r) => [r.user_id, r.kind, r.decision, r.policy_version]), [
    [p.profileId, 'terms', 'accepted', POLICY_VERSION],
    [p.profileId, 'cookies', 'rejected', '2026-12-31'],
  ])
  assert.deepEqual(await rows(other.profileId), [])
})

test('no kind (a tab opened before the kind existed) is stored as null; an unknown one is 400 and stores nothing', async () => {
  const p = await newPerson()
  for (const kind of ['marketing', '', 1, ['terms']]) {
    const r = await send(p, { kind })
    assert.equal(r.status, 400, `${JSON.stringify(kind)} → ${JSON.stringify(r.body)}`)
  }
  assert.deepEqual(await rows(p.profileId), [])
  await logOk(p)
  assert.deepEqual((await rows(p.profileId)).map((r) => r.kind), [null])
})

test('no session is 401', async () => {
  assert.equal((await send(null, { kind: 'cookies' })).status, 401)
})

test('the database refuses another kind and an unknown profile', async () => {
  const p = await newPerson()
  const row = { user_id: p.profileId, decision: 'accepted', policy_version: POLICY_VERSION, kind: 'terms' }
  assert.match((await db().from('consent_log').insert({ ...row, kind: 'marketing' })).error?.message ?? '', /consent_log_kind_check/)
  assert.match((await db().from('consent_log').insert({ ...row, user_id: crypto.randomUUID() })).error?.message ?? '', /consent_log_user_id_fkey/)
})

test('export-my-data lists the person\'s rows with their kind; delete-my-account keeps them without the IP address and browser', async () => {
  const p = await newPerson()
  const other = await newPerson()
  const { functionsUrl } = localEnv()
  for (const person of [p, other]) {
    const res = await fetchEdge(`${functionsUrl}/log-consent`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: `leszy_session=${person.token}`, 'user-agent': 'TestBrowser/1' },
      body: JSON.stringify({ decision: 'accepted', kind: 'terms', policyVersion: POLICY_VERSION }),
    })
    assert.equal(res.status, 200, await res.text())
    assert.ifError((await db().from('consent_log').update({ ip_inet: '203.0.113.7' }).eq('user_id', person.profileId)).error)
  }
  const [before] = await rows(p.profileId)
  assert.equal(before.user_agent, 'TestBrowser/1')

  const exported = await callFn('export-my-data', p, {})
  assert.equal(exported.status, 200, JSON.stringify(exported.body))
  assert.deepEqual(exported.body.consent_log, [before])
  assert.equal(exported.body.consent_log[0].kind, 'terms')

  assert.ifError((await db().from('auth_codes').insert({
    email: p.email,
    code_hash: crypto.createHash('sha256').update('123456').digest('hex'),
    purpose: 'delete_account',
    expires_at: new Date(Date.now() + 600000).toISOString(),
  })).error)
  const r = await callFn('delete-my-account', p, { action: 'confirm', code: '123456' })
  assert.equal(r.status, 200, JSON.stringify(r.body))
  assert.deepEqual(await rows(p.profileId), [{ ...before, ip_inet: null, user_agent: null }])
  const [untouched] = await rows(other.profileId)
  assert.deepEqual([untouched.ip_inet, untouched.user_agent], ['203.0.113.7', 'TestBrowser/1'])
})
