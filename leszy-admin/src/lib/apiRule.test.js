import { test } from 'node:test'
import assert from 'node:assert/strict'
import { apiOrigin } from './apiRule.js'

test('a page on this machine calls the API port directly', () => {
  for (const h of ['127.0.0.1', 'localhost', '[::1]']) assert.equal(apiOrigin(h), 'http://127.0.0.1:3004', h)
})

test('a page on a phone calls its own origin', () => {
  assert.equal(apiOrigin('mac.example.ts.net'), '')
})
