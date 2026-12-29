import { useRef } from 'react'

// A double tap is two clicks some 100 to 300 ms apart. After the first one a live list can
// already have moved, so the second lands on the next runner's button.
export const DOUBLE_TAP_MS = 400

/** @returns {(fn: () => void) => void} runs `fn` unless the last run was a double tap ago. */
export function useTapGuard(ms = DOUBLE_TAP_MS) {
  const last = useRef(-Infinity)
  return (fn) => {
    const now = performance.now()
    if (now - last.current < ms) return
    last.current = now
    fn()
  }
}
