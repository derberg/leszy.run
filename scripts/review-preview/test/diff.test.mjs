import assert from 'node:assert/strict'
import { test } from 'node:test'
import { diffTokens, escapeHtml, lineDiff, markedHtml, tokens } from '../diff.mjs'

const sides = (ops) => [ops.filter((o) => o.op !== 'ins').map((o) => o.text).join(''), ops.filter((o) => o.op !== 'del').map((o) => o.text).join('')]

test('tokens keep URLs and placeholders whole', () => {
  const t = tokens('Zobacz https://www.leszy.run/zamowienie/123?x=1 dla {firstName}, {{event.name}}.')
  assert.ok(t.includes('https://www.leszy.run/zamowienie/123?x=1'))
  assert.ok(t.includes('{firstName}'))
  assert.ok(t.includes('{{event.name}}'))
  assert.equal(t.join(''), 'Zobacz https://www.leszy.run/zamowienie/123?x=1 dla {firstName}, {{event.name}}.')
})

test('an inserted word is marked ins on the after side only', () => {
  const { before, after } = markedHtml('Zapisy są otwarte', 'Zapisy są już otwarte')
  assert.equal(before, 'Zapisy są otwarte')
  // A pure insertion takes one of its neighbouring spaces with it.
  assert.match(after, /<ins> ?już ?<\/ins>/)
})

test('a deleted word is marked del on the before side only', () => {
  const { before, after } = markedHtml('Pakiet startowy w biurze', 'Pakiet w biurze')
  assert.match(before, /<del> ?startowy ?<\/del>/)
  assert.doesNotMatch(after, /<del>|<ins>/)
})

test('a whitespace-only change is still visible', () => {
  const { before, after } = markedHtml('80 zł', '80  zł')
  assert.match(before, /<del class="ws"[^>]*>·<\/del>/)
  assert.match(after, /<ins class="ws"[^>]*>··<\/ins>/)
  const nl = markedHtml('a\nb', 'a\n\nb')
  assert.match(nl.after, /<ins class="ws"[^>]*>↵<\/ins>\n/)
})

test('a changed URL is replaced whole, never split', () => {
  const ops = diffTokens('see https://a.pl/x_y now', 'see https://a.pl/x_z now')
  assert.deepEqual(ops.filter((o) => o.op !== 'same').map((o) => o.text), ['https://a.pl/x_y', 'https://a.pl/x_z'])
})

test('text is HTML-escaped, marked or not', () => {
  const { before, after } = markedHtml('Hi <b>', 'Hi <b> <script>alert(1)</script>')
  assert.equal(before, 'Hi &lt;b&gt;')
  assert.doesNotMatch(after, /<script>|<b>/)
  assert.match(after, /&lt;script&gt;alert/)
  assert.equal(escapeHtml(`<a href="x" onclick='y'>&`), '&lt;a href=&quot;x&quot; onclick=&#39;y&#39;&gt;&amp;')
})

test('ops always rebuild both texts (random)', () => {
  let seed = 7
  const rnd = () => (seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31
  for (let n = 0; n < 300; n++) {
    const make = () => Array.from({ length: (rnd() * 40) | 0 }, () => 'ab c\n.ż '[(rnd() * 8) | 0]).join('')
    const a = make()
    const b = make()
    assert.deepEqual(sides(diffTokens(a, b)), [a, b])
  }
})

test('very different long texts fall back and stay correct', () => {
  const a = Array.from({ length: 30000 }, (_, i) => `w${i}`).join(' ')
  const b = Array.from({ length: 30000 }, (_, i) => `x${i}`).join(' ')
  const ops = diffTokens(a, b)
  assert.deepEqual(sides(ops), [a, b])
})

test('lineDiff marks lines and folds unchanged ones', () => {
  const a = 'a\nb\nc\nd\ne\nf\ng'
  const b = 'a\nb\nc\nX\ne\nf\ng'
  const d = lineDiff(a, b, 1)
  assert.equal(d, '@@ 2 unchanged lines @@\n  c\n- d\n+ X\n  e\n@@ 2 unchanged lines @@')
  assert.equal(lineDiff('same', 'same'), '')
})
