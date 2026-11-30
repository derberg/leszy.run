// clearSuppressions (spec §5): a corrected address is taken off SendGrid's bounce and invalid lists,
// so the re-send is not dropped again. Never throws, never logs the address.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { clearSuppressions } from '../../../supabase/functions/_shared/sendgridSuppressions.js'

function fakeFetch(status = 204) {
  const calls = []
  const fn = async (url, init) => {
    calls.push({ url, method: init?.method, auth: init?.headers?.Authorization })
    return new Response(null, { status })
  }
  return { fn, calls }
}

test('deletes the address from the bounce and the invalid list, URL-encoded, with the key', async () => {
  const { fn, calls } = fakeFetch()
  await clearSuppressions('Ala+test@example.com', { fetchFn: fn, apiKey: 'SG.key', captureUrl: '' })
  assert.deepEqual(calls.map((c) => c.url).sort(), [
    'https://api.sendgrid.com/v3/suppression/bounces/ala%2Btest%40example.com',
    'https://api.sendgrid.com/v3/suppression/invalid_emails/ala%2Btest%40example.com',
  ])
  assert.ok(calls.every((c) => c.method === 'DELETE' && c.auth === 'Bearer SG.key'))
})

test('a 404 (not on the list) is fine; nothing is thrown', async () => {
  const { fn, calls } = fakeFetch(404)
  await clearSuppressions('a@example.com', { fetchFn: fn, apiKey: 'SG.key', captureUrl: '' })
  assert.equal(calls.length, 2)
})

test('no API key, or the capture server set: no request at all', async () => {
  const { fn, calls } = fakeFetch()
  await clearSuppressions('a@example.com', { fetchFn: fn, apiKey: '', captureUrl: '' })
  await clearSuppressions('a@example.com', { fetchFn: fn, apiKey: 'SG.key', captureUrl: 'http://127.0.0.1:54399' })
  assert.equal(calls.length, 0)
})

test('an error answer or a network failure is logged without the address and never thrown', async () => {
  const logged = []
  const orig = console.error
  console.error = (...args) => logged.push(args.join(' '))
  try {
    await clearSuppressions('secret@example.com', { fetchFn: async () => new Response('x', { status: 500 }), apiKey: 'SG.key', captureUrl: '' })
    await clearSuppressions('secret@example.com', { fetchFn: async () => { throw new Error('down') }, apiKey: 'SG.key', captureUrl: '' })
  } finally {
    console.error = orig
  }
  assert.ok(logged.length >= 2)
  assert.ok(logged.every((l) => !l.includes('secret') && !l.includes('%40')))
})

test('a network failure whose message quotes the URL logs neither the address nor its encoding', async () => {
  const logged = []
  const orig = console.error
  console.error = (...args) => logged.push(args.join(' '))
  try {
    await clearSuppressions('secret@example.com', {
      fetchFn: async (url) => { throw new TypeError(`error sending request for url (${url}): connection refused`) },
      apiKey: 'SG.key',
      captureUrl: '',
    })
  } finally {
    console.error = orig
  }
  assert.equal(logged.length, 2)
  assert.ok(logged.every((l) => !l.includes('@') && !l.includes('%40') && !l.includes('secret')))
  assert.ok(logged.every((l) => l.includes('TypeError')))
})
