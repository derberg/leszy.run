import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { canShareResult, hasResultImage, teamShownStatus, resultImageUrl, isResultImage } from '../../src/lib/resultImage.js'

describe('hasResultImage', () => {
  it('is true for a result or a status', () => {
    for (const positionType of ['final', 'dnf', 'dsq', 'dns']) assert.equal(hasResultImage({ positionType }, 7), true)
  })
  it('is false on course, with no summary or with no bib', () => {
    assert.equal(hasResultImage({ positionType: 'checkpoint' }, 7), false)
    assert.equal(hasResultImage({ positionType: 'started' }, 7), false)
    assert.equal(hasResultImage(null, 7), false)
    assert.equal(hasResultImage({ positionType: 'final' }, null), false)
  })
})

describe('hasResultImage for a relay member', () => {
  const dnsOwn = { positionType: 'dns' }
  const team = (status, position = null) => ({ status, position })
  it('the team decides, not the member\'s own DNS', () => {
    assert.equal(hasResultImage(dnsOwn, 7, { team: team('racing'), raceOver: false }), false)
    assert.equal(hasResultImage(dnsOwn, 7, { team: team('finished', 2), raceOver: false }), true)
    assert.equal(hasResultImage(dnsOwn, 7, { team: team('racing', 2), raceOver: true }), true)
    assert.equal(hasResultImage(dnsOwn, 7, { team: team('dnf', 3), raceOver: false }), true)
    assert.equal(hasResultImage(dnsOwn, 7, { team: team('dns'), raceOver: true }), true)
    assert.equal(hasResultImage({ positionType: 'final' }, 7, { team: team('racing'), raceOver: false }), false)
    assert.equal(hasResultImage(dnsOwn, null, { team: team('finished', 1) }), false)
  })
  it('teamShownStatus', () => {
    assert.equal(teamShownStatus(null, true), null)
    assert.equal(teamShownStatus(team('finished'), true), null)
    assert.equal(teamShownStatus(team('finished', 1), false), 'final')
  })
})

describe('canShareResult', () => {
  it('needs a bib and a finished race', () => {
    assert.equal(canShareResult(7, true), true)
    assert.equal(canShareResult(7, false), false)
    assert.equal(canShareResult(null, true), false)
  })
})

describe('resultImageUrl', () => {
  it('asks for the story', () => {
    assert.equal(resultImageUrl('a-b', 7), '/api/result-og?slug=a-b&nr=7&v=story')
  })
})

describe('isResultImage', () => {
  const res = (o) => ({ ok: true, url: 'http://x/api/result-og', headers: new Map([['content-type', 'image/png']]), ...o })
  it('accepts the PNG', () => assert.equal(isResultImage(res({})), true))
  it('refuses the redirected fallback and errors', () => {
    assert.equal(isResultImage(res({ url: 'http://x/og-image.png' })), false)
    assert.equal(isResultImage(res({ ok: false })), false)
    assert.equal(isResultImage(res({ headers: new Map([['content-type', 'text/html']]) })), false)
  })
})
