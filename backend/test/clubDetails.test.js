import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { buildClubDetails } from '../src/lib/clubDetails.js'

const ania = { username: 'ania', display_name: 'Ania A', deleted_at: null }
const tomek = { username: 'tomek', display_name: null, deleted_at: null }
const club = { id: 'c1', name: 'Wilki', created_at: '2026-10-28T12:00:00Z' }
const member = (user_id, role, joined_at, profile, extra = {}) =>
  ({ club_id: 'c1', user_id, role, status: 'active', joined_at, profile, ...extra })
const founded = { club_id: 'c1', event: 'joined', role: 'owner', occurred_at: '2026-10-28T12:00:01Z', profile: ania }

describe('buildClubDetails', () => {
  it('names the founder from the log, not the current owner, after a transfer', () => {
    const [c] = buildClubDetails({
      clubs: [club],
      members: [member('u1', 'member', '2026-10-28T12:00:00Z', ania), member('u2', 'owner', '2026-11-01T12:00:00Z', tomek)],
      log: [founded],
    })
    assert.deepEqual(c.founder, { name: 'Ania A', username: 'ania' })
    assert.deepEqual(c.members.map((m) => [m.name, m.role]), [['tomek', 'owner'], ['Ania A', 'member']])
  })

  it('names a founder who has left the club', () => {
    const [c] = buildClubDetails({
      clubs: [club],
      members: [member('u1', 'member', '2026-10-28T12:00:00Z', ania, { status: 'left' }), member('u2', 'owner', '2026-11-01T12:00:00Z', tomek)],
      log: [founded],
    })
    assert.equal(c.founder.name, 'Ania A')
    assert.equal(c.memberCount, 1)
    assert.deepEqual(c.members.map((m) => m.name), ['tomek'])
  })

  it('without a log entry takes whoever joined as the club was created', () => {
    const [c] = buildClubDetails({ clubs: [club], members: [member('u1', 'owner', '2026-10-28T12:00:00Z', ania)], log: [] })
    assert.equal(c.founder.name, 'Ania A')
  })

  it('leaves the founder unknown rather than naming a later owner', () => {
    const [c] = buildClubDetails({ clubs: [club], members: [member('u2', 'owner', '2026-11-01T12:00:00Z', tomek)], log: [] })
    assert.equal(c.founder, null)
  })

  it('lists a pending request but does not count it', () => {
    const [c] = buildClubDetails({
      clubs: [club],
      members: [member('u1', 'owner', '2026-10-28T12:00:00Z', ania), member('u2', 'member', null, tomek, { status: 'pending' })],
      log: [founded],
    })
    assert.equal(c.memberCount, 1)
    assert.deepEqual(c.members.map((m) => m.status), ['active', 'pending'])
  })

  it('shows an e-mail only for a person with no name and no username', () => {
    const nameless = { username: null, display_name: null, email: 'nowy@example.com', deleted_at: null }
    const [c] = buildClubDetails({
      clubs: [club],
      members: [
        member('u1', 'owner', '2026-10-28T12:00:00Z', { ...ania, email: 'ania@example.com' }),
        member('u2', 'member', '2026-11-01T12:00:00Z', nameless),
        member('u3', 'member', '2026-11-02T12:00:00Z', { ...nameless, deleted_at: '2026-11-03T12:00:00Z' }),
      ],
      log: [],
    })
    assert.deepEqual(c.members.map((m) => m.name), ['Ania A', 'nowy@example.com', 'Usunięte konto'])
    assert.ok(!JSON.stringify(c).includes('ania@example.com'))
  })

  it('lists the newest club first, one without members included', () => {
    const newer = { id: 'c2', name: 'Rysie', created_at: '2026-12-01T12:00:00Z' }
    const out = buildClubDetails({ clubs: [club, newer], members: [], log: [] })
    assert.deepEqual(out.map((c) => [c.name, c.memberCount]), [['Rysie', 0], ['Wilki', 0]])
  })
})
