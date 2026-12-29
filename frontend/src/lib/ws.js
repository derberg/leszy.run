import { useEffect, useRef, useCallback } from 'react'

import { WS_URL } from './apiOrigin.js'

let socket = null
let openedBefore = false
const open = new Set() // more than one only while a replacement connects
const listeners = new Map() // type → Set<callback>

const emit = (type, payload) => listeners.get(type)?.forEach(cb => cb(payload))

function getSocket() {
  if (socket && (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING)) {
    return socket
  }

  return connect()
}

function connect() {
  const ws = new WebSocket(WS_URL)
  socket = ws

  ws.onopen = () => {
    for (const other of open) if (other !== ws) other.close()
    open.add(ws)
    // Whatever happened while there was no socket was missed: main.jsx refetches.
    if (openedBefore) emit('ws:reconnect')
    openedBefore = true
  }

  ws.onmessage = (e) => {
    try {
      const { type, payload } = JSON.parse(e.data)
      emit(type, payload)
      // Also call '*' listeners
      emit('*', { type, payload })
    } catch {}
  }

  ws.onclose = () => {
    open.delete(ws)
    if (socket === ws) setTimeout(() => { if (socket === ws) getSocket() }, 3000) // reconnect
  }

  return ws
}

// A phone that slept can keep a socket that looks open and delivers nothing, or find it closed
// and wait for the retry above. So coming back opens a new one at once; the old one is closed
// only when the new one is up, so nothing is lost if it was alive after all.
const SLEEP_MS = 5000
let hiddenAt = null
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { hiddenAt = Date.now(); return }
  const slept = hiddenAt != null && Date.now() - hiddenAt > SLEEP_MS
  hiddenAt = null
  if (socket && (slept || socket.readyState > WebSocket.OPEN)) connect()
})
window.addEventListener('online', () => { if (socket) connect() })
window.addEventListener('pageshow', (e) => { if (e.persisted) connect() })

export function subscribe(type, callback) {
  if (!listeners.has(type)) listeners.set(type, new Set())
  listeners.get(type).add(callback)
  getSocket() // ensure connected

  return () => listeners.get(type)?.delete(callback)
}

// React hook
export function useWsEvent(type, callback) {
  const cbRef = useRef(callback)
  cbRef.current = callback

  useEffect(() => {
    const unsub = subscribe(type, (payload) => cbRef.current(payload))
    return unsub
  }, [type])
}

// Initiate connection eagerly on import
getSocket()
