import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { clubFilterStatus } from '../../src/lib/clubFilter.js'
import { safeFromPath } from '../../src/lib/safeFrom.js'

const member = { id: 'u1', club: 'Klub Testowy' }
const status = (over) => clubFilterStatus({ requested: true, authLoading: false, user: member, clubCheck: 'idle', favoritesReady: true, favoritesFailed: false, hasClubStars: true, ...over })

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
    assert.equal(status({ user: { id: 'u1', club: null }, clubCheck: 'done' }), 'no-club')
  })
  it('does not believe a cached user without a club until the session is re-read', () => {
    const cached = { id: 'u1', club: null }
    assert.equal(status({ user: cached }), 'pending')
    assert.equal(status({ user: cached, clubCheck: 'running' }), 'pending')
    assert.equal(status({ clubCheck: 'running' }), 'pending', 'the club is known, its stars are being re-read')
    assert.equal(status({ clubCheck: 'done' }), 'on')
  })
  it('tells a club without stars from stars that did not load', () => {
    assert.equal(status({ hasClubStars: false }), 'empty')
    assert.equal(status({ hasClubStars: false, favoritesFailed: true }), 'error')
  })
  it('comes back to the filtered calendar after login', () => {
    assert.equal(safeFromPath('/kalendarz?club', 'https://www.leszy.run'), '/kalendarz?club')
  })
})
