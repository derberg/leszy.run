import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { hasResultImage, resultImageUrl, isResultImage } from '../../src/lib/resultImage.js'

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
