import { useSyncExternalStore } from 'react'

// The one place that decides which layout is on: today's desktop layout from
// 1024 px, the mobile one below. Render one or the other, never both.
const query = window.matchMedia('(min-width: 1024px)')

const subscribe = (onChange) => {
  query.addEventListener('change', onChange)
  return () => query.removeEventListener('change', onChange)
}

/** @returns {boolean} */
export const useIsDesktop = () => useSyncExternalStore(subscribe, () => query.matches)
