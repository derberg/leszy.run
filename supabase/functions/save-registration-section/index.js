import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { getCorsHeaders, guardRequest } from '../_shared/cors.js'
import { getSession } from '../_shared/session.js'
import { logOrganizerAction } from '../_shared/organizer.js'
import { loadOrganizerEvent } from '../_shared/registration/organizerEvent.js'
import { validateSection } from '../_shared/registration/sections.js'
import { capacityBelowMessage } from '../_shared/registration/capacity.js'
import { voucherWindowLockedMessage } from '../_shared/registration/giftVouchers.js'
import { PAYMENTS_OFF_REFUSAL, moneyLiveFor, moneySettingRefused, shopLiveFor } from '../_shared/registration/moneyLive.js'
import { SHOP_FIELDS, keepStoredShop } from '../_shared/registration/shop.js'

function json(body, status, req) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...getCorsHeaders(req), 'Content-Type': 'application/json' },
  })
}

const INVALID = 'Nieprawidłowe dane.'

// RPC errors the organizer can act on; anything else is a 500. `competition` is the row a
// capacity_below_taken names (its taken and held), read by the caller.
function rpcErrorResponse(error, req, competition = null) {
  const msg = error?.message ?? ''
  if (msg === 'not_draft') return json({ error: 'Wydarzenie jest już opublikowane.', code: 'not_draft' }, 409, req)
  if (msg === 'slug_taken') {
    return json({ error: 'Ten adres jest już zajęty.', fields: { slug: 'Ten adres jest już zajęty.' } }, 422, req)
  }
  if (msg === 'foreign_id' || msg === 'duplicate_id') return json({ error: INVALID, fields: {} }, 422, req)
  if (msg === 'competition_locked') {
    return json({ error: 'Tej konkurencji nie można już usunąć ani zmienić. Bez zapisów możesz ją ukryć.', code: 'competition_locked' }, 409, req)
  }
  if (msg === 'price_locked') {
    return json({ error: 'Opłaty nie można zmienić: są już zapisy.', code: 'price_locked' }, 409, req)
  }
  if (msg === 'extra_locked') {
    return json({ error: 'Tego dodatku nie można tak zmienić: są już zamówienia. Cena i sprzedane warianty zostają, a limit nie spadnie poniżej sprzedanych.', code: 'extra_locked' }, 409, req)
  }
  if (msg === 'competition_linked') {
    return json({ error: 'Tej konkurencji nie można usunąć: wskazują ją kody rabatowe albo dodatki. Najpierw je zmień.', code: 'competition_linked' }, 409, req)
  }
  // The latest valid_until of an active gift voucher comes as the error's DETAIL.
  if (msg === 'voucher_window_locked') {
    const message = voucherWindowLockedMessage(error.details)
    return json({ error: message, code: 'voucher_window_locked', fields: { closesOn: message } }, 409, req)
  }
  if (msg === 'consent_locked') {
    return json({ error: 'Tej zgody nie można już usunąć ani zmienić: zaakceptowali ją zapisani. Możesz dodać nową.', code: 'consent_locked' }, 409, req)
  }
  // A row something else still points at (a foreign key), never a 500.
  if (error?.code === '23503') return json({ error: 'Tych danych nie można już usunąć: korzystają z nich zapisy.', code: 'locked' }, 409, req)
  if (msg === 'immutable') {
    return json({ error: 'Adresu i pomiaru czasu nie można zmienić po publikacji.', code: 'immutable' }, 409, req)
  }
  if (msg === 'not_published') return json({ error: 'Wydarzenie nie jest opublikowane.', code: 'not_published' }, 409, req)
  if (msg.startsWith('capacity_below_taken:')) {
    return json({
      error: capacityBelowMessage(competition), code: 'capacity_below_taken',
      categoryId: msg.slice('capacity_below_taken:'.length),
    }, 409, req)
  }
  // check_violation (e.g. opens_at < closes_at against a stored value), bad casts
  if (['23514', '22P02', '22007', '22008', '22003'].includes(error?.code)) return json({ error: INVALID, fields: {} }, 422, req)
  return null
}

// The event's team competitions as they will be: on a published event the staged list, which is
// the whole list, decides, so a competition staged as a team can get its leg order in the same
// round of changes.
async function teamCategoryIds(admin, eventId, staged) {
  if (staged) {
    const { data, error } = await admin.from('registration_pending_changes').select('payload').eq('event_id', eventId).maybeSingle()
    if (error) throw error
    const items = data?.payload?.competitions?.items
    if (items) return items.filter((i) => i.kind === 'team' && i.category_id).map((i) => i.category_id)
  }
  const { data, error } = await admin.from('competitions').select('category_id').eq('event_id', eventId).eq('kind', 'team')
  if (error) throw error
  return data.map((c) => c.category_id)
}

async function pendingPayload(admin, eventId) {
  const { data, error } = await admin.from('registration_pending_changes').select('payload').eq('event_id', eventId).maybeSingle()
  if (error) throw error
  return data?.payload ?? {}
}

// A client older than the extras shop sends none of its fields. Such an item gets the stored ones, the
// staged before the live, so its save neither drops a staged switch nor slips past the switch's rules.
async function withStoredShop(admin, eventId, value, stagedItems = []) {
  const keys = Object.keys(SHOP_FIELDS)
  const lacks = (x) => typeof x?.id === 'string' && !keys.some((k) => k in x)
  if (!Array.isArray(value?.items) || !value.items.some(lacks)) return value
  const { data, error } = await admin.from('extras').select(`id, ${Object.values(SHOP_FIELDS).join(', ')}`).eq('event_id', eventId)
  if (error) throw error
  const staged = new Map(stagedItems.map((x) => [x.id?.toLowerCase(), x]))
  const stored = new Map(data.map((x) => [x.id, keepStoredShop(staged.get(x.id) ?? {}, x)]))
  return {
    ...value,
    items: value.items.map((x) => {
      const row = lacks(x) ? stored.get(x.id.toLowerCase()) : null
      return row ? { ...x, ...Object.fromEntries(keys.map((k) => [k, row[SHOP_FIELDS[k]]])) } : x
    }),
  }
}

// POST { eventId, section, value } → 200 { data: { savedAt, …ids } }.
// A draft is written straight to the tables. A published event is staged in
// registration_pending_changes → 200 { data: { savedAt, changedFields } }; the
// live tables change only at „Opublikuj zmiany” (publish-registration-event).
// The audit row records the section name, never the values.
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
    const { eventId, section, value } = body ?? {}
    const loaded = await loadOrganizerEvent(admin, eventId, session, { write: true, req })
    if (loaded instanceof Response) return loaded
    const { settings } = loaded
    const staged = settings.state === 'published'
    if (settings.state !== 'draft' && !staged) {
      return json({ error: 'Wydarzenie jest zamknięte.', code: 'not_draft' }, 409, req)
    }

    // The event as it will be: the stored row, with a published event's staged basics and payments
    // over it. Price tiers are checked against the window's Warsaw days (validateTiers), the transfer
    // window and an extra's order date against the race date, and the payments patch against the
    // stored transfer values (I-1). The publish checklist judges the merged event again.
    const stagedPayload = staged ? await pendingPayload(admin, eventId) : {}
    const live = { ...settings, ...(stagedPayload.basics ?? {}), ...(stagedPayload.payments ?? {}) }
    const ctx = {
      state: settings.state, eventDate: live.event_date, opensAt: live.opens_at, closesAt: live.closes_at,
      transferEnabled: live.transfer_enabled, transferUntil: live.transfer_until,
    }
    if (section === 'form' && value?.legOrder) ctx.teamCategoryIds = await teamCategoryIds(admin, eventId, staged)
    ctx.shopLive = shopLiveFor(req)
    // With the shop off its switch would be refused; the RPC keeps the live fields of such an item.
    const input = section === 'extras' && ctx.shopLive
      ? await withStoredShop(admin, eventId, value, stagedPayload.extras?.items)
      : value
    const checked = validateSection(section, input, ctx)
    if (!checked.ok) return json({ error: 'Popraw zaznaczone pola.', fields: checked.errors }, 422, req)
    // The gift voucher switch is a money feature: off with them, as every money path answers.
    if (moneySettingRefused(section, checked.value, moneyLiveFor(req))) return json(PAYMENTS_OFF_REFUSAL, 409, req)

    const { data, error } = staged
      ? await admin.rpc('stage_registration_section', {
        p_event_id: eventId, p_section: section, p_value: checked.value, p_actor: session.userId,
      })
      : await admin.rpc('save_registration_section', {
        p_event_id: eventId, p_section: section, p_value: checked.value,
      })
    if (error) {
      if (error.message === 'forbidden') return json({ error: 'Brak uprawnień.' }, 403, req)
      const below = /^capacity_below_taken:([0-9a-f-]{36})$/i.exec(error.message ?? '')
      const competition = below
        ? (await admin.from('competitions').select('taken, held').eq('category_id', below[1]).maybeSingle()).data
        : null
      const mapped = rpcErrorResponse(error, req, competition)
      if (mapped) return mapped
      throw error
    }

    await logOrganizerAction(admin, req, {
      actorId: session.userId, clubId: settings.club_id, eventId,
      action: staged ? 'section_staged' : 'section_saved', payload: { section },
    })
    return json({ data }, 200, req)
  } catch (err) {
    console.error('save-registration-section error:', err?.message, err?.code)
    return json({ error: 'Internal server error' }, 500, req)
  }
})
