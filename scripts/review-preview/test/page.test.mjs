import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { request } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { deflateSync } from 'node:zlib'
import { buildPage, foldPair, scriptJson, withCsp } from '../page.mjs'
import { markedHtml } from '../diff.mjs'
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
  assert.match(html, /src="shots\/[0-9a-f]{40}\.png"/)
  assert.doesNotMatch(html, new RegExp(dir.replaceAll('/', '\\/')))
})

test('hostile strings never become markup outside the sandboxed iframe', () => {
  const out = join(dir, 'out2')
  const html = readFileSync(buildPage({ items: fixtures(), out, branch: '</script><script>alert(9)</script>', base: 'b' }), 'utf8')
  assert.ok(!html.includes(HOSTILE), 'raw <img onerror> appears in the page')
  assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;'))
  assert.ok(!html.includes('<script>alert('), 'a raw <script>alert appears in the page')
  // The e-mail's HTML lives only in an attribute of a sandboxed iframe (data-srcdoc, assigned to
  // srcdoc when the item is shown), fully escaped.
  const iframes = [...html.matchAll(/<iframe ([^>]*)>/g)].map((m) => m[1])
  assert.ok(iframes.length >= 3)
  for (const attrs of iframes) {
    assert.match(attrs, /^sandbox="allow-same-origin" /)
    assert.doesNotMatch(attrs, /allow-scripts/)
  }
  const srcdoc = html.match(/<iframe sandbox="allow-same-origin" [^>]*data-srcdoc="([^"]*)"/g).find((s) => s.includes('alert(3)'))
  assert.ok(srcdoc.includes('Content-Security-Policy'), 'the e-mail frame carries a CSP')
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

test('a changed e-mail is marked inside its frame, with a clean copy and a summary', () => {
  const out = join(dir, 'out-marks')
  const items = [{ id: 'email:m', group: 'E-mails', kind: 'email', title: 'M', status: 'changed',
    before: { subject: 'Zgłoszenie potwierdzone', text: 'T', html: '<html><head><title>x</title></head><body><p>Twoje zgłoszenie jest potwierdzone.</p></body></html>' },
    after: { subject: 'Zgłoszenie potwierdzone', text: 'T', html: '<html><head><title>x</title></head><body><p>Twoje zgłoszenie jest właśnie potwierdzone.</p></body></html>' } }]
  const html = readFileSync(buildPage({ items, out, branch: 'b', base: 'c' }), 'utf8')
  // data-srcdoc holds the marked e-mail, data-clean the e-mail exactly as sent.
  assert.match(html, /data-srcdoc="[^"]*&lt;ins style=[^"]*właśnie[^"]*&lt;\/ins&gt;/)
  assert.match(html, /data-clean="[^"]*jest właśnie potwierdzone/)
  assert.doesNotMatch(html.match(/data-clean="([^"]*)"/g).join(''), /&lt;ins/)
  assert.match(html, /data-mk="clean"/)
  assert.match(html, /subject unchanged/)
  assert.match(html, /1 word change: added <code>właśnie<\/code>/)
  assert.match(html, /Remote images and fonts are blocked/)
})

test('withCsp puts the meta in the head, never before the doctype', () => {
  assert.match(withCsp('<!doctype html><html><head><title>t</title></head><body>x</body></html>'), /^<!doctype html><html><head><meta http-equiv="Content-Security-Policy"/)
  assert.match(withCsp('<!DOCTYPE html>\n<p>x</p>'), /^<!DOCTYPE html><meta http-equiv/)
  assert.match(withCsp('<html lang="pl"><body>x</body></html>'), /^<html lang="pl"><meta http-equiv/)
  assert.match(withCsp('<p>x</p>'), /^<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'"><p>x<\/p>$/)
})

test('a page with nothing changed still says so (and replaces a stale page)', () => {
  const out = join(dir, 'out-nothing')
  const same = { id: 'email:s', group: 'E-mails', kind: 'email', title: 'S', status: 'same', before: { subject: 's', text: 't', html: '' }, after: { subject: 's', text: 't', html: '' } }
  for (const items of [[], [same]]) {
    const html = readFileSync(buildPage({ items, out, branch: 'b', base: 'c' }), 'utf8')
    assert.match(html, /Nothing differs from the base\./)
  }
})

test('the unchanged button sits at the end of its group; titles carry a kind and a tooltip', () => {
  const out = join(dir, 'out-nav')
  const html = readFileSync(buildPage({ items: fixtures(), out, branch: 'b', base: 'c' }), 'utf8')
  const grp = html.match(/<div class="grp" data-group="E-mails">([\s\S]*?)<\/div>/)[1]
  assert.match(grp, /data-id="email:same"[\s\S]*<button class="unfold"/)
  assert.match(html, /<span class="kind">e-mail<\/span>/)
  assert.match(html, /<span class="kind">page<\/span>/)
  assert.match(html, /<span id="total">0<\/span> changed reviewed/)
})

test('text folds line up on both sides', () => {
  const before = Array.from({ length: 20 }, (_, i) => `line ${i}`).join('\n')
  const lines = before.split('\n')
  lines.splice(15, 1, 'line 15 changed', 'line 15b added')
  const after = lines.join('\n')
  const m = markedHtml(before, after)
  const f = foldPair(before, after, m.before, m.after)
  const folds = (s) => [...s.matchAll(/<details class="skip" data-fold="(\d+)"><summary>… (\d+) unchanged/g)].map((x) => `${x[1]}:${x[2]}`)
  assert.deepEqual(folds(f.before), folds(f.after))
  assert.deepEqual(folds(f.before), ['0:13'])
  const rows = (s) => (s.match(/<div class="ln/g) ?? []).length
  assert.equal(rows(f.before), rows(f.after), 'a filler row keeps the sides level')
  assert.match(f.before, /ln gap/)
})

test('the server refuses a request whose Host is not this server (DNS rebinding)', async () => {
  const root = join(dir, 'srv3')
  mkdirSync(root, { recursive: true })
  writeFileSync(join(root, 'index.html'), 'ok')
  const server = await bind(root, 0)
  const port = server.address().port
  const get = (host) => new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path: '/', headers: host === undefined ? {} : { Host: host } }, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode)) })
    req.on('error', reject)
    req.end()
  })
  try {
    assert.equal(await get(`127.0.0.1:${port}`), 200)
    assert.equal(await get(`localhost:${port}`), 200)
    assert.equal(await get(`evil.example:${port}`), 403)
    assert.equal(await get('127.0.0.1'), 403)
    assert.equal(await get(`localhost:${port + 1}`), 403)
  } finally {
    server.close()
  }
})

test('--all-emails with nothing changed still writes a page', async () => {
  const { execFileSync } = await import('node:child_process')
  const { fileURLToPath } = await import('node:url')
  const root = fileURLToPath(new URL('../../..', import.meta.url))
  const out = join(dir, 'out-cli')
  mkdirSync(out, { recursive: true })
  writeFileSync(join(out, 'index.html'), 'STALE PAGE')
  execFileSync(process.execPath, [join(root, 'scripts/review-preview.mjs'), '--base', 'HEAD', '--all-emails', '--no-screens', '--no-texts', '--out', out], { stdio: ['ignore', 'pipe', 'pipe'] })
  const html = readFileSync(join(out, 'index.html'), 'utf8')
  assert.doesNotMatch(html, /STALE PAGE/)
  assert.match(html, /data-kind="email"/)
  let clean = true
  try { execFileSync('git', ['-C', root, 'diff', '--quiet', 'HEAD', '--', 'supabase/functions/_shared', 'scripts/review-preview/fixtures']) } catch { clean = false }
  if (clean) assert.match(html, /Nothing differs from the base\./)
})

test('two items whose shots share a file name show their own pictures; ids stay unique in input order', async () => {
  const { uniqueIds } = await import('../page.mjs')
  const out = join(dir, 'out-collide')
  mkdirSync(join(out, 'raw-shots'), { recursive: true })
  // The first item's file is overwritten by the second's shot, as two specs with one slug did.
  const shared = join(out, 'raw-shots', 'public-x-after-desktop.png')
  const before = join(out, 'raw-shots', 'before.png')
  writeFileSync(before, png(2, 2, [0, 0, 0]))
  writeFileSync(shared, png(2, 2, [255, 0, 0]))
  const one = { id: 'screen:public:/x', group: 'Pages', kind: 'screen', title: 'One', status: 'changed', before: { shots: { desktop: before } }, after: { shots: { desktop: shared } } }
  buildPage({ items: [one], out, branch: 'b', base: 'c' })
  const first = readdirSync(join(out, 'shots')).sort()
  assert.equal(first.length, 2)
  for (const name of first) assert.match(name, /^[0-9a-f]{40}\.png$/)
  writeFileSync(shared, png(2, 2, [0, 255, 0]))
  // The copies made for the first page are what that page shows: still there, untouched.
  const sha = (await import('node:crypto')).createHash('sha1').update(png(2, 2, [255, 0, 0])).digest('hex')
  assert.deepEqual(readFileSync(join(out, 'shots', `${sha}.png`)), png(2, 2, [255, 0, 0]))

  // A repeated id: '#2' goes to the later item in the order given, whatever the sidebar's order.
  const two = { ...one, title: 'Two', status: 'failed' }
  assert.deepEqual(uniqueIds([one, two, { ...one }]).map((i) => i.id), ['screen:public:/x', 'screen:public:/x#2', 'screen:public:/x#3'])
  assert.deepEqual(uniqueIds([{ id: 'a#2' }, { id: 'a' }, { id: 'a' }]).map((i) => i.id), ['a#2', 'a', 'a#3'])
  const html = readFileSync(buildPage({ items: [one, two], out, branch: 'b', base: 'c' }), 'utf8')
  // 'failed' sorts first, yet the second item keeps '#2'.
  assert.ok(html.indexOf('data-id="screen:public:/x#2"') < html.indexOf('data-id="screen:public:/x"'))
  assert.match(html, /<section class="item" data-id="screen:public:\/x#2"[^>]*>\s*<div class="head"><h2>Two<\/h2>/)
  // The red shot is no longer shown by any item: its copy is pruned.
  assert.equal(readdirSync(join(out, 'shots')).includes(`${sha}.png`), false)
  assert.equal(readdirSync(join(out, 'shots')).length, 2)
})

test('a page of an app the base lacks reads as new, not as a failure', () => {
  const out = join(dir, 'out-newapp')
  const shot = join(dir, 'newapp.png')
  writeFileSync(shot, png(2, 2, [9, 9, 9]))
  const item = { id: 'screen:leszy-admin:/', group: 'Pages', kind: 'screen', title: 'leszy-admin /', status: 'new', before: { shots: {}, error: 'app leszy-admin/ does not exist at the base commit' }, after: { shots: { desktop: shot } } }
  const html = readFileSync(buildPage({ items: [item], out, branch: 'b', base: 'c' }), 'utf8')
  assert.match(html, /<div class="summary">New page<\/div>/)
  assert.match(html, /Before: app leszy-admin\/ does not exist at the base commit\./)
  assert.match(html, /Not there before/)
  assert.doesNotMatch(html, /<strong>Failed:<\/strong>/)
  assert.doesNotMatch(html, /data-mode="overlay"/)
})

test('the summary counts words changed only in the HTML part', async () => {
  const { emailChanges } = await import('../page.mjs')
  const mail = (text, html) => ({ subject: 'S', text, html })
  // Text unchanged, one word changed in the HTML.
  assert.deepEqual(emailChanges(mail('Opłać zgłoszenie', '<p>Opłać zgłoszenie</p>'), mail('Opłać zgłoszenie', '<p>Opłać zamówienie</p>')),
    { count: 1, examples: [{ before: 'zgłoszenie', after: 'zamówienie' }], htmlOnly: 0 })
  // The same change in both parts is one change.
  assert.equal(emailChanges(mail('Opłać zgłoszenie', '<p>Opłać zgłoszenie</p>'), mail('Opłać zamówienie', '<p>Opłać zamówienie</p>')).count, 1)
  // The text changed, and the HTML has a second change the text part lacks.
  const both = emailChanges(mail('Opłać zgłoszenie do piątku', '<p>Opłać zgłoszenie</p><a>Zapłać</a>'), mail('Opłać zamówienie do piątku', '<p>Opłać zamówienie</p><a>Przejdź do płatności</a>'))
  assert.equal(both.count, 2)
  assert.equal(both.htmlOnly, 1)
  const out = join(dir, 'out-htmlonly')
  const html = readFileSync(buildPage({ items: [{ id: 'email:h', group: 'E-mails', kind: 'email', title: 'H', status: 'changed',
    before: mail('Opłać zgłoszenie do piątku', '<p>Opłać zgłoszenie</p><a>Zapłać</a>'), after: mail('Opłać zamówienie do piątku', '<p>Opłać zamówienie</p><a>Przejdź do płatności</a>') }], out, branch: 'b', base: 'c' }), 'utf8')
  assert.match(html, /2 word changes: .*\(1 only in the HTML part\)/)
})

test('shots load lazily, e-mail frames are built on show, and a too-tall page says so', () => {
  const out = join(dir, 'out-lazy')
  const html = readFileSync(buildPage({ items: fixtures(), out, branch: 'b', base: 'c' }), 'utf8')
  const imgs = html.match(/<img [^>]*>/g)
  assert.ok(imgs.length >= 3)
  for (const img of imgs) assert.match(img, / loading="lazy" /)
  const frames = html.match(/<iframe [^>]*>/g)
  for (const f of frames) {
    assert.match(f, / data-srcdoc="/)
    assert.doesNotMatch(f, / srcdoc="/)
  }
  assert.match(html, /f\.setAttribute\('srcdoc', wanted\(f\)\)/)
  assert.match(html, /img\.loading = 'eager'/)
  assert.match(html, /MAX_SIDE = 32767/)
  assert.match(html, /page too tall for the pixel diff; compare side by side/)
  // --serve is only suggested to somebody who opened the page as a file.
  assert.match(html, /location\.protocol === 'file:' \? ' Serve the page \(--serve\)/)
})
