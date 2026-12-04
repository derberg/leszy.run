// checkpoint_passes: a checkpoint with record_every_pass keeps every volunteer entry (a relay gate
// sees the same bib many times) in a table of its own; an ordinary checkpoint is unchanged.
// Scenarios CP-1…CP-5 in docs/registration/scenario-matrix.md. LOCAL stack only.
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { createClient } from '@supabase/supabase-js'
import { admin, localEnv, authenticatedClient } from './helpers/stack.js'

const ok = (r) => { assert.equal(r.error, null, r.error?.message); return r.data }
const PIN = '1357924680'
let eventId, everyId, plainId

const write = async (checkpointId, observation, pin = PIN) => {
  const res = await fetch(`${localEnv().url}/functions/v1/checkpoint-write`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'observe', checkpoint_id: checkpointId, pin, observation }),
  })
  return { status: res.status, body: await res.json() }
}
const obs = (bib, extra = {}) => ({ id: crypto.randomUUID(), bib_number: bib, observed_at: new Date().toISOString(), source: 'manual', ...extra })
const passes = async (cp, bib) => ok(await admin().from('checkpoint_passes').select('id').eq('checkpoint_id', cp).eq('bib_number', bib))

before(async () => {
  const stamp = crypto.randomUUID().slice(0, 8)
  eventId = ok(await admin().from('events').insert({ name: `[e2e-test] cp passes ${stamp}`, slug: `cp-passes-${stamp}`, visibility: 'private' }).select('id').single()).id
  everyId = ok(await admin().from('checkpoints').insert({ event_id: eventId, name: 'Zmiana', record_every_pass: true }).select('id').single()).id
  plainId = ok(await admin().from('checkpoints').insert({ event_id: eventId, name: 'Zwykły' }).select('id').single()).id
  ok(await admin().from('event_secrets').upsert({ event_id: eventId, checkpoint_pin: PIN }, { onConflict: 'event_id' }))
})
after(async () => {
  await admin().from('event_secrets').delete().eq('event_id', eventId)
  await admin().from('pin_attempts').delete().eq('event_id', eventId)
  await admin().from('events').delete().eq('id', eventId)
})

test('CP-1 every pass keeps the same bib twice', async () => {
  const a = obs(7), b = obs(7)
  for (const o of [a, b]) {
    const r = await write(everyId, o)
    assert.equal(r.status, 200)
    assert.deepEqual(r.body.data, [{ id: o.id }])
  }
  assert.equal((await passes(everyId, 7)).length, 2)
  const { count } = await admin().from('checkpoint_observations').select('id', { count: 'exact', head: true }).eq('checkpoint_id', everyId)
  assert.equal(count, 0)
})

test('CP-2 a re-sent id stores nothing new and answers its id', async () => {
  const o = obs(8)
  for (let i = 0; i < 2; i++) {
    const r = await write(everyId, o)
    assert.equal(r.status, 200)
    assert.deepEqual(r.body.data, [{ id: o.id }])
  }
  assert.equal((await passes(everyId, 8)).length, 1)
})

test('CP-3 an ordinary checkpoint still refuses a second entry', async () => {
  // Unchanged behaviour: the priority trigger drops any second entry of a bib (200, no row), a
  // re-sent one included; checkpoint_passes is never touched.
  const first = obs(9)
  assert.deepEqual((await write(plainId, first)).body.data, [{ id: first.id }])
  for (const again of [obs(9), first]) {
    const r = await write(plainId, again)
    assert.equal(r.status, 200)
    assert.deepEqual(r.body.data, [])
  }
  assert.equal((await passes(plainId, 9)).length, 0)
  const { count } = await admin().from('checkpoint_observations').select('id', { count: 'exact', head: true }).eq('checkpoint_id', plainId).eq('bib_number', 9)
  assert.equal(count, 1)
})

test('CP-4 anon and authenticated cannot read or write checkpoint_passes', async () => {
  const { url, anonKey } = localEnv()
  const anon = createClient(url, anonKey, { auth: { persistSession: false } })
  for (const [who, client] of [['anon', anon], ['authenticated', authenticatedClient()]]) {
    const read = await client.from('checkpoint_passes').select('id').limit(1)
    assert.ok(read.error || read.data.length === 0, `${who} read refused or empty`)
    const ins = await client.from('checkpoint_passes').insert({ checkpoint_id: everyId, bib_number: 5, observed_at: new Date().toISOString() })
    assert.ok(ins.error, `${who} insert refused`)
  }
  assert.equal((await passes(everyId, 5)).length, 0)
})

test('CP-5 an rfid entry at an every-pass checkpoint still goes to checkpoint_observations', async () => {
  const o = obs(11, { source: 'rfid' })
  const r = await write(everyId, o)
  assert.equal(r.status, 200)
  assert.deepEqual(r.body.data, [{ id: o.id }])
  assert.equal((await passes(everyId, 11)).length, 0)
  const { count } = await admin().from('checkpoint_observations').select('id', { count: 'exact', head: true }).eq('checkpoint_id', everyId).eq('bib_number', 11)
  assert.equal(count, 1)
})

test('an invalid bib or observed_at at an every-pass checkpoint is 400 invalid_observation', async () => {
  for (const bad of [obs(0), obs(100000), obs(5, { observed_at: 'nope' }), obs(5, { observed_at: new Date(Date.now() - 10 * 86400_000).toISOString() })]) {
    const r = await write(everyId, bad)
    assert.equal(r.status, 400)
    assert.equal(r.body.code, 'invalid_observation')
  }
})
