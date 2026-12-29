import { useReducer, useRef } from 'react'
import { useIsFetching, useQueryClient } from '@tanstack/react-query'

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
  useIsFetching({ queryKey }) // draws again when the list has been read, also when nothing in it changed
  const saves = useRef(new Map()).current // row key → { label, error?, reads? }
  const [, redraw] = useReducer((n) => n + 1, 0)

  const reads = () => qc.getQueryCache().findAll({ queryKey }).reduce((n, q) => n + q.state.dataUpdateCount, 0)
  const busy = (key) => {
    const s = saves.get(key)
    return !!s && !s.error && (s.reads === undefined || s.reads === reads())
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
      saves.set(key, { label, reads: reads() })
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
