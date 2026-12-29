// Where the timing backend is, seen from the page (apiOrigin.js reads the real page).
//
// Plain http: port 3001 of the machine that serves this page. A build that bakes one name in
// only works where that name resolves: checkpoint1's build used leszyrun-checkpoint1.local, and
// opened over Tailscale the panel loaded but every API call went to a name that does not
// resolve off the shared hotspot.
//
// https: the page comes through a proxy (`tailscale serve`) that forwards /api and /ws of the
// same origin to the backend. Port 3001 speaks no TLS, so it cannot be called from there.
//
// VITE_API_URL / VITE_WS_URL still override when the backend lives elsewhere.

/**
 * @param {{ protocol: string, hostname: string, host: string }} [loc] window.location
 * @param {{ VITE_API_URL?: string, VITE_WS_URL?: string }} [env] import.meta.env
 * @returns {{ api: string, ws: string }} `api` is put before "/api/..."
 */
export function apiOrigins(loc = { protocol: 'http:', hostname: 'localhost', host: 'localhost' }, env = {}) {
  const page = loc.protocol === 'https:'
    ? { api: '', ws: `wss://${loc.host}/ws` }
    : { api: `http://${loc.hostname}:3001`, ws: `ws://${loc.hostname}:3001` }
  return { api: env.VITE_API_URL || page.api, ws: env.VITE_WS_URL || page.ws }
}
