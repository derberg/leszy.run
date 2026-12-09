import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { PDFDocument } from 'pdf-lib'
import { resultsSections, resultsCsv, resultsFilename, eventCompleted } from '../../src/lib/resultsExport.js'
import { buildResultsPdf } from '../../src/lib/resultsPdf.js'

const GUN = '2026-12-06T09:00:00Z'
const font = (name) => new Uint8Array(readFileSync(new URL(`../../og-fonts/${name}`, import.meta.url)))
const fonts = { regular: font('Rajdhani-Medium.ttf'), bold: font('Rajdhani-SemiBold.ttf') }

const part = (id, bib, cat, extra = {}) => ({ id, category_id: cat, bib_number: bib, first_name: id, last_name: 'Żółć', gender: 'K', ...extra })
const res = (id, pid, run, extra) => ({ id, race_run_id: run, participant_id: pid, status: 'finished', ...extra })

const snapshot = {
  categories: [{ id: 'c10', name: '10 km' }, { id: 'cr', name: 'Sztafeta' }, { id: 'cx', name: 'Nie ruszyła' }],
  checkpoints: [{ id: 'k5', name: '5 km', km_marker: 5, private: false }],
  checkpointCategories: [],
  raceRuns: [
    { id: 'run10', category_id: 'c10', status: 'finished', started_at: GUN, created_at: GUN },
    { id: 'runr', category_id: 'cr', status: 'finished', started_at: GUN, created_at: GUN },
  ],
  participants: [
    part('p1', 1, 'c10'), part('p2', 2, 'c10', { deleted_at: '2026-12-07' }), part('p3', 3, 'c10', { gender: 'M' }),
    part('a1', 11, 'cr'), part('a2', 12, 'cr'), part('b1', 21, 'cr'),
  ],
  results: [
    res('r1', 'p1', 'run10', { finish_time: 'f', start_time: GUN, duration_ms: 2400000, gun_duration_ms: 2401000 }),
    res('r2', 'p2', 'run10', { finish_time: 'f', start_time: GUN, duration_ms: 2500000, gun_duration_ms: 2501000 }),
    res('r3', 'p3', 'run10', { status: 'dns', finish_time: 'f', gun_duration_ms: 9 }),
    ...['a1', 'a2', 'b1'].map((p, i) => res(`t${i}`, p, 'runr', { status: 'dns' })),
  ],
  observations: [
    { checkpoint_id: 'k5', participant_id: 'p1', bib_number: 1, observed_at: '2026-12-06T09:20:00Z' },
    { checkpoint_id: 'k5', participant_id: 'p3', bib_number: 3, observed_at: '2026-12-06T09:21:00Z' },
  ],
  teams: {
    categories: { cr: { mode: 'relay_free', lapCount: null, lapMeters: 400 } },
    members: { a1: { teamId: 'A', teamLeg: null }, a2: { teamId: 'A', teamLeg: null }, b1: { teamId: 'B', teamLeg: null } },
    names: { A: 'Alfa', B: 'Beta' },
    laps: [
      { id: 'l1', raceRunId: 'runr', teamId: 'A', participantId: 'a1', closedAt: '2026-12-06T09:02:00Z' },
      { id: 'l2', raceRunId: 'runr', teamId: 'A', participantId: 'a2', closedAt: '2026-12-06T09:04:00Z' },
      { id: 'l3', raceRunId: 'runr', teamId: 'B', participantId: 'b1', closedAt: '2026-12-06T09:03:00Z' },
    ],
  },
  partners: [],
}

describe('resultsSections', () => {
  const sections = resultsSections(snapshot, ['c10', 'cr', 'cx'])

  it('one table per individual category, two per relay, none without a run', () => {
    assert.deepEqual(sections.map(s => s.title), ['10 km', 'Sztafeta — drużyny', 'Sztafeta — zawodnicy'])
  })

  it('individual rows: places, anonymised names, no DNS times, no splits', () => {
    const [ind] = sections
    assert.deepEqual(ind.columns.map(c => c.title), ['Poz.', 'Nr', 'Zawodnik', 'Płeć', 'Brutto', 'Netto', 'Status'])
    const [first, second, dns] = ind.rows
    assert.equal(first.pos, '1')
    assert.equal(first.name, 'p1 Żółć')
    assert.equal(first.gun, '0:40:01')
    assert.ok(!Object.keys(first).some(k => k.startsWith('cp:')))
    assert.equal(second.name, 'Uczestnik anonimowy')
    assert.equal(dns.status, 'DNS')
    assert.equal(dns.pos, '')
    assert.equal(dns.gun, '')
  })

  it('relay teams ranked by laps with distance and squad', () => {
    const teams = sections[1]
    assert.deepEqual(teams.rows.map(r => [r.pos, r.team, r.laps, r.distance]), [['1', 'Alfa', '2', '800 m'], ['2', 'Beta', '1', '400 m']])
    assert.match(teams.rows[0].squad, /a1 Żółć \(#11\)/)
    assert.equal(teams.rows[1].gap, '−1 okr.')
  })

  it('relay runners with their team', () => {
    const runners = sections[2]
    assert.equal(runners.rows.length, 3)
    assert.ok(runners.rows.every(r => r.team === 'Alfa' || r.team === 'Beta'))
  })
})

describe('resultsCsv', () => {
  const csv = resultsCsv({ name: 'Bieg', date: '2026-12-06' }, resultsSections(snapshot, ['c10', 'cr']))
  it('starts with the BOM and uses ; with quoted cells', () => {
    assert.ok(csv.startsWith('﻿"Bieg";"2026-12-06"\r\n'))
    assert.match(csv, /"Poz\.";"Nr";"Zawodnik"/)
  })
  it('defuses a leading formula character', () => {
    const out = resultsCsv({ name: '=HYPERLINK()' }, [{ title: '+x', columns: [{ key: 'a', title: '-y' }], rows: [{ a: '@z' }] }])
    assert.match(out, /"'=HYPERLINK\(\)"/)
    assert.match(out, /"'\+x"/)
    assert.match(out, /"'-y"/)
    assert.match(out, /"'@z"/)
    assert.match(resultsCsv({ name: '  =1+1' }, []), /"'  =1\+1"/)
  })
})

describe('resultsFilename', () => {
  it('ascii only', () => {
    assert.equal(resultsFilename('ii-sztafeta-mikolajow', 'Sztafeta Łódź', 'pdf'), 'wyniki-ii-sztafeta-mikolajow-sztafeta-lodz.pdf')
    assert.equal(resultsFilename('bieg', null, 'csv'), 'wyniki-bieg.csv')
  })
})

describe('buildResultsPdf', () => {
  const event = { name: 'II Sztafeta Mikołajów — Wataha i Przyjaciele', date: '2026-12-06', location: 'Szubin' }
  const generatedAt = new Date('2026-12-09T10:00:00Z')

  it('builds a PDF that loads back', async () => {
    const bytes = await buildResultsPdf({ sections: resultsSections(snapshot, ['c10', 'cr']), event, generatedAt, fonts })
    assert.equal(new TextDecoder().decode(bytes.slice(0, 4)), '%PDF')
    assert.equal((await PDFDocument.load(bytes)).getPageCount(), 1)
  })

  it('a long table spans several pages', async () => {
    const rows = Array.from({ length: 400 }, (_, i) => ({ pos: String(i + 1), name: `Zawodnik bardzo długie nazwisko ${i}` }))
    const sections = [{ title: 'Duża', columns: [{ key: 'pos', title: 'Poz.', weight: 1 }, { key: 'name', title: 'Zawodnik', weight: 4 }], rows }]
    const doc = await PDFDocument.load(await buildResultsPdf({ sections, event, generatedAt, fonts }))
    assert.ok(doc.getPageCount() > 1)
  })

  it('no sections still builds one page', async () => {
    const doc = await PDFDocument.load(await buildResultsPdf({ sections: [], event, generatedAt, fonts }))
    assert.equal(doc.getPageCount(), 1)
  })
})

describe('eventCompleted', () => {
  const run = (cat, status) => ({ id: `r-${cat}`, category_id: cat, status, started_at: GUN, created_at: GUN })
  const snap = (...runs) => ({ raceRuns: runs })

  it('no while any category still runs', () => {
    assert.equal(eventCompleted(snap(run('a', 'finished'), run('b', 'active')), ['a', 'b'], false), false)
  })
  it('no while a listed category has not started', () => {
    assert.equal(eventCompleted(snap(run('a', 'finished')), ['a', 'b'], false), false)
  })
  it('yes once every category is finished', () => {
    assert.equal(eventCompleted(snap(run('a', 'finished'), run('b', 'finished')), ['a', 'b'], false), true)
  })
  it('a cancelled run does not count as finished', () => {
    assert.equal(eventCompleted(snap(run('a', 'cancelled')), ['a'], false), false)
  })
  it('after the event day a run left active does not block it', () => {
    assert.equal(eventCompleted(snap(run('a', 'active')), ['a'], true), true)
  })
  it('no snapshot or no categories: no', () => {
    assert.equal(eventCompleted(null, ['a'], true), false)
    assert.equal(eventCompleted(snap(), [], true), false)
    assert.equal(eventCompleted(snap(), ['a'], true), false)
  })
})
