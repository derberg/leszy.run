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
//   - it is not pending: rejected rows stay rejected, active ones need nothing.

import { isReadyToAccept, missingRequiredFields } from '@leszyrun/ui/eventCompleteness'

/**
 * @param {object} row  a calendar_events row
 * @param {string} today  YYYY-MM-DD in Europe/Warsaw
 * @returns {{ approve: boolean, reason?: string, missing: string[] }}
 */
export function decideAutoApprove(row, today) {
  if (row?.status !== 'pending') return { approve: false, reason: 'not_pending', missing: [] }
  if (row.snoozed_at) return { approve: false, reason: 'snoozed', missing: [] }
  if (!row.date || String(row.date).slice(0, 10) < today) {
    return { approve: false, reason: 'past', missing: [] }
  }
  if (!isReadyToAccept(row)) {
    return { approve: false, reason: 'incomplete', missing: missingRequiredFields(row) }
  }
  return { approve: true, missing: [] }
}

/**
 * Rows to approve, and the incomplete future rows that stay for review.
 * Snoozed, past and non-pending rows are in neither list.
 */
export function splitForAutoApprove(rows, today) {
  const approve = []
  const review = []
  for (const row of rows) {
    const d = decideAutoApprove(row, today)
    if (d.approve) approve.push(row)
    else if (d.reason === 'incomplete') review.push({ row, missing: d.missing })
  }
  return { approve, review }
}
