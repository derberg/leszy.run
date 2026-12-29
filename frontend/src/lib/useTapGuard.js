import { useLayoutEffect, useRef } from 'react'
import { useIsFetching } from '@tanstack/react-query'
import { DOUBLE_TAP_MS } from './tapGuard.js'
import { useIsDesktop } from './useIsDesktop.js'

// How long after a list has moved a tap may still be meant for the row that was there before.
const SETTLE_MS = 350

/**
 * One per list (or button) that writes. Keeps a double tap from writing twice: a run is refused
 * for DOUBLE_TAP_MS after the last one. With `saving`, on a phone and a tablet, it is refused also
 * while a save is under way, until the list has been read again, and SETTLE_MS longer: after a
 * slow save the next row slides under an impatient finger long after the first tap.
 *
 * @param {{ saving?: boolean, queryKey?: unknown[] }} [list] a write of the list is pending; the
 *   query its rows come from
 * @returns {(fn: () => void) => void}
 */
export function useTapGuard({ saving = false, queryKey } = {}) {
  const isDesktop = useIsDesktop()
  const reading = useIsFetching({ queryKey: queryKey ?? ['no list'] }) > 0
  const freeAt = useRef(-Infinity)
  const held = useRef(false)
  useLayoutEffect(() => {
    if (saving && !isDesktop) held.current = true
    else if (held.current && !reading) {
      held.current = false
      freeAt.current = Math.max(freeAt.current, performance.now() + SETTLE_MS)
    }
  }, [saving, reading, isDesktop])
  return (fn) => {
    if (held.current || performance.now() < freeAt.current) return
    freeAt.current = performance.now() + DOUBLE_TAP_MS
    fn()
  }
}
