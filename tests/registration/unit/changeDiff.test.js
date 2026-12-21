// changeDiff / noticeAudience: what „Opublikuj zmiany” shows and whom the
// optional change notice goes to (W-24).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { changeDiff, mergedChecklistInput, noticeAudience, noticeRows } from '../../../supabase/functions/_shared/registration/changeDiff.js'

const C1 = '11111111-1111-4111-8111-111111111111'
const C2 = '22222222-2222-4222-8222-222222222222'

const live = {
  settings: {
    name: 'Bieg Leszego', event_date: '2026-12-06', first_start_time: '10:00:00', town_label: 'Nieborowice',
    town_area: 'GM. PILCHOWICE · ŚLĄSKIE', place_details: 'Boisko', lat: 50.2381, lng: 18.5412,
    opens_at: '2026-11-01T23:00:00+00:00', closes_at: '2026-12-05T23:00:00+00:00', pricing_mode: 'free',
    regulamin_kind: 'link', regulamin_url: 'https://example.org/r.pdf', regulamin_upload_id: null,
    office_address: null, timing_company: null, form_fields: { phone: 'optional', city: 'optional', club: 'optional', ice: 'optional' },
  },
  competitions: [
    { category_id: C1, name: 'Bieg 9 km', kind: 'individual', discipline: 'run', start_time: '10:00:00', distance_label: '9 km',
      capacity: 50, min_age: null, max_age: null, is_kids: false, timed: true, gpx_upload_id: null, hidden_at: null, price: null },
    { category_id: C2, name: 'Marsz 5 km', kind: 'individual', discipline: 'run', start_time: '10:05:00', distance_label: '5 km',
      capacity: 30, min_age: null, max_age: null, is_kids: false, timed: true, gpx_upload_id: null, hidden_at: null, price: null },
  ],
  officeHours: [],
}

const item = (c, over = {}) => ({
  category_id: c.category_id, name: c.name, kind: 'individual', discipline: 'run', distance_label: c.distance_label,
  start_time: c.start_time.slice(0, 5), capacity: c.capacity, min_age: null, max_age: null, is_kids: false, timed: true,
  gpx_upload_id: null, price: null, ...over,
})

test('a value staged unchanged is no change; time and timestamp spellings compare by value', () => {
  const diff = changeDiff(live, {
    basics: { name: 'Bieg Leszego', first_start_time: '10:00', opens_at: '2026-11-01T23:00:00.000Z', lat: 50.2381 },
    competitions: { pricing_mode: 'free', items: live.competitions.map((c) => item(c)) },
  })
  assert.deepEqual(diff, [])
})

test('basics changes list field, label, before and after', () => {
  const diff = changeDiff(live, { basics: { name: 'Bieg Leszego 2026', event_date: '2026-12-13', town_label: 'Gliwice' } })
  assert.deepEqual(diff.map((d) => [d.field, d.before, d.after]), [
    ['basics.name', 'Bieg Leszego', 'Bieg Leszego 2026'],
    ['basics.event_date', '2026-12-06', '2026-12-13'],
    ['basics.town_label', 'Nieborowice', 'Gliwice'],
  ])
  assert.equal(diff[1].label, 'Data zawodów')
  assert.equal(diff[0].categoryId, undefined)
})

test('a competition change carries its categoryId; start time is shown as HH:MM', () => {
  const diff = changeDiff(live, {
    competitions: { pricing_mode: 'free', items: [item(live.competitions[0], { start_time: '10:15', capacity: 60 }), item(live.competitions[1])] },
  })
  assert.deepEqual(diff.map((d) => [d.field, d.before, d.after, d.categoryId]), [
    ['competitions.start_time', '10:00', '10:15', C1],
    ['competitions.capacity', 50, 60, C1],
  ])
  assert.match(diff[0].label, /Bieg 9 km/)
})

test('hiding, unhiding and adding a competition are listed', () => {
  const hiddenLive = { ...live, competitions: [live.competitions[0], { ...live.competitions[1], hidden_at: '2026-11-02T10:00:00Z' }] }
  const diff = changeDiff(hiddenLive, {
    competitions: {
      pricing_mode: 'free',
      items: [
        item(live.competitions[0], { hidden: true }),
        item(live.competitions[1], { hidden: false }),
        { ...item(live.competitions[0]), category_id: null, name: 'Bieg 3 km' },
      ],
    },
  })
  assert.deepEqual(diff.map((d) => [d.field, d.categoryId ?? null, d.after]), [
    ['competitions.hidden', C1, 'ukryta'],
    ['competitions.hidden', C2, 'widoczna'],
    ['competitions.new', null, 'Bieg 3 km'],
  ])
})

test('noticeAudience: date or place → everyone; start time or distance → that competition only; others → nobody', () => {
  assert.deepEqual(noticeAudience([]), { all: false, categoryIds: [] })
  assert.deepEqual(noticeAudience([{ field: 'basics.name' }, { field: 'competitions.capacity', categoryId: C1 }]),
    { all: false, categoryIds: [] })
  assert.deepEqual(noticeAudience([
    { field: 'competitions.start_time', categoryId: C1 }, { field: 'competitions.distance_label', categoryId: C1 },
    { field: 'competitions.distance_label', categoryId: C2 },
  ]), { all: false, categoryIds: [C1, C2] })
  for (const field of ['basics.event_date', 'basics.town_label', 'basics.place_details', 'basics.first_start_time']) {
    assert.equal(noticeAudience([{ field }]).all, true, field)
  }
})

test('noticeRows: the rows that put someone on the notice, the pin left out of the text', () => {
  const rows = [
    { field: 'basics.name' }, { field: 'basics.event_date' }, { field: 'basics.lat' }, { field: 'basics.lng' },
    { field: 'competitions.capacity', categoryId: C1 }, { field: 'competitions.start_time', categoryId: C1 },
  ]
  assert.deepEqual(noticeRows(rows).map((r) => r.field), ['basics.event_date', 'competitions.start_time'])
})

test('mergedChecklistInput: the event as it will be, in publishChecklist\'s shape', async () => {
  const { mergedChecklistInput } = await import('../../../supabase/functions/_shared/registration/changeDiff.js')
  const { publishChecklist } = await import('../../../supabase/functions/_shared/registration/checklist.js')
  const settled = { ...live, settings: { ...live.settings, name: 'Bieg', slug: 'bieg', contact_email: 'zapisy@klub.example' } }
  const ok = mergedChecklistInput(settled, { basics: { name: 'Bieg 2' } })
  assert.equal(ok.settings.name, 'Bieg 2')
  assert.deepEqual(publishChecklist({ ...ok, hasAgreement: true }).blocking, [])

  const keys = (pending) => publishChecklist({ ...mergedChecklistInput(settled, pending), hasAgreement: true }).blocking.map((b) => b.key)
  assert.deepEqual(keys({ basics: { opens_at: null, closes_at: null } }), ['registration_dates'])
  assert.deepEqual(keys({ basics: { regulamin_url: null } }), ['regulamin'])
  assert.deepEqual(keys({ basics: { event_date: '2026-12-01' } }), ['registration_dates'])
  // Hiding every competition leaves none visible.
  assert.deepEqual(keys({ competitions: { pricing_mode: 'free', items: live.competitions.map((c) => item(c, { hidden: true })) } }), ['competitions'])
})

test('P-40 a staged payment window is listed as „Czas na opłacenie zgłoszenia”, in days', () => {
  const withWindow = { ...live, settings: { ...live.settings, payment_window_hours: 168 } }
  assert.deepEqual(changeDiff(withWindow, { payments: { payment_window_hours: 336 } }), [
    { field: 'payments.payment_window_hours', label: 'Czas na opłacenie zgłoszenia', before: '7 dni', after: '14 dni' },
  ])
  assert.deepEqual(changeDiff(withWindow, { payments: { payment_window_hours: 24 } })[0].after, '24 godziny')
  assert.deepEqual(changeDiff(withWindow, { payments: { payment_window_hours: 168 } }), [])
})

test('P-59 „do końca zapisów” is one row of „Czas na opłacenie zgłoszenia”, both ways', () => {
  const days7 = { ...live, settings: { ...live.settings, payment_window_hours: 168, payment_window_until_close: false } }
  assert.deepEqual(changeDiff(days7, { payments: { payment_window_until_close: true } }), [
    { field: 'payments.payment_window_hours', label: 'Czas na opłacenie zgłoszenia', before: '7 dni', after: 'do końca zapisów' },
  ])
  const untilClose = { ...live, settings: { ...live.settings, payment_window_hours: 168, payment_window_until_close: true } }
  assert.deepEqual(changeDiff(untilClose, { payments: { payment_window_hours: 24, payment_window_until_close: false } }), [
    { field: 'payments.payment_window_hours', label: 'Czas na opłacenie zgłoszenia', before: 'do końca zapisów', after: '24 godziny' },
  ])
  assert.deepEqual(changeDiff(untilClose, { payments: { payment_window_until_close: true } }), [])
  // The hours behind „do końca zapisów” are not shown: switching them changes nothing the runner sees.
  assert.deepEqual(changeDiff(untilClose, { payments: { payment_window_hours: 336, payment_window_until_close: true } }), [])
})

test('P-42 mergedChecklistInput carries the payout state through', async () => {
  const { mergedChecklistInput } = await import('../../../supabase/functions/_shared/registration/changeDiff.js')
  const payout = { mode: 'club', ready: false }
  assert.deepEqual(mergedChecklistInput({ ...live, payout }, { basics: { name: 'X' } }).payout, payout)
  assert.deepEqual(mergedChecklistInput({ ...live, payout }, { payments: { payment_window_hours: 24 } }).settings.paymentWindowHours, 24)
})

test('M-1 the checklist on staged values: a staged paid pricing with a payout not ready blocks', async () => {
  const { mergedChecklistInput } = await import('../../../supabase/functions/_shared/registration/changeDiff.js')
  const { publishChecklist } = await import('../../../supabase/functions/_shared/registration/checklist.js')
  const settled = { ...live, settings: { ...live.settings, name: 'Bieg', slug: 'bieg', contact_email: 'zapisy@klub.example' } }
  const paid = { competitions: { pricing_mode: 'fixed', items: live.competitions.map((c) => item(c, { price: 6000 })) } }
  const keys = (payout) => publishChecklist({ ...mergedChecklistInput({ ...settled, payout }, paid), hasAgreement: true }).blocking.map((b) => b.key)
  assert.deepEqual(keys({ mode: 'club', ready: false }), ['payout'])
  assert.deepEqual(keys({ mode: 'club', ready: true }), [])
})

test('T-06 mergedChecklistInput: a staged team reads as sized, a live team stays sized, a staged one with no size blocks', async () => {
  const { mergedChecklistInput } = await import('../../../supabase/functions/_shared/registration/changeDiff.js')
  const { publishChecklist } = await import('../../../supabase/functions/_shared/registration/checklist.js')
  const row = { category_id: 'c1', name: 'Sztafeta', distance_label: '4 × 5 km', start_time: '10:00:00', capacity: 20 }
  const live = { settings: {}, competitions: [row] }
  const blocked = (pending, l = live) => publishChecklist({ ...mergedChecklistInput(l, pending), hasAgreement: true })
    .blocking.filter((b) => b.key === 'competition:c1').map((b) => b.label)

  assert.deepEqual(blocked({ competitions: { items: [{ ...row, kind: 'team', team_min: 3, team_max: 5 }] } }), [])
  assert.deepEqual(blocked({ basics: { name: 'X' } }, { ...live, competitions: [{ ...row, kind: 'team', team_min: 3, team_max: 5 }] }), [])
  assert.deepEqual(blocked({ competitions: { items: [{ ...row, kind: 'team', team_min: null, team_max: null }] } }), ['Konkurencja „Sztafeta”: skład drużyny'])
})

// ---------------------------------------------------------------- teams (plan 5, task 6)

const liveTeam = {
  ...live,
  competitions: [{ ...live.competitions[0], name: 'Sztafeta', kind: 'team', team_min: 2, team_max: 6, leg_order_enabled: false }],
}
const teamItem = (over = {}) => item(liveTeam.competitions[0], { kind: 'team', team_min: 2, team_max: 6, ...over })

test('T-50 a staged team size is a row of the diff, an unchanged one is not', () => {
  assert.deepEqual(changeDiff(liveTeam, { competitions: { pricing_mode: 'free', items: [teamItem()] } }), [])
  const diff = changeDiff(liveTeam, { competitions: { pricing_mode: 'free', items: [teamItem({ team_min: 3, team_max: 8 })] } })
  assert.deepEqual(diff.map((d) => [d.field, d.label, d.before, d.after]), [
    ['competitions.team_min', 'Sztafeta: skład od', 2, 3],
    ['competitions.team_max', 'Sztafeta: skład do', 6, 8],
  ])
})

test('T-51 leg order is one row per competition that changes; a map equal to the live one is none', () => {
  assert.deepEqual(changeDiff(liveTeam, { form: { leg_order: { [C1]: false } } }), [])
  const diff = changeDiff(liveTeam, { form: { leg_order: { [C1]: true } } })
  assert.deepEqual(diff, [{ field: 'form.leg_order', label: 'Sztafeta: kolejność zmian', before: false, after: true, categoryId: C1 }])
})

test('T-51 a competition staged back to individual in the same round has no leg order row: publish skips it', () => {
  const diff = changeDiff(liveTeam, {
    competitions: { pricing_mode: 'free', items: [teamItem({ kind: 'individual', team_min: null, team_max: null })] },
    form: { leg_order: { [C1]: true } },
  })
  assert.equal(diff.some((d) => d.field === 'form.leg_order'), false)
})

test('T-51 leg_order never leaks into the settings the checklist reads', () => {
  const merged = mergedChecklistInput(liveTeam, { form: { leg_order: { [C1]: true } } })
  assert.equal('legOrder' in merged.settings, false)
})

// ---------------------------------------------------------------- Plan 7 task 3

const T1 = 'aaaaaaaa-0000-4000-8000-000000000001'
const T2 = 'aaaaaaaa-0000-4000-8000-000000000002'
const T3 = 'aaaaaaaa-0000-4000-8000-000000000003'
const tieredLive = {
  ...live,
  settings: { ...live.settings, pricing_mode: 'tiered' },
  tiers: [{ id: T1, ends_on: '2026-11-15' }, { id: T2, ends_on: '2026-11-25' }, { id: T3, ends_on: null }],
  competitions: live.competitions.map((c, i) => ({ ...c, prices: { [T1]: 6000 + i * 100, [T2]: 7000, [T3]: 8000 } })),
}
const tieredItem = (c, prices) => item(c, { prices })
const A3_STAGED = (prices1, tiers = tieredLive.tiers) => ({
  pricing_mode: 'tiered', tiers,
  items: [tieredItem(tieredLive.competitions[0], prices1), tieredItem(tieredLive.competitions[1], { [T1]: 6100, [T2]: 7000, [T3]: 8000 })],
})

test('V-17 staged tiers equal to the live ones are no change', () => {
  assert.deepEqual(changeDiff(tieredLive, { competitions: A3_STAGED({ [T1]: 6000, [T2]: 7000, [T3]: 8000 }) }), [])
})

test('V-17 a tier amount is one row per competition, in tier order; a new tier is one row of „Progi cenowe”', () => {
  const amounts = changeDiff(tieredLive, { competitions: A3_STAGED({ [T1]: 6000, [T2]: 7500, [T3]: 8000 }) })
  assert.deepEqual(amounts.map((d) => [d.field, d.label, d.before, d.after, d.categoryId]), [
    ['competitions.prices', 'Bieg 9 km: opłaty', '60 zł · 70 zł · 80 zł', '60 zł · 75 zł · 80 zł', C1],
  ])
  const added = changeDiff(tieredLive, { competitions: {
    pricing_mode: 'tiered',
    tiers: [tieredLive.tiers[0], { id: null, ends_on: '2026-11-20' }, tieredLive.tiers[1], tieredLive.tiers[2]],
    items: tieredLive.competitions.map((c) => tieredItem(c, { ...c.prices, 'new:1': 6500 })),
  } })
  assert.deepEqual(added.map((d) => [d.field, d.before, d.after]), [
    ['competitions.tiers', 'do 15.11 · do 25.11 · do końca zapisów', 'do 15.11 · do 20.11 · do 25.11 · do końca zapisów'],
    ['competitions.prices', '60 zł · 70 zł · 80 zł', '60 zł · 65 zł · 70 zł · 80 zł'],
    ['competitions.prices', '61 zł · 70 zł · 80 zł', '61 zł · 65 zł · 70 zł · 80 zł'],
  ])
  assert.equal(added[0].label, 'Progi cenowe')
})

test('V-17 mergedChecklistInput never carries the staged tiers into the settings', () => {
  const merged = mergedChecklistInput(tieredLive, { competitions: A3_STAGED({ [T1]: 6000, [T2]: 7000, [T3]: 8000 }) })
  assert.equal(merged.settings.tiers, undefined)
  assert.equal(merged.settings.pricingMode, 'tiered')
})

test('V-18 extras: a staged change is one „Dodatki” row; the same list is none', () => {
  const extra = { id: 'x1', name: 'Koszulka', image_upload_id: null, price: 4500, order_until: '2026-11-25', category_ids: [], variants: [{ id: 'v1', label: 'M', stock: 30 }] }
  const withExtras = { ...live, extras: [extra] }
  assert.deepEqual(changeDiff(withExtras, { extras: { items: [extra] } }), [])
  const diff = changeDiff(withExtras, { extras: { items: [{ ...extra, price: 5000, variants: [{ id: 'v1', label: 'M', stock: 40 }] }] } })
  assert.deepEqual(diff.map((d) => [d.field, d.label, d.before, d.after]), [
    ['extras.items', 'Dodatki', ['Koszulka: 45 zł, do 25.11 (M: 30)'], ['Koszulka: 50 zł, do 25.11 (M: 40)']],
  ])
})

test('W-86 extras: a changed description alone is a „Dodatki” row', () => {
  const extra = { id: 'x1', name: 'Koszulka', description: null, image_upload_id: null, price: 4500, order_until: '2026-11-25', category_ids: [], variants: [{ id: 'v1', label: 'M', stock: 30 }] }
  const withExtras = { ...live, extras: [extra] }
  const diff = changeDiff(withExtras, { extras: { items: [{ ...extra, description: '35 zł to koszt koszulki.' }] } })
  assert.deepEqual(diff.map((d) => [d.field, d.before, d.after]), [
    ['extras.items', ['Koszulka: 45 zł, do 25.11 (M: 30)'], ['Koszulka: 45 zł, do 25.11 (M: 30), opis: 35 zł to koszt koszulki.']],
  ])
})

test('V-20 mergedChecklistInput carries the extras the event will have: a staged priced extra makes it take money', () => {
  const merged = mergedChecklistInput({ ...live, extras: [] }, { extras: { items: [{ id: null, name: 'Koszulka', price: 4500, variants: [] }] } })
  assert.deepEqual(merged.extras.map((x) => x.price), [4500])
  assert.deepEqual(mergedChecklistInput({ ...live, extras: [{ price: 0 }] }, {}).extras, [{ price: 0 }])
})

test('V-15 transfer settings are diff rows of their own', () => {
  const diff = changeDiff({ ...live, settings: { ...live.settings, transfer_enabled: false, transfer_until: null } },
    { payments: { transfer_enabled: true, transfer_until: '2026-12-05' } })
  assert.deepEqual(diff.map((d) => [d.field, d.label, d.before, d.after]), [
    ['payments.transfer_enabled', 'Przekazanie pakietu', 'nie', 'tak'],
    ['payments.transfer_until', 'Przekazanie możliwe do', null, '2026-12-05'],
  ])
})

test('M-4 mergedChecklistInput carries the tiers the event will have', () => {
  const staged = { pricing_mode: 'tiered', tiers: [{ id: null, ends_on: '2026-11-20' }, { id: null, ends_on: null }], items: [] }
  assert.deepEqual(mergedChecklistInput(tieredLive, { competitions: staged }).tiers, staged.tiers)
  assert.deepEqual(mergedChecklistInput(tieredLive, {}).tiers, tieredLive.tiers)
  assert.deepEqual(mergedChecklistInput(tieredLive, { competitions: { pricing_mode: 'fixed', items: [] } }).tiers, [])
})

test('W-72 W-73 the description and the cause page are diff rows with their labels', () => {
  const out = changeDiff({ ...live, settings: { ...live.settings, description: 'Stary opis', charity_url: null } },
    { basics: { description: 'Nowy opis', charity_url: 'https://example.org/cel' } })
  assert.deepEqual(out, [
    { field: 'basics.description', label: 'Opis wydarzenia', before: 'Stary opis', after: 'Nowy opis' },
    { field: 'basics.charity_url', label: 'Strona celu', before: null, after: 'https://example.org/cel' },
  ])
  assert.deepEqual(noticeAudience(out), { all: false, categoryIds: [] })
})

test('W-77 the event page is a diff row „Strona wydarzenia”', () => {
  const out = changeDiff({ ...live, settings: { ...live.settings, website_url: null } },
    { basics: { website_url: 'https://example.org/bieg' } })
  assert.deepEqual(out, [{ field: 'basics.website_url', label: 'Strona wydarzenia', before: null, after: 'https://example.org/bieg' }])
  assert.deepEqual(noticeAudience(out), { all: false, categoryIds: [] })
})

test('office hours: a changed note alone is a change; a staged row with no note matches a live one without', () => {
  const withHours = { ...live, officeHours: [{ starts_at: '2026-12-05T16:00:00Z', ends_at: '2026-12-05T18:00:00Z', note: null }] }
  assert.deepEqual(changeDiff(withHours, { office: { hours: [{ date: '2026-12-05', from: '17:00', to: '19:00' }] } }), [])
  const [d] = changeDiff(withHours, { office: { hours: [{ date: '2026-12-05', from: '17:00', to: '19:00', note: 'tylko dzieci' }] } })
  assert.equal(d.field, 'office.hours')
  assert.deepEqual(d.after, [{ date: '2026-12-05', from: '17:00', to: '19:00', note: 'tylko dzieci' }])
})

test('consents: switching minorsOnly alone is a change; the same list with the same flag is none', () => {
  const text = 'Jako opiekun zgadzam się na udział dziecka w zawodach.'
  const withConsent = (minorsOnly) => ({ ...live, consents: [{ id: C1, kind: 'custom', text, minors_only: minorsOnly }] })
  assert.deepEqual(changeDiff(withConsent(true), { form: { consents: [{ id: C1, text, minorsOnly: true }] } }), [])
  assert.deepEqual(changeDiff(withConsent(false), { form: { consents: [{ id: C1, text }] } }), [])
  const diff = changeDiff(withConsent(false), { form: { consents: [{ id: C1, text, minorsOnly: true }] } })
  assert.deepEqual(diff.map((d) => [d.field, d.before, d.after]), [
    ['form.consents', [text], [`${text} (tylko przy dziecku)`]],
  ])
})

test('W-78 the share for the cause is a diff row „Procent dochodu na cel”', () => {
  const out = changeDiff({ ...live, settings: { ...live.settings, charity_percent: null } },
    { basics: { charity_percent: 50 } })
  assert.deepEqual(out, [{ field: 'basics.charity_percent', label: 'Procent dochodu na cel', before: null, after: 50 }])
  assert.deepEqual(noticeAudience(out), { all: false, categoryIds: [] })
})

test('W-81 „Widoczność” is a diff row in words, and no notice to runners', () => {
  const out = changeDiff({ ...live, settings: { ...live.settings, listed: true } }, { basics: { listed: false } })
  assert.deepEqual(out, [{ field: 'basics.listed', label: 'Widoczność', before: 'Publiczne', after: 'Tylko przez link' }])
  assert.deepEqual(noticeAudience(out), { all: false, categoryIds: [] })
  const back = changeDiff({ ...live, settings: { ...live.settings, listed: false } }, { basics: { listed: true } })
  assert.deepEqual(back, [{ field: 'basics.listed', label: 'Widoczność', before: 'Tylko przez link', after: 'Publiczne' }])
  assert.deepEqual(changeDiff({ ...live, settings: { ...live.settings, listed: true } }, { basics: { listed: true } }), [])
})

test('Plan 8 the runner self-service switches are diff rows, Tak / Nie', () => {
  const s = { ...live.settings, runner_competition_change: true, runner_data_edit: true }
  assert.deepEqual(changeDiff({ ...live, settings: s }, { payments: { runner_competition_change: false } }),
    [{ field: 'payments.runner_competition_change', label: 'Zmiana konkurencji przez zawodnika', before: 'Tak', after: 'Nie' }])
  assert.deepEqual(changeDiff({ ...live, settings: s }, { form: { runner_data_edit: false } }),
    [{ field: 'form.runner_data_edit', label: 'Poprawianie danych przez zawodnika', before: 'Tak', after: 'Nie' }])
  const off = { ...live, settings: { ...s, runner_data_edit: false, runner_competition_change: false } }
  assert.deepEqual(changeDiff(off, { form: { runner_data_edit: true }, payments: { runner_competition_change: true } }).map((d) => [d.before, d.after]),
    [['Nie', 'Tak'], ['Nie', 'Tak']])
  assert.deepEqual(changeDiff({ ...live, settings: s }, { form: { runner_data_edit: true }, payments: { runner_competition_change: true } }), [])
})

test('GV the gift voucher switch and its validity are two diff rows in words', () => {
  const s = { ...live.settings, gift_vouchers_enabled: false, gift_voucher_days: 30 }
  assert.deepEqual(changeDiff({ ...live, settings: s }, { payments: { gift_vouchers_enabled: true, gift_voucher_days: 21 } }), [
    { field: 'payments.gift_vouchers_enabled', label: 'Vouchery na prezent', before: 'Nie', after: 'Tak' },
    { field: 'payments.gift_voucher_days', label: 'Ważność vouchera', before: '30 dni', after: '21 dni' },
  ])
  assert.deepEqual(changeDiff({ ...live, settings: s }, { payments: { gift_vouchers_enabled: false, gift_voucher_days: 30 } }), [])
})
