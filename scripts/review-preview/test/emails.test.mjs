import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { checkEmails, loadFixtures, renderEmails, renderInChild, scanBuilders } from '../emails.mjs'

test('every e-mail fixture renders and every builder has one', async () => {
  const { ok, problems } = await checkEmails()
  assert.deepEqual(problems, [])
  assert.equal(ok, true)
})

test('NOT_BUILDERS names only functions that exist under _shared', async () => {
  const { notBuilders } = await loadFixtures()
  const exported = new Set(scanBuilders().map((b) => b.name))
  for (const { name, reason } of notBuilders) {
    assert.ok(exported.has(name), `${name} is not exported under supabase/functions/_shared`)
    assert.ok(reason, `${name} has no reason`)
  }
})

function fakeTree() {
  const root = mkdtempSync(join(tmpdir(), 'review-emails-test-'))
  const dir = join(root, 'supabase/functions/_shared')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(root, 'package.json'), '{"type":"module"}\n')
  writeFileSync(join(dir, 'mail.js'), [
    "export function okEmail({ name }) { return { subject: `Hi ${name}`, text: name, html: `<p>${name}</p>` } }",
    'export function textOnlyEmail() { return { subject: "S", text: "T" } }',
    "export function boomEmail() { throw new Error('boom') }",
    'export function badEmail() { return { subject: "S", text: 42, html: "" } }',
  ].join('\n'))
  return root
}

const FIXTURES = [
  { id: 'ok', module: 'mail.js', export: 'okEmail', args: [{ name: 'Anna' }] },
  { id: 'textOnly', module: 'mail.js', export: 'textOnlyEmail', args: [] },
  { id: 'boom', module: 'mail.js', export: 'boomEmail', args: [] },
  { id: 'bad', module: 'mail.js', export: 'badEmail', args: [] },
  { id: 'noExport', module: 'mail.js', export: 'goneEmail', args: [] },
  { id: 'noModule', module: 'gone.js', export: 'okEmail', args: [] },
]

test('renderEmails reports errors and missing modules or exports', async () => {
  const root = fakeTree()
  try {
    const r = Object.fromEntries((await renderEmails({ root, fixtures: FIXTURES })).map((x) => [x.id, x]))
    assert.deepEqual(r.ok, { id: 'ok', subject: 'Hi Anna', text: 'Anna', html: '<p>Anna</p>' })
    assert.deepEqual(r.textOnly, { id: 'textOnly', subject: 'S', text: 'T', html: '' })
    assert.equal(r.boom.error, 'boom')
    assert.match(r.bad.error, /non-string text/)
    assert.equal(r.noExport.missing, true)
    assert.equal(r.noModule.missing, true)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('renderInChild runs the same in a child process and survives a crash', async () => {
  const root = fakeTree()
  try {
    const r = await renderInChild({ root, fixtures: FIXTURES.slice(0, 1) })
    assert.equal(r[0].subject, 'Hi Anna')
    writeFileSync(join(root, 'supabase/functions/_shared/mail.js'), 'await new Promise(() => setInterval(() => {}, 1000))\n')
    const hung = await renderInChild({ root, fixtures: FIXTURES.slice(0, 1), timeoutMs: 1500 })
    assert.match(hung[0].error, /timed out/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('scanBuilders finds async and const builders, not tests', () => {
  const root = mkdtempSync(join(tmpdir(), 'review-scan-test-'))
  try {
    const dir = join(root, 'supabase/functions/_shared')
    mkdirSync(join(dir, 'tests'), { recursive: true })
    writeFileSync(join(dir, 'a.js'), [
      'export function plainEmail() {}',
      'export async function asyncEmail(x) {}',
      'export const arrowEmail = () => ({})',
      'export const otherThing = 1',
      'function privateEmail() {}',
    ].join('\n'))
    writeFileSync(join(dir, 'a.test.js'), 'export function testOnlyEmail() {}')
    writeFileSync(join(dir, 'tests', 'b.js'), 'export function fixtureEmail() {}')
    assert.deepEqual(scanBuilders(root).map((b) => b.name).sort(), ['arrowEmail', 'asyncEmail', 'plainEmail'])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
