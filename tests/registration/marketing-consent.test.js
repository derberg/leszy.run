// Marketing e-mail consent: the append-only marketing_consents log, the marketing-consent and
// marketing-unsubscribe functions, and the consent under export-my-data and delete-my-account.
// LOCAL stack only; every address is random.
import { beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { createClient } from '@supabase/supabase-js'
import { authenticatedClient, localEnv, resetThrottle, sessionFor } from './helpers/stack.js'
import { callFn } from './helpers/registrationFixtures.js'
import { fetchEdge } from './helpers/retiredWorkerRetry.js'
import { db, rpc, runnerEmail } from './helpers/orders.js'
import { digestUnsubscribeToken } from '../../supabase/functions/_shared/digestUnsubscribe.js'
import { marketingUnsubscribeToken } from '../../supabase/functions/_shared/marketingUnsubscribe.js'
import { POLICY_VERSION } from '../../public/src/lib/policyVersion.js'
import { MARKETING_CONSENT_VERSION, marketingConsentFullText } from '../../supabase/functions/_shared/marketingConsentText.js'

const STALE = 'Treść zgody się zmieniła. Odśwież stronę i spróbuj ponownie.'

beforeEach(resetThrottle)

async function newPerson() {
  const email = runnerEmail('zgoda')
  return { email, ...(await sessionFor(email)) }
}

const decide = (session, decision, over = {}) => callFn('marketing-consent', session, {
  action: 'decide', decision, source: 'settings', textVersion: MARKETING_CONSENT_VERSION, ...over,
})

/** Decides and expects `status` back. */
async function decideOk(session, decision, status, over) {
  const r = await decide(session, decision, over)
  assert.equal(r.status, 200, JSON.stringify(r.body))
  assert.deepEqual(r.body, { data: { status } })
}

/** A consent given while the page showed another text (the function itself files only the current one). */
async function grantText(person, version, text) {
  const { data, error } = await rpc('record_marketing_consent', {
    p_profile_id: person.profileId, p_decision: 'granted', p_text_version: version, p_text: text, p_source: 'onboarding',
  })
  assert.ifError(error)
  assert.equal(data, 'granted')
}

async function stateOf(session) {
  const r = await callFn('marketing-consent', session, { action: 'state' })
  assert.equal(r.status, 200, JSON.stringify(r.body))
  return r.body.data.status
}

async function log(profileId) {
  const { data, error } = await db().from('marketing_consents').select('*').eq('profile_id', profileId).order('id')
  assert.ifError(error)
  return data
}
const decisions = async (profileId) => (await log(profileId)).map((r) => `${r.decision}/${r.source}`)

/** This person's row in the list a bulk mail would use, or undefined. */
async function recipient(profileId) {
  const { data, error } = await rpc('marketing_consent_recipients').eq('profile_id', profileId)
  assert.ifError(error)
  return data[0]
}
const recipientEmail = async (profileId) => (await recipient(profileId))?.email

const unsubscribeToken = (profileId) => marketingUnsubscribeToken(profileId, localEnv().serviceKey)

async function deleteAccount(person) {
  const { error } = await db().from('auth_codes').insert({
    email: person.email,
    code_hash: crypto.createHash('sha256').update('123456').digest('hex'),
    purpose: 'delete_account',
    expires_at: new Date(Date.now() + 600000).toISOString(),
  })
  assert.ifError(error)
  const r = await callFn('delete-my-account', person, { action: 'confirm', code: '123456' })
  assert.equal(r.status, 200, JSON.stringify(r.body))
}

test('none → granted → withdrawn → granted: each change is a row, a repeat is not', async () => {
  const p = await newPerson()
  assert.equal(await stateOf(p), 'none')
  await decideOk(p, 'granted', 'granted', { source: 'onboarding' })
  await decideOk(p, 'granted', 'granted', { source: 'registration' })
  assert.equal(await stateOf(p), 'granted')
  await decideOk(p, 'withdrawn', 'withdrawn')
  await decideOk(p, 'withdrawn', 'withdrawn')
  assert.equal(await stateOf(p), 'withdrawn')
  await decideOk(p, 'granted', 'granted', { source: 'registration' })
  assert.deepEqual(await decisions(p.profileId), ['granted/onboarding', 'withdrawn/settings', 'granted/registration'])
})

test('the row holds the server\'s own text and version, never a text the client sent', async () => {
  const p = await newPerson()
  await decideOk(p, 'granted', 'granted', { text: 'Zgadzam się na wszystko', p_text: 'Zgadzam się na wszystko' })
  const [row] = await log(p.profileId)
  assert.equal(row.text, marketingConsentFullText('settings'))
  assert.equal(row.text_version, MARKETING_CONSENT_VERSION)
})

test('each place files the text it shows: the question on the cards, the label at the checkboxes', async () => {
  const texts = {
    registration: 'Chcesz dostawać', profile: 'Chcesz dostawać', onboarding: 'Chcę dostawać', settings: 'Chcę dostawać',
  }
  for (const [source, start] of Object.entries(texts)) {
    for (const decision of ['granted', 'declined']) {
      const p = await newPerson()
      await decideOk(p, decision, decision, { source })
      const [row] = await log(p.profileId)
      assert.deepEqual([row.decision, row.source, row.text], [decision, source, marketingConsentFullText(source)])
      assert.ok(row.text.startsWith(start), row.text)
    }
  }
  // The withdrawal, in the settings, keeps the words of the grant given on the profile card.
  const p = await newPerson()
  await decideOk(p, 'granted', 'granted', { source: 'profile' })
  await decideOk(p, 'withdrawn', 'withdrawn')
  assert.deepEqual((await log(p.profileId)).map((r) => [r.source, r.text]), [
    ['profile', marketingConsentFullText('profile')], ['settings', marketingConsentFullText('profile')],
  ])
})

test('granting an old or missing text version is refused with 409 and stores nothing; a withdrawal from an old page counts', async () => {
  const p = await newPerson()
  for (const textVersion of ['2026-01-01', undefined, null]) {
    const r = await decide(p, 'granted', { textVersion })
    assert.equal(r.status, 409, JSON.stringify(r.body))
    assert.deepEqual(r.body, { error: STALE })
  }
  assert.deepEqual(await log(p.profileId), [])

  await decideOk(p, 'granted', 'granted')
  await decideOk(p, 'withdrawn', 'withdrawn', { textVersion: '2026-01-01' })
})

test('an old page: „Nie, dziękuję” files nothing when there is no consent, and withdraws one that was given', async () => {
  const p = await newPerson()
  for (const textVersion of ['2026-01-01', undefined]) await decideOk(p, 'declined', 'none', { textVersion })
  assert.deepEqual(await log(p.profileId), [])
  await decideOk(p, 'granted', 'granted')
  await decideOk(p, 'declined', 'withdrawn', { source: 'registration', textVersion: '2026-01-01' })
  assert.deepEqual(await decisions(p.profileId), ['granted/settings', 'withdrawn/registration'])
})

test('a withdrawal carries the text that was granted, not the current one: settings, a decline, the e-mail link, account deletion', async () => {
  const ways = {
    settings: (p) => decideOk(p, 'withdrawn', 'withdrawn'),
    registration: (p) => decideOk(p, 'declined', 'withdrawn', { source: 'registration' }),
    email_link: async (p) => {
      const r = await callFn('marketing-unsubscribe', null, { u: p.profileId, t: await unsubscribeToken(p.profileId) })
      assert.equal(r.status, 200, JSON.stringify(r.body))
    },
    account_deleted: deleteAccount,
  }
  for (const [source, withdraw] of Object.entries(ways)) {
    const p = await newPerson()
    await grantText(p, 'v-old', 'Stara treść')
    await withdraw(p)
    const last = (await log(p.profileId)).at(-1)
    assert.deepEqual([last.decision, last.source, last.text_version, last.text], ['withdrawn', source, 'v-old', 'Stara treść'])
  }
})

test('granting again files a new row only for another text version, and a withdrawal then carries the newer text', async () => {
  const p = await newPerson()
  await grantText(p, 'v-old', 'Stara treść')
  await grantText(p, 'v-old', 'Stara treść')
  assert.equal((await log(p.profileId)).length, 1)
  await decideOk(p, 'granted', 'granted')
  await decideOk(p, 'granted', 'granted')
  await decideOk(p, 'withdrawn', 'withdrawn')
  assert.deepEqual((await log(p.profileId)).map((r) => [r.decision, r.text_version, r.text]), [
    ['granted', 'v-old', 'Stara treść'],
    ['granted', MARKETING_CONSENT_VERSION, marketingConsentFullText('settings')],
    ['withdrawn', MARKETING_CONSENT_VERSION, marketingConsentFullText('settings')],
  ])
})

test('declined: stored on the first answer only; it can be changed to granted; withdrawing it changes nothing', async () => {
  const p = await newPerson()
  await decideOk(p, 'withdrawn', 'none')
  assert.deepEqual(await log(p.profileId), [])
  await decideOk(p, 'declined', 'declined', { source: 'registration' })
  await decideOk(p, 'declined', 'declined', { source: 'settings' })
  await decideOk(p, 'withdrawn', 'declined')
  assert.deepEqual(await decisions(p.profileId), ['declined/registration'])
  await decideOk(p, 'granted', 'granted')
  assert.deepEqual(await decisions(p.profileId), ['declined/registration', 'granted/settings'])
})

test('„Nie, dziękuję” in a tab left open after the consent was given elsewhere withdraws it', async () => {
  const p = await newPerson()
  await decideOk(p, 'granted', 'granted')
  await decideOk(p, 'declined', 'withdrawn', { source: 'registration' })
  assert.deepEqual(await decisions(p.profileId), ['granted/settings', 'withdrawn/registration'])
  await decideOk(p, 'declined', 'withdrawn', { source: 'registration' })
  assert.equal((await log(p.profileId)).length, 2)
})

test('five grants at once leave one row', async () => {
  const p = await newPerson()
  await Promise.all(Array.from({ length: 5 }, () => decideOk(p, 'granted', 'granted')))
  assert.deepEqual(await decisions(p.profileId), ['granted/settings'])

  // Straight at the function, for more people: the edge calls above do not always overlap, and without
  // the row lock this part fails.
  const people = await Promise.all(Array.from({ length: 10 }, newPerson))
  for (const { profileId } of people) {
    const args = { p_profile_id: profileId, p_decision: 'granted', p_text_version: 'v', p_text: 't', p_source: 'registration' }
    const answers = await Promise.all(Array.from({ length: 5 }, () => rpc('record_marketing_consent', args)))
    assert.deepEqual(answers.map((r) => r.error ?? r.data), Array(5).fill('granted'))
    assert.deepEqual(await decisions(profileId), ['granted/registration'])
  }
})

test('a bad action, decision or source is 400 and stores nothing; the server-only sources are refused', async () => {
  const p = await newPerson()
  const bad = [
    { decision: 'accepted' }, { decision: undefined }, { decision: ['granted'] },
    { source: 'email_link' }, { source: 'account_deleted' }, { source: 'elsewhere' }, { source: 'club' }, { source: undefined },
    { action: 'delete' }, { action: undefined },
  ]
  for (const over of bad) {
    const r = await decide(p, 'granted', over)
    assert.equal(r.status, 400, `${JSON.stringify(over)} → ${JSON.stringify(r.body)}`)
  }
  assert.equal((await callFn('marketing-consent', p, null)).status, 400)
  assert.deepEqual(await log(p.profileId), [])
})

test('no session is 401, for the state and for a decision', async () => {
  assert.equal((await callFn('marketing-consent', null, { action: 'state' })).status, 401)
  assert.equal((await decide(null, 'granted')).status, 401)
})

test('a profileId in the body is ignored: the decision is the session\'s', async () => {
  const p = await newPerson()
  const other = await newPerson()
  await decideOk(p, 'granted', 'granted', { profileId: other.profileId, profile_id: other.profileId })
  assert.deepEqual(await log(other.profileId), [])
  assert.equal((await log(p.profileId)).length, 1)
})

test('anon and authenticated can neither read or write the table nor call the functions', async () => {
  const p = await newPerson()
  await decideOk(p, 'granted', 'granted')
  const { url, anonKey } = localEnv()
  const anon = createClient(url, anonKey, { auth: { autoRefreshToken: false, persistSession: false } })
  const args = { p_profile_id: p.profileId, p_decision: 'withdrawn', p_text_version: 'x', p_text: 'x', p_source: 'settings' }
  for (const client of [anon, authenticatedClient()]) {
    const attempts = [
      client.from('marketing_consents').select('id'),
      client.from('marketing_consents').insert({ profile_id: p.profileId, decision: 'granted', text_version: 'x', text: 'x', source: 'settings' }),
      client.rpc('record_marketing_consent', args),
      client.rpc('marketing_consent_recipients'),
    ]
    for (const { error } of await Promise.all(attempts)) assert.equal(error?.code, '42501', JSON.stringify(error))
  }
  assert.equal(await stateOf(p), 'granted')
})

test('the log is append-only: the service role cannot change or delete a row', async () => {
  const p = await newPerson()
  await decideOk(p, 'granted', 'granted')
  const before = await log(p.profileId)
  const upd = await db().from('marketing_consents').update({ decision: 'declined' }).eq('profile_id', p.profileId)
  assert.equal(upd.error?.code, '42501', JSON.stringify(upd))
  const del = await db().from('marketing_consents').delete().eq('profile_id', p.profileId)
  assert.equal(del.error?.code, '42501', JSON.stringify(del))
  assert.deepEqual(await log(p.profileId), before)
})

test('record_marketing_consent refuses an unknown profile, a deleted one, an unknown decision and an unknown source', async () => {
  const p = await newPerson()
  const args = { p_decision: 'granted', p_text_version: 'v', p_text: 't', p_source: 'settings' }
  const unknown = await rpc('record_marketing_consent', { ...args, p_profile_id: crypto.randomUUID() })
  assert.match(unknown.error?.message ?? '', /profile_not_found/)
  const odd = await rpc('record_marketing_consent', { ...args, p_profile_id: p.profileId, p_decision: 'maybe' })
  assert.match(odd.error?.message ?? '', /invalid_decision/)
  const place = await rpc('record_marketing_consent', { ...args, p_profile_id: p.profileId, p_source: 'club' })
  assert.match(place.error?.message ?? '', /marketing_consents_source_check/)
  assert.ifError((await db().from('profiles').update({ deleted_at: new Date().toISOString() }).eq('id', p.profileId)).error)
  const deleted = await rpc('record_marketing_consent', { ...args, p_profile_id: p.profileId })
  assert.match(deleted.error?.message ?? '', /profile_not_found/)
  assert.deepEqual(await log(p.profileId), [])
})

test('recipients: only a person whose last answer is granted, with an address and a live account', async () => {
  const p = await newPerson()
  assert.equal(await recipientEmail(p.profileId), undefined, 'none')
  await decideOk(p, 'declined', 'declined')
  assert.equal(await recipientEmail(p.profileId), undefined, 'declined')
  await decideOk(p, 'granted', 'granted')
  assert.equal(await recipientEmail(p.profileId), p.email)
  await decideOk(p, 'withdrawn', 'withdrawn')
  assert.equal(await recipientEmail(p.profileId), undefined, 'withdrawn')
  await decideOk(p, 'granted', 'granted')

  const set = async (values) => assert.ifError((await db().from('profiles').update(values).eq('id', p.profileId)).error)
  await set({ email: null })
  assert.equal(await recipientEmail(p.profileId), undefined, 'no address')
  await set({ email: '  ' })
  assert.equal(await recipientEmail(p.profileId), undefined, 'blank address')
  await set({ email: p.email, deleted_at: new Date().toISOString() })
  assert.equal(await recipientEmail(p.profileId), undefined, 'deleted account')
})

test('recipients: the text version is that of the grant in force', async () => {
  const p = await newPerson()
  await grantText(p, 'v-old', 'Stara treść')
  assert.deepEqual(await recipient(p.profileId), { profile_id: p.profileId, email: p.email, text_version: 'v-old' })
  await decideOk(p, 'granted', 'granted')
  assert.equal((await recipient(p.profileId)).text_version, MARKETING_CONSENT_VERSION)
  await decideOk(p, 'withdrawn', 'withdrawn')
  await grantText(p, 'v-old', 'Stara treść')
  assert.equal((await recipient(p.profileId)).text_version, 'v-old')
})

test('the link in the e-mail withdraws the consent without a login; a repeat answers 200 and adds no row', async () => {
  const p = await newPerson()
  await decideOk(p, 'granted', 'granted')
  const link = { u: p.profileId, t: await unsubscribeToken(p.profileId) }
  for (let i = 0; i < 2; i++) {
    const r = await callFn('marketing-unsubscribe', null, link)
    assert.equal(r.status, 200, JSON.stringify(r.body))
    assert.deepEqual(r.body, { ok: true })
  }
  assert.deepEqual(await decisions(p.profileId), ['granted/settings', 'withdrawn/email_link'])
  const [, row] = await log(p.profileId)
  assert.equal(row.text, marketingConsentFullText('settings'))
})

test('a mail client\'s one-click form POST withdraws the consent too', async () => {
  const p = await newPerson()
  await decideOk(p, 'granted', 'granted')
  const q = new URLSearchParams({ u: p.profileId, t: await unsubscribeToken(p.profileId) })
  const res = await fetchEdge(`${localEnv().functionsUrl}/marketing-unsubscribe?${q}`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: 'List-Unsubscribe=One-Click',
  })
  assert.equal(res.status, 200, await res.text())
  assert.deepEqual(await decisions(p.profileId), ['granted/settings', 'withdrawn/email_link'])
})

test('a wrong, missing, foreign or digest token is 400 and the consent stays; the marketing token does not stop the digest', async () => {
  const p = await newPerson()
  const other = await newPerson()
  await decideOk(p, 'granted', 'granted')
  const digest = await digestUnsubscribeToken(p.profileId, localEnv().serviceKey)
  for (const t of ['nope', undefined, await unsubscribeToken(other.profileId), digest]) {
    const r = await callFn('marketing-unsubscribe', null, { u: p.profileId, t })
    assert.equal(r.status, 400, JSON.stringify(r.body))
    assert.deepEqual(r.body, { error: 'Ten link do wypisania jest nieprawidłowy.' })
  }
  assert.equal(await stateOf(p), 'granted')
  const reverse = await callFn('digest-unsubscribe', null, { u: p.profileId, t: await unsubscribeToken(p.profileId) })
  assert.equal(reverse.status, 400)
  const res = await fetchEdge(`${localEnv().functionsUrl}/marketing-unsubscribe`)
  assert.equal(res.status, 405)
})

test('export-my-data lists the answers, and only the person\'s own', async () => {
  const p = await newPerson()
  const other = await newPerson()
  await decideOk(p, 'granted', 'granted', { source: 'onboarding' })
  await decideOk(p, 'withdrawn', 'withdrawn')
  await decideOk(other, 'declined', 'declined')
  const r = await callFn('export-my-data', p, {})
  assert.equal(r.status, 200, JSON.stringify(r.body))
  assert.deepEqual(r.body.marketing_consents, (await log(p.profileId)).map(({ decision, text_version, text, source, created_at }) =>
    ({ decision, text_version, text, source, created_at })))
  assert.deepEqual(r.body.marketing_consents.map((c) => c.decision), ['granted', 'withdrawn'])
  assert.equal(r.body.policy_version_at_export, POLICY_VERSION, 'the policy version in force')
})

test('delete-my-account withdraws a given consent and keeps the rows; other states get no row; an old link still answers 200', async () => {
  const p = await newPerson()
  const refused = await newPerson()
  await decideOk(p, 'granted', 'granted')
  await decideOk(refused, 'declined', 'declined')
  const link = { u: p.profileId, t: await unsubscribeToken(p.profileId) }

  await deleteAccount(p)
  await deleteAccount(refused)

  assert.deepEqual(await decisions(p.profileId), ['granted/settings', 'withdrawn/account_deleted'])
  assert.deepEqual(await decisions(refused.profileId), ['declined/settings'])
  assert.equal((await callFn('marketing-unsubscribe', null, link)).status, 200)
  assert.equal((await log(p.profileId)).length, 2)
})
