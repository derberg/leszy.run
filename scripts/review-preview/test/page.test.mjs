import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { request } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { deflateSync } from 'node:zlib'
import { buildPage, scriptJson } from '../page.mjs'
import { bind, safePath } from '../serve.mjs'

const dir = mkdtempSync(join(tmpdir(), 'review-page-test-'))
after(() => rmSync(dir, { recursive: true, force: true }))

/** A tiny valid PNG of one colour. */
function png(w, h, rgb) {
  const crc = (buf) => {
    let c = ~0
    for (const b of buf) { c ^= b; for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1)) }
    return ~c >>> 0
  }
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length)
    const body = Buffer.concat([Buffer.from(type), data])
    const sum = Buffer.alloc(4); sum.writeUInt32BE(crc(body))
    return Buffer.concat([len, body, sum])
  }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2
  const raw = Buffer.concat(Array.from({ length: h }, () => Buffer.from([0, ...Array.from({ length: w }, () => rgb).flat()])))
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))])
}

const HOSTILE = '<img src=x onerror=alert(1)>'
function fixtures() {
  const shotA = join(dir, 'a.png')
  const shotB = join(dir, 'b.png')
  writeFileSync(shotA, png(4, 3, [255, 255, 255]))
  writeFileSync(shotB, png(4, 4, [250, 0, 0]))
  const email = (subject, text, html) => ({ subject, text, html })
  return [
    { id: 'email:a', group: 'E-mails', kind: 'email', title: 'Changed mail', status: 'changed', before: email('Stary temat', 'Tekst', '<p>A</p>'), after: email('Nowy temat', 'Tekst', '<p>B</p>'), note: 'A note under the card' },
    { id: 'email:hostile', group: 'E-mails', kind: 'email', title: HOSTILE, detail: HOSTILE, status: 'new', before: null, after: email(HOSTILE, '<script>alert(2)</script>', '<p title="x">"q" & \'s\'</p><script>alert(3)</script>') },
    { id: 'email:gone', group: 'E-mails', kind: 'email', title: 'Gone', status: 'removed', before: email('S', 'T', '<p>T</p>'), after: null },
    { id: 'email:fail', group: 'E-mails', kind: 'email', title: 'Broken', status: 'failed', before: email('S', 'T', '<p>T</p>'), after: { subject: '', text: '', html: '', error: `boom ${HOSTILE}` } },
    { id: 'email:same', group: 'E-mails', kind: 'email', title: 'Same', status: 'same', before: email('S', 'T', '<p>T</p>'), after: email('S', 'T', '<p>T</p>') },
    { id: 'screen:x', group: 'Pages', kind: 'screen', title: 'Page', status: 'changed', before: { shots: { desktop: shotA } }, after: { shots: { desktop: shotB, mobile: shotB } } },
    { id: 'text:reg', group: 'Documents', kind: 'text', title: 'Regulamin', status: 'changed', before: { text: 'a\nb\nc\nd\ne\nf\ng\nh\ni\nj' }, after: { text: 'a\nb\nc\nd\ne\nf\ng\nh\ni\nJ' } },
    { id: 'note:ui', group: 'Not previewed', kind: 'note', title: 'UI files changed', status: 'unpreviewed', before: null, after: null, note: `UI files changed: ${HOSTILE}` },
  ]
}

test('builds one page with every kind and status, shots copied', () => {
  const out = join(dir, 'out1')
  const path = buildPage({ items: fixtures(), out, branch: 'feature/x', base: 'abcdef1234', generatedAt: 'now' })
  const html = readFileSync(path, 'utf8')
  for (const id of ['email:a', 'email:hostile', 'email:gone', 'email:fail', 'email:same', 'screen:x', 'text:reg', 'note:ui']) assert.ok(html.includes(`data-id="${id}"`), id)
  assert.match(html, /Not sent before/)
  assert.match(html, /No longer sent/)
  assert.match(html, /<del>Stary<\/del>/)
  assert.match(html, /<ins>Nowy<\/ins>/)
  assert.match(html, /The HTML part changed; the text part did not\./)
  assert.match(html, /HTML source diff/)
  assert.match(html, /A note under the card/)
  assert.match(html, /Show 1 unchanged/)
  assert.match(html, /base abcdef1 /)
  assert.match(html, /unchanged lines/)
  const shots = readdirSync(join(out, 'shots'))
  assert.equal(shots.length, 2)
  assert.match(html, /src="shots\/[0-9a-f]{16}\.png"/)
  assert.doesNotMatch(html, new RegExp(dir.replaceAll('/', '\\/')))
})

test('hostile strings never become markup outside the sandboxed iframe', () => {
  const out = join(dir, 'out2')
  const html = readFileSync(buildPage({ items: fixtures(), out, branch: '</script><script>alert(9)</script>', base: 'b' }), 'utf8')
  assert.ok(!html.includes(HOSTILE), 'raw <img onerror> appears in the page')
  assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;'))
  assert.ok(!html.includes('<script>alert('), 'a raw <script>alert appears in the page')
  // The e-mail's HTML lives only in a srcdoc attribute of a sandboxed iframe, fully escaped.
  const iframes = [...html.matchAll(/<iframe ([^>]*)>/g)].map((m) => m[1])
  assert.ok(iframes.length >= 3)
  for (const attrs of iframes) assert.match(attrs, /^sandbox="" /)
  const srcdoc = html.match(/<iframe sandbox="" [^>]*srcdoc="([^"]*)"/g).find((s) => s.includes('alert(3)'))
  assert.ok(srcdoc.includes('&lt;p title=&quot;x&quot;&gt;&quot;q&quot; &amp; &#39;s&#39;&lt;/p&gt;&lt;script&gt;alert(3)&lt;/script&gt;'))
  // The one inline script holds JSON that cannot close it.
  assert.equal((html.match(/<script>/g) ?? []).length, 1)
  assert.equal((html.match(/<\/script>/g) ?? []).length, 1)
  assert.equal(scriptJson('</script>'), '"\\u003c/script\\u003e"')
})

test('a "{{SLOT}}" inside an item is not replaced by the template', () => {
  const out = join(dir, 'out3')
  const items = [{ id: 'note:x', group: 'Not previewed', kind: 'note', title: 'x', status: 'unpreviewed', before: null, after: null, note: '{{META}} and $& and $\'' }]
  const html = readFileSync(buildPage({ items, out, branch: 'b', base: 'c' }), 'utf8')
  assert.match(html, /\{\{META\}\} and \$&amp; and \$&#39;/)
})

test('content hash changes with the content, so a reviewed mark is dropped', () => {
  const hashOf = (text) => {
    const out = join(dir, `h-${text}`)
    const html = readFileSync(buildPage({ items: [{ id: 't', group: 'Documents', kind: 'text', title: 't', status: 'changed', before: { text: 'a' }, after: { text } }], out, branch: 'b', base: 'c' }), 'utf8')
    return html.match(/"hash":"([0-9a-f]+)"/)[1]
  }
  assert.equal(hashOf('b'), hashOf('b'))
  assert.notEqual(hashOf('b'), hashOf('bb'))
})

test('safePath refuses traversal and stays inside the root', () => {
  const root = join(dir, 'srv')
  mkdirSync(join(root, 'shots'), { recursive: true })
  writeFileSync(join(root, 'index.html'), 'ok')
  writeFileSync(join(dir, 'secret.txt'), 'secret')
  symlinkSync(join(dir, 'secret.txt'), join(root, 'link.txt'))
  assert.equal(safePath(root, '/'), join(root, 'index.html'))
  assert.equal(safePath(root, '/shots/a.png?x=1'), join(root, 'shots', 'a.png'))
  assert.equal(safePath(root, '/../secret.txt'), null)
  assert.equal(safePath(root, '/%2e%2e/secret.txt'), null)
  assert.equal(safePath(root, '/shots/%2e%2e/%2e%2e/secret.txt'), null)
  assert.equal(safePath(root, '/..%5csecret.txt'), null)
  assert.equal(safePath(root, '/a%00.html'), null)
  assert.equal(safePath(root, '/%E0%A4%A'), null)
  assert.equal(safePath(root, '/link.txt'), null)
})

test('the server answers GET, refuses traversal and other methods', async () => {
  const root = join(dir, 'srv2')
  mkdirSync(root, { recursive: true })
  writeFileSync(join(root, 'index.html'), '<p>hi</p>')
  const server = await bind(root, 0)
  const port = server.address().port
  const get = (path, method = 'GET') => new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path, method }, (res) => {
      let body = ''
      res.on('data', (c) => (body += c))
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }))
    })
    req.on('error', reject)
    req.end()
  })
  try {
    const ok = await get('/')
    assert.equal(ok.status, 200)
    assert.equal(ok.headers['content-type'], 'text/html; charset=utf-8')
    assert.equal(ok.headers['cache-control'], 'no-store')
    assert.equal(ok.body, '<p>hi</p>')
    assert.equal((await get('/../../etc/passwd')).status, 403)
    assert.equal((await get('/%2e%2e/%2e%2e/etc/passwd')).status, 403)
    assert.equal((await get('/nope.png')).status, 404)
    assert.equal((await get('/', 'POST')).status, 405)
    assert.equal((await get('/', 'HEAD')).status, 200)
    await assert.rejects(bind(root, port), /in use/)
  } finally {
    server.close()
  }
})
