import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { isLocalRequest, panelAllowed, readTailnet } from '../backend/src/app/tailnet.js'

/**
 * The dev server hands out the admin's source files, so it is behind the same
 * gate as the API: this machine, or the operator's phone through the tailnet.
 */
function panelGate(tailnet) {
  const gate = (server) => {
    server.middlewares.use((req, res, next) => {
      if (panelAllowed(req.headers, tailnet)) return next()
      res.writeHead(403, { 'Content-Type': 'text/plain' }).end('Forbidden')
    })
    // Hot reload is for this machine only. On a phone its socket drops with
    // every screen lock, and Vite's client then reloads the page, which would
    // throw away a half-typed edit.
    server.httpServer?.prependListener('upgrade', (req, socket) => {
      if (!isLocalRequest(req.headers)) socket.destroy()
    })
  }
  return { name: 'panel-gate', configureServer: gate, configurePreviewServer: gate }
}

// leszy.run admin (Kalendarz, Kluby, Statystyki). The server binds to
// 127.0.0.1, so nothing on the network opens it directly; a phone comes in
// through `tailscale serve` (scripts/phone.sh). It is never built for or served
// from a timing host.
export default defineConfig(({ command, isPreview }) => {
  const tailnet = command === 'serve' || isPreview ? readTailnet() : null
  const server = { host: '127.0.0.1', port: 3003, strictPort: true, allowedHosts: tailnet ? [tailnet.host] : [] }
  return {
    plugins: [panelGate(tailnet), react(), tailwindcss()],
    server,
    preview: server,
  }
})
