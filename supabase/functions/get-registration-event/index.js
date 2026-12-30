import { moneyLiveFor, shopLiveFor } from '../_shared/registration/moneyLive.js'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { getCorsHeaders, guardRequest } from '../_shared/cors.js'
import { getSession } from '../_shared/session.js'
import { clubHasAgreement, loadOrganizerEvent } from '../_shared/registration/organizerEvent.js'
import { publishChecklist } from '../_shared/registration/checklist.js'
import { payoutState } from '../_shared/registration/eventPayout.js'
import { warsawToday } from '../_shared/registration/dates.js'
import { SHOP_FIELDS } from '../_shared/registration/shop.js'
import { loadGiftVoucherHolds } from '../_shared/registration/giftVouchers.js'

function json(body, status, req) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...getCorsHeaders(req), 'Content-Type': 'application/json' },
  })
}

const camelKey = (k) => k.replace(/_([a-z])/g, (_, c) => c.toUpperCase())
const camel = (row) => Object.fromEntries(Object.entries(row).map(([k, v]) => [camelKey(k), v]))

const warsawTime = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/Warsaw', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
})
const hhmm = (iso) => warsawTime.format(new Date(iso))

async function rows(query) {
  const { data, error } = await query
  if (error) throw error
  return data ?? []
}

// POST { eventId } → the wizard's whole event: settings, competitions (with the
// fixed price in grosze), office hours as Warsaw days and times, age and kids
// groups, consents (a custom one carries `accepted` for owner/admin),
// uploads, pending changes, registered count, the caller's role and the
// publish checklist. Each competition carries `inUse` for owner/admin, and `prices` ({ tierId:
// grosze }) beside the fixed `priceGrosze`. `tiers` lists the price tiers in registration_raw's
// order (Warsaw days), and `extras` the extras with their competitions and variants (stock and
// sold, so the wizard can lock what sold). Any active member of the owning club may read it.
// Vouchers and partners are not here: organizer-vouchers serves the codes, organizer-partners
// the partners (event_partners).
Deno.serve(async (req) => {
  const guard = guardRequest(req)
  if (guard) return guard

  const admin = createClient(Deno.env.get('SUPABASE_URL'), Deno.env.get('SUPABASE_SERVICE_ROLE_KEY'),
    { auth: { autoRefreshToken: false, persistSession: false } })
  const session = await getSession(req, admin)
  if (!session) return json({ error: 'Authorization required' }, 401, req)

  let body
  try { body = await req.json() } catch { return json({ error: 'Invalid JSON' }, 400, req) }

  try {
    const loaded = await loadOrganizerEvent(admin, body?.eventId, session, { write: false, req })
    if (loaded instanceof Response) return loaded
    const { settings, role } = loaded
    const eventId = settings.event_id

    const [competitions, hours, consents, uploads, pendingRows, registered, hasAgreement, payout, tiers, extras, clubRows] = await Promise.all([
      rows(admin.from('competitions').select('*').eq('event_id', eventId).order('sort_order')),
      rows(admin.from('office_hours').select('id, starts_at, ends_at, note').eq('event_id', eventId).order('starts_at')),
      rows(admin.from('event_consents').select('id, kind, text, sort_order, minors_only').eq('event_id', eventId).order('sort_order')),
      rows(admin.from('registration_uploads').select('id, kind, path, meta, created_at').eq('event_id', eventId).order('created_at')),
      rows(admin.from('registration_pending_changes').select('payload, changed_fields, updated_at').eq('event_id', eventId)),
      // „N / limit zapisanych” counts confirmed entries only: an unpaid one holds no place (P3-R15).
      // Team members are left out: a team competition's limit counts teams, read from `taken`.
      admin.from('registrations').select('id', { count: 'exact', head: true })
        .eq('event_id', eventId).eq('status', 'confirmed').is('team_id', null),
      clubHasAgreement(admin, settings.club_id),
      payoutState(admin, settings),
      rows(admin.from('price_tiers').select('id, ends_on, sort_order').eq('event_id', eventId)
        .order('ends_on', { ascending: true, nullsFirst: false }).order('sort_order').order('id')),
      rows(admin.from('extras')
        .select(`id, name, description, image_upload_id, price, order_until, sort_order, ${Object.values(SHOP_FIELDS).join(', ')}, extra_competitions(category_id), extra_variants(id, label, stock, sold, sort_order)`)
        .eq('event_id', eventId).order('sort_order').order('id')),
      // The club's public contact (Ustawienia): Podstawy offers its e-mail and shows its phone as
      // the one the page falls back to. Published by the club on every event page anyway.
      rows(admin.from('clubs').select('contact_email, contact_phone').eq('id', settings.club_id)),
    ])
    if (registered.error) throw registered.error

    // Owner/admin only: whether anybody accepted each custom consent. Such a
    // consent is locked (consent_locked, P2-R30) and the wizard shows it read-only.
    const writer = role === 'owner' || role === 'admin'
    const accepted = writer
      ? new Set((await Promise.all(consents.filter((k) => k.kind === 'custom').map(async (k) => {
        const found = await rows(admin.from('consent_acceptances').select('id').eq('consent_id', k.id).limit(1))
        return found.length ? k.id : null
      }))).filter(Boolean))
      : null

    // Owner/admin only: whether each competition is in use (confirmed entries, or a live order
    // awaiting payment: registration_competition_in_use, P3-R15). The wizard locks kind, price
    // and hiding on it, as registration_check_locks does; taken alone misses unpaid orders.
    const inUse = writer
      ? new Map(await Promise.all(competitions.map(async (c) => {
        const { data, error } = await admin.rpc('registration_competition_in_use', { p_category_id: c.category_id })
        if (error) throw error
        return [c.category_id, data === true]
      })))
      : null

    // Owner/admin only: the active gift vouchers per competition (holding a place, a pending redemption
    // included). The wizard warns under the date, the close and a limit while there are any.
    const giftVoucherHolds = writer ? await loadGiftVoucherHolds(admin, eventId, competitions) : null
    // Owner/admin only: whether any gift voucher was ever sold (any status). Płatności lists them with
    // „Zwróć wpłatę”, so the step stays on an event switched to free pricing since (wizardSteps).
    let giftVouchersSold = null
    if (writer) {
      const sold = await admin.from('vouchers').select('id', { count: 'exact', head: true })
        .eq('event_id', eventId).not('gift_order_id', 'is', null)
      if (sold.error) throw sold.error
      giftVouchersSold = (sold.count ?? 0) > 0
    }

    const categoryIds = competitions.map((c) => c.category_id)
    const [prices, ageGroups, kidsGroups] = categoryIds.length
      ? await Promise.all([
        rows(admin.from('competition_prices').select('category_id, tier_id, amount, price_tiers(ends_on)').in('category_id', categoryIds)),
        rows(admin.from('age_groups').select('*').in('category_id', categoryIds).order('min_age')),
        rows(admin.from('kids_groups').select('*').in('category_id', categoryIds).order('birth_year_from')),
      ])
      : [[], [], []]

    // Fixed pricing has exactly one open-ended tier; that is the price shown.
    const priceOf = new Map(prices.filter((p) => p.price_tiers?.ends_on == null).map((p) => [p.category_id, p.amount]))

    const event = {
      settings: {
        ...camel(settings),
        opensOn: settings.opens_at ? warsawToday(new Date(settings.opens_at)) : null,
        closesOn: settings.closes_at ? warsawToday(new Date(new Date(settings.closes_at).getTime() - 1)) : null,
      },
      competitions: competitions.map((c) => ({
        ...camel(c), priceGrosze: priceOf.get(c.category_id) ?? null,
        prices: Object.fromEntries(prices.filter((p) => p.category_id === c.category_id).map((p) => [p.tier_id, p.amount])),
        ...(inUse ? { inUse: inUse.get(c.category_id) } : {}),
      })),
      tiers: tiers.map((t) => ({ id: t.id, endsOn: t.ends_on, sortOrder: t.sort_order })),
      extras: extras.map((x) => ({
        id: x.id, name: x.name, description: x.description, imageUploadId: x.image_upload_id, price: x.price, orderUntil: x.order_until,
        categoryIds: (x.extra_competitions ?? []).map((l) => l.category_id).sort(),
        variants: [...(x.extra_variants ?? [])].sort((a, b) => a.sort_order - b.sort_order || (a.id < b.id ? -1 : 1))
          .map((v) => ({ id: v.id, label: v.label, stock: v.stock, sold: v.sold })),
        ...Object.fromEntries(Object.entries(SHOP_FIELDS).map(([key, column]) => [key, x[column]])),
      })),
      officeHours: hours.map((h) => ({
        id: h.id, date: warsawToday(new Date(h.starts_at)), from: hhmm(h.starts_at), to: hhmm(h.ends_at),
        note: h.note, startsAt: h.starts_at, endsAt: h.ends_at,
      })),
    }

    const moneyLive = moneyLiveFor(req)
    const shopLive = shopLiveFor(req)
    return json({ data: {
      ...event,
      ageGroups: ageGroups.map(camel),
      kidsGroups: kidsGroups.map(camel),
      consents: consents.map((k) => (writer && k.kind === 'custom' ? { ...camel(k), accepted: accepted.has(k.id) } : camel(k))),
      uploads: uploads.map(camel),
      pending: pendingRows[0] ? camel(pendingRows[0]) : null,
      registeredCount: registered.count ?? 0,
      role,
      ...(giftVoucherHolds ? { giftVoucherHolds } : {}),
      ...(giftVouchersSold != null ? { giftVouchersSold } : {}),
      clubContact: { email: clubRows[0]?.contact_email ?? null, phone: clubRows[0]?.contact_phone ?? null },
      // Only the checklist sees the payout, as { mode, ready }; the account
      // itself is get-event-payout's alone (ruling P3-R1).
      checklist: publishChecklist({ ...event, hasAgreement, payout, moneyLive, shopLive }),
      // Plan 7's money features (flags.js): the wizard shows Dodatki and the codes only when live.
      // Partnerzy moves no money and is shown either way (EP-11).
      moneyLive,
      // The extras shop: while false, „Można kupić bez zapisu” is refused and the wizard hides it.
      shopLive,
    } }, 200, req)
  } catch (err) {
    console.error('get-registration-event error:', err?.message, err?.code)
    return json({ error: 'Internal server error' }, 500, req)
  }
})
