import { useRef } from 'react'

const DOUBLE_TAP_MS = 500

/**
 * For a button whose confirmation may appear in its place: the second click of
 * a double click is not an answer to a question nobody has read yet. Touch is
 * covered by tapGuard.js; this is for the mouse, which that guard leaves alone.
 * @returns {{ asked: () => void, tooSoon: () => boolean }}
 */
export function useDoubleTapGuard() {
  const at = useRef(0)
  return {
    asked: () => { at.current = Date.now() },
    tooSoon: () => Date.now() - at.current < DOUBLE_TAP_MS,
  }
}
