// The daily retention purges, run on the host by the Orca automation
// "LeszyRun: daily backup" right after the backup (scripts/daily-purge.sh).

export const PURGES = [
  { name: 'purge-rfid-logs', args: ['scripts/purge-rfid-logs.js'], timeoutMs: 5 * 60_000 },
  // Tens of thousands of JPEGs on a USB SSD take longer than a DELETE.
  { name: 'purge-vision-evidence', args: ['scripts/purge-vision-evidence.js', '--apply'], timeoutMs: 20 * 60_000 },
  { name: 'purge-auth-tables', args: ['scripts/purge-auth-tables.js', '--apply'], timeoutMs: 5 * 60_000 },
]

/**
 * daily-backup.sh writes the closing line only when no dump failed (`set -e`), but it
 * also writes it after skipping Supabase, whose rows purge-auth-tables deletes.
 */
export function backupCompleted(logText) {
  if (/skipping remote backup/.test(logText || '')) return false
  return /^==== .* daily backup complete ====$/m.test(logText || '')
}

/**
 * Runs every purge, also after one failed: they are independent, and each one
 * is a retention promise of its own. Nothing is deleted without today's backup.
 *
 * @param {{ backupLog: string, run: (purge: object) => Promise<{ exitCode: number, output: string }>,
 *   sendAlert: (failures: Array<{ name: string, exitCode: number, output: string }>) => Promise<void>,
 *   log?: (line: string) => void }} deps
 * @returns {Promise<number>} the process exit code
 */
export async function runDailyPurge({ backupLog, run, sendAlert, log = console.log }) {
  const failures = []
  if (!backupCompleted(backupLog)) {
    failures.push({ name: 'backup-check', exitCode: 1, output: 'No completed backup today, so no purge ran.' })
  } else {
    for (const purge of PURGES) {
      let result
      try {
        result = await run(purge)
      } catch (err) {
        result = { exitCode: 1, output: err.message }
      }
      log(`[${purge.name}] exit ${result.exitCode}\n${result.output.trimEnd()}`)
      if (result.exitCode !== 0) failures.push({ name: purge.name, ...result })
    }
  }
  if (!failures.length) return 0

  for (const f of failures) log(`FAILED ${f.name}`)
  try {
    await sendAlert(failures)
    log('failure e-mail sent')
  } catch (err) {
    log(`failure e-mail NOT sent: ${err.message}`)
  }
  return 1
}

/** One plain-text e-mail listing every failure, through the SendGrid API. */
export async function sendPurgeAlert(failures, { env = process.env, fetchImpl = fetch } = {}) {
  if (!env.SENDGRID_API_KEY) throw new Error('SENDGRID_API_KEY not set')
  if (!env.PIPELINE_ALERT_EMAIL) throw new Error('PIPELINE_ALERT_EMAIL not set')
  const from = env.SENDGRID_FROM_EMAIL || 'biuro@zatyrani.pl'
  const named = /^\s*(.*?)\s*<([^>]+)>\s*$/.exec(from)
  const res = await fetchImpl('https://api.sendgrid.com/v3/mail/send', {
    method: 'POST',
    headers: { Authorization: `Bearer ${env.SENDGRID_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      personalizations: [{ to: [{ email: env.PIPELINE_ALERT_EMAIL }] }],
      from: named ? { email: named[2], name: named[1].replace(/^"|"$/g, '') } : { email: from },
      subject: `[FAIL] LeszyRun daily purge (${failures.map((f) => f.name).join(', ')})`,
      content: [{
        type: 'text/plain',
        value: failures.map((f) => `${f.name}: exit ${f.exitCode}\n\n${f.output.slice(-4000)}`).join('\n\n----\n\n'),
      }],
    }),
    signal: AbortSignal.timeout(15_000),
  })
  if (!res.ok) throw new Error(`SendGrid: HTTP ${res.status}`)
}
