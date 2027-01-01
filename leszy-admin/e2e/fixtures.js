// Invented data in the shape the leszy.run admin API answers with, long Polish
// names and links included. No request of these tests leaves the page: see mockApi().

const LONG = 'Ogólnopolski Charytatywny Półmaraton Świętokrzyski im. Bohaterów Września, bieg na 10 km i Nordic Walking „Pobiegnij z Leśniczym”'
const URL_LONG = 'https://zapisy.example.test/wydarzenia/2027/ogolnopolski-charytatywny-polmaraton-swietokrzyski-im-bohaterow-wrzesnia/formularz?kategoria=open&jezyk=pl'

const base = {
  name: 'Bieg', date: '2027-05-16', location: 'Kielce', voivodeship: 'Świętokrzyskie',
  event_type: ['uliczny'], distances: ['10 km'], registration_url: 'https://zapisy.example.test/1',
  regulamin_url: 'https://zapisy.example.test/1/regulamin.pdf', website: 'https://bieg.example.test',
  registration_deadline: '2027-05-10', price_from: 59, price_to: 99, source: 'example', status: 'pending',
  locked_fields: [], field_verdicts: null, distances_copied_from: null, lat: 50.87, lng: 20.63, profiles: null,
}
const ev = (id, over) => ({ ...base, id, ...over })

const pending = [
  ev('p1', {
    name: LONG, registration_url: URL_LONG, event_type: ['uliczny', 'nordic', 'charytatywny'],
    distances: ['21,0975 km', '10 km', '5 km Nordic Walking', '300 m bieg dzieci'], location: 'Skarżysko-Kamienna Zachodnie',
  }),
  ev('p2', {
    name: 'Nocny Bieg Leśny', distances: null, regulamin_url: null, website: null, price_to: null, registration_deadline: null,
    voivodeship: 'Zachodniopomorskie', locked_fields: ['price_to'], source: 'leszy.run',
    field_verdicts: {
      distances: { verdict: 'absent-at-source', summary: 'Strona organizatora nie podaje dystansów.', decided_at: '2026-12-20T08:00:00Z' },
      regulamin_url: { verdict: 'needs-review', summary: 'Regulamin jest tylko w pliku graficznym.' },
    },
    profiles: { username: 'biegacz-testowy', email: 'biegacz.testowy.z.bardzo.dlugim.adresem@example.test' },
  }),
  ev('p3', { name: 'Kaszubska Dycha', location: 'Kościerzyna', voivodeship: 'Pomorskie', distances_copied_from: 'x', distances: ['10 km'] }),
  ...Array.from({ length: 55 }, (_, i) => ev(`q${i}`, { name: `Bieg Gminny nr ${i + 4}`, regulamin_url: i % 3 ? base.regulamin_url : null })),
]
const active = Array.from({ length: 120 }, (_, i) => ev(`a${i}`, {
  name: i ? `Zawody ${i + 1}` : LONG, status: 'active', website: i % 4 ? base.website : null,
}))
const snoozed = [ev('s1', { name: 'Odłożony Bieg Górski', price_from: null, snoozed_at: '2026-12-01T10:00:00Z' })]

const duplicates = [
  [ev('d1', { name: LONG, registration_url: URL_LONG, source: 'example-a', locked_fields: ['name', 'distances', 'registration_url'] }),
    ev('d2', { name: 'Półmaraton Świętokrzyski', lat: null, website: null, regulamin_url: null, source: 'example-b' })],
  [ev('d3', { name: 'Bieg Jesienny' }), ev('d4', { name: 'Jesienny Bieg', distances_copied_from: 'x' }), ev('d5', { name: 'Bieg Jesienny Dzieci' })],
]

const user = { username: 'jan-testowy-biegacz', display_name: 'Jan Testowy', email: 'jan.testowy.biegacz@example.test' }
const reports = [
  { id: 'r1', calendar_event_id: 'a0', calendar_events: active[0], field: 'registration_url', old_value: URL_LONG, suggested_value: `${URL_LONG}&edycja=nowa`, source_url: URL_LONG, note: 'Organizator zmienił operatora zapisów.', profiles: user },
  { id: 'r2', calendar_event_id: 'a0', calendar_events: active[0], field: 'date', old_value: '2027-05-16', suggested_value: '2027-05-23', profiles: null },
  { id: 'r3', calendar_event_id: 'a1', calendar_events: active[1], field: 'distances', old_value: null, suggested_value: '5 km, 10 km', profiles: null },
]
const feedback = [
  { id: 'f1', category: 'missing_feature', created_at: '2026-12-28T10:00:00Z', message: 'Przydałby się filtr po odległości od mojego miasta.\n\nI eksport do kalendarza w telefonie, bo przepisuję daty ręcznie. https://bieg.example.test/bardzo/dlugi/adres/ktory/nie/ma/spacji/i/sie/nie/lamie/nigdzie.html', profiles: user },
  { id: 'f2', category: 'bug', created_at: '2026-12-20T10:00:00Z', message: 'Mapa nie działa.', profiles: null, email: 'anonim@example.test' },
  { id: 'f3', category: 'other', created_at: '2026-12-01T10:00:00Z', message: 'Dziękuję!', profiles: null },
]

const CLUB = 'Stowarzyszenie Miłośników Biegania i Nordic Walkingu „Zadyszka” Skarżysko-Kamienna'
const clubs = {
  data: [
    { id: 'c1', name: CLUB, memberCount: 42 },
    { id: 'c2', name: `${CLUB} Zachodnie`, memberCount: 7 },
    { id: 'c3', name: 'KB Testowy', memberCount: 12 },
    { id: 'c4', name: 'Klub Biegacza Testowy', memberCount: 3 },
    ...Array.from({ length: 12 }, (_, i) => ({ id: `k${i}`, name: `Klub nr ${i + 1}`, memberCount: i })),
  ],
  duplicates: [{ a_id: 'c1', b_id: 'c2', sim: 0.91 }, { a_id: 'c4', b_id: 'c3', sim: 0.62 }],
}

const statsClubs = [
  { id: 'c1', name: CLUB, createdAt: '2026-03-01T10:00:00Z', memberCount: 3, founder: { name: 'Jan Testowy', username: 'jan-testowy-biegacz' },
    members: [
      { id: 'm1', name: 'Jan Testowy', username: 'jan-testowy-biegacz', role: 'owner', status: 'active', joinedAt: '2026-03-01T10:00:00Z' },
      { id: 'm2', name: 'Aleksandra Przykładowa-Wielonazwiskowa', username: 'aleksandra-przykladowa', role: 'admin', status: 'active', joinedAt: '2026-04-11T10:00:00Z' },
      { id: 'm3', name: 'nowy-biegacz', username: 'nowy-biegacz', role: 'member', status: 'pending', joinedAt: null },
    ] },
  { id: 'c3', name: 'KB Testowy', createdAt: '2026-05-01T10:00:00Z', memberCount: 0, founder: null, members: [] },
]

const METRIC_KEYS = ['users', 'onboarded', 'clubs', 'clubJoins', 'favorites', 'registrationEvents', 'registrations', 'paidOrders', 'paidAmount', 'refundAmount']
const stats = {
  totals: { users: 12480, onboarded: 9312, clubs: 214, clubMembers: 1893, favorites: 45210, registrationEvents: 37, registrations: 8421, paidOrders: 6120, paidAmount: 48231950, refundAmount: 1250000 },
  months: Array.from({ length: 12 }, (_, i) => ({
    month: new Date(Date.UTC(2026, 11 - i, 1)).toISOString().slice(0, 7),
    ...Object.fromEntries(METRIC_KEYS.map((k, j) => [k, (i + j) % 5 === 4 ? 0 : (k.endsWith('Amount') ? 123456 : 37) * (12 - i)])),
  })),
}
const email = { used: 38120, total: 50000, remain: 11880, overage: 0, lastReset: '2026-12-05', nextReset: '2027-01-05' }

/**
 * Answers every request to the API from the data above and keeps the changes.
 * Anything that is neither the page's own origin nor /api is refused, so a test
 * can never reach the real admin on :3004.
 * @param {import('@playwright/test').Page} page
 * @returns {Promise<{ calls: Array<{ method: string, path: string, body: any }>, fail: Set<string>, slow: Map<string, number>, twins: Map<string, object[]> }>}
 *   fail: paths that answer 500; slow: ms before a path answers; twins: live duplicates an approval is refused for
 */
export async function mockApi(page, { delay = 0 } = {}) {
  const db = structuredClone({ pending, active, snoozed, duplicates, reports, feedback, clubs })
  const calls = []
  const fail = new Set()
  const slow = new Map()
  const twins = new Map() // pending id -> the live races its approval is refused for, unless forced
  const take = (list, id) => { const i = list.findIndex(e => e.id === id); return i < 0 ? null : list.splice(i, 1)[0] }
  const everywhere = () => [...db.pending, ...db.active, ...db.snoozed, ...db.duplicates.flat()]
  let last = null // the row an undo puts back

  const change = (method, path, body) => {
    const [, kind, id, action] = path.split('/')
    if (kind === 'calendar-events' && id === 'dismiss-duplicates') {
      db.duplicates = db.duplicates.filter(g => !body.eventIds.includes(g[0].id))
    } else if (kind === 'calendar-events' && method === 'PATCH' && !action) {
      const row = everywhere().find(e => e.id === id)
      if (body && 'distances' in body) row.distances_copied_from = null // as withCopyMarkerCleared() does
      return Object.assign(row, body, { locked_fields: [...new Set([...row.locked_fields, ...Object.keys(body)])] })
    } else if (kind === 'calendar-events') {
      if (action === 'revert') { if (last) db.pending.unshift(last) }
      else if (action === 'snooze') db.snoozed.unshift(take(db.pending, id))
      else if (action === 'unsnooze') db.pending.unshift(take(db.snoozed, id))
      else {
        last = take(db.pending, id) || take(db.snoozed, id) || take(db.active, id)
        db.duplicates = db.duplicates.map(g => g.filter(e => e.id !== id)).filter(g => g.length > 1)
      }
    } else if (kind === 'calendar-event-reports') take(db.reports, id)
    else if (kind === 'website-feedback') take(db.feedback, id)
    else if (kind === 'clubs') { db.clubs.duplicates = db.clubs.duplicates.filter(d => ![d.a_id, d.b_id].includes(id)) }
    return {}
  }

  const read = (path, query) => {
    if (path === '/calendar-events') return { data: query.get('snoozed') ? db.snoozed : db[query.get('status')] }
    if (path === '/calendar-events/duplicates') return { data: db.duplicates }
    if (path === '/calendar-event-reports') return { data: db.reports }
    if (path === '/website-feedback') return { data: db.feedback }
    if (path === '/clubs') return db.clubs
    if (path === '/admin/stats') return { data: stats }
    if (path === '/admin/stats/clubs') return { data: statsClubs }
    if (path === '/admin/stats/email') return { data: email }
    return null
  }

  await page.route('**/*', async (route) => {
    const req = route.request()
    const url = new URL(req.url())
    if (!url.pathname.startsWith('/api/')) {
      return url.origin === new URL(page.url() === 'about:blank' ? req.url() : page.url()).origin ? route.continue() : route.abort()
    }
    const path = url.pathname.slice(4)
    const method = req.method()
    if (method !== 'GET') calls.push({ method, path, body: req.postDataJSON() })
    const wait = slow.get(path) ?? delay
    if (wait) await new Promise(r => setTimeout(r, wait))
    if (fail.has(path)) return route.fulfill({ status: 500, json: { error: 'Baza nie odpowiada' } })
    const refused = path.endsWith('/approve') && !req.postDataJSON()?.force && twins.get(path.split('/')[2])
    if (refused) return route.fulfill({ status: 409, json: { error: 'To wydarzenie jest już w kalendarzu.', code: 'duplicate', duplicates: refused } })
    const json = method === 'GET' ? read(path, url.searchParams) : { data: change(method, path, req.postDataJSON()) }
    return json ? route.fulfill({ json }) : route.fulfill({ status: 404, json: { error: 'Not found' } })
  })
  return { calls, fail, slow, twins }
}
