import { useRef } from 'react'

/**
 * Which opening of a dialog this is. A save on a slow link can end when its dialog has been closed
 * and another one is open, and it must close (and empty the form of) only its own:
 *
 *   const opening = useOpening(open && (editingId ?? 'new'))
 *   useMutation({ …, onMutate: () => opening.current,
 *     onSuccess: (_, __, own) => { …; if (own === opening.current) close() } })
 *
 * @param {unknown} target what the dialog is open for, falsy when it is closed
 * @returns {{ current: number }} a new number for every opening
 */
export function useOpening(target) {
  const opening = useRef(0)
  const last = useRef(target)
  if (last.current !== target) { last.current = target; opening.current++ }
  return opening
}
