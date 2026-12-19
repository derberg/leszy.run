import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

// leszy.run admin (Kalendarz, Kluby, Statystyki). Local only: the dev server
// binds to 127.0.0.1, so nothing else on the network can open it. It is never
// built for or served from a timing host.
export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: { host: '127.0.0.1', port: 3003, strictPort: true },
  preview: { host: '127.0.0.1', port: 3003, strictPort: true },
})
