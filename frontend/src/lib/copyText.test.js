// Run: node --test frontend/src/lib/copyText.test.js
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { copyText } from './copyText.js'

function fakeNode(tag) {
  return {
    tagName: tag, children: [], style: {}, attrs: {}, value: '', parentNode: null,
    setAttribute(k, v) { this.attrs[k] = v },
    appendChild(c) { c.parentNode = this; this.children.push(c); return c },
    removeChild(c) { this.children = this.children.filter(x => x !== c); c.parentNode = null; return c },
    closest() { return null },
  }
}

function fakeDoc({ execResult = true, execThrows = false } = {}) {
  const body = fakeNode('BODY')
  const doc = {
    body, activeElement: body, copied: null, execCalls: 0,
    createElement(tag) {
      const el = fakeNode(tag.toUpperCase())
      el.select = () => { doc.selected = el }
      el.focus = () => { doc.activeElement = el }
      return el
    },
    execCommand(cmd) {
      doc.execCalls++
      assert.equal(cmd, 'copy')
      if (execThrows) throw new Error('not allowed')
      if (execResult) doc.copied = doc.selected?.value ?? null
      return execResult
    },
  }
  return doc
}

const secureWin = (clipboard) => ({ isSecureContext: true, navigator: { clipboard } })
const plainWin = (clipboard) => ({ isSecureContext: false, navigator: { clipboard } })

test('secure context: uses navigator.clipboard and no textarea', async () => {
  const written = []
  const doc = fakeDoc()
  const ok = await copyText('abc', { win: secureWin({ writeText: async (t) => { written.push(t) } }), doc })
  assert.equal(ok, true)
  assert.deepEqual(written, ['abc'])
  assert.equal(doc.execCalls, 0)
})

test('plain http: falls back to a hidden textarea and execCommand', async () => {
  const doc = fakeDoc()
  const clip = { writeText: async () => { throw new Error('should not be called') } }
  const ok = await copyText('http://checkpoint1.local:3000/x', { win: plainWin(clip), doc })
  assert.equal(ok, true)
  assert.equal(doc.copied, 'http://checkpoint1.local:3000/x')
  assert.equal(doc.body.children.length, 0, 'textarea removed after copying')
})

test('clipboard API missing: falls back', async () => {
  const doc = fakeDoc()
  const ok = await copyText('1234', { win: { isSecureContext: true, navigator: {} }, doc })
  assert.equal(ok, true)
  assert.equal(doc.copied, '1234')
})

test('clipboard API rejects (permission denied): falls back', async () => {
  const doc = fakeDoc()
  const ok = await copyText('pin', { win: secureWin({ writeText: async () => { throw new Error('denied') } }), doc })
  assert.equal(ok, true)
  assert.equal(doc.copied, 'pin')
})

test('execCommand returns false: reports failure', async () => {
  const doc = fakeDoc({ execResult: false })
  assert.equal(await copyText('x', { win: plainWin(undefined), doc }), false)
  assert.equal(doc.body.children.length, 0)
})

test('execCommand throws: reports failure and cleans up', async () => {
  const doc = fakeDoc({ execThrows: true })
  assert.equal(await copyText('x', { win: plainWin(undefined), doc }), false)
  assert.equal(doc.body.children.length, 0)
})

test('no document: reports failure', async () => {
  assert.equal(await copyText('x', { win: plainWin(undefined), doc: undefined }), false)
})

test('inside a dialog: textarea goes into the dialog and focus returns to the button', async () => {
  const doc = fakeDoc()
  const dialog = fakeNode('DIV')
  const button = fakeNode('BUTTON')
  dialog.appendChild(button)
  button.closest = (sel) => (sel === '[role="dialog"]' ? dialog : null)
  let refocused = false
  button.focus = () => { refocused = true; doc.activeElement = button }
  doc.activeElement = button
  let hostAtCopy = null
  const exec = doc.execCommand
  doc.execCommand = (cmd) => { hostAtCopy = doc.selected.parentNode; return exec(cmd) }
  const ok = await copyText('cmd', { win: plainWin(undefined), doc })
  assert.equal(ok, true)
  assert.equal(hostAtCopy, dialog, 'a focus trap keeps focus inside the dialog')
  assert.equal(dialog.children.length, 1, 'only the button is left')
  assert.equal(refocused, true)
})
