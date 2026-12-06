// The reads behind a shared result link (api/result-page.js, api/result-og.js):
// the event by slug and its results snapshot. Server side only.
import { createClient } from '@supabase/supabase-js'
import { SITE } from './eventShareMeta.js'
import { buildResultsSnapshot } from './resultsSnapshot.js'

let supabase = null

export function client() {
  supabase ??= createClient(
    process.env.VITE_SUPABASE_URL?.trim(),
    process.env.VITE_SUPABASE_ANON_KEY?.trim(),
    {
      auth: { persistSession: false },
      // Each request gives up after 8 s, so one read can take that long and the
      // page waits for the reads one after another.
      global: { fetch: (url, opts) => fetch(url, { ...opts, signal: AbortSignal.timeout(8000) }) },
    },
  )
  return supabase
}

/** The event by slug, public or unlisted only; null otherwise. */
export async function loadEvent(slug) {
  const { data, error } = await client()
    .from('events')
    .select('id, name, date, location, visibility')
    .eq('slug', slug)
    .limit(1)
  if (error) throw new Error(error.message)
  const row = data?.[0]
  if (!row?.name || (row.visibility !== 'public' && row.visibility !== 'unlisted')) return null
  return { id: row.id, name: row.name, date: (row.date || '').slice(0, 10), location: row.location || '' }
}

/**
 * In production the snapshot comes from our own /api/results, which the CDN
 * caches (3 s while a race runs, else 60 s), so a shared link going round a
 * crowd adds no Supabase load. The address is the fixed SITE, never the
 * request's Host header, which a caller chooses. A preview deployment sits
 * behind Vercel authentication, where a request to its own address would get a
 * 401, so there the snapshot is built directly.
 */
export async function loadSnapshot(event) {
  if (process.env.VERCEL_ENV !== 'production') return buildResultsSnapshot(client(), event.id)
  const res = await fetch(`${SITE}/api/results?event=${event.id}`, { signal: AbortSignal.timeout(8000) })
  if (!res.ok) throw new Error(`/api/results answered ${res.status}`)
  return res.json()
}
