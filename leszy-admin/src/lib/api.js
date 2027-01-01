import { API_URL as BASE } from './apiOrigin.js'

async function request(method, path, body) {
  const opts = { method, headers: {} }
  if (body !== undefined && body !== null) {
    opts.headers['Content-Type'] = 'application/json'
    opts.body = JSON.stringify(body)
  }
  const res = await fetch(`${BASE}/api${path}`, opts)
  if (res.status === 204) return null
  const json = await res.json()
  if (!res.ok) {
    const err = new Error(json.error || `HTTP ${res.status}`)
    err.status = res.status
    if (json.code) err.code = json.code
    if (json.duplicates) err.duplicates = json.duplicates
    throw err
  }
  return json && json.data
}

export const api = {
  get: (path) => request('GET', path),
  post: (path, body) => request('POST', path, body),
  patch: (path, body) => request('PATCH', path, body),
  del: (path) => request('DELETE', path),
}
