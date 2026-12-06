import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { buildResultsSnapshot, categoryView, latestRun, nearFinishInputs, isLive } from '../../src/lib/resultsSnapshot.js'

// A Supabase client over in-memory tables that understands the calls the
// builder makes. Every page read is logged as "<table> <from>".
function fakeSupabase(tables, { failOn, rpc, missingColumn } = {}) {
  const reads = []
  return {
    reads,
    ...(rpc ? { rpc: async (name, args) => rpc(name, args) } : {}),
    from(table) {
      const filters = []
      let selected = ''
      const builder = {
        select: (cols = '') => { selected = cols; return builder },
        order: () => builder,
        eq: (col, v) => { filters.push(r => r[col] === v); return builder },
        in: (col, vs) => { filters.push(r => vs.includes(r[col])); return builder },
        range: async (from, to) => {
          reads.push(`${table} ${from}`)
          if (missingColumn && selected.includes(missingColumn)) return { data: null, error: { message: `column ${missingColumn} does not exist` } }
          if (table === failOn) return { data: null, error: { message: 'boom' } }
          const rows = (tables[table] || []).filter(r => filters.every(f => f(r)))
          return { data: rows.slice(from, to + 1), error: null }
        },
      }
      return builder
    },
  }
}

const tables = {
  categories: [
    { id: 'c10', event_id: 'e1', name: '10 km', untimed: false },
    { id: 'cx', event_id: 'e2', name: 'other event', untimed: false },
  ],
  checkpoints: [{ id: 'cp1', event_id: 'e1', name: '5 km', km_marker: 5, private: false, is_near_finish: false }],
  checkpoint_categories: [],
  race_runs: [
    { id: 'old', category_id: 'c10', status: 'cancelled', created_at: '2026-10-17T08:00:00Z' },
    { id: 'run', category_id: 'c10', status: 'active', started_at: '2026-10-17T09:00:00Z', created_at: '2026-10-17T08:55:00Z' },
  ],
  participants_public: [{ id: 'p1', category_id: 'c10', bib_number: 7, first_name: 'Anna' }],
  results: [
    { id: 'r-old', race_run_id: 'old', participant_id: 'p1', status: 'started' },
    { id: 'r1', race_run_id: 'run', participant_id: 'p1', status: 'finished', finish_time: 'f' },
  ],
  checkpoint_observations: [{ id: 'o1', checkpoint_id: 'cp1', participant_id: 'p1', bib_number: 7, observed_at: '2026-10-17T09:20:00Z' }],
}

describe('buildResultsSnapshot partners', () => {
  it('carries only the event\'s partners the table lets anon read, as camelCase with no note or isPublic', async () => {
    const snap = await buildResultsSnapshot(fakeSupabase({
      ...tables,
      // RLS hides is_public = false rows from the anon key; the fake applies the same rule.
      event_partners: [
        { id: 'pa', event_id: 'e1', name: 'Public', logo_url: 'https://l/p.png', website_url: 'https://p.pl', sort_order: 0 },
        { id: 'pz', event_id: 'e2', name: 'Other event', logo_url: null, website_url: null, sort_order: 0 },
      ],
    }), 'e1')
    assert.deepEqual(snap.partners, [{ id: 'pa', name: 'Public', logoUrl: 'https://l/p.png', websiteUrl: 'https://p.pl' }])
    assert.deepEqual(Object.keys(snap.partners[0]).sort(), ['id', 'logoUrl', 'name', 'websiteUrl'])
  })

  it('is an empty list for an event with no partners', async () => {
    assert.deepEqual((await buildResultsSnapshot(fakeSupabase(tables), 'e1')).partners, [])
  })
})

describe('buildResultsSnapshot', () => {
  it('reads only the event and only the results of started runs', async () => {
    const snap = await buildResultsSnapshot(fakeSupabase(tables), 'e1')
    assert.deepEqual(snap.categories.map(c => c.id), ['c10'])
    assert.deepEqual(snap.raceRuns.map(r => r.id).sort(), ['old', 'run'])
    assert.deepEqual(snap.results.map(r => r.id), ['r1'])
    assert.equal(snap.observations.length, 1)
  })

  it('leaves out what the page never shows: untimed categories, private checkpoints, reads before the gun', async () => {
    const snap = await buildResultsSnapshot(fakeSupabase({
      ...tables,
      categories: [...tables.categories, { id: 'kids', event_id: 'e1', name: 'Bieg dziecięcy', untimed: true }],
      participants_public: [...tables.participants_public, { id: 'child', category_id: 'kids', bib_number: 900 }],
      checkpoints: [
        ...tables.checkpoints,
        { id: 'meta', event_id: 'e1', name: 'Meta', private: true, is_near_finish: false },
        { id: 'nf', event_id: 'e1', name: 'Tuż tuż', private: true, is_near_finish: true },
      ],
      checkpoint_observations: [
        ...tables.checkpoint_observations,
        { id: 'manual', checkpoint_id: 'meta', participant_id: 'p1', bib_number: 7, observed_at: '2026-10-17T10:30:00Z' },
        { id: 'near', checkpoint_id: 'nf', participant_id: 'p1', bib_number: 7, observed_at: '2026-10-17T10:25:00Z' },
        { id: 'ghost', checkpoint_id: 'cp1', participant_id: 'p1', bib_number: 7, observed_at: '2026-10-17T08:30:00Z' },
      ],
    }), 'e1')
    assert.deepEqual(snap.categories.map(c => c.id), ['c10'])
    assert.deepEqual(snap.participants.map(p => p.id), ['p1'])
    assert.deepEqual(snap.checkpoints.map(c => c.id).sort(), ['cp1', 'nf'])
    assert.deepEqual(snap.observations.map(o => o.id).sort(), ['near', 'o1'])
  })

  it('carries no observations before any run has started', async () => {
    const snap = await buildResultsSnapshot(fakeSupabase({ ...tables, race_runs: [] }), 'e1')
    assert.deepEqual(snap.observations, [])
  })

  it('reads past the 1000-row page PostgREST returns', async () => {
    const many = Array.from({ length: 2500 }, (_, i) => ({ id: `p${i}`, category_id: 'c10' }))
    const sb = fakeSupabase({ ...tables, participants_public: many })
    const snap = await buildResultsSnapshot(sb, 'e1')
    assert.equal(snap.participants.length, 2500)
    assert.deepEqual(sb.reads.filter(r => r.startsWith('participants_public')),
      ['participants_public 0', 'participants_public 1000', 'participants_public 2000'])
  })

  it('skips the dependent reads for an event with no categories or checkpoints', async () => {
    const sb = fakeSupabase(tables)
    const snap = await buildResultsSnapshot(sb, 'no-such-event')
    assert.deepEqual(sb.reads.sort(), ['categories 0', 'checkpoints 0', 'event_partners 0'])
    assert.deepEqual(snap.results, [])
  })

  it('throws when Supabase answers with an error, so the handler never caches a partial snapshot', async () => {
    await assert.rejects(buildResultsSnapshot(fakeSupabase(tables, { failOn: 'results' }), 'e1'), /boom/)
  })
})

describe('isLive', () => {
  it('is live only while a run is active', () => {
    assert.equal(isLive({ raceRuns: [{ status: 'finished' }, { status: 'active' }] }), true)
    assert.equal(isLive({ raceRuns: [{ status: 'finished' }, { status: 'pending' }] }), false)
  })
})

describe('latestRun', () => {
  it('takes the newest active or finished run and ignores cancelled and pending ones', () => {
    const runs = [
      { id: 'a', category_id: 'c', status: 'finished', created_at: '2026-01-01T10:00:00Z' },
      { id: 'b', category_id: 'c', status: 'active', created_at: '2026-01-01T11:00:00Z' },
      { id: 'c', category_id: 'c', status: 'cancelled', created_at: '2026-01-01T12:00:00Z' },
      { id: 'd', category_id: 'c', status: 'pending', created_at: '2026-01-01T13:00:00Z' },
    ]
    assert.equal(latestRun(runs, 'c').id, 'b')
    assert.equal(latestRun(runs, 'other'), null)
  })
})

describe('categoryView', () => {
  const run = { id: 'run', category_id: 'c10', status: 'active', started_at: '2026-10-17T09:00:00Z', created_at: '2026-10-17T08:55:00Z' }
  const base = {
    categories: [{ id: 'c10', name: '10 km' }, { id: 'c21', name: '21 km' }],
    checkpoints: [
      { id: 'cp10', name: '10 km', km_marker: 10, private: false },
      { id: 'cp5', name: '5 km', km_marker: 5, private: false },
      { id: 'hidden', name: 'meta', km_marker: 9, private: true },
      { id: 'only21', name: '15 km', km_marker: 15, private: false },
    ],
    checkpointCategories: [{ checkpoint_id: 'only21', category_id: 'c21' }],
    raceRuns: [run],
    participants: [
      { id: 'p1', category_id: 'c10', bib_number: 1, first_name: 'Anna', last_name: 'A' },
      { id: 'p2', category_id: 'c21', bib_number: 2, first_name: 'Ola', last_name: 'B' },
    ],
    results: [{ id: 'r1', race_run_id: 'run', participant_id: 'p1', start_time: 's', finish_time: null, duration_ms: null, gun_duration_ms: null, status: 'started' }],
    observations: [
      { id: 'ghost', checkpoint_id: 'cp5', participant_id: 'p1', bib_number: 1, observed_at: '2026-10-17T08:59:59Z' },
      { id: 'real', checkpoint_id: 'cp5', participant_id: 'p1', bib_number: 1, observed_at: '2026-10-17T09:20:00Z' },
      { id: 'other-cat', checkpoint_id: 'cp5', participant_id: 'p2', bib_number: 2, observed_at: '2026-10-17T09:21:00Z' },
      { id: 'unmatched', checkpoint_id: 'cp10', participant_id: null, bib_number: 99, observed_at: '2026-10-17T09:40:00Z' },
      { id: 'private', checkpoint_id: 'hidden', participant_id: 'p1', bib_number: 1, observed_at: '2026-10-17T09:50:00Z' },
    ],
  }

  it('is not loaded before the first snapshot arrives', () => {
    assert.equal(categoryView(null, 'c10').loaded, false)
  })

  it('shows public checkpoints the category passes, ordered by km', () => {
    assert.deepEqual(categoryView(base, 'c10').checkpoints.map(c => c.id), ['cp5', 'cp10'])
    assert.deepEqual(categoryView(base, 'c21').checkpoints.map(c => c.id), ['cp5', 'cp10', 'only21'])
  })

  it('joins each result to its participant in the shape the shared UI reads', () => {
    const v = categoryView(base, 'c10')
    assert.equal(v.raceRun.id, 'run')
    assert.equal(v.results[0].participantId, 'p1')
    assert.equal(v.results[0].startTime, 's')
    assert.equal(v.results[0].participant.firstName, 'Anna')
    assert.equal(v.results[0].participant.bibNumber, 1)
  })

  it('passes results to the ranking in bib order, so tied runners always show the same way', () => {
    const snap = {
      ...base,
      participants: [
        { id: 'pa', category_id: 'c10', bib_number: 30 },
        { id: 'pb', category_id: 'c10', bib_number: 4 },
        { id: 'pc', category_id: 'c10', bib_number: null },
      ],
      results: [
        { id: 'ra', race_run_id: 'run', participant_id: 'pa', status: 'dns' },
        { id: 'rc', race_run_id: 'run', participant_id: 'pc', status: 'dns' },
        { id: 'rb', race_run_id: 'run', participant_id: 'pb', status: 'dns' },
      ],
    }
    assert.deepEqual(categoryView(snap, 'c10').results.map(r => r.id), ['rb', 'ra', 'rc'])
  })

  it('drops observations from before the gun, from other categories and at private checkpoints', () => {
    assert.deepEqual(categoryView(base, 'c10').observations.map(o => o.id), ['real', 'unmatched'])
    assert.equal(categoryView(base, 'c10').observations[0].observedAt, '2026-10-17T09:20:00Z')
  })

  it('is loaded with no results when the category has no started run', () => {
    const v = categoryView({ ...base, raceRuns: [] }, 'c10')
    assert.equal(v.loaded, true)
    assert.equal(v.raceRun, null)
    assert.deepEqual(v.results, [])
    assert.equal(v.category.name, '10 km')
  })
})

describe('nearFinishInputs', () => {
  it('keeps only the observations at the near-finish checkpoint', () => {
    const snap = { observations: [{ checkpoint_id: 'nf' }, { checkpoint_id: 'cp5' }], participants: [1], results: [2] }
    const inputs = nearFinishInputs(snap, 'nf')
    assert.equal(inputs.observations.length, 1)
    assert.deepEqual(inputs.participants, [1])
    assert.deepEqual(inputs.results, [2])
  })
})

describe('buildResultsSnapshot teams', () => {
  const relay = {
    ...tables,
    categories: [
      { id: 'c10', event_id: 'e1', name: '10 km', untimed: false, team_mode: null },
      { id: 'sz', event_id: 'e1', name: 'Sztafeta', untimed: false, team_mode: 'relay_free', team_lap_count: null },
    ],
    race_runs: [...tables.race_runs, { id: 'srun', category_id: 'sz', status: 'active', started_at: '2026-12-06T10:00:00Z', created_at: '2026-12-06T09:55:00Z' }],
    participants_public: [
      ...tables.participants_public,
      { id: 's1', category_id: 'sz', bib_number: 301, first_name: 'Ola', last_name: 'Lis', team_id: 'T' },
      { id: 's2', category_id: 'sz', bib_number: 302, first_name: 'Jan', last_name: 'Wrona', team_id: 'T' },
    ],
    results: [...tables.results, { id: 'sr1', race_run_id: 'srun', participant_id: 's1', status: 'started' }, { id: 'sr2', race_run_id: 'srun', participant_id: 's2', status: 'started' }],
    team_laps: [
      { id: 'l1', race_run_id: 'srun', team_id: 'T', participant_id: 's1', closed_at: '2026-12-06T10:10:00Z', deleted_at: null },
      { id: 'l2', race_run_id: 'srun', team_id: 'T', participant_id: 's1', closed_at: '2026-12-06T10:10:30Z', deleted_at: '2026-12-06T10:12:00Z' },
      { id: 'l3', race_run_id: 'srun', team_id: 'T', participant_id: null, closed_at: '2026-12-06T10:20:00Z', deleted_at: null, status: 'candidate' },
    ],
  }
  const names = (name, args) => ({ data: name === 'results_team_names' && args.p_event_id === 'e1' ? [{ team_id: 'T', name: 'Zatyrani' }] : [], error: null })

  it('is null for an event with no team category, so its snapshot is unchanged', async () => {
    assert.equal((await buildResultsSnapshot(fakeSupabase(tables), 'e1')).teams, null)
  })

  it('carries the mode, the members, the live laps (never a removed one) and the names', async () => {
    const snap = await buildResultsSnapshot(fakeSupabase(relay, { rpc: names }), 'e1')
    assert.deepEqual(snap.teams.categories, { sz: { mode: 'relay_free', lapCount: null, lapMeters: null } })
    assert.deepEqual(snap.teams.members, { s1: { teamId: 'T', teamLeg: null }, s2: { teamId: 'T', teamLeg: null } })
    assert.deepEqual(snap.teams.laps.map(l => l.id), ['l1'])
    assert.deepEqual(Object.keys(snap.teams.laps[0]).sort(), ['closedAt', 'id', 'participantId', 'raceRunId', 'teamId'])
    assert.deepEqual(snap.teams.names, { T: 'Zatyrani' })
  })

  it('carries the loop length when set, and passes it to the category view', async () => {
    const withLoop = { ...relay, categories: relay.categories.map(c => c.id === 'sz' ? { ...c, team_lap_meters: 400 } : c) }
    const snap = await buildResultsSnapshot(fakeSupabase(withLoop, { rpc: names }), 'e1')
    assert.equal(snap.teams.categories.sz.lapMeters, 400)
    assert.equal(categoryView(snap, 'sz').team.lapMeters, 400)
  })

  it('a database without the loop length column keeps the team data, with no meters', async () => {
    const snap = await buildResultsSnapshot(fakeSupabase(relay, { rpc: names, missingColumn: 'team_lap_meters' }), 'e1')
    assert.deepEqual(snap.teams.categories, { sz: { mode: 'relay_free', lapCount: null, lapMeters: null } })
    assert.equal(snap.teams.laps.length, 1)
  })

  it('a failing team read leaves the rest of the page intact', async () => {
    const snap = await buildResultsSnapshot(fakeSupabase(relay, { failOn: 'team_laps' }), 'e1')
    assert.deepEqual(snap.teams.laps, [])
    assert.deepEqual(snap.teams.names, {}, 'no rpc: no names, labels come from the members')
    assert.equal(snap.results.length, 3)
  })

  it('categoryView hands a team category its run\'s laps and its members\' teams', async () => {
    const snap = await buildResultsSnapshot(fakeSupabase(relay, { rpc: names }), 'e1')
    const view = categoryView(snap, 'sz')
    assert.equal(view.team.mode, 'relay_free')
    assert.deepEqual(view.team.laps.map(l => l.id), ['l1'])
    assert.equal(view.results.find(r => r.participantId === 's1').participant.teamId, 'T')
    assert.equal(categoryView(snap, 'c10').team, null)
  })
})
