// Which pending calendar events run-auto-approve.js approves without a person.
//
// The bar is isReadyToAccept, the same one the admin list draws its green
// "ready" badge from, so an event is approved here exactly when the "Do
// przeglądu" tab would have shown it as ready. A field an admin locked empty
// ("brak") counts as decided there and here.
//
// Three things keep a ready row in the queue:
//   - it is snoozed: "PÓŹNIEJ" is a person's decision, and run-publish already
//     wakes a snoozed row when a tracked field fills (wakesSnoozed);
//   - its date is before today (Warsaw): a past race gains nothing from
//     appearing in the calendar now;
//   - it is not pending: rejected rows stay rejected, active ones need nothing;
//   - it is a community submission (source 'community' or submitted_by set):
//     every field came from one user, so a person reads it first;
//   - a content filter would have dropped it. The filters run when a scraped
//     row is merged or published, never on a row already in calendar_events,
//     so a row that got in before a filter learned its words is still here;
//   - it duplicates a live event, or another row approved in the same run, by
//     the rule of the admin "Duplikaty" tab (isDuplicatePair: same date, close
//     name, no clashing town, not a kids race beside its main race). Approving it would show the race twice; a
//     person decides which row stays. A pair dismissed there is not held.

import { isReadyToAccept, missingRequiredFields } from '@leszyrun/ui/eventCompleteness'
import { looksNonRunningSport } from './nonRunningSport.js'
import { looksMultisport } from './multisportEvent.js'
import { looksWalkingRally, looksUnracedRajd } from './walkingRally.js'
import { looksVirtual } from './virtualEvent.js'
import { looksPlaceholder } from './placeholderEvent.js'
import { looksNonPolish } from './polishLocation.js'
import { looksTrainingOrClass } from './trainingSession.js'
import { isDuplicatePair } from './duplicateGroups.js'

// The first filter that matches names the reason. calendar_events calls the
// style column event_type; looksUnracedRajd reads scraper_all's event_types.
const CONTENT_FILTERS = [
  ['non_running_sport', (r) => looksNonRunningSport(r.name)],
  ['multisport', (r) => looksMultisport(r)],
  ['walking_rally', (r) => looksWalkingRally(r)],
  ['unraced_rajd', (r) => looksUnracedRajd({ name: r.name, event_types: r.event_type })],
  ['virtual', (r) => looksVirtual(r)],
  ['placeholder', (r) => looksPlaceholder(r)],
  ['non_polish', (r) => looksNonPolish({ location: r.location, website: r.website })],
  ['training_or_class', (r) => looksTrainingOrClass(r.name)],
]

export function contentFilterReason(row) {
  for (const [reason, test] of CONTENT_FILTERS) if (test(row)) return reason
  return null
}

/**
 * @param {object} row  a calendar_events row
 * @param {string} today  YYYY-MM-DD in Europe/Warsaw
 * @returns {{ approve: boolean, reason?: string, missing: string[] }}
 */
export function decideAutoApprove(row, today) {
  if (row?.status !== 'pending') return { approve: false, reason: 'not_pending', missing: [] }
  if (row.snoozed_at) return { approve: false, reason: 'snoozed', missing: [] }
  if (row.source === 'community' || row.submitted_by) {
    return { approve: false, reason: 'community', missing: [] }
  }
  if (!row.date || String(row.date).slice(0, 10) < today) {
    return { approve: false, reason: 'past', missing: [] }
  }
  const filtered = contentFilterReason(row)
  if (filtered) return { approve: false, reason: filtered, missing: [] }
  if (!isReadyToAccept(row)) {
    return { approve: false, reason: 'incomplete', missing: missingRequiredFields(row) }
  }
  return { approve: true, missing: [] }
}

/**
 * Rows to approve, the incomplete future rows that stay for review, and the
 * rows held back for any other reason (community, a content filter, a
 * duplicate, ...). Snoozed, past and non-pending rows are in none of the lists.
 *
 * @param {object[]} rows  pending calendar_events rows
 * @param {string} today  YYYY-MM-DD in Europe/Warsaw
 * @param {{ active?: Array<{id, name, date, location, registration_url}>, dismissed?: Set<string> }} [opts]
 *   active: the live (status 'active') future events; dismissed: `${id1}:${id2}`
 *   keys of pairs dismissed in the Duplikaty tab, both orders
 */
const IGNORED = new Set(['not_pending', 'snoozed', 'past'])

const dayOf = (d) => String(d).slice(0, 10)

export function splitForAutoApprove(rows, today, { active = [], dismissed = new Set() } = {}) {
  const ready = []
  const review = []
  const held = []
  for (const row of rows) {
    const d = decideAutoApprove(row, today)
    if (d.approve) ready.push(row)
    else if (d.reason === 'incomplete') review.push({ row, missing: d.missing })
    else if (!IGNORED.has(d.reason)) held.push({ row, reason: d.reason })
  }

  const twins = (row, candidates) => candidates.filter((other) => other.id !== row.id
    && dayOf(other.date) === dayOf(row.date)
    && !dismissed.has(`${row.id}:${other.id}`)
    && isDuplicatePair(row, other))

  const approve = []
  for (const row of ready) {
    const duplicateOf = [...twins(row, active), ...twins(row, ready)]
    if (duplicateOf.length) held.push({ row, reason: 'duplicate', duplicateOf })
    else approve.push(row)
  }
  return { approve, review, held }
}

/**
 * The write: the same as PATCH /calendar-events/:id/approve, guarded so a row
 * rejected or snoozed since it was read is left alone, plus one admin_actions
 * row per approval. The audit insert is direct, not logAdminAction, because
 * that helper swallows errors and an approval nobody can trace must show.
 *
 * @returns {Promise<{ approved: string[], skipped: string[], failures: Array<{ id, name, stage: 'update'|'audit', error: string }> }>}
 */
export async function applyApprovals(client, rows, nowIso = new Date().toISOString()) {
  const approved = []
  const skipped = []
  const failures = []
  for (const r of rows) {
    const { data, error } = await client.from('calendar_events')
      .update({ status: 'active', updated_at: nowIso })
      .eq('id', r.id)
      .eq('status', 'pending')
      .is('snoozed_at', null)
      .select('id')
    if (error) {
      failures.push({ id: r.id, name: r.name, stage: 'update', error: error.message })
      continue
    }
    if (!data || data.length === 0) {
      skipped.push(r.id)
      continue
    }
    approved.push(r.id)
    const audit = await client.from('admin_actions').insert({
      admin_user_id: null,
      action: 'approve_calendar_event',
      target_table: 'calendar_events',
      target_id: String(r.id),
      payload: { auto: true, via: 'run-auto-approve' },
      ip_inet: null,
      user_agent: null,
    })
    if (audit.error) {
      failures.push({ id: r.id, name: r.name, stage: 'audit', error: audit.error.message })
    }
  }
  return { approved, skipped, failures }
}
