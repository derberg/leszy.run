import { PassThrough } from 'node:stream'
import { gunzipSync } from 'node:zlib'

const MAX_RETRIES = 3

// `supabase functions serve` retires a function's worker after a time limit or a CPU limit. A request
// that reaches a worker just then gets a 500 naming WorkerAlreadyRetired, before the function runs, so
// sending it again is safe. Only the e2e Vite config uses this wrapper.
// Every other answer goes to the page unchanged: a function's own 500, and the gateway's 502 for a
// connection cut mid-request, where the function may already have written something.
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
          if (isRetiredWorker(proxyRes, body) && entry.retries < MAX_RETRIES) {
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

function isRetiredWorker(proxyRes, body) {
  const text = proxyRes.headers['content-encoding'] === 'gzip' ? gunzipSync(body) : body
  return text.includes('WorkerAlreadyRetired')
}
