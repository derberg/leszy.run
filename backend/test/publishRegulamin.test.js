import { test } from 'node:test'
import assert from 'node:assert/strict'
import { regulaminUrlUpdate } from '../src/lib/publishRegulamin.js'

const ce = (over = {}) => ({ source: 'dostartu', source_id: '17494', regulamin_url: 'https://dostartu.pl/statute_files/17494_pl.pdf', locked_fields: [], ...over })
const sa = (over = {}) => ({ source: 'dostartu', source_id: '17494', regulamin_url: 'https://szybkadycha.pl/dla-zawodnika/regulamin/', ...over })

test('a replaced regulamin reaches the published row', () => {
  // Pyrzycka Szybka Dycha, 2026-12-17: the dead statute link stayed public
  // after scraper_all held the organizer's page.
  assert.deepEqual(regulaminUrlUpdate(ce(), sa()).upd, { regulamin_url: 'https://szybkadycha.pl/dla-zawodnika/regulamin/' })
})

test('a cleared regulamin clears the published row', () => {
  assert.deepEqual(regulaminUrlUpdate(ce(), sa({ regulamin_url: null })).upd, { regulamin_url: null })
  assert.deepEqual(regulaminUrlUpdate(ce(), sa({ regulamin_url: '  ' })).upd, { regulamin_url: null })
})

test('an empty published row is filled from any matching record', () => {
  assert.deepEqual(regulaminUrlUpdate(ce({ regulamin_url: null }), sa({ source: 'b4sport', source_id: '1' })).upd,
    { regulamin_url: 'https://szybkadycha.pl/dla-zawodnika/regulamin/' })
})

test('a locked value stays', () => {
  const r = regulaminUrlUpdate(ce({ locked_fields: ['regulamin_url'] }), sa())
  assert.deepEqual(r.upd, {})
  assert.equal(r.skipped[0].reason, 'locked')
  assert.deepEqual(regulaminUrlUpdate(ce({ locked_fields: ['regulamin_url'] }), sa({ regulamin_url: null })).upd, {})
  assert.deepEqual(regulaminUrlUpdate(ce({ community_locked_fields: ['regulamin_url'] }), sa()).upd, {})
})

test('another record matched to the row neither replaces nor clears its link', () => {
  const other = sa({ source: 'maratonypolskie', source_id: '88000', regulamin_url: 'https://x.pl/r.pdf' })
  const r = regulaminUrlUpdate(ce(), other)
  assert.deepEqual(r.upd, {})
  assert.equal(r.skipped[0].reason, 'already_populated')
  assert.deepEqual(regulaminUrlUpdate(ce(), { ...other, regulamin_url: null }).upd, {})
})

test('an equal value writes nothing', () => {
  assert.deepEqual(regulaminUrlUpdate(ce(), sa({ regulamin_url: ce().regulamin_url })), { upd: {}, skipped: [] })
})
