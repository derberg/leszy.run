import test from 'node:test'
import assert from 'node:assert/strict'
import { apiOrigins } from './originRule.js'

const at = (href) => { const u = new URL(href); return { protocol: u.protocol, hostname: u.hostname, host: u.host } }

test('over plain http the backend is on port 3001 of the machine that served the page', () => {
  for (const [page, host] of [
    ['http://localhost:3000/events', 'localhost'],
    ['http://timing-host.local:3000/', 'timing-host.local'],
    ['http://100.64.0.1:3000/', '100.64.0.1'],
  ]) {
    assert.deepEqual(apiOrigins(at(page)), { api: `http://${host}:3001`, ws: `ws://${host}:3001` })
  }
})

test('over https everything goes through the page origin, the WebSocket on /ws', () => {
  assert.deepEqual(apiOrigins(at('https://mac.example.ts.net:8444/events')),
    { api: '', ws: 'wss://mac.example.ts.net:8444/ws' })
  assert.deepEqual(apiOrigins(at('https://mac.example.ts.net/')),
    { api: '', ws: 'wss://mac.example.ts.net/ws' })
})

test('VITE_API_URL and VITE_WS_URL win on both schemes', () => {
  const env = { VITE_API_URL: 'http://localhost:3071', VITE_WS_URL: 'ws://localhost:3071' }
  for (const page of ['http://localhost:3072/', 'https://mac.example.ts.net:8444/']) {
    assert.deepEqual(apiOrigins(at(page), env), { api: 'http://localhost:3071', ws: 'ws://localhost:3071' })
  }
})

test('without a page (tests, build) it falls back to localhost', () => {
  assert.deepEqual(apiOrigins(undefined), { api: 'http://localhost:3001', ws: 'ws://localhost:3001' })
})
