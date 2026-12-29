// The second way into the leszy.run admin: a phone or tablet in the operator's
// own tailnet, through `tailscale serve` on this Mac (scripts/phone.sh). The
// API and the Vite dev server still listen on 127.0.0.1 only; serve proxies to
// them, sets Tailscale-User-Login itself and drops a client's own copy.
// Imported by leszy-admin/vite.config.js too, so no dependencies here.
import { execFileSync } from 'node:child_process'

/** The https port of the leszy.run admin in scripts/phone.sh. */
const PHONE_PORT = 8443

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]'])

/** @param {string} host a bind address or a Host header's name part */
export function isLoopbackHost(host) {
  return LOOPBACK_HOSTS.has(String(host).toLowerCase())
}

/** The name part of a Host header ("127.0.0.1:3004" → "127.0.0.1", "[::1]:3004" → "[::1]"). */
function hostName(header) {
  const h = String(header || '')
  if (h.startsWith('[')) return h.slice(0, h.indexOf(']') + 1)
  return h.split(':')[0]
}

/**
 * A request made on this machine: a loopback Host and no trace of a proxy.
 * serve forwards whatever Host the client sent, so the Host alone proves nothing.
 * @param {import('node:http').IncomingHttpHeaders} headers
 */
export function isLocalRequest(headers) {
  const proxied = ['tailscale-user-login', 'x-forwarded-host', 'x-forwarded-for'].some((h) => headers[h] !== undefined)
  return !proxied && isLoopbackHost(hostName(headers.host))
}

/**
 * @param {import('node:http').IncomingHttpHeaders} headers
 * @param {{ host: string, user: string } | null | undefined} tailnet from readTailnet()
 */
export function tailnetAllowed(headers, tailnet) {
  if (!tailnet?.host || !tailnet.user) return false
  const host = `${tailnet.host}:${PHONE_PORT}`
  if (String(headers.host || '').toLowerCase() !== host) return false
  if (headers['tailscale-user-login'] !== tailnet.user) return false
  if (headers.origin && headers.origin !== `https://${host}`) return false
  // same-site is another machine of the tailnet, or another port of this one
  return !['cross-site', 'same-site'].includes(headers['sec-fetch-site'])
}

/** The gate of the Vite dev server, which serves the admin's source files. */
export function panelAllowed(headers, tailnet) {
  return isLocalRequest(headers) || tailnetAllowed(headers, tailnet)
}

/**
 * This machine's name in the tailnet and the login that owns it, read once at
 * start. null when Tailscale is missing, stopped or slow: then only loopback
 * gets in.
 * @param {{ bin?: string, timeout?: number }} [opts]
 * @returns {{ host: string, user: string } | null}
 */
export function readTailnet({ bin = 'tailscale', timeout = 3000 } = {}) {
  try {
    const out = execFileSync(bin, ['status', '--json'],
      { encoding: 'utf8', timeout, killSignal: 'SIGKILL', maxBuffer: 16 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] })
    const { BackendState, Self, User } = JSON.parse(out)
    // a tagged machine belongs to nobody
    if (BackendState !== 'Running' || Self.Tags?.length) return null
    const host = Self.DNSName.replace(/\.$/, '').toLowerCase()
    const user = User[Self.UserID].LoginName
    return host && user ? { host, user } : null
  } catch {
    return null
  }
}
