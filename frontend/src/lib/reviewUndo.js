// The „Cofnij” bar under the review queue: how long it stays, and which request
// undoes each change.
export const UNDO_MS = 3000

const STATUS_AFTER = { approve: 'active', reject: 'rejected' }

/**
 * @param {{ id: string, kind: 'approve'|'reject'|'snooze'|'unsnooze', prevStatus?: string } | null} change
 * @returns {{ path: string, body: object | undefined } | null}
 */
export function undoRequest(change) {
  if (!change?.id) return null
  const base = `/calendar-events/${change.id}`
  if (STATUS_AFTER[change.kind]) {
    return { path: `${base}/revert`, body: { from: STATUS_AFTER[change.kind], to: change.prevStatus || 'pending' } }
  }
  if (change.kind === 'snooze') return { path: `${base}/unsnooze`, body: undefined }
  if (change.kind === 'unsnooze') return { path: `${base}/snooze`, body: undefined }
  return null
}
