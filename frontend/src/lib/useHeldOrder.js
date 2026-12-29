import { useEffect, useRef, useState } from 'react'

/** `idle` of Przegląd trasy: runners who follow each other to the line are tapped at the places seen before the first tap. */
export const FINISH_IDLE_MS = 3000

/**
 * Keeps the order of a list while the operator works in it. A saved row leaves the list or moves
 * in it, on a slow link long after the tap, and the next tap would land on another runner. Call
 * `hold` with every action that can move rows; the order follows the data again once the actions
 * are through and nobody has touched the list for `idle` ms.
 *
 * It remembers ids, never rows: look each id up in the current data and drop the ones that are
 * gone. A remembered row could belong to a run that has since been stopped and started again, and
 * a save from it would overwrite that run's result.
 *
 * @template T
 * @param {T} order ids of the list as the data has it now
 * @param {{ busy: boolean, runs: string[], scope?: string, idle?: number }} options `busy`: a save
 *   is under way; `runs`: ids of the race runs of the list; when one of them is no longer there
 *   what is remembered is dropped, while another category that starts leaves it; `scope`: the
 *   filter; a new value drops it too
 * @returns {{ held: T|null, hold: () => void, touch: () => void }} `held`: the remembered ids, null
 *   while the list follows the data; `touch` goes on the list's onPointerDown
 */
export function useHeldOrder(order, { busy, runs, scope = '', idle = 1000 }) {
  const [kept, setKept] = useState(null) // { order, scope, runs }
  const timer = useRef()
  const isBusy = useRef(busy)
  const valid = kept && kept.scope === scope && kept.runs.every(r => runs.includes(r))
  if (kept && !valid) setKept(null)
  const held = valid ? kept.order : null

  const settle = () => {
    clearTimeout(timer.current)
    timer.current = setTimeout(() => { if (!isBusy.current) setKept(null) }, idle)
  }
  const hold = () => { if (!held) setKept({ order, scope, runs }); settle() }

  // The idle time starts again when the last save is through: only then do the rows move.
  useEffect(() => { isBusy.current = busy; if (!busy) settle() }, [busy])
  useEffect(() => () => clearTimeout(timer.current), [])

  return { held, hold, touch: () => { if (held) settle() } }
}
