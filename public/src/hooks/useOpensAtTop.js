import { useLayoutEffect } from 'react'

/**
 * For a screen that replaces another at the same address (a confirmation, a dead link, the code step):
 * it opens at its top. App's ScrollToTop runs on a change of path only, so after a long form a phone
 * stayed at the footer. A screen with a component of its own calls it bare; a page that swaps screens
 * in its own body passes what names the screen: it scrolls when that changes, never while it is falsy.
 */
export default function useOpensAtTop(screen = true) {
  useLayoutEffect(() => { if (screen) window.scrollTo({ top: 0, behavior: 'instant' }) }, [screen])
}

/**
 * `ref` of a message at the end of a long form. After the code step the form comes back at its top
 * with the refusal below the screen; one already on the screen moves the page by its scroll margin at most.
 */
export const showOnScreen = (el) => { el?.scrollIntoView({ block: 'nearest', behavior: 'instant' }) }
