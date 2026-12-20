// purge_gate_crossings() (migration 20261220180000_purge_gate_crossings.sql) deletes the Supabase
// copy of gate_crossings 90 days after a finished or cancelled race run, as the privacy policy
// promises, and leaves a recent run, an active run and the results alone (GC-1); anon cannot read
// the table (GC-2, migration 20261220190000_gate_crossings_no_anon_read.sql). Scenarios in
// docs/registration/scenario-matrix.md. LOCAL stack only.
import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { createClient } from '@supabase/supabase-js'
import { localEnv } from './helpers/stack.js'
import { db, rand } from './helpers/orders.js'

const ok = (r) => { assert.equal(r.error, null, r.error?.message); return r.data }
const anon = () => { const { url, anonKey } = localEnv(); return createClient(url, anonKey, { auth: { persistSession: false } }) }
const made = []
after(async () => {
  for (const id of made) await db().from('events').delete().eq('id', id)
})

const ago = (days) => new Date(Date.now() - days * 86400_000).toISOString()

async function runWithCrossing({ status, finishedDaysAgo }) {
  const ev = ok(await db().from('events').insert({ name: `Purge ${rand()}`, slug: `purge-${rand()}`, date: ago(100).slice(0, 10) }).select().single())
  made.push(ev.id)
  const cat = ok(await db().from('categories').insert({ event_id: ev.id, name: 'Bieg', slug: `b-${rand()}` }).select().single())
  const p = ok(await db().from('participants').insert({ event_id: ev.id, category_id: cat.id, first_name: 'Ala', last_name: 'Las' }).select().single())
  const run = ok(await db().from('race_runs').insert({
    category_id: cat.id, status, started_at: ago(finishedDaysAgo ?? 1),
    finished_at: finishedDaysAgo == null ? null : ago(finishedDaysAgo),
  }).select().single())
  const gc = ok(await db().from('gate_crossings').insert({
    race_run_id: run.id, participant_id: p.id, gate: 'finish', crossing_number: 1, confirmed_at: ago(finishedDaysAgo ?? 1),
  }).select().single())
  return gc.id
}

const exists = async (id) => (ok(await db().from('gate_crossings').select('id').eq('id', id))).length === 1

test('GC-1 purge_gate_crossings deletes crossings of runs finished or cancelled over 90 days ago, nothing else', async () => {
  const oldFinished = await runWithCrossing({ status: 'finished', finishedDaysAgo: 91 })
  const oldCancelled = await runWithCrossing({ status: 'cancelled', finishedDaysAgo: 120 })
  const recent = await runWithCrossing({ status: 'finished', finishedDaysAgo: 89 })
  const active = await runWithCrossing({ status: 'active', finishedDaysAgo: null })

  const { data: n, error } = await db().rpc('purge_gate_crossings')
  assert.equal(error, null, error?.message)
  assert.ok(n >= 2, `deleted ${n}`)
  assert.equal(await exists(oldFinished), false)
  assert.equal(await exists(oldCancelled), false)
  assert.equal(await exists(recent), true, 'a run finished 89 days ago keeps its crossings')
  assert.equal(await exists(active), true, 'an active run keeps its crossings')

  assert.ok((await anon().rpc('purge_gate_crossings')).error, 'anon cannot run the purge')
})

test('GC-2 the publishable key cannot read raw gate crossings', async () => {
  const id = await runWithCrossing({ status: 'finished', finishedDaysAgo: 1 })
  const { data, error } = await anon().from('gate_crossings').select('id').eq('id', id)
  assert.ok(error || data.length === 0, 'anon must not see the crossing')
  assert.equal(await exists(id), true, 'the service role still reads it')
})
