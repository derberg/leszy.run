import { apiOrigins } from './originRule.js'

const { api, ws } = apiOrigins(typeof window === 'undefined' ? undefined : window.location, {
  VITE_API_URL: import.meta.env.VITE_API_URL,
  VITE_WS_URL: import.meta.env.VITE_WS_URL,
})

export const API_URL = api
export const WS_URL = ws
