import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { oldAddress, redirectMap } from '../../api/kalendarz-redirect.js'

test('an old address is found with or without a trailing slash or index.html', () => {
  assert.equal(oldAddress('bieg-2026-11-11'), '/kalendarz/bieg-2026-11-11')
  assert.equal(oldAddress('bieg-2026-11-11/'), '/kalendarz/bieg-2026-11-11')
  assert.equal(oldAddress('bieg-2026-11-11/index.html'), '/kalendarz/bieg-2026-11-11')
  assert.equal(oldAddress('bieg/2026-11-11'), '/kalendarz/bieg/2026-11-11')
  const map = redirectMap([{ source: '/kalendarz/a', destination: '/kalendarz/b', statusCode: 308 }])
  assert.equal(map.get(oldAddress('a/')), '/kalendarz/b')
  assert.equal(map.get(oldAddress('c')), undefined)
})

test('vercel.json sends /kalendarz/* with no file to the redirect function before the SPA catch-all', () => {
  const v = JSON.parse(readFileSync(new URL('../../vercel.json', import.meta.url), 'utf8'))
  const i = v.rewrites.findIndex(r => r.destination.startsWith('/api/kalendarz-redirect'))
  const spa = v.rewrites.findIndex(r => r.destination === '/index.html')
  assert.ok(i >= 0 && i < spa)
  assert.match(v.functions['api/kalendarz-redirect.js'].includeFiles, /generated\/kalendarz-redirects\.json/)
  assert.equal(v.bulkRedirectsPath, undefined)
})
