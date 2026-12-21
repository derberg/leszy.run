import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { getCorsHeaders, guardRequest } from '../_shared/cors.js'
import { getSession } from '../_shared/session.js'
import { logOrganizerAction } from '../_shared/organizer.js'
import { isUuid, loadOrganizerEvent } from '../_shared/registration/organizerEvent.js'
import { moneyLiveFor, PAYMENTS_OFF_REFUSAL } from '../_shared/registration/moneyLive.js'
import { allRows, allRowsIn } from '../_shared/registration/allRows.js'
import { generateCodes, MAX_GENERATED_CODES, validateVoucherInput } from '../_shared/registration/vouchers.js'
import { giftVouchersToCsv, vouchersToCsv } from '../_shared/registration/entriesCsv.js'
import { warsawToday } from '../_shared/registration/dates.js'
import { giftVoucherLink, giftVoucherStatus, isGiftCodeShape, maskGiftCode } from '../_shared/registration/giftVouchers.js'
import { normalizeCode } from '../_shared/registration/vouchers.js'
import { giftVoucherReminderEmail } from '../_shared/registration/giftVoucherMail.js'
import { clubSenderWithName } from '../_shared/registration/organizerSender.js'
import { raiseAlert } from '../_shared/registration/orderFlow.js'
import { sendEmail } from '../_shared/email.js'
import { hashEmail, isEmailRetired } from '../_shared/deletedEmails.js'
import { mailTags } from '../_shared/emailTags.js'

// Codes are the organizer's commercial data: never cached.
function json(body, status, req) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...getCorsHeaders(req), 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  })
}

const NOT_FOUND = { error: 'Not found' }
const MANAGERS = ['owner', 'admin']
const ACTIONS = ['list', 'create', 'generate', 'update', 'disable', 'delete', 'export', 'remind_gift']
const MAX_NOTE = 500

const REFUSALS = {
  code_taken: [409, 'Ten kod już istnieje.'],
  voucher_used: [409, 'Kodu, który już wykorzystano, nie można zmienić — wyłącz go.'],
  below_used: [409, 'Limit nie może być mniejszy niż liczba dotychczasowych użyć.'],
  voucher_referenced: [409, 'Kodu, który już wykorzystano, nie można usunąć — wyłącz go.'],
  invalid_partner: [422, 'Nieznany partner.'],
  invalid_category: [422, 'Nieznana konkurencja.'],
  invalid_code: [422, 'Kod: 4–32 znaki, litery A–Z, cyfry i „-”.'],
  // A code of the gift voucher shape (isGiftCodeShape; the trigger vouchers_gift_code_reserved in the database).
  gift_code_reserved: [422, 'Ten format kodu jest zarezerwowany dla voucherów prezentowych. Wybierz inny kod.'],
  invalid_percent: [422, 'Rabat od 1 do 100%.'],
  invalid_max_uses: [422, 'Liczba użyć od 1 do 100 000.'],
  invalid_note: [422, 'Notatka może mieć najwyżej 500 znaków.'],
  invalid_count: [422, `Można wygenerować od 1 do ${MAX_GENERATED_CODES} kodów.`],
  not_found: [404, NOT_FOUND.error],
  // A gift voucher is paid goods (vouchers_gift_guard refuses the same in the database).
  gift_voucher: [409, 'Voucher prezentowy jest opłacony — nie można go zmienić.'],
  // remind_gift (claim_gift_voucher_manual_reminder).
  voucher_inactive: [409, 'Przypomnienie można wysłać tylko do aktywnego vouchera.'],
  buyer_erased: [409, 'Kupujący usunął konto — nie ma adresu, na który można wysłać przypomnienie.'],
  reminder_throttled: [429, 'Przypomnienie do tego vouchera wysłano w ciągu ostatnich 24 godzin. Następne można wysłać później.'],
  email_failed: [502, 'Nie udało się wysłać przypomnienia. Zgłosiliśmy problem.'],
}

const refuse = (req, code) => {
  const [status, error] = REFUSALS[code]
  return json({ error, code }, status, req)
}

function refusalOrThrow(req, error) {
  const msg = error?.message ?? ''
  if (REFUSALS[msg]) return refuse(req, msg)
  throw error
}

const invalid = (req, fields) => json({ error: 'Popraw zaznaczone pola.', code: 'invalid_voucher', fields }, 422, req)

/** A note: absent or blank → null; a string of at most 500; anything else → undefined (invalid). */
function cleanNote(note) {
  if (note == null) return null
  if (typeof note !== 'string') return undefined
  const t = note.trim()
  if (t.length > MAX_NOTE) return undefined
  return t || null
}

/** „Ważny do” back as the Warsaw day the organizer typed: valid_until is the start of the day after. */
const validUntilDay = (instant) => (instant ? warsawToday(new Date(Date.parse(instant) - 1)) : null)

async function single(query) {
  const { data, error } = await query
  if (error) throw error
  return data
}

/** Every voucher of the event and the partners a code may name, in the shape `list` answers. */
async function loadVouchers(admin, eventId) {
  const [vouchers, links, partners] = await Promise.all([
    allRows(() => admin.from('vouchers')
      .select('id, code, percent, used, max_uses, valid_until, partner_id, note, disabled_at, created_at')
      .eq('event_id', eventId).is('gift_order_id', null).order('created_at').order('id')),
    allRows(() => admin.from('voucher_competitions').select('voucher_id, category_id, vouchers!inner(event_id)')
      .eq('vouchers.event_id', eventId).order('voucher_id').order('category_id')),
    allRows(() => admin.from('event_partners').select('id, name, is_public').eq('event_id', eventId).order('id')),
  ])
  const partnerOf = new Map(partners.map((p) => [p.id, p]))
  const categoriesOf = new Map()
  for (const l of links) {
    if (!categoriesOf.has(l.voucher_id)) categoriesOf.set(l.voucher_id, [])
    categoriesOf.get(l.voucher_id).push(l.category_id)
  }
  return {
    vouchers: vouchers.map((v) => {
      const p = v.partner_id ? partnerOf.get(v.partner_id) : null
      return {
        id: v.id,
        code: v.code,
        percent: v.percent,
        used: v.used,
        maxUses: v.max_uses,
        validUntil: validUntilDay(v.valid_until),
        partner: p ? { id: p.id, name: p.name } : null,
        categoryIds: categoriesOf.get(v.id) ?? [],
        note: v.note,
        disabled: v.disabled_at != null,
      }
    }),
    partners: partners.map((p) => ({ id: p.id, name: p.name, isPublic: p.is_public }))
      .sort((a, b) => a.name.localeCompare(b.name, 'pl')),
  }
}

// Refunds dpay has not settled: the line's money is reserved, so the action is not offered again.
const IN_FLIGHT = ['pending', 'unknown']

/**
 * The event's paid gift vouchers („Vouchery prezentowe”), read-only, each code masked (maskGiftCode:
 * the list and the codes CSV never carry a full gift code): the buyer's name and nothing else of theirs (no address, occasion, dedication or „Od kogo”). `refundable`: the voucher line has
 * money left, no refund of it is in flight and race day has not begun (Warsaw); also for a redeemed
 * or expired voucher, reserve_organizer_refund decides what happens to the voucher.
 */
async function loadGiftVouchers(admin, settings, now = new Date()) {
  const eventId = settings.event_id
  const gifts = await allRows(() => admin.from('vouchers')
    .select('id, code, used, valid_until, redeemed_at, expired_at, gift_order_id, created_at, holds_slot, disabled_at, '
      + 'reminder_7_sent_at, reminder_2_sent_at, manual_reminder_sent_at')
    .eq('event_id', eventId).not('gift_order_id', 'is', null).order('created_at').order('id'))
  if (gifts.length === 0) return []
  // Every read is scoped to the event (no id lists in the URL, however many vouchers were sold).
  const [orders, lines, refunds, competitions] = await Promise.all([
    allRows(() => admin.from('orders').select('id, buyer_name, buyer_email, paid_at, gift_category_id')
      .eq('event_id', eventId).eq('kind', 'voucher').order('id')),
    allRows(() => admin.from('order_lines').select('id, order_id, amount, refunded, orders!inner(event_id)')
      .eq('orders.event_id', eventId).eq('kind', 'voucher').order('id')),
    allRows(() => admin.from('refunds').select('id, order_line_id, amount, dpay_status, orders!inner(event_id, kind)')
      .eq('orders.event_id', eventId).eq('orders.kind', 'voucher').order('id')),
    allRows(() => admin.from('competitions').select('category_id, name').eq('event_id', eventId).order('category_id')),
  ])
  const entryOf = await redeemedEntries(admin, eventId, gifts)
  const orderOf = new Map(orders.map((o) => [o.id, o]))
  const lineOf = new Map(lines.map((l) => [l.order_id, l]))
  const nameOf = new Map(competitions.map((c) => [c.category_id, c.name]))
  const raceDay = settings.event_date ? warsawToday(now) >= settings.event_date : false
  const retired = await retiredBuyers(admin, orders)
  return gifts.map((g) => {
    const order = orderOf.get(g.gift_order_id) ?? {}
    const line = lineOf.get(g.gift_order_id) ?? null
    const own = line ? refunds.filter((r) => r.order_line_id === line.id) : []
    const accepted = own.filter((r) => r.dpay_status === 'accepted').reduce((n, r) => n + r.amount, 0)
    const inFlight = own.some((r) => IN_FLIGHT.includes(r.dpay_status))
    const refunded = line != null && line.amount > 0 && accepted >= line.amount
    const status = giftVoucherStatus({
      used: g.used, redeemedAt: g.redeemed_at, expiredAt: g.expired_at, validUntil: g.valid_until, refunded,
    }, now)
    // The newest reminder of any kind (the jobs' 7 and 2 days, the organizer's own), for the confirm.
    const reminders = [g.reminder_7_sent_at, g.reminder_2_sent_at, g.manual_reminder_sent_at].filter(Boolean).map(Date.parse)
    return {
      id: g.id,
      // Masked in every status (owner decision 2026-12-21): the club never redeems a buyer's voucher.
      code: maskGiftCode(g.code),
      competition: nameOf.get(order.gift_category_id) ?? null,
      buyerName: order.buyer_name ?? null,
      paid: line?.amount ?? 0,
      paidAt: order.paid_at ? new Date(order.paid_at).toISOString() : null,
      validUntil: validUntilDay(g.valid_until),
      status,
      lineId: line?.id ?? null,
      // The line's refunded grosze, reservations included: the refund dialog's „Maks.” is paid − refunded.
      refunded: line?.refunded ?? 0,
      refundable: line != null && line.amount - line.refunded > 0 && !inFlight && !raceDay,
      // „Wyślij przypomnienie”: claim_gift_voucher_manual_reminder's voucher_inactive and buyer_erased,
      // read ahead (the 24 h throttle is the server's answer only). The address itself never leaves.
      remindable: status === 'aktywny' && g.used === 0 && g.holds_slot === true && g.disabled_at == null
        && line != null && line.refunded < line.amount && !inFlight && order.buyer_email != null && !retired.has(order.id),
      lastReminderAt: reminders.length ? new Date(Math.max(...reminders)).toISOString() : null,
      // A redeemed voucher whose entry is confirmed: that entry's own money (its entry line and paid
      // surcharges) and its unconfirmed refunds, so the dialog says „i anuluj zgłoszenie” only when
      // finish_organizer_refund will cancel it. Ids, kinds and amounts only.
      ...(entryOf.has(g.id) ? entryOf.get(g.id) : {}),
    }
  })
}

/** The ids of the voucher orders whose buyer address a deleted account retired (one read, in chunks). */
async function retiredBuyers(admin, orders) {
  const withEmail = orders.filter((o) => o.buyer_email != null)
  if (withEmail.length === 0) return new Set()
  const hashOf = new Map(await Promise.all(withEmail.map(async (o) => [o.id, await hashEmail(o.buyer_email)])))
  const found = await allRowsIn([...new Set(hashOf.values())], (chunk) => admin.from('deleted_email_hashes')
    .select('email_hash').in('email_hash', chunk).order('email_hash'))
  const hit = new Set(found.map((r) => r.email_hash))
  return new Set([...hashOf].filter(([, h]) => hit.has(h)).map(([id]) => id))
}

/**
 * The confirmed entry each redeemed gift voucher paid for (the one finish_organizer_refund cancels:
 * the newest confirmed registration holding it) → Map voucher id → { entryLines, entryRefundUnconfirmed }.
 * entryLines are the entry and paid surcharge lines, as entryMoney (B3) lists them.
 */
async function redeemedEntries(admin, eventId, gifts) {
  const redeemed = gifts.filter((g) => g.redeemed_at)
  if (redeemed.length === 0) return new Map()
  // The id lists go in chunks (allRowsIn): one URL never carries more than IN_CHUNK ids. A voucher's
  // registrations all come in its own chunk, so „newest first” holds per voucher.
  const regs = await allRowsIn(redeemed.map((g) => g.id), (chunk) => admin.from('registrations').select('id, voucher_id, created_at')
    .eq('event_id', eventId).eq('status', 'confirmed').in('voucher_id', chunk)
    .order('created_at', { ascending: false }).order('id'))
  const regOf = new Map()
  for (const r of regs) if (!regOf.has(r.voucher_id)) regOf.set(r.voucher_id, r.id)
  const regIds = [...regOf.values()]
  if (regIds.length === 0) return new Map()
  const lines = await allRowsIn(regIds, (chunk) => admin.from('order_lines')
    .select('id, kind, registration_id, amount, refunded, orders!inner(status)')
    .in('registration_id', chunk).in('kind', ['entry', 'surcharge']).order('id'))
  // entryMoney's order: the entry line, then the paid surcharges.
  const own = [...lines.filter((l) => l.kind === 'entry'), ...lines.filter((l) => l.kind === 'surcharge' && l.orders?.status === 'paid')]
  const refunds = own.length
    ? await allRowsIn(own.map((l) => l.id), (chunk) => admin.from('refunds').select('id, order_line_id, amount, kind, dpay_status')
      .in('order_line_id', chunk).order('id'))
    : []
  const out = new Map()
  for (const [voucherId, regId] of regOf) {
    const entryLines = own.filter((l) => l.registration_id === regId)
      .map((l) => ({ id: l.id, kind: l.kind, amount: l.amount, refunded: l.refunded }))
    const ids = new Set(entryLines.map((l) => l.id))
    const entryRefundUnconfirmed = refunds
      .filter((f) => ids.has(f.order_line_id) && f.kind === 'organizer' && IN_FLIGHT.includes(f.dpay_status))
      .reduce((n, f) => n + f.amount, 0)
    out.set(voucherId, { entryLines, entryRefundUnconfirmed })
  }
  return out
}

/** The voucher, when it belongs to the event (else null: a 404, never another event's code). */
async function voucherOf(admin, eventId, id) {
  if (!isUuid(id)) return null
  return single(admin.from('vouchers').select('*').eq('id', id).eq('event_id', eventId).maybeSingle())
}

/** remind_gift: claim, then send; see the header of Deno.serve. */
async function remindGift(admin, req, settings, voucherId, log) {
  if (!isUuid(voucherId)) return json(NOT_FOUND, 404, req)
  const eventId = settings.event_id
  // A retired buyer address (a deleted account) is refused before the claim: no stamp, no audit row.
  const own = await single(admin.from('vouchers').select('gift_order_id')
    .eq('id', voucherId).eq('event_id', eventId).not('gift_order_id', 'is', null).maybeSingle())
  if (own) {
    const { buyer_email: buyer } = await single(admin.from('orders').select('buyer_email').eq('id', own.gift_order_id).single())
    if (buyer != null && await isEmailRetired(admin, buyer)) return refuse(req, 'buyer_erased')
  }
  const { data: remindedAt, error } = await admin.rpc('claim_gift_voucher_manual_reminder', { p_voucher_id: voucherId, p_event_id: eventId })
  if (error) return refusalOrThrow(req, error)
  await log('gift_voucher_reminded', voucherId)
  let orderId = null
  try {
    const v = await single(admin.from('vouchers').select('id, code, valid_until, gift_order_id').eq('id', voucherId).single())
    orderId = v.gift_order_id
    const [order, link, rs] = await Promise.all([
      single(admin.from('orders').select('buyer_email').eq('id', orderId).single()),
      single(admin.from('voucher_competitions').select('category_id').eq('voucher_id', v.id).single()),
      single(admin.from('registration_settings').select('name, slug').eq('event_id', eventId).single()),
    ])
    // Retired between the check and the claim: nothing is sent (the claim stays, nothing failed).
    if (order.buyer_email == null || await isEmailRetired(admin, order.buyer_email)) return refuse(req, 'buyer_erased')
    const comp = await single(admin.from('competitions').select('name, is_kids').eq('category_id', link.category_id).single())
    const { name: club, sender } = await clubSenderWithName(admin, settings)
    const site = (Deno.env.get('PUBLIC_SITE_URL')?.trim() || 'https://www.leszy.run').replace(/\/+$/, '')
    const res = await sendEmail({
      to: order.buyer_email,
      ...sender,
      ...giftVoucherReminderEmail({
        event: { name: rs.name },
        voucher: { code: v.code, competition: comp.name, validUntil: v.valid_until, isKids: comp.is_kids === true },
        daysLeft: null,
        organizer: { name: club },
        replyTo: sender.replyTo ?? null,
        voucherUrl: giftVoucherLink(site, rs.slug, v.code, link.category_id),
        eventUrl: giftVoucherLink(site, rs.slug, null),
      }),
      noTracking: true,
      tags: mailTags({ kind: 'voucher_reminder', toRole: 'buyer', eventId, orderId }),
    })
    if (res && res.ok === false) throw new Error(`e-mail not accepted (${res.status})`)
  } catch (err) {
    console.error('organizer-vouchers: gift voucher reminder failed:', err?.message)
    await raiseAlert(admin, 'email_failed', orderId, {
      template: 'gift_voucher_reminder_manual', voucherId, error: String(err?.message ?? err),
    })
    return refuse(req, 'email_failed')
  }
  return json({ data: { remindedAt } }, 200, req)
}

// POST { eventId, action, … } → the organizer's discount codes (Płatności, A6). Ruling 11: they
// are not pending changes, so every write applies at once, in draft and after publish.
//   list            → 200 { data: { vouchers: [{ id, code, percent, used, maxUses, validUntil,
//                     partner: { id, name } | null, categoryIds, note, disabled }],
//                     giftVouchers: [{ id, code (masked: maskGiftCode), competition, buyerName, paid, paidAt, validUntil, status, lineId,
//                     refunded, refundable, remindable, lastReminderAt, entryLines?, entryRefundUnconfirmed? }] (the last two only
//                     for a redeemed voucher with a confirmed entry: redeemedEntries), partners: [{ id, name, isPublic }] } }
//                   vouchers are the organizer's codes only (gift_order_id IS NULL); giftVouchers are the
//                   paid gift vouchers, read-only (loadGiftVouchers), refunded through organizer-refund on lineId
//                   partners are every event_partners row of the event (hidden ones too), by name, for
//                   the code dialog's select; they are managed by organizer-partners, outside the money switch
//   create          { code?, percent, maxUses, validUntil?, categoryIds?, partnerId?, note? } → 201 { data: { id, code } }
//                   no code → one is generated. 409 code_taken „Ten kod już istnieje.”
//   generate        { n (1–200), percent, prefix?, validUntil?, categoryIds?, partnerId?, note? }
//                   → 201 { data: { count } }; always single-use; the codes are read back through `list`
//   update          { id, …any field of create } → 200 { data: { changed } }. A used code keeps its
//                   code and percent (409 voucher_used), maxUses never below used (409 below_used).
//   disable         { id } → 200 { data: { disabled: true } }; the next claim answers voucher_invalid
//   delete          { id } → 200 { data: { deleted: true } }; 409 voucher_referenced once any entry,
//                   live or not, holds it („Wyłącz” instead)
//   export          → 200 { data: { filename, csv } }: Kod;Rabat;Wykorzystano;Limit;Ważny do;Partner;Notatka,
//                   entriesCsv's escaping
//   remind_gift     { id } (a gift voucher of the event) → 200 { data: { remindedAt } }: the organizer's
//                   reminder to the buyer (giftVoucherReminderEmail, daysLeft null), from the club,
//                   reply-to the event's contact address. claim_gift_voucher_manual_reminder claims it
//                   first (one per voucher per 24 h): 404 not_found, 409 voucher_inactive (not
//                   „aktywny”) / buyer_erased, 429 reminder_throttled. A failed send keeps the claim, is
//                   alerted (email_failed, template gift_voucher_reminder_manual) and answers 502
//                   email_failed; nothing resends it.
// Any other action, partner_create / partner_update / partner_delete included, is 400 invalid_action.
// The owner and admins of the event's club only: a member, an outsider, another club and a disabled
// club all get 404. Every write logs one organizer_actions row naming its target; no payload holds a
// code (a code is a bearer discount).
Deno.serve(async (req) => {
  const guard = guardRequest(req)
  if (guard) return guard

  const admin = createClient(Deno.env.get('SUPABASE_URL'), Deno.env.get('SUPABASE_SERVICE_ROLE_KEY'),
    { auth: { autoRefreshToken: false, persistSession: false } })
  const session = await getSession(req, admin)
  if (!session) return json({ error: 'Authorization required' }, 401, req)

  let body
  try { body = await req.json() } catch { return json({ error: 'Invalid JSON' }, 400, req) }
  if (!body || typeof body !== 'object') return json({ error: 'Invalid JSON' }, 400, req)

  try {
    // write: false, then the role: a member gets the outsider's 404, not 403 (codes are not for members).
    const loaded = await loadOrganizerEvent(admin, body.eventId, session, { write: false, req })
    if (loaded instanceof Response) return loaded
    if (!MANAGERS.includes(loaded.role)) return json(NOT_FOUND, 404, req)
    const action = body.action
    if (!ACTIONS.includes(action)) return json({ error: 'Nieznana operacja.', code: 'invalid_action' }, 400, req)
    // Codes are a Plan 7 money feature: off while PAID_REGISTRATION_ENABLED is (flags.js). Partners
    // are not (organizer-partners).
    if (!moneyLiveFor(req)) return json(PAYMENTS_OFF_REFUSAL, 409, req)

    const { settings } = loaded
    const eventId = settings.event_id
    const actor = session.userId
    const log = (name, target, payload = null) => logOrganizerAction(admin, req, {
      actorId: actor, clubId: settings.club_id, eventId, action: name, target, payload,
    })

    if (action === 'list') {
      const [codes, giftVouchers] = await Promise.all([loadVouchers(admin, eventId), loadGiftVouchers(admin, settings)])
      return json({ data: { vouchers: codes.vouchers, giftVouchers, partners: codes.partners } }, 200, req)
    }

    if (action === 'export') {
      const [{ vouchers }, gifts] = await Promise.all([loadVouchers(admin, eventId), loadGiftVouchers(admin, settings)])
      // The gift vouchers after the codes, under their own header (no second BOM).
      const csv = gifts.length ? `${vouchersToCsv(vouchers)}\r\n\r\n${giftVouchersToCsv(gifts)}` : vouchersToCsv(vouchers)
      await log('vouchers_exported', eventId, gifts.length ? { rows: vouchers.length, giftVouchers: gifts.length } : { rows: vouchers.length })
      const filename = `kody-${settings.slug ?? eventId}-${warsawToday()}.csv`
      return json({ data: { filename, csv } }, 200, req)
    }

    if (action === 'create' || action === 'generate') {
      const generating = action === 'generate'
      const note = cleanNote(body.note)
      const checked = validateVoucherInput({
        code: generating ? null : body.code,
        percent: body.percent,
        maxUses: generating ? 1 : body.maxUses, // generated codes are single-use
        validUntil: body.validUntil,
        categoryIds: body.categoryIds,
        partnerId: body.partnerId,
      })
      const errors = { ...(checked.errors ?? {}) }
      if (note === undefined) errors.note = REFUSALS.invalid_note[1]
      // Before any write or uniqueness check: a clash's code_taken would let the club guess a masked gift code.
      if (!generating && isGiftCodeShape(normalizeCode(String(body.code ?? '')))) errors.code = REFUSALS.gift_code_reserved[1]
      let codes
      if (generating) {
        try {
          codes = generateCodes(Number(body.n), { prefix: body.prefix || undefined })
        } catch (err) {
          errors[err?.message === 'invalid_prefix' ? 'prefix' : 'n'] = err?.message === 'invalid_prefix'
            ? 'Przedrostek: 1–23 znaki, litery A–Z, cyfry i „-”.'
            : REFUSALS.invalid_count[1]
        }
      }
      if (Object.keys(errors).length) return invalid(req, errors)
      const v = checked.value
      if (!generating) codes = [v.code ?? generateCodes(1)[0]]
      const items = codes.map((code) => ({
        code, percent: v.percent, max_uses: v.max_uses, valid_until: v.valid_until,
        partner_id: v.partner_id, note, category_ids: v.category_ids,
      }))
      let { data: count, error } = await admin.rpc('create_vouchers', { p_event_id: eventId, p_items: items, p_actor: actor })
      // A generated batch meeting an existing code (32^8 codes, so all but impossible): new codes, once.
      if (error?.message === 'code_taken' && generating) {
        const again = generateCodes(codes.length, { prefix: body.prefix || undefined })
        ;({ data: count, error } = await admin.rpc('create_vouchers', {
          p_event_id: eventId, p_items: items.map((it, i) => ({ ...it, code: again[i] })), p_actor: actor,
        }))
      }
      if (error) return refusalOrThrow(req, error)
      if (generating) {
        await log('vouchers_generated', eventId, { n: count })
        return json({ data: { count } }, 201, req)
      }
      const created = await single(admin.from('vouchers').select('id, code').eq('event_id', eventId).eq('code', codes[0]).single())
      await log('voucher_created', created.id, {
        percent: v.percent, maxUses: v.max_uses, partnerId: v.partner_id, categories: v.category_ids.length,
      })
      return json({ data: { id: created.id, code: created.code } }, 201, req)
    }

    if (action === 'update') {
      const voucher = await voucherOf(admin, eventId, body.id)
      if (!voucher) return json(NOT_FOUND, 404, req)
      if (voucher.gift_order_id) return refuse(req, 'gift_voucher')
      // Every field the form can send, checked as a whole with the stored values filling the rest.
      const KEYS = { code: 'code', percent: 'percent', maxUses: 'max_uses', validUntil: 'valid_until',
        categoryIds: 'category_ids', partnerId: 'partner_id' }
      const sent = Object.keys(KEYS).filter((k) => k in body)
      const stored = { code: voucher.code, percent: voucher.percent, maxUses: voucher.max_uses,
        validUntil: validUntilDay(voucher.valid_until), categoryIds: [], partnerId: voucher.partner_id }
      // The stored values always pass (the table's checks are validateVoucherInput's), so an error
      // names a field that was sent.
      const checked = validateVoucherInput({ ...stored, ...Object.fromEntries(sent.map((k) => [k, body[k]])) })
      const note = 'note' in body ? cleanNote(body.note) : null
      const errors = { ...(checked.errors ?? {}) }
      if (note === undefined) errors.note = REFUSALS.invalid_note[1]
      if ('code' in body && checked.ok && checked.value.code == null) errors.code = REFUSALS.invalid_code[1]
      // A new code of the gift voucher shape, before update_voucher's uniqueness check (no code_taken oracle).
      // The code the voucher already has is no guess, so a code made before this rule stays editable.
      if ('code' in body && isGiftCodeShape(normalizeCode(String(body.code ?? ''))) && normalizeCode(String(body.code ?? '')) !== voucher.code) {
        errors.code = REFUSALS.gift_code_reserved[1]
      }
      if (!checked.ok || Object.keys(errors).length) return invalid(req, errors)
      const fields = Object.fromEntries(sent.map((k) => [KEYS[k], checked.value[KEYS[k]]]))
      if ('note' in body) fields.note = note
      const { data, error } = await admin.rpc('update_voucher', { p_voucher_id: voucher.id, p_fields: fields, p_actor: actor })
      if (error) return refusalOrThrow(req, error)
      const changed = data?.changed ?? []
      if (changed.length) await log('voucher_updated', voucher.id, { fields: changed })
      return json({ data: { changed } }, 200, req)
    }

    if (action === 'disable') {
      const voucher = await voucherOf(admin, eventId, body.id)
      if (!voucher) return json(NOT_FOUND, 404, req)
      // disabled_at is not guarded by vouchers_gift_guard (a voucher refund sets it), so this check is the guard.
      if (voucher.gift_order_id) return refuse(req, 'gift_voucher')
      if (!voucher.disabled_at) {
        const { error } = await admin.from('vouchers').update({ disabled_at: new Date().toISOString() })
          .eq('id', voucher.id).is('disabled_at', null)
        if (error) throw error
        await log('voucher_disabled', voucher.id)
      }
      return json({ data: { disabled: true } }, 200, req)
    }

    if (action === 'remind_gift') return await remindGift(admin, req, settings, body.id, log)

    // delete
    const voucher = await voucherOf(admin, eventId, body.id)
    if (!voucher) return json(NOT_FOUND, 404, req)
    if (voucher.gift_order_id) return refuse(req, 'gift_voucher')
    // used = 0 in the statement: a claim landing meanwhile holds the row, and the registrations
    // foreign key (on delete restrict) refuses one held by any entry, live or not.
    const { data, error } = await admin.from('vouchers').delete().eq('id', voucher.id).eq('used', 0).select('id')
    if (error?.code === '23503') return refuse(req, 'voucher_referenced')
    if (error) return refusalOrThrow(req, error) // gift_voucher from vouchers_gift_guard
    if (!data?.length) return refuse(req, 'voucher_referenced')
    await log('voucher_deleted', voucher.id)
    return json({ data: { deleted: true } }, 200, req)
  } catch (err) {
    console.error('organizer-vouchers error:', err?.message, err?.code)
    return json({ error: 'Internal server error' }, 500, req)
  }
})
