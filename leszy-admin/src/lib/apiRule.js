const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]'])

/**
 * The leszy-admin backend (backend/src/adminServer.js) listens on 127.0.0.1:3004.
 * A page opened on this machine calls it there. A page opened on a phone came
 * through `tailscale serve`, which sends /api of the same address to it.
 * @param {string} hostname window.location.hostname
 */
export function apiOrigin(hostname) {
  return LOOPBACK.has(hostname) ? 'http://127.0.0.1:3004' : ''
}
