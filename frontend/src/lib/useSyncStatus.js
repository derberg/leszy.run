import { useState } from 'react'
import { useWsEvent } from './ws.js'

// The push loop reports every few seconds. The last report is kept here, so the bar that
// replaces the other one when a tablet is turned does not start empty.
let last = null

/** The last `sync:status` payload, and whether there is anything to show for it. */
export function useSyncStatus() {
  const [status, setStatus] = useState(last)
  useWsEvent('sync:status', (payload) => { last = payload; setStatus(payload) })
  const visible = !!status && (status.status === 'online' || status.status === 'error' || status.pendingCount > 0)
  return { status, visible }
}
