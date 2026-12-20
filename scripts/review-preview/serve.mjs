// A static file server for the review page, on 127.0.0.1 only. GET and HEAD, nothing
// outside the served directory, no caching (a rebuild must show at the next reload), and
// only for a request addressed to this server by name: a page on another site that points
// its own host name at 127.0.0.1 (DNS rebinding) sends its own Host and gets 403.
import { createReadStream, realpathSync, statSync } from 'node:fs'
import { createServer } from 'node:http'
import { extname, join, resolve, sep } from 'node:path'

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.png': 'image/png',
  '.json': 'application/json; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
}

/**
 * The absolute file a request path names inside root, or null when it would leave root
 * (`..`, an encoded `%2e%2e`, a NUL, a symlink pointing out) or cannot be decoded.
 * A directory resolves to its index.html. The file need not exist.
 */
export function safePath(root, urlPath) {
  let path
  try {
    path = decodeURIComponent(String(urlPath).split(/[?#]/)[0])
  } catch {
    return null
  }
  if (path.includes('\0') || path.includes('\\')) return null
  const base = resolve(root)
  const target = resolve(base, '.' + (path.startsWith('/') ? path : '/' + path))
  if (target !== base && !target.startsWith(base + sep)) return null
  let file = target
  try {
    if (statSync(file).isDirectory()) file = join(file, 'index.html')
  } catch { /* missing: the caller answers 404 */ }
  try {
    const real = realpathSync(file)
    const realBase = realpathSync(base)
    if (real !== realBase && !real.startsWith(realBase + sep)) return null
  } catch { /* missing */ }
  return file
}

/** True when the Host header names this server: 127.0.0.1:<port> or localhost:<port>. */
export function allowedHost(host, port) {
  return host === `127.0.0.1:${port}` || host === `localhost:${port}`
}

/** The request handler, exported for tests. */
export function createHandler(root) {
  return (req, res) => {
    const headers = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }
    if (!allowedHost(req.headers.host, req.socket.localPort)) {
      res.writeHead(403, { ...headers, 'Content-Type': 'text/plain' })
      return res.end('forbidden: open the page at http://127.0.0.1:<port>/\n')
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { ...headers, Allow: 'GET, HEAD', 'Content-Type': 'text/plain' })
      return res.end('method not allowed\n')
    }
    const file = safePath(root, req.url ?? '/')
    if (!file) {
      res.writeHead(403, { ...headers, 'Content-Type': 'text/plain' })
      return res.end('forbidden\n')
    }
    let stat
    try {
      stat = statSync(file)
    } catch {
      stat = null
    }
    if (!stat?.isFile()) {
      res.writeHead(404, { ...headers, 'Content-Type': 'text/plain' })
      return res.end('not found\n')
    }
    res.writeHead(200, { ...headers, 'Content-Type': TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream', 'Content-Length': stat.size })
    if (req.method === 'HEAD') return res.end()
    createReadStream(file).on('error', () => res.destroy()).pipe(res)
  }
}

/**
 * Binds 127.0.0.1:port and serves root. Resolves once listening; rejects with a readable
 * message when the port is taken, so a busy port fails before any slow collection.
 */
export function bind(root, port) {
  const server = createServer(createHandler(root))
  return new Promise((resolvePromise, reject) => {
    server.once('error', (error) => {
      reject(new Error(error.code === 'EADDRINUSE'
        ? `cannot serve on 127.0.0.1:${port}: the port is in use. Pick another port, or reload the page that server already shows.`
        : `cannot serve on 127.0.0.1:${port}: ${error.message}`))
    })
    server.listen(port, '127.0.0.1', () => resolvePromise(server))
  })
}
