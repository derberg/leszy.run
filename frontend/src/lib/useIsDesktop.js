import { useSyncExternalStore } from 'react'

// From 1024 px the panel is today's desktop layout, below it the phone and tablet one.
// Components switch with this hook, so only one of the two forms is ever rendered.
const query = typeof window === 'undefined' ? null : window.matchMedia('(min-width: 1024px)')

const subscribe = (onChange) => {
  query.addEventListener('change', onChange)
  return () => query.removeEventListener('change', onChange)
}

export const useIsDesktop = () => useSyncExternalStore(subscribe, () => query.matches, () => true)
