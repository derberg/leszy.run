import { PassThrough } from 'node:stream'
import { gunzipSync } from 'node:zlib'

const MAX_RETRIES = 3
const RETIRED = 'WorkerAlreadyRetired'

// `supabase functions serve` retires a function's worker after a time limit or a CPU limit. A request
// that reaches a worker just then gets a 500 naming WorkerAlreadyRetired, before the function runs, so
// sending it again is safe (measured on edge-runtime 1.73.13).
// Every other answer goes to the caller unchanged: a function's own 500, and the gateway's 502 for a
// connection cut mid-request, where the function may already have written something.

/** fetch() for a test that calls a function directly. The body must be a string or a buffer. */
export async function fetchEdge(url, init, { log = console.warn } = {}) {
  for (let retries = 1; ; retries++) {
    const res = await fetch(url, init)
    if (res.status !== 500 || retries > MAX_RETRIES || !(await res.clone().text()).includes(RETIRED)) return res
    log(`[e2e] ${new URL(url).pathname}: the worker was retiring, retry ${retries}`)
  }
}

/** The same for the browser's requests: wraps the options of a Vite proxy entry. */
export function withRetiredWorkerRetry(options, { log = console.warn } = {}) {
  return {
    ...options,
    selfHandleResponse: true,
    configure(proxy, opts) {
      options.configure?.(proxy, opts)
      const sent = new WeakMap() // request → its body, the retries so far and the stream of the current retry
      // The body is read, and sent again, only from here on: the first byte sends the headers, and the
      // handler above may still set some.
      proxy.on('proxyReq', (proxyReq, req) => {
        const entry = sent.get(req)
        if (entry) {
          entry.replay.end(Buffer.concat(entry.chunks))
          return
        }
        const chunks = []
        sent.set(req, { chunks, retries: 0 })
        req.on('data', (chunk) => chunks.push(chunk))
      })
      proxy.on('proxyRes', async (proxyRes, req, res) => {
        res.statusCode = proxyRes.statusCode
        if (proxyRes.statusCode !== 500) {
          copyHeaders(proxyRes, res)
          proxyRes.pipe(res)
          return
        }
        try {
          const body = Buffer.concat(await proxyRes.toArray())
          const entry = sent.get(req)
          if (entry?.retries < MAX_RETRIES && isRetiredWorker(proxyRes, body)) {
            entry.retries++
            log(`[e2e] ${req.url}: the worker was retiring, retry ${entry.retries}`)
            entry.replay = new PassThrough()
            proxy.web(req, res, { buffer: entry.replay })
            return
          }
          copyHeaders(proxyRes, res)
          res.end(body)
        } catch (err) {
          res.destroy(err)
        }
      })
    },
  }
}

function copyHeaders(from, to) {
  for (const [name, value] of Object.entries(from.headers)) to.setHeader(name, value)
}

// The local server answers Chromium with gzip.
function isRetiredWorker(proxyRes, body) {
  const text = proxyRes.headers['content-encoding'] === 'gzip' ? gunzipSync(body) : body
  return text.includes(RETIRED)
}
