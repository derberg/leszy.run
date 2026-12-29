import { useRef, useState } from 'react'

/**
 * One request per thing at a time: a double tap joins the request already
 * sent. The ref answers a second tap that comes before the next render, which
 * a mutation's own isPending does not.
 * @returns {{ once: (key: string, send: () => Promise<any>) => Promise<any>, busy: Set<string> }}
 */
export function useOnce() {
  const running = useRef(new Map())
  const [busy, setBusy] = useState(() => new Set())
  const refresh = () => setBusy(new Set(running.current.keys()))
  const once = (key, send) => {
    if (running.current.has(key)) return running.current.get(key)
    const request = send().finally(() => {
      running.current.delete(key)
      refresh()
    })
    running.current.set(key, request)
    refresh()
    return request
  }
  return { once, busy }
}
