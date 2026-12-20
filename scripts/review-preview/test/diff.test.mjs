import assert from 'node:assert/strict'
import { test } from 'node:test'
import { changeSummary, diffTokens, escapeHtml, htmlSegments, lineDiff, markHtml, markedHtml, tokens, visibleText } from '../diff.mjs'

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

/** Every tag of the input, in order: a mark must never add, drop or alter one. */
const tagsOf = (html) => htmlSegments(html).filter((s) => s.type !== 'text').map((s) => s.s)
const withoutMarks = (html) => html.replace(/<(ins|del) style="[^"]*">|<\/(ins|del)>/g, '')

test('markHtml marks changed words inside text nodes only', () => {
  const a = '<p class="x">Zgłoszenie <b>Anny</b> jest potwierdzone.</p>'
  const b = '<p class="x">Zgłoszenie <b>Anny</b> jest właśnie potwierdzone.</p>'
  const m = markHtml(a, b)
  assert.equal(m.count, 1)
  assert.equal(m.before, a)
  assert.match(m.after, /jest <ins style="[^"]*">właśnie<\/ins> potwierdzone/)
  assert.equal(withoutMarks(m.after), b)
})

test('markHtml never breaks tags, attributes, entities or raw text (hostile input)', () => {
  const a = `<!doctype html><html><head><title>Old title</title><style>p{color:red} /* stary */</style></head>
<body><a href="https://x.pl/?a=1&amp;b=2" title='stary "tytuł" > tu'>Kliknij stary link</a>
<!-- stary komentarz --><script>var s = "stary <b>";</script>
<p data-x="a>b">Cena &amp; opłata: 80&nbsp;zł &lt;stary&gt;</p><img alt="stary" src=x onerror=alert(1)>tekst < stary</body></html>`
  const b = a.replaceAll('stary', 'nowy').replace('Old title', 'New title')
  const m = markHtml(a, b)
  assert.deepEqual(tagsOf(withoutMarks(m.before)), tagsOf(a))
  assert.deepEqual(tagsOf(withoutMarks(m.after)), tagsOf(b))
  assert.equal(withoutMarks(m.before), a)
  assert.equal(withoutMarks(m.after), b)
  // Marked: visible words. Not marked: the title, the style, the script, the comment, attributes.
  assert.match(m.after, /Kliknij <ins[^>]*>nowy<\/ins> link/)
  assert.match(m.after, /&lt;<ins[^>]*>nowy<\/ins>&gt;/)
  assert.doesNotMatch(m.after, /<title><ins/)
  assert.match(m.after, /<script>var s = "nowy <b>";<\/script>/)
  assert.match(m.after, /<!-- nowy komentarz -->/)
  assert.match(m.after, /title='nowy "tytuł" > tu'/)
  // Entities stay whole: &amp; and &nbsp; are never split by a mark.
  assert.match(m.after, /Cena &amp; opłata: 80&nbsp;zł/)
  // A text node with a stray '<' is left unmarked.
  assert.match(m.after, /tekst < nowy<\/body>/)
})

test('markHtml: an unchanged visible text gives count 0', () => {
  const m = markHtml('<p>Ala</p>', '<p style="color:red">Ala</p>')
  assert.equal(m.count, 0)
  assert.equal(m.after, '<p style="color:red">Ala</p>')
})

test('visibleText and changeSummary describe the change in words', () => {
  assert.equal(visibleText('<head><title>T</title></head><p>A&amp;B</p>\n<p>C&nbsp;D</p>'), 'A&B C D')
  const s = changeSummary(diffTokens('jest potwierdzone, zapłać 80 zł', 'jest właśnie potwierdzone, zapłać 90 zł'))
  assert.equal(s.count, 2)
  assert.deepEqual(s.examples, [{ before: '', after: 'właśnie' }, { before: '80', after: '90' }])
  assert.equal(changeSummary(diffTokens('a b', 'a  b')).count, 0)
})

test('a numeric no-break space is whitespace like &nbsp;, not a changed word', async () => {
  const { htmlKey, markHtml } = await import('../diff.mjs')
  for (const t of [' ', '\n\t', '&nbsp;', '&NBSP;', '&#160;', '&#xA0;', '&#xa0;', '&#32;']) assert.equal(htmlKey(t), ' ', t)
  assert.equal(htmlKey('&amp;'), '&')
  assert.equal(htmlKey('&#243;'), 'ó')
  assert.equal(htmlKey('słowo'), 'słowo')
  for (const nbsp of ['&nbsp;', '&#160;', '&#xA0;']) {
    const m = markHtml('<p>10 km</p>', `<p>10${nbsp}km</p>`)
    assert.equal(m.count, 0, nbsp)
    assert.equal(m.after, `<p>10${nbsp}km</p>`)
  }
})
