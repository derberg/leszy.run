import { useLayoutEffect } from 'react'

/**
 * For a screen that replaces another at the same address (a confirmation, a dead link, the code step):
 * it opens at its top. App's ScrollToTop runs on a change of path only, so after a long form a phone
 * stayed at the footer. `active` false waits: a page that swaps the screen in its own body passes its flag.
 */
export default function useOpensAtTop(active = true) {
  useLayoutEffect(() => { if (active) window.scrollTo({ top: 0, behavior: 'instant' }) }, [active])
}
