// allRowsIn: an `.in()` read split so no request carries more than IN_CHUNK ids in its URL
// (organizer-vouchers' redeemedEntries; gift voucher final review #6).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { IN_CHUNK, PAGE, allRowsIn } from '../../../supabase/functions/_shared/registration/allRows.js'

/** A fake PostgREST query over `rows` keyed by `id`, recording the id lists it was asked for. */
function fakeTable(rows, asked) {
  return (ids) => {
    asked.push(ids.length)
    const hit = rows.filter((r) => ids.includes(r.key))
    return { range: async (from, to) => ({ data: hit.slice(from, to + 1), error: null }) }
  }
}

test('allRowsIn: every row of every id, at most IN_CHUNK ids per request, no request for no ids', async () => {
  assert.equal(IN_CHUNK, 100)
  const ids = Array.from({ length: 250 }, (_, i) => `id-${i}`)
  const rows = ids.flatMap((key) => [{ key, n: 1 }, { key, n: 2 }])
  const asked = []
  const out = await allRowsIn(ids, fakeTable(rows, asked))
  assert.equal(out.length, 500)
  assert.deepEqual(asked, [100, 100, 50])
  assert.deepEqual(new Set(out.map((r) => r.key)), new Set(ids))

  const none = []
  assert.deepEqual(await allRowsIn([], fakeTable(rows, none)), [])
  assert.deepEqual(none, [])
})

test('allRowsIn pages within a chunk past PAGE rows', async () => {
  const rows = Array.from({ length: PAGE + 5 }, (_, i) => ({ key: 'one', n: i }))
  const out = await allRowsIn(['one'], fakeTable(rows, []))
  assert.equal(out.length, PAGE + 5)
})

test('allRowsIn surfaces a query error', async () => {
  const failing = () => ({ range: async () => ({ data: null, error: new Error('boom') }) })
  await assert.rejects(allRowsIn(['a'], failing), /boom/)
})
