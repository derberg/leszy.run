import { test } from 'node:test'
import assert from 'node:assert/strict'
import { PURGES, backupCompleted, runDailyPurge, sendPurgeAlert } from '../scripts/lib/dailyPurge.js'

const DONE = '==== 2026-12-21 11:00:57 daily backup starting ====\n==== 2026-12-21 11:01:33 daily backup complete ====\n'
const log = () => {}

test('a backup log without the closing line is not a completed backup', () => {
  assert.equal(backupCompleted(DONE), true)
  assert.equal(backupCompleted(DONE.split('\n')[0]), false)
  assert.equal(backupCompleted(''), false)
  assert.equal(backupCompleted('SUPABASE_DB_URL not set in .env — skipping remote backup\n' + DONE), false)
})

test('without a completed backup nothing is purged and the alert is sent', async () => {
  const ran = [], alerts = []
  const code = await runDailyPurge({
    backupLog: '', log, run: async (p) => { ran.push(p.name) }, sendAlert: async (f) => { alerts.push(f) },
  })
  assert.equal(code, 1)
  assert.deepEqual(ran, [])
  assert.equal(alerts[0][0].name, 'backup-check')
})

test('one failing purge does not stop the others and gives one alert', async () => {
  const ran = [], alerts = []
  const code = await runDailyPurge({
    backupLog: DONE, log,
    run: async (p) => {
      ran.push(p.name)
      if (p.name === 'purge-rfid-logs') throw new Error('boom')
      return { exitCode: 0, output: '' }
    },
    sendAlert: async (f) => { alerts.push(f) },
  })
  assert.equal(code, 1)
  assert.deepEqual(ran, PURGES.map((p) => p.name))
  assert.equal(alerts.length, 1)
  assert.deepEqual(alerts[0].map((f) => f.name), ['purge-rfid-logs'])
})

test('a clean run exits 0 without an alert; a failed alert still exits 1', async () => {
  const sendAlert = async () => { throw new Error('no key') }
  assert.equal(await runDailyPurge({ backupLog: DONE, log, run: async () => ({ exitCode: 0, output: '' }), sendAlert }), 0)
  assert.equal(await runDailyPurge({ backupLog: DONE, log, run: async () => ({ exitCode: 1, output: '' }), sendAlert }), 1)
})

test('the alert splits a "Name <address>" sender and refuses to run without a recipient', async () => {
  const env = { SENDGRID_API_KEY: 'k', SENDGRID_FROM_EMAIL: '"Klub X" <a@example.com>', PIPELINE_ALERT_EMAIL: 'b@example.com' }
  let body
  await sendPurgeAlert([{ name: 'purge-auth-tables', exitCode: 1, output: 'err' }], {
    env, fetchImpl: async (_url, init) => { body = JSON.parse(init.body); return { ok: true } },
  })
  assert.deepEqual(body.from, { email: 'a@example.com', name: 'Klub X' })
  assert.match(body.subject, /purge-auth-tables/)
  await assert.rejects(sendPurgeAlert([], { env: { SENDGRID_API_KEY: 'k' } }), /PIPELINE_ALERT_EMAIL/)
})
