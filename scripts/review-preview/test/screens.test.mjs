import { test } from 'node:test'
import assert from 'node:assert/strict'
import { consoleNote, parsePage, shotKeys, shotStatus, slugFor } from '../screens.mjs'

test('parsePage reads app:path strings', () => {
  assert.deepEqual(parsePage('public:/regulamin'), { name: 'public /regulamin', app: 'public', path: '/regulamin' })
  assert.deepEqual(parsePage('admin:/events'), { name: 'admin /events', app: 'admin', path: '/events' })
  assert.equal(parsePage('public:events/x?nr=1').path, '/events/x?nr=1')
})

test('parsePage accepts objects and keeps their options', () => {
  const p = parsePage({ name: 'Dialog', app: 'admin', path: '/e', setup: 'x.mjs', viewports: ['mobile'], scheme: 'both' })
  assert.equal(p.name, 'Dialog')
  assert.deepEqual(p.viewports, ['mobile'])
  assert.equal(p.scheme, 'both')
  assert.equal(p.setup, 'x.mjs')
})

test('parsePage refuses what it cannot run', () => {
  assert.throws(() => parsePage('web:/x'), /unknown app/)
  assert.throws(() => parsePage('/regulamin'), /expected <app>:<path>/)
  assert.throws(() => parsePage({ app: 'public' }), /missing path/)
  assert.throws(() => parsePage({ app: 'public', path: '/', viewports: ['tablet'] }), /unknown viewport/)
  assert.throws(() => parsePage({ app: 'public', path: '/', scheme: 'sepia' }), /scheme/)
  assert.throws(() => parsePage(42), /string or an object/)
})

test('slugFor is file-name safe', () => {
  assert.equal(slugFor('public', '/'), 'public-root')
  assert.equal(slugFor('public', '/regulamin'), 'public-regulamin')
  assert.equal(slugFor('admin', '/events/AB?x=1&y=ż'), 'admin-events-ab-x-1-y')
})

test('shotKeys suffixes the scheme only for both', () => {
  assert.deepEqual(shotKeys(['desktop', 'mobile'], 'dark').map((k) => k.key), ['desktop', 'mobile'])
  assert.deepEqual(shotKeys(['desktop'], 'both').map((k) => [k.key, k.scheme]), [['desktop-dark', 'dark'], ['desktop-light', 'light']])
})

test('shotStatus compares bytes', () => {
  const bytes = { a: Buffer.from('1'), b: Buffer.from('1'), c: Buffer.from('2') }
  const read = (p) => bytes[p]
  assert.equal(shotStatus({ shots: { desktop: 'a' } }, { shots: { desktop: 'b' } }, read), 'same')
  assert.equal(shotStatus({ shots: { desktop: 'a' } }, { shots: { desktop: 'c' } }, read), 'changed')
  assert.equal(shotStatus({ shots: { desktop: 'a' } }, { shots: { desktop: 'a', mobile: 'b' } }, read), 'changed')
  assert.equal(shotStatus({ shots: { desktop: 'a' }, error: 'boom' }, { shots: { desktop: 'a' } }, read), 'failed')
  assert.equal(shotStatus({ shots: {} }, { shots: {} }, read), 'failed')
})

test('consoleNote only when the sides differ', () => {
  assert.equal(consoleNote(['x'], ['x']), undefined)
  assert.match(consoleNote([], ['boom']), /before:\n {2}\(none\)\nConsole errors after:\n {2}boom/)
})
