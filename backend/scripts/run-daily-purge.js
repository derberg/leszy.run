// Runs the three retention purges. Called by scripts/daily-purge.sh:
//   cd backend && node --env-file=../.env scripts/run-daily-purge.js <today's backup log>

import { execFile } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { runDailyPurge, sendPurgeAlert } from './lib/dailyPurge.js'

const backendDir = path.resolve(import.meta.dirname, '..')
const backupLog = await readFile(process.argv[2] ?? '', 'utf8').catch(() => '')

function run({ args, timeoutMs }) {
  return new Promise((resolve) => {
    execFile(process.execPath, args, { cwd: backendDir, timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024 },
      (err, stdout, stderr) => {
        let output = stdout + stderr
        if (err?.killed) output += `\nkilled: timeout after ${timeoutMs} ms or too much output`
        else if (err?.signal) output += `\nkilled by ${err.signal}`
        else if (err && !Number.isInteger(err.code)) output += `\n${err.message}`
        resolve({ exitCode: err ? (Number.isInteger(err.code) ? err.code : 1) : 0, output })
      })
  })
}

process.exitCode = await runDailyPurge({ backupLog, run, sendAlert: sendPurgeAlert })
