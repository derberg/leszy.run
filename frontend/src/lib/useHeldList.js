import { useEffect, useRef, useState } from 'react'

/** `idle` of Przegląd trasy: runners who follow each other to the line are tapped at the places seen before the first tap. */
export const FINISH_IDLE_MS = 3000

/**
 * Keeps a list as it was drawn while the operator works in it. A saved row leaves the list or
 * moves in it, on a slow link long after the tap, and the next tap would land on another runner.
 * Call `hold` with every action that can move rows; the list follows the data again once the
 * actions are through and nobody has touched it for `idle` ms.
 *
 * @template T
 * @param {T} live the list as the data has it now
 * @param {{ busy: boolean, scope?: string, idle?: number }} options `busy`: a save is under way;
 *   `scope`: a new value (another filter) drops the held list; `idle` Infinity: only that drops it
 * @returns {{ list: T, held: boolean, hold: () => void, touch: () => void }} `list` may be old: look the rows up in the
 *   live data; `touch` goes on the list's onPointerDown
 */
export function useHeldList(live, { busy, scope = '', idle = 1000 }) {
  const [kept, setKept] = useState(null) // { list, scope }
  const timer = useRef()
  const isBusy = useRef(busy)
  const held = kept?.scope === scope

  const settle = () => {
    clearTimeout(timer.current)
    if (idle !== Infinity) timer.current = setTimeout(() => { if (!isBusy.current) setKept(null) }, idle)
  }
  const hold = () => { if (!held) setKept({ list: live, scope }); settle() }

  // The idle time starts again when the last save is through: only then do the rows move.
  useEffect(() => { isBusy.current = busy; if (!busy) settle() }, [busy])
  useEffect(() => () => clearTimeout(timer.current), [])

  return { list: held ? kept.list : live, held, hold, touch: () => { if (held) settle() } }
}
