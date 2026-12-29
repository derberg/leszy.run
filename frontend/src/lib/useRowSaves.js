import { useEffect, useReducer, useRef } from 'react'
import { matchQuery, useQueryClient } from '@tanstack/react-query'

/**
 * Saves of single rows of a list, side by side: a save under way holds back only its own row.
 * A useMutation cannot do this: `isPending` and `error` are those of the latest call alone.
 *
 * A row is `busy` from the tap until the list has been read again, so its button has to be
 * disabled then: until that moment the row still offers the action that was just done.
 *
 * @param {{ queryKey: unknown[], onSettled: () => void }} options the query the rows come from;
 *   `onSettled` runs after each save, failed or not, and must invalidate that query
 */
export function useRowSaves({ queryKey, onSettled }) {
  const qc = useQueryClient()
  const saves = useRef(new Map()).current // row key → { label, error?, reads? }
  const reads = useRef(0) // how many times the list has been read from the host
  const [, redraw] = useReducer((n) => n + 1, 0)

  // Counted here, not taken from the queries: one that is thrown away takes its count along.
  const hash = JSON.stringify(queryKey)
  useEffect(() => qc.getQueryCache().subscribe((e) => {
    if (e.type !== 'updated' || e.action.type !== 'success' || e.action.manual) return
    if (!matchQuery({ queryKey: JSON.parse(hash) }, e.query)) return
    reads.current++
    if (saves.size) redraw()
  }), [qc, hash, saves])

  const busy = (key) => {
    const s = saves.get(key)
    return !!s && !s.error && (s.reads === undefined || s.reads === reads.current)
  }

  /**
   * @param {string} label names the row in the message of a failure
   * @param {() => Promise<unknown>} send stamp a time before calling this, not in here
   */
  const run = async (key, label, send) => {
    if (busy(key)) return
    saves.set(key, { label })
    redraw()
    try {
      await send()
      saves.set(key, { label, reads: reads.current })
    } catch (error) {
      saves.set(key, { label, error })
    }
    onSettled()
    redraw()
  }

  /** For ErrorBar and DialogError: one line for each failed row. */
  const failures = (what) => [...saves].filter(([, s]) => s.error).map(([key, s]) => [
    `${what} ${s.label}`, { error: s.error, reset: () => { saves.delete(key); redraw() } },
  ])
  const forgetFailures = () => { for (const [, m] of failures('')) m.reset() }

  return { run, busy, anyBusy: [...saves.keys()].some(busy), failures, forgetFailures }
}
