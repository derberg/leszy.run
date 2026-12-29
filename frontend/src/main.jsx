import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import './index.css'
import App from './App.jsx'
import { subscribe } from './lib/ws.js'
import { installTapGuard } from './lib/tapGuard.js'
import { installKeepPlace } from './lib/keepPlace.js'
import { trackVisualViewport } from './lib/visualViewport.js'

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 10_000,
      retry: 1,
    },
    // Never held back until the phone has a network again: a start or a manual finish is stamped
    // when it runs, so sent minutes later it would carry the wrong time. It fails at once instead.
    mutations: { networkMode: 'always' },
  },
})

// A race started or stopped while the phone slept must not stay on screen as it was.
subscribe('ws:reconnect', () => queryClient.invalidateQueries())
trackVisualViewport()
installTapGuard()
installKeepPlace()

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <App />
    </QueryClientProvider>
  </StrictMode>,
)
