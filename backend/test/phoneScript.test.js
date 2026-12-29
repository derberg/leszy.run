import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

// scripts/phone.sh against a fake `tailscale` that keeps its serve config in a
// JSON file, so the test never touches this machine's tailnet.

const SCRIPT = fileURLToPath(new URL('../../scripts/phone.sh', import.meta.url))
const HOST = 'mac.example.ts.net'

const FAKE = `#!/usr/bin/env node
const fs = require('node:fs')
const path = require('node:path')
const file = path.join(__dirname, 'state.json')
const args = process.argv.slice(2)
fs.appendFileSync(path.join(__dirname, 'log'), args.join(' ') + '\\n')
const state = JSON.parse(fs.readFileSync(file, 'utf8'))
if (args.join(' ') === 'status --json') {
  console.log(JSON.stringify({ BackendState: 'Running', Self: { DNSName: '${HOST}.', UserID: 1 }, User: { 1: { LoginName: 'operator@example.com' } } }))
} else if (args.join(' ') === 'serve status --json') {
  // FAKE_STATUS: from which call on the status fails, and how
  const nth = fs.readFileSync(path.join(__dirname, 'log'), 'utf8').split('serve status --json').length - 1
  const [from, how] = (process.env.FAKE_STATUS || '').split(':')
  if (from && nth >= Number(from)) {
    if (how === 'garbage') { console.log('not json'); process.exit(0) }
    console.error('failed to connect to local tailscaled')
    process.exit(1)
  }
  console.log(JSON.stringify(state))
} else if (args[0] === 'serve') {
  if (process.env.FAKE_FAIL) { console.error('serve is not enabled on this tailnet'); process.exit(1) }
  const flag = (name) => (args.find((a) => a.startsWith('--' + name + '=')) || '').split('=')[1]
  const port = flag('https'), mount = flag('set-path') || '/', last = args[args.length - 1]
  const key = '${HOST}:' + port
  if (last === 'off') {
    if (!state.Web?.[key]?.Handlers?.[mount]) { console.error('handler does not exist'); process.exit(1) }
    delete state.Web[key].Handlers[mount]
    if (!Object.keys(state.Web[key].Handlers).length) { delete state.Web[key]; delete state.TCP[port] }
  } else {
    state.TCP = { ...state.TCP, [port]: { HTTPS: true } }
    state.Web = { ...state.Web }
    state.Web[key] = { Handlers: { ...state.Web[key]?.Handlers, [mount]: { Proxy: last } } }
  }
  fs.writeFileSync(file, JSON.stringify(state))
} else process.exit(2)
`

const OTHER = { TCP: { 443: { HTTPS: true } }, Web: { [`${HOST}:443`]: { Handlers: { '/': { Proxy: 'http://127.0.0.1:8765' } } } } }
const ON = {
  [`${HOST}:8443`]: { Handlers: { '/': { Proxy: 'http://127.0.0.1:3003' }, '/api': { Proxy: 'http://127.0.0.1:3004/api' } } },
  [`${HOST}:8444`]: { Handlers: {
    '/': { Proxy: 'http://localhost:3000' }, '/api': { Proxy: 'http://127.0.0.1:3001/api' }, '/ws': { Proxy: 'http://127.0.0.1:3001' },
  } },
}

function fixture(initial, fn) {
  const dir = mkdtempSync(join(tmpdir(), 'phone-sh-'))
  writeFileSync(join(dir, 'state.json'), JSON.stringify(initial))
  writeFileSync(join(dir, 'log'), '')
  writeFileSync(join(dir, 'tailscale'), FAKE)
  chmodSync(join(dir, 'tailscale'), 0o755)
  const run = (arg, env = {}) => spawnSync('bash', [SCRIPT, ...(arg ? [arg] : [])],
    { encoding: 'utf8', env: { ...process.env, ...env, PATH: `${dir}:${process.env.PATH}` } })
  const state = () => JSON.parse(readFileSync(join(dir, 'state.json'), 'utf8'))
  const log = () => readFileSync(join(dir, 'log'), 'utf8')
  const changes = () => log().split('\n').filter((l) => l.startsWith('serve') && l !== 'serve status --json')
  try { fn({ run, state, log, changes }) } finally { rmSync(dir, { recursive: true, force: true }) }
}

test('on adds both panels, keeps the other ports and prints the addresses', () => fixture(OTHER, ({ run, state, log, changes }) => {
  const res = run('on')
  assert.equal(res.status, 0, res.stderr)
  assert.deepEqual(state().Web, { ...OTHER.Web, ...ON })
  assert.match(res.stdout, /https:\/\/mac\.example\.ts\.net:8443/)
  assert.match(res.stdout, /https:\/\/mac\.example\.ts\.net:8444/)
  assert.doesNotMatch(log(), /funnel|reset/)
  assert.equal(changes().length, 5)
  assert.ok(changes().every((l) => l.includes('--bg')))
  // a second "on" changes nothing
  assert.equal(run('on').status, 0)
  assert.equal(changes().length, 5)
}))

test('off removes only the two panels', () => fixture({ TCP: { ...OTHER.TCP, 8443: { HTTPS: true }, 8444: { HTTPS: true } }, Web: { ...OTHER.Web, ...ON } },
  ({ run, state, log }) => {
    assert.equal(run('status').status, 0)
    const res = run('off')
    assert.equal(res.status, 0, res.stderr)
    assert.deepEqual(state(), OTHER)
    assert.doesNotMatch(log(), /funnel|reset/)
    assert.equal(run('off').status, 0, 'off twice')
    assert.equal(run('status').status, 1)
  }))

test('a port that serves something else stops on, before any change', () => {
  const foreign = [
    { TCP: { 8444: { HTTPS: true } }, Web: { [`${HOST}:8444`]: { Handlers: { '/': { Proxy: 'http://127.0.0.1:9000' } } } } },
    { TCP: { 8443: { HTTPS: true } }, Web: { [`${HOST}:8443`]: { Handlers: { ...ON[`${HOST}:8443`].Handlers, '/files': { Path: '/tmp' } } } } },
    { TCP: { 8443: { TCPForward: '127.0.0.1:22' } } },
    { Foreground: { abc: { TCP: { 8444: { HTTPS: true } }, Web: { [`${HOST}:8444`]: { Handlers: { '/': { Proxy: 'http://127.0.0.1:9000' } } } } } } },
    { TCP: { 8443: { HTTPS: true } }, Web: { [`${HOST}:8443`]: ON[`${HOST}:8443`] }, AllowFunnel: { [`${HOST}:8443`]: true } },
  ]
  for (const initial of foreign) {
    fixture(initial, ({ run, state, changes }) => {
      const res = run('on')
      assert.notEqual(res.status, 0, JSON.stringify(initial))
      assert.match(res.stderr, /844[34]/)
      assert.deepEqual(changes(), [])
      assert.deepEqual(state(), initial)
    })
  }
})

test('off leaves a foreign target alone and says so', () => {
  const initial = { TCP: { 8443: { HTTPS: true } }, Web: { [`${HOST}:8443`]: { Handlers: { '/': { Proxy: 'http://127.0.0.1:9000' } } } } }
  fixture(initial, ({ run, state, changes }) => {
    const res = run('off')
    assert.notEqual(res.status, 0)
    assert.match(res.stderr, /8443/)
    assert.deepEqual(changes(), [])
    assert.deepEqual(state(), initial)
  })
})

test('an unreadable serve status stops every command, before any change', () => {
  const on = { TCP: { ...OTHER.TCP, 8443: { HTTPS: true }, 8444: { HTTPS: true } }, Web: { ...OTHER.Web, ...ON } }
  for (const how of ['fail', 'garbage']) {
    for (const cmd of ['on', 'off', 'status']) {
      fixture(on, ({ run, state, changes }) => {
        const res = run(cmd, { FAKE_STATUS: `1:${how}` })
        assert.notEqual(res.status, 0, `${cmd} ${how}`)
        assert.equal(res.stdout, '', `${cmd} ${how}`)
        assert.match(res.stderr, /\[phone\] cannot read/)
        assert.deepEqual(changes(), [])
        assert.deepEqual(state(), on)
      })
    }
    // the check after the change fails: neither command may claim success
    fixture(OTHER, ({ run }) => {
      const res = run('on', { FAKE_STATUS: `2:${how}` })
      assert.notEqual(res.status, 0)
      assert.equal(res.stdout, '')
    })
    fixture(on, ({ run }) => {
      const res = run('off', { FAKE_STATUS: `2:${how}` })
      assert.notEqual(res.status, 0)
      assert.equal(res.stdout, '')
    })
  }
})

test('a failing serve is an error', () => fixture({}, ({ run }) => {
  assert.notEqual(run('on', { FAKE_FAIL: '1' }).status, 0)
}))

test('an unknown command changes nothing', () => fixture({}, ({ run, changes }) => {
  assert.equal(run('').status, 2)
  assert.equal(run('reset').status, 2)
  assert.deepEqual(changes(), [])
}))
