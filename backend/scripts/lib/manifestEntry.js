// Builds one entry of public/public/kalendarz/.manifest.json.
//
// Extracted from publish-event-pages.js so the zero-price contract is testable:
// see test/manifestFreePrice.test.js.
//
// Numeric columns use `??`, never `||`. A free race stores price_from = 0, and
// `||` treats that as absent — which not only hid the price but emptied the
// /listy/darmowe landing pages, since generate-landing-pages.js selects them
// from this manifest with `price_from !== 0`.

export function buildManifestEntry(event) {
  return {
    id: event.id,
    name: event.name,
    date: event.date,
    registration_deadline: event.registration_deadline || null,
    regulamin_url: event.regulamin_url || null,
    price_from: event.price_from ?? null,
    price_to: event.price_to ?? null,
    location: event.location || null,
    voivodeship: event.voivodeship || null,
    lat: event.lat ?? null,
    lng: event.lng ?? null,
    distances: event.distances || null,
    event_type: event.event_type || null,
    registration_url: event.registration_url || null,
    website: event.website || null,
    is_kids: event.is_kids ?? null,
    // PZLA course certification, [{ km, certified_on, source }] (run-atest.js).
    atest: Array.isArray(event.atest) && event.atest.length ? event.atest : null,
    status: event.status || null,
    // Read by the /kalendarz calendar (public/src/lib/calendarData.js): the "Dodane"
    // filter and the leszy.run badge. Neither is drawn on the share image.
    created_at: event.created_at || null,
    leszyrun_event_id: event.leszyrun_event_id || null,
  }
}

// Fields that change what the share image shows. A change limited to the others must not
// regenerate it: adding created_at to every entry would otherwise redraw 3,000 images.
export const NOT_ON_SHARE_IMAGE = ['created_at', 'leszyrun_event_id', 'atest', 'former_slugs', 'series', 'former_series', 'changed_at']

/** The entry as the share-image diff sees it. */
export function shareImageView(entry) {
  if (!entry) return entry
  const view = { ...entry }
  for (const f of NOT_ON_SHARE_IMAGE) delete view[f]
  return view
}

// Bookkeeping fields: not something a reader of the race's page sees.
const NOT_ON_PAGE = ['created_at', 'former_slugs', 'former_series', 'changed_at']
const pageView = (entry) => {
  const view = { ...entry }
  for (const f of NOT_ON_PAGE) delete view[f]
  return JSON.stringify(view)
}

/**
 * Stamp `changed_at` (YYYY-MM-DD) on every entry of `next`: the day what its page shows last
 * changed, the sitemap's <lastmod>. Kept from the published entry (matched by event id) when
 * nothing visible changed; a race published before this field existed starts at its
 * created_at day, a new or changed one at `today`.
 * @param {Record<string, object>} prev the published manifest
 * @param {Record<string, object>} next the manifest being built (mutated)
 * @param {string} today YYYY-MM-DD
 * @returns {number} entries stamped today
 */
export function stampChangedAt(prev, next, today) {
  const prevById = new Map(Object.values(prev || {}).filter(e => e?.id).map(e => [e.id, e]))
  let stamped = 0
  for (const entry of Object.values(next)) {
    const before = prevById.get(entry.id)
    if (before && pageView(before) === pageView(entry)) {
      entry.changed_at = before.changed_at || String(before.created_at || today).slice(0, 10)
    } else {
      entry.changed_at = today
      stamped++
    }
  }
  return stamped
}
