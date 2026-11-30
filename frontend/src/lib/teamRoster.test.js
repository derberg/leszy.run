// Run: node --test frontend/src/lib/teamRoster.test.js
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { teamRoster, bibText } from './teamRoster.js'
import { teamLabels } from './teamGroups.js'

const P = (id, teamId, categoryId, lastName, bibNumber, registrationId = null, createdAt = '2026-11-01T10:00:00Z') =>
  ({ id, teamId, categoryId, firstName: 'X', lastName, bibNumber, registrationId, createdAt })

test('numbers teams across categories in registration order and puts the captain first', () => {
  const cats = [{ id: 'c1' }, { id: 'c2' }]
  const ps = [
    P('a', 't1', 'c1', 'Nowak', 5, 'r1'), P('b', 't1', 'c1', 'Kowal', 3, 'r2'),
    P('c', 't2', 'c1', 'Adamek', 7, 'r3', '2026-10-01T10:00:00Z'),
    P('d', 't3', 'c2', 'Zając', 9),
  ]
  const labels = teamLabels(ps, { t1: 'Renifery', t2: 'Elfy' })
  const [c1, c2] = teamRoster(cats, ps, labels, { t1: 'r1', t2: 'missing' })
  assert.deepEqual(c1.teams.map(t => [t.number, t.text]), [[1, 'Elfy'], [2, 'Renifery']])
  assert.equal(c1.teams[1].captain.id, 'a')
  assert.deepEqual(c1.teams[1].members.map(p => p.id), ['a', 'b'])
  assert.equal(c1.teams[0].captain, null)
  assert.deepEqual(c2.teams.map(t => [t.number, t.captain]), [[3, null]])
})

test('bib text', () => {
  assert.equal(bibText({ bibNumber: 12 }), '#12')
  assert.equal(bibText({ bibNumber: null }), '')
})

test('printout escapes names and lists captain and squad', async () => {
  const { teamRosterHtml } = await import('./teamRosterPrint.js')
  const cap = { firstName: 'Ala', lastName: 'Ł<b>', bibNumber: 4 }
  const mem = { firstName: 'Ola', lastName: 'Nowak', bibNumber: null }
  const html = teamRosterHtml('Bieg & Co', [{ category: { name: 'Sztafeta' }, teams: [{ number: 1, text: 'Elfy', captain: cap, members: [cap, mem] }] }])
  assert.match(html, /Bieg &amp; Co/)
  assert.match(html, /<b>Ala Ł&lt;b&gt;<\/b><br><span class="bib">#4<\/span>/)
  assert.match(html, /Ola Nowak(<br>|<\/td>)/)
})

test('numbers do not move when names arrive late or a team is added', () => {
  const cats = [{ id: 'c1' }]
  const ps = [
    P('a', 't1', 'c1', 'Zając', 1, null, '2026-11-01T10:00:00Z'),
    P('b', 't2', 'c1', 'Adamek', 2, null, '2026-11-02T10:00:00Z'),
  ]
  const num = (list, names) => Object.fromEntries(teamRoster(cats, list, teamLabels(list, names)).flatMap(r => r.teams).map(t => [t.teamId, t.number]))
  const offline = num(ps, {})
  assert.deepEqual(offline, { t1: 1, t2: 2 })
  assert.deepEqual(num(ps, { t1: 'Zebry', t2: 'Antylopy' }), offline)
  const added = [...ps, P('c', 't0', 'c1', 'Aaa', 3, null, '2026-11-03T10:00:00Z')]
  assert.deepEqual(num(added, {}), { ...offline, t0: 3 })
})

test('team cards: one card per team with the baton number, every bib and the captain marked', async () => {
  const { teamCardsHtml } = await import('./teamRosterPrint.js')
  const ps = [
    P('a', 't1', 'c1', 'Nowak', 5, 'r1'), P('b', 't1', 'c1', 'Kowal<', 3, 'r2'),
    P('c', 't2', 'c1', 'Adamek', null, 'r3', '2026-10-01T10:00:00Z'),
  ]
  const roster = teamRoster([{ id: 'c1', name: 'Sztafeta' }], ps, teamLabels(ps, { t1: 'Renifery' }), { t1: 'r1' })
  const html = teamCardsHtml('Bieg Mikołajów', roster)
  assert.equal(html.match(/class="card"/g).length, 2)
  assert.match(html, /Pałka nr<\/span><b>2<\/b>/)
  assert.match(html, /<td class="bibcol">5<\/td><td>X Nowak <span class="kpt">\(kapitan\)<\/span>/)
  assert.match(html, /<td class="bibcol">3<\/td><td>X Kowal&lt;<\/td>/)
  assert.match(html, /<td class="bibcol">—<\/td><td>X Adamek<\/td>/)
})
