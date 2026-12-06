import { describe, it, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { isTouchPhone } from '../../src/lib/shareEnv.js'

const media = (map) => (q) => ({ matches: !!map[q] })

describe('isTouchPhone', () => {
  afterEach(() => { delete globalThis.window })

  it('is false without a window (SSR, tests)', () => {
    assert.equal(isTouchPhone(), false)
  })
  it('is true for a coarse pointer with no hover', () => {
    globalThis.window = { matchMedia: media({ '(pointer: coarse)': true, '(hover: none)': true }) }
    assert.equal(isTouchPhone(), true)
  })
  it('is false for a mouse, and for a touch laptop that hovers', () => {
    globalThis.window = { matchMedia: media({}) }
    assert.equal(isTouchPhone(), false)
    globalThis.window = { matchMedia: media({ '(pointer: coarse)': true }) }
    assert.equal(isTouchPhone(), false)
  })
  it('is false when matchMedia throws', () => {
    globalThis.window = { matchMedia: () => { throw new Error('x') } }
    assert.equal(isTouchPhone(), false)
  })
})
