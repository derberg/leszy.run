import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { clubFilterStatus } from '../../src/lib/clubFilter.js'
import { safeFromPath } from '../../src/lib/safeFrom.js'

const member = { id: 'u1', club: 'Klub Testowy' }
const status = (over) => clubFilterStatus({ requested: true, authLoading: false, user: member, favoritesReady: true, ...over })

describe('clubFilterStatus', () => {
  it('is off unless asked for', () => assert.equal(status({ requested: false }), 'off'))
  it('is on for a club member', () => assert.equal(status({}), 'on'))
  it('waits for the session and for the club stars', () => {
    assert.equal(status({ user: null, authLoading: true }), 'pending')
    assert.equal(status({ user: { id: 'u1', club: null }, authLoading: true }), 'pending')
    assert.equal(status({ favoritesReady: false }), 'pending')
  })
  it('does not filter for a visitor or somebody without a club', () => {
    assert.equal(status({ user: null, favoritesReady: false }), 'login')
    assert.equal(status({ user: { id: 'u1', club: null } }), 'no-club')
  })
  it('comes back to the filtered calendar after login', () => {
    assert.equal(safeFromPath('/kalendarz?club', 'https://www.leszy.run'), '/kalendarz?club')
  })
})
