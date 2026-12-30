// What a page view sends to GA as page_path: the path and query minus anything
// that names a person or is a credential. `nr` is a searched bib (results
// page); `p` and `t` are the check-in link's participant id and token; `pin`
// is the volunteer link's checkpoint PIN; `email` and `code` arrive on a magic
// login link (/login?email=&code=). `u` and `t` also carry the unsubscribe links of
// the weekly digest and the marketing e-mails (/wypisz-podsumowanie and /wypisz-marketing, both
// ?u=<profile id>&t=<token>). `kod` is a gift voucher's code (its QR link,
// /events/<slug>?kod=), which pays a whole entry. `popraw` is the registration id of a person whose
// address the confirmation e-mail's link corrects; `zapis` the one a signed-in person accepts
// (/zgoda?zapis=).
export const PRIVATE_PARAMS = ['nr', 'p', 't', 'pin', 'email', 'code', 'u', 'kod', 'popraw', 'zapis']
const PRIVATE = PRIVATE_PARAMS

export function trackedPath(pathname, search) {
  const params = new URLSearchParams(search)
  for (const k of PRIVATE) params.delete(k)
  // /login?from=<path with its own query>: the same parameters inside it.
  const from = params.get('from')
  if (from?.includes('?')) {
    const i = from.indexOf('?')
    params.set('from', trackedPath(from.slice(0, i), from.slice(i + 1)))
  }
  const s = params.toString()
  return s ? `${pathname}?${s}` : pathname
}

/** The full address GA may see: origin + trackedPath. */
export function trackedLocation({ origin, pathname, search }) {
  return origin + trackedPath(pathname, search)
}

// GA4 reads page_location from the address bar on every hit, including the
// automatic ones (scroll, outbound click) that no page_view call covers. A
// global `set` replaces it on all of them, so it is set before `config` and
// again on every route change.

/** Loads the GA config with the cleaned page_location; gtag('js') is the caller's. */
export function initGa(gtag, gaId, loc) {
  const pageLocation = trackedLocation(loc)
  gtag('set', { page_location: pageLocation })
  gtag('config', gaId, { send_page_view: false, page_location: pageLocation })
}

/** One page view, after pointing every later hit at the cleaned address. */
export function sendPageView(gtag, loc, title) {
  const pageLocation = trackedLocation(loc)
  gtag('set', { page_location: pageLocation })
  gtag('event', 'page_view', {
    page_path: trackedPath(loc.pathname, loc.search),
    page_location: pageLocation,
    page_title: title,
  })
}
