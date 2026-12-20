import { test } from 'node:test'
import assert from 'node:assert/strict'
import { normalizeReaderBase, createR700 } from '../src/r700.js'

test('normalizeReaderBase handles bare IP, hostname, https URL, trailing slash', () => {
  assert.equal(normalizeReaderBase('192.168.1.50'), 'https://192.168.1.50')
  assert.equal(normalizeReaderBase('impinj-xx.local/'), 'https://impinj-xx.local')
  assert.equal(normalizeReaderBase('https://impinj-xx.local/'), 'https://impinj-xx.local')
})

function capture(responses = {}) {
  const calls = []
  const fetchImpl = async (url, opts) => {
    calls.push({ url, method: opts.method, body: opts.body ? JSON.parse(opts.body) : undefined, headers: opts.headers })
    return { ok: true, text: async () => JSON.stringify(responses[url] ?? { ok: true }) }
  }
  return { calls, fetchImpl }
}

test('configure pushes MQTT config, stops a running preset, then uploads preset', async () => {
  const { calls, fetchImpl } = capture()
  const r = createR700({ address: '10.0.0.5', username: 'root', password: 'pw', fetchImpl })
  await r.configure({ mqttHost: '10.0.0.1', topic: 'leszyrun/checkpoint', clientId: 'LeszyRunCheckpoint' })
  assert.equal(calls[0].url, 'https://10.0.0.5/api/v1/mqtt')
  assert.equal(calls[0].method, 'PUT')
  assert.deepEqual(calls[0].body, {
    brokerHostname: '10.0.0.1', brokerPort: 1883, clientId: 'LeszyRunCheckpoint',
    eventTopic: 'leszyrun/checkpoint', active: true, tlsEnabled: false,
    cleanSession: false, eventQualityOfService: 1, keepAliveIntervalSeconds: 60,
  })
  // stop the previously-running preset before modifying it (avoids R700 409)
  assert.equal(calls[1].url, 'https://10.0.0.5/api/v1/profiles/stop')
  assert.equal(calls[1].method, 'POST')
  assert.equal(calls[2].url, 'https://10.0.0.5/api/v1/profiles/inventory/presets/leszyrun')
  assert.match(calls[0].headers.Authorization, /^Basic /)
})

test('start stops a running preset, uploads preset, then starts; stop calls profiles/stop', async () => {
  const { calls, fetchImpl } = capture()
  const r = createR700({ address: '10.0.0.5', username: 'root', password: '', fetchImpl })
  await r.start()
  // stop first so an already-running preset does not 409 on re-start
  assert.equal(calls[0].url, 'https://10.0.0.5/api/v1/profiles/stop')
  assert.equal(calls[0].method, 'POST')
  assert.equal(calls[1].url, 'https://10.0.0.5/api/v1/profiles/inventory/presets/leszyrun')
  assert.equal(calls[2].url, 'https://10.0.0.5/api/v1/profiles/inventory/presets/leszyrun/start')
  await r.stop()
  assert.equal(calls[3].url, 'https://10.0.0.5/api/v1/profiles/stop')
})

test('a failing pre-stop is ignored — configure/start still proceed', async () => {
  const calls = []
  const fetchImpl = async (url, opts) => {
    calls.push({ url, method: opts.method })
    if (url.endsWith('/profiles/stop')) return { ok: false, status: 409, text: async () => '{"message":"Conflict. The preset is running."}' }
    return { ok: true, text: async () => '{"ok":true}' }
  }
  const r = createR700({ address: '10.0.0.5', username: 'root', password: '', fetchImpl })
  await r.start()  // must NOT throw even though the pre-stop 409s
  assert.equal(calls[0].url, 'https://10.0.0.5/api/v1/profiles/stop')
  assert.equal(calls[1].url, 'https://10.0.0.5/api/v1/profiles/inventory/presets/leszyrun')
  assert.equal(calls[2].url, 'https://10.0.0.5/api/v1/profiles/inventory/presets/leszyrun/start')
})

test('non-ok response throws readable error', async () => {
  const fetchImpl = async () => ({ ok: false, status: 401, text: async () => '{"message":"unauthorized"}' })
  const r = createR700({ address: '10.0.0.5', username: 'root', password: 'x', fetchImpl })
  await assert.rejects(() => r.getStatus(), /R700 HTTP 401/)
})

// The R700 is addressed by mDNS hostname in the field; a cold start (mDNS
// resolution + the reader's first response) can exceed the old hard 5s
// timeout. createR700 must accept a configurable timeoutMs and still issue
// the same documented call sequence with it.
test('createR700 accepts a configurable timeoutMs and still issues the documented call sequence', async () => {
  const { calls, fetchImpl } = capture()
  const r = createR700({ address: '10.0.0.5', username: 'root', password: 'pw', fetchImpl, timeoutMs: 20000 })
  await assert.doesNotReject(() => r.configure({ mqttHost: '10.0.0.1', topic: 'leszyrun/checkpoint', clientId: 'LeszyRunCheckpoint' }))
  assert.equal(calls[0].url, 'https://10.0.0.5/api/v1/mqtt')
  assert.equal(calls[1].url, 'https://10.0.0.5/api/v1/profiles/stop')
  assert.equal(calls[2].url, 'https://10.0.0.5/api/v1/profiles/inventory/presets/leszyrun')
})

// No timeoutMs passed at all (the shape every existing call site used before
// this change) must still work — default is 15000, not the old 5000.
test('createR700 without timeoutMs still works (defaults to 15000, not the old 5000)', async () => {
  const { calls, fetchImpl } = capture()
  const r = createR700({ address: '10.0.0.5', username: 'root', password: 'pw', fetchImpl })
  await r.start()
  assert.equal(calls.length, 3)
})

// Session 2 keeps a tag quiet for about 2 s after each read, so a 1-2 s pass
// past the antenna gets one read and the confirmer has no peak to pick.
// Session 1 (about 500 ms) is what the timing gates use (backend preset).
test('the uploaded preset uses inventory session 1 on every port, like the timing gates', async () => {
  const { calls, fetchImpl } = capture()
  const r = createR700({ address: '10.0.0.5', username: 'root', password: 'pw', fetchImpl })
  await r.configure({ mqttHost: '10.0.0.1', topic: 'leszyrun/checkpoint', clientId: 'LeszyRunCheckpoint' })
  const upload = calls.find(c => c.method === 'PUT' && c.url.endsWith('/profiles/inventory/presets/leszyrun'))
  assert.ok(upload, 'preset uploaded')
  assert.equal(upload.body.antennaConfigs.length, 4)
  for (const a of upload.body.antennaConfigs) {
    assert.equal(a.inventorySession, 1, `port ${a.antennaPort}`)
  }
})
