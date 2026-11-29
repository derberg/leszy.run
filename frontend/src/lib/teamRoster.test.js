// Run: node --test frontend/src/lib/teamRoster.test.js
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { teamRoster, bibText } from './teamRoster.js'
import { teamLabels } from './teamGroups.js'

const P = (id, teamId, categoryId, lastName, bibNumber, registrationId = null) =>
  ({ id, teamId, categoryId, firstName: 'X', lastName, bibNumber, registrationId })

test('numbers teams across categories by label and puts the captain first', () => {
  const cats = [{ id: 'c1' }, { id: 'c2' }]
  const ps = [
    P('a', 't1', 'c1', 'Nowak', 5, 'r1'), P('b', 't1', 'c1', 'Kowal', 3, 'r2'),
    P('c', 't2', 'c1', 'Adamek', 7, 'r3'),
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
