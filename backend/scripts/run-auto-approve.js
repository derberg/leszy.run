// Pipeline step after run-publish: approve every complete pending event.
//
// A pending calendar_events row whose required fields are all decided
// (isReadyToAccept, the admin list's green "ready" badge) goes live without a
// person, as if "OK" had been pressed in "Do przeglądu". Incomplete rows stay in
// the queue. The rule and its exceptions (snoozed, past, not pending) are in
// src/lib/autoApprove.js.
//
// Dry run by default: prints what it would approve and what stays for review.
// --apply makes the same write as PATCH /api/calendar-events/:id/approve
// (status 'active', updated_at), guarded on status = 'pending' and snoozed_at
// IS NULL so a row rejected or snoozed in the meantime is never flipped, and
// writes one admin_actions row per event (action approve_calendar_event,
// payload { auto: true, via: 'run-auto-approve' }). A failed update or audit
// insert is in the run log and makes the exit code 1.
//
// Never approved: community submissions, and rows a content filter (other
// sport, multisport, walking rally, virtual, placeholder, foreign) would drop.
//
// Usage: cd backend && node --env-file=../.env scripts/run-auto-approve.js [--apply]

import { createClient } from '@supabase/supabase-js'
import { writeRunLog } from './lib/run-log.js'
import { fetchAllRows } from '../src/lib/fetchAllRows.js'
import { splitForAutoApprove, applyApprovals } from '../src/lib/autoApprove.js'
import { warsawToday } from '../src/lib/publishDateMove.js'

const APPLY = process.argv.includes('--apply')

const COLUMNS = [
  'id', 'name', 'date', 'source', 'submitted_by', 'status', 'snoozed_at', 'locked_fields',
  'location', 'voivodeship', 'event_type', 'distances', 'registration_url',
  'regulamin_url', 'registration_deadline', 'price_from', 'website',
].join(', ')

async function main() {
  const { SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY } = process.env
  if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
    throw new Error('SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required')
  }
  const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY)
  const startedAt = new Date().toISOString()
  const today = warsawToday()

  const rows = await fetchAllRows(
    () => supabase.from('calendar_events').select(COLUMNS)
      .eq('status', 'pending')
      .is('snoozed_at', null)
      .is('submitted_by', null)
      .or('source.is.null,source.neq.community')
      .gte('date', today)
      .order('id'),
    { label: 'calendar_events pending' },
  )
  const { approve, review, held } = splitForAutoApprove(rows, today)

  console.log(`${APPLY ? '' : '=== DRY RUN === '}${rows.length} pending future row(s), `
    + `${approve.length} complete, ${review.length} stay for review, ${held.length} held back`)
  for (const r of approve) {
    console.log(`  ${APPLY ? '+' : 'WOULD'} approve  ${r.date}  ${r.name}  | ${r.location || '?'} | ${r.source || '?'}`)
  }

  const fieldCounts = {}
  for (const { missing } of review) for (const f of missing) fieldCounts[f] = (fieldCounts[f] || 0) + 1
  if (review.length) {
    const summary = Object.entries(fieldCounts).sort((a, b) => b[1] - a[1]).map(([f, n]) => `${f}=${n}`).join(', ')
    console.log(`\nLeft for "Do przeglądu": ${review.length}  (missing: ${summary})`)
  }

  for (const { row, reason } of held) {
    console.log(`  HOLD (${reason})  ${row.date}  ${row.name}  | ${row.location || '?'} | ${row.source || '?'}`)
  }

  let approved = []
  let skipped = []
  let failures = []
  if (APPLY) {
    ;({ approved, skipped, failures } = await applyApprovals(supabase, approve))
    for (const f of failures) console.error(`  ! ${f.name} (${f.stage}): ${f.error}`)
    for (const id of skipped) console.log(`  = ${id}: no longer pending or now snoozed, left as it is`)
    console.log(`\nApproved ${approved.length} event(s)${failures.length ? `, ${failures.length} failure(s)` : ''}.`)
  }
  const logFile = await writeRunLog('auto-approve', {
    script: 'auto-approve',
    started_at: startedAt,
    ended_at: new Date().toISOString(),
    apply: APPLY,
    pending: rows.length,
    complete: approve.map((r) => ({ id: r.id, name: r.name, date: r.date, source: r.source })),
    approved,
    skipped,
    held: held.map(({ row, reason }) => ({ id: row.id, name: row.name, date: row.date, reason })),
    review: review.map(({ row, missing }) => ({ id: row.id, name: row.name, date: row.date, missing })),
    missing_field_counts: fieldCounts,
    failures,
  })
  console.log(`log: ${logFile}`)
  if (failures.length) process.exitCode = 1
}

main().catch((err) => {
  console.error(`run-auto-approve failed: ${err.stack || err.message}`)
  process.exit(1)
})
