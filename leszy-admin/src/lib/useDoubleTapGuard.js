import { useRef } from 'react'

const DOUBLE_TAP_MS = 500

/**
 * For a button whose confirmation may appear under the same finger: the second
 * tap of a double tap is not an answer to a question nobody has read yet.
 * @returns {{ asked: () => void, tooSoon: () => boolean }}
 */
export function useDoubleTapGuard() {
  const at = useRef(0)
  return {
    asked: () => { at.current = Date.now() },
    tooSoon: () => Date.now() - at.current < DOUBLE_TAP_MS,
  }
}
