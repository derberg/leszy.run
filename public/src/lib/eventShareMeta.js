// The link preview of /events/:slug. A crawler (Facebook, Messenger, Slack,
// Google) reads only the HTML it is served and runs no JavaScript, so useSeo()
// never reaches it: without this every upcoming event shared as the homepage,
// "Leszy.run — Pomiar czasu i obsługa biegów". api/event-page.js serves the SPA
// shell through injectShareMeta(), and api/event-og.js draws the image.
//
// No imports: both run as Vercel Functions (resultShare.js imports from here).

export const SITE = 'https://www.leszy.run'

// Same rule as api/event.js.
export const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

export function isEventSlug(slug) {
  return typeof slug === 'string' && slug.length >= 3 && slug.length <= 80 && SLUG.test(slug)
}

const MONTHS = ['stycznia', 'lutego', 'marca', 'kwietnia', 'maja', 'czerwca',
  'lipca', 'sierpnia', 'września', 'października', 'listopada', 'grudnia']

/** '2027-04-18' → '18 kwietnia 2027'; anything else → ''. */
export function polishDate(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso || '')
  if (!m) return ''
  const month = MONTHS[Number(m[2]) - 1]
  return month ? `${Number(m[3])} ${month} ${m[1]}` : ''
}

/**
 * What the preview says about one event. A registration event (the
 * registration_public() document) wins over the bare `events` row, which is
 * all a past or registration-less event has.
 * @returns {{ name, date, location, description, noindex, distances } | null}
 */
export function eventShareFields(registration, eventRow) {
  if (registration?.name) {
    const distances = [...new Set((registration.competitions || [])
      .map(c => c.distanceLabel).filter(Boolean))]
    return {
      name: registration.name,
      date: (registration.eventDate || '').slice(0, 10),
      location: registration.town?.label || '',
      description: registration.description || '',
      noindex: registration.listed === false,
      distances,
      charity: registration.isCharity ? (registration.charityGoal || '') : null,
      tags: competitionTags(registration.competitions),
    }
  }
  if (eventRow?.name && (eventRow.visibility === 'public' || eventRow.visibility === 'unlisted')) {
    return {
      name: eventRow.name,
      date: (eventRow.date || '').slice(0, 10),
      location: eventRow.location || '',
      description: '',
      noindex: eventRow.visibility !== 'public',
      distances: [],
      charity: null,
      tags: [],
    }
  }
  return null
}

/**
 * What kinds of entry the event offers, for the image's chips: the
 * disciplines, then children and teams. Never one chip per competition.
 */
export function competitionTags(competitions) {
  const list = competitions || []
  const tags = []
  if (list.some(c => c.discipline === 'run')) tags.push('BIEG')
  if (list.some(c => c.discipline === 'nw')) tags.push('NORDIC WALKING')
  if (list.some(c => c.isKids)) tags.push('DZIECI')
  if (list.some(c => c.kind === 'team')) tags.push('DRUŻYNY')
  return tags
}

/** The organizer's description cut to `max` characters at a word, on one line of whitespace. */
export function shortBlurb(text, max) {
  const flat = String(text || '').replace(/\s+/g, ' ').trim()
  if (flat.length <= max) return flat
  const cut = flat.slice(0, max - 1)
  const atWord = cut.lastIndexOf(' ') > max * 0.6 ? cut.slice(0, cut.lastIndexOf(' ')) : cut
  return atWord.replace(/[\s,.;:–—-]+$/, '') + '…'
}

export function escapeAttr(s) {
  return String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

/** Replaces the quoted value after capture group 1 (the tag's opening) with `value`. */
export function setAttr(html, pattern, value) {
  return html.replace(pattern, (_, head) => `${head}${value}"`)
}

export function truncate(s, max) {
  return s.length > max ? s.slice(0, max - 1).trimEnd() + '…' : s
}

const shareLead = (fields) => [fields.name, fields.location, polishDate(fields.date)].filter(Boolean).join(' — ')
/** The event's own preview title (without the site's name) and description; an empty shop's page uses them too. */
export const eventShareTitle = (fields) => [fields.name, polishDate(fields.date)].filter(Boolean).join(' — ')
export const eventShareDescription = (fields) =>
  truncate(`${shareLead(fields)}. ${fields.description || 'Zapisy, lista startowa i wyniki na żywo.'}`, 300)

/**
 * The SPA shell with the event's title, description, canonical, robots and Open Graph tags.
 * `signedUp` is the link a runner shares from the registration page
 * (`/events/<slug>?z=1`): „Jestem na liście startowej”, „Zapisz się też!” and
 * the image with that banner. og:url keeps `?z=1`, because Facebook reads the
 * tags of og:url's page; the canonical stays the plain page.
 */
export function injectShareMeta(shell, fields, slug, { signedUp = false, voucher = false, shop = false } = {}) {
  if (voucher) return injectVoucherMeta(shell, fields, slug)
  // An address of a shop that sells nothing now shares as the race, and is never indexed.
  if (shop) return fields.shopOpen ? injectShopMeta(shell, fields, slug) : injectShareMeta(shell, { ...fields, noindex: true }, slug)
  const title = signedUp
    ? `Jestem na liście startowej: ${eventShareTitle(fields)}`
    : `${eventShareTitle(fields)} — Leszy.run`
  const description = signedUp
    ? truncate(`Zapisz się też! ${shareLead(fields)}.${fields.description ? ` ${fields.description}` : ''}`, 300)
    : eventShareDescription(fields)
  const url = `${SITE}/events/${slug}`
  const shareUrl = signedUp ? `${url}?z=1` : url
  const image = `${SITE}/api/event-og?slug=${slug}${signedUp ? '&amp;v=z' : ''}`

  const t = escapeAttr(title)
  const d = escapeAttr(description)
  const set = setAttr

  let html = shell.replace(/<title>[^<]*<\/title>/, `<title>${t}</title>`)
  html = set(html, /(<meta name="description" content=")[^"]*"/, d)
  html = set(html, /(<meta name="robots" content=")[^"]*"/, fields.noindex ? 'noindex, follow' : 'index, follow')
  html = set(html, /(<link rel="canonical" href=")[^"]*"/, url)
  html = set(html, /(<meta property="og:title" content=")[^"]*"/, t)
  html = set(html, /(<meta property="og:description" content=")[^"]*"/, d)
  html = set(html, /(<meta property="og:url" content=")[^"]*"/, shareUrl)
  html = set(html, /(<meta property="og:image" content=")[^"]*"/, image)
  html = set(html, /(<meta property="og:image:alt" content=")[^"]*"/, t)
  html = set(html, /(<meta name="twitter:title" content=")[^"]*"/, t)
  html = set(html, /(<meta name="twitter:description" content=")[^"]*"/, d)
  html = set(html, /(<meta name="twitter:image" content=")[^"]*"/, image)
  return html
}

/** The gift voucher page's title, description and share image; Voucher.jsx's useSeo() uses them too. */
export const voucherShareTitle = (name) => `Voucher w prezencie — ${name}`
export const voucherShareDescription = (name) =>
  `Kup voucher na start w zawodach ${name} w prezencie: wybierz konkurencję i okazję, dodaj dedykację.`
/** The occasion of the share image on `now` (Warsaw): 1–26 December Christmas, 1–14 February Valentine's. */
export function voucherOgOccasion(now = new Date()) {
  const [m, d] = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Warsaw', month: 'numeric', day: 'numeric' })
    .formatToParts(now).filter((p) => p.type !== 'literal').map((p) => Number(p.value))
  if (m === 12 && d <= 26) return 'swieta'
  if (m === 2 && d <= 14) return 'walentynki'
  return 'prezent'
}

/**
 * The voucher page's share image. The occasion is in the address, so a crawler that cached the
 * Christmas image (Facebook keeps its own copy for weeks) fetches a new one when the season changes.
 */
export const voucherShareImage = (slug, now = new Date()) =>
  `${SITE}/api/event-og?slug=${slug}&v=voucher&o=${voucherOgOccasion(now)}`

/** The extras shop's title, description and share image (the race's own card); Sklep.jsx's useSeo() uses them too. */
export const shopShareTitle = (name) => `Sklepik — ${name}`
export const shopShareDescription = (name) =>
  `Koszulki i gadżety zawodów ${name} bez zapisu na bieg. Tylko odbiór na miejscu. Nie wysyłamy zamówień.`
export const shopShareImage = (slug) => `${SITE}/api/event-og?slug=${slug}`

/**
 * The gift voucher page (/events/<slug>/voucher): its own title, canonical and
 * og:url, and the voucher image (api/event-og.js &v=voucher). Robots as the event page.
 * The same title and description as the page's own useSeo() (pages/zapisy/Voucher.jsx).
 */
const injectVoucherMeta = (shell, fields, slug) => injectSubPageMeta(shell, {
  title: voucherShareTitle(fields.name), description: voucherShareDescription(fields.name),
  url: `${SITE}/events/${slug}/voucher`, image: voucherShareImage(slug), noindex: fields.noindex,
})

/** The extras shop (/events/<slug>/sklep): never indexed, as Sklep.jsx's useSeo() says. */
const injectShopMeta = (shell, fields, slug) => injectSubPageMeta(shell, {
  title: shopShareTitle(fields.name), description: shopShareDescription(fields.name),
  url: `${SITE}/events/${slug}/sklep`, image: shopShareImage(slug), noindex: true,
})

function injectSubPageMeta(shell, page) {
  const { url } = page
  const image = escapeAttr(page.image)
  const t = escapeAttr(`${page.title} — Leszy.run`)
  const d = escapeAttr(page.description)
  let html = shell.replace(/<title>[^<]*<\/title>/, `<title>${t}</title>`)
  html = setAttr(html, /(<meta name="description" content=")[^"]*"/, d)
  html = setAttr(html, /(<meta name="robots" content=")[^"]*"/, page.noindex ? 'noindex, follow' : 'index, follow')
  html = setAttr(html, /(<link rel="canonical" href=")[^"]*"/, url)
  html = setAttr(html, /(<meta property="og:title" content=")[^"]*"/, t)
  html = setAttr(html, /(<meta property="og:description" content=")[^"]*"/, d)
  html = setAttr(html, /(<meta property="og:url" content=")[^"]*"/, url)
  html = setAttr(html, /(<meta property="og:image" content=")[^"]*"/, image)
  html = setAttr(html, /(<meta property="og:image:alt" content=")[^"]*"/, t)
  html = setAttr(html, /(<meta name="twitter:title" content=")[^"]*"/, t)
  html = setAttr(html, /(<meta name="twitter:description" content=")[^"]*"/, d)
  html = setAttr(html, /(<meta name="twitter:image" content=")[^"]*"/, image)
  return html
}

/**
 * The preview fields for one slug, read with the anon key; null when nothing public has it. `shopOpen`
 * answers whether the registration document's extras shop sells anything (the fields' `shopOpen`).
 */
export async function readEventShareFields(client, slug, { shopOpen } = {}) {
  const { data: registration, error } = await client.rpc('registration_public', { p_slug: slug })
  if (error) throw new Error(error.message)
  if (registration) {
    const fields = eventShareFields(registration, null)
    return fields && shopOpen ? { ...fields, shopOpen: shopOpen(registration) } : fields
  }
  const { data: rows, error: evErr } = await client
    .from('events')
    .select('name, date, location, visibility')
    .eq('slug', slug)
    .limit(1)
  if (evErr) throw new Error(evErr.message)
  return eventShareFields(null, rows?.[0])
}
