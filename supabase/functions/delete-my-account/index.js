// supabase/functions/delete-my-account/index.js
// GDPR Art. 17 — right of erasure.
// Two-step flow:
//   POST { action: 'request' }           → issues OTP, sends email, returns { sent: true }
//   POST { action: 'confirm', code: '…' } → validates OTP, soft-deletes profile, bans auth user, returns { deleted: true }
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { getCorsHeaders, guardRequest } from '../_shared/cors.js'
import { retireEmail } from '../_shared/deletedEmails.js'
import { redactDpay } from '../_shared/registration/redactDpay.js'
import { sendTransferEmail } from '../_shared/registration/transfers.js'
import { mailTags } from '../_shared/emailTags.js'
import { addressSha256 } from '../_shared/sendgridEvents.js'
import { transferCancelledEmail } from '../_shared/registration/transferEmails.js'
import { getSession } from '../_shared/session.js'
import { isUndeliverableTestAddress } from '../_shared/testAddress.js'

async function sha256hex(text) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('')
}

// A phone number compared as digits with its leading +: „+48 500-100-200” and „+48500100200” match.
const phoneKey = (v) => {
  const s = typeof v === 'string' ? v.trim() : ''
  if (!s) return null
  const digits = s.replace(/\D/g, '')
  return digits ? (s.startsWith('+') ? '+' : '') + digits : null
}

function json(body, status, req, extraHeaders = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...getCorsHeaders(req), 'Content-Type': 'application/json', ...extraHeaders },
  })
}

async function sendDeletionEmail(email, code) {
  const apiKey = Deno.env.get('SENDGRID_API_KEY')
  if (!apiKey) {
    console.warn('SENDGRID_API_KEY not set — deletion confirmation email not sent (code stored in DB)')
    return
  }
  if (isUndeliverableTestAddress(email)) return // never sent, the code is in the DB (testAddress.js)

  const plainText = `Potwierdzenie usunięcia konta na Leszy.run\n\nTwój kod potwierdzający:\n\n${code}\n\nKod jest ważny przez 10 minut.\n\nJeśli to nie Ty złożyłeś to żądanie, zignoruj tę wiadomość — Twoje konto pozostanie niezmienione.\n\nLeszy.run — kalendarz biegów w Polsce\nhttps://www.leszy.run`
  const html = `<!DOCTYPE html>
<html lang="pl">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Potwierdź usunięcie konta</title>
</head>
<body style="margin:0;padding:0;background:#f4f4f6;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">
  <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="background:#f4f4f6;padding:32px 16px;">
    <tr>
      <td align="center">
        <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="max-width:520px;background:#ffffff;border:1px solid #e5e5ea;">
          <tr>
            <td align="center" style="padding:0;">
              <a href="https://www.leszy.run" style="text-decoration:none;display:block;">
                <img src="https://www.leszy.run/og-image.png" alt="Leszy.run" width="520" style="display:block;width:100%;max-width:520px;height:auto;border:0;"/>
              </a>
            </td>
          </tr>
          <tr>
            <td style="padding:32px 32px 8px 32px;">
              <p style="margin:0 0 8px 0;font-size:11px;font-weight:700;letter-spacing:0.18em;text-transform:uppercase;color:#8886a0;">Usunięcie konta</p>
              <h1 style="margin:0 0 24px 0;font-size:22px;font-weight:800;line-height:1.3;color:#1a1a28;letter-spacing:-0.01em;">
                Potwierdź usunięcie konta na Leszy.run
              </h1>
              <p style="margin:0 0 16px 0;font-size:14px;line-height:1.6;color:#525266;">
                Otrzymaliśmy żądanie usunięcia Twojego konta. Aby potwierdzić tę operację, wpisz poniższy kod w aplikacji.
              </p>
            </td>
          </tr>
          <tr>
            <td align="center" style="padding:0 32px 8px 32px;">
              <table role="presentation" cellpadding="0" cellspacing="0" border="0">
                <tr>
                  <td align="center" style="background:#0A0A10;border:2px solid #EF4444;padding:24px 40px;">
                    <div style="font-family:'Courier New',Courier,monospace;font-size:40px;font-weight:700;letter-spacing:0.32em;color:#EF4444;line-height:1;text-align:center;">${code}</div>
                  </td>
                </tr>
              </table>
            </td>
          </tr>
          <tr>
            <td style="padding:24px 32px 8px 32px;">
              <p style="margin:0;font-size:14px;line-height:1.6;color:#525266;">
                Kod jest ważny przez <strong style="color:#1a1a28;">10 minut</strong>. Po potwierdzeniu konto zostanie usunięte nieodwracalnie.
              </p>
            </td>
          </tr>
          <tr>
            <td style="padding:16px 32px 32px 32px;">
              <p style="margin:0;font-size:12px;line-height:1.5;color:#8886a0;border-top:1px solid #e5e5ea;padding-top:16px;">
                Jeśli to nie Ty złożyłeś to żądanie, zignoruj tę wiadomość. Twoje konto pozostanie niezmienione.
              </p>
            </td>
          </tr>
          <tr>
            <td align="center" style="padding:0 32px 24px 32px;">
              <p style="margin:0;font-size:11px;line-height:1.5;color:#8886a0;font-weight:600;letter-spacing:0.08em;text-transform:uppercase;">
                <a href="https://www.leszy.run" style="color:#8886a0;text-decoration:none;">Leszy.run</a>
                <span style="color:#cccccc;">&nbsp;·&nbsp;</span>
                <span>Kalendarz biegów w Polsce</span>
              </p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`

  const sgRes = await fetch('https://api.sendgrid.com/v3/mail/send', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      personalizations: [{ to: [{ email }] }],
      from: { email: Deno.env.get('SENDGRID_FROM_EMAIL'), name: 'Łukasz z LESZY.RUN' },
      subject: `${code} — Potwierdź usunięcie konta na Leszy.run`,
      content: [
        { type: 'text/plain', value: plainText },
        { type: 'text/html', value: html },
      ],
    }),
  })
  if (!sgRes.ok) {
    console.error('SendGrid error:', await sgRes.text())
  }
}

Deno.serve(async (req) => {
  const guard = guardRequest(req)
  if (guard) return guard

  if (req.method !== 'POST') {
    return json({ error: 'Method not allowed' }, 405, req)
  }

  const supabaseAdmin = createClient(
    Deno.env.get('SUPABASE_URL'),
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY'),
    { auth: { autoRefreshToken: false, persistSession: false } }
  )

  const session = await getSession(req, supabaseAdmin)
  if (!session) {
    return json({ error: 'Unauthorized' }, 401, req)
  }

  // GDPR/club-ownership guard: a club must have a living owner. Block deletion
  // entirely (both the `request` and `confirm` steps) until ownership is
  // transferred or the club is deleted — otherwise the club is left orphaned.
  const { data: ownedClubs } = await supabaseAdmin
    .from('clubs')
    .select('id, name')
    .eq('owner_id', session.userId)
  if (ownedClubs && ownedClubs.length) {
    return json({
      error: 'Jesteś właścicielem klubu. Przekaż własność albo usuń klub, zanim usuniesz konto.',
      clubs: ownedClubs.map(({ id, name }) => ({ id, name })),
    }, 409, req)
  }

  let body
  try {
    body = await req.json()
  } catch {
    return json({ error: 'Invalid JSON' }, 400, req)
  }

  const { action } = body

  // ── action: request ────────────────────────────────────────────────────────
  if (action === 'request') {
    // Get profile email (session.email is the session-time email; double-check profile hasn't been deleted)
    const { data: profile, error: profileError } = await supabaseAdmin
      .from('profiles')
      .select('email')
      .eq('id', session.userId)
      .is('deleted_at', null)
      .single()

    if (profileError || !profile?.email) {
      return json({ error: 'Profile not found or already deleted' }, 404, req)
    }

    const normalizedEmail = profile.email.toLowerCase().trim()

    // Invalidate any previous unused delete_account codes for this email
    await supabaseAdmin
      .from('auth_codes')
      .update({ used: true })
      .eq('email', normalizedEmail)
      .eq('purpose', 'delete_account')
      .eq('used', false)

    // Generate OTP
    const codeArr = new Uint32Array(1)
    crypto.getRandomValues(codeArr)
    const code = String(100000 + (codeArr[0] % 900000))
    const codeHash = await sha256hex(code)
    const expiresAt = new Date(Date.now() + 10 * 60 * 1000).toISOString()

    const { error: insertError } = await supabaseAdmin
      .from('auth_codes')
      .insert({ email: normalizedEmail, code_hash: codeHash, expires_at: expiresAt, purpose: 'delete_account' })
    if (insertError) {
      console.error('auth_codes insert error:', insertError)
      return json({ error: 'Failed to issue code' }, 500, req)
    }

    await sendDeletionEmail(normalizedEmail, code)

    return json({ sent: true }, 200, req)
  }

  // ── action: confirm ────────────────────────────────────────────────────────
  if (action === 'confirm') {
    const rawCode = body.code
    if (typeof rawCode !== 'string' || !/^\d{6}$/.test(rawCode.trim())) {
      return json({ error: 'Missing or invalid code' }, 400, req)
    }
    const trimmedCode = rawCode.trim()

    // Get profile (need email BEFORE we null it)
    const { data: profile, error: profileError } = await supabaseAdmin
      .from('profiles')
      .select('id, email, phone')
      .eq('id', session.userId)
      .is('deleted_at', null)
      .single()

    if (profileError || !profile) {
      return json({ error: 'Profile not found or already deleted' }, 404, req)
    }

    const normalizedEmail = profile.email ? profile.email.toLowerCase().trim() : null
    if (!normalizedEmail) {
      return json({ error: 'No email on profile' }, 400, req)
    }

    // Validate OTP
    const now = new Date().toISOString()
    const { data: codes } = await supabaseAdmin
      .from('auth_codes')
      .select('id')
      .eq('email', normalizedEmail)
      .eq('purpose', 'delete_account')
      .eq('used', false)
      .gt('expires_at', now)
      .order('created_at', { ascending: false })
      .limit(1)

    const otpRow = codes?.[0]
    if (!otpRow) {
      return json({ error: 'Invalid or expired code' }, 401, req)
    }

    // Same atomic claim as the login code: counting attempts with a SELECT and
    // a separate UPDATE lets concurrent requests all read the same value and
    // all get a guess, so the 3-attempt cap is worth however many requests fit
    // in one round trip.
    const { data: claimedHash, error: claimErr } = await supabaseAdmin
      .rpc('claim_auth_code_attempt', { p_code_id: otpRow.id, p_max: 3 })
    if (claimErr) {
      // This branch has no enclosing try: a throw here escapes Deno.serve as a
      // bare 500 with no CORS headers and no body, and DangerZone then shows
      // "Niepoprawny kod" — blaming the user for a database problem.
      console.error('delete-my-account: claim_auth_code_attempt failed:', claimErr.message)
      return json({ error: 'Wystąpił błąd. Spróbuj ponownie za chwilę.' }, 500, req)
    }
    if (!claimedHash) {
      // Used, expired, or out of attempts — most often a double-submitted form
      // whose first request already consumed the code.
      return json({ error: 'Ten kod jest już nieaktualny. Poproś o nowy.' }, 403, req)
    }

    const incomingHash = await sha256hex(trimmedCode)
    if (incomingHash !== claimedHash) {
      return json({ error: 'Invalid or expired code' }, 401, req)
    }

    // Mark OTP used
    await supabaseAdmin.from('auth_codes').update({ used: true }).eq('id', otpRow.id)

    // ── Soft-delete: capture email FIRST, then null PII ──────────────────────
    const originalEmail = normalizedEmail

    // 1. Anonymize participants matching original email
    const participantsResult = await supabaseAdmin
      .from('participants')
      .update({
        first_name: 'Uczestnik',
        last_name: 'anonimowy',
        phone: null,
        email: null,
        deleted_at: new Date().toISOString(),
      })
      .eq('email', originalEmail)

    if (participantsResult.error) {
      console.error('delete-my-account: participants anonymization failed for', originalEmail, participantsResult.error)
      // Soft-delete continues — profile-level deletion is the user's primary request and must not be blocked
      // by participant-side failures. The error is logged so a human can investigate orphan PII.
    }

    // 1b. Anonymise the person's online registrations (by profile or by the
    // address). The row stays and so does the slot it holds (status, price and
    // competition are not personal data), but everything that identifies the
    // person goes, and the consent acceptances lose the device traces (ip,
    // user_agent) while the acceptance itself stays as the record.
    const regIds = new Set()
    // The person's own phone numbers, read before they are nulled: step 1c clears a child's phone
    // that is one of them (the group form prefills the child's phone from the guardian's, D4-26).
    const ownPhones = new Set([phoneKey(profile.phone)].filter(Boolean))
    const runnerKeys = [['profile_id', profile.id]]
    if (originalEmail) runnerKeys.push(['email', originalEmail])
    for (const [column, value] of runnerKeys) {
      const { data: found, error: findErr } = await supabaseAdmin.from('registrations').select('id, phone').eq(column, value)
      if (findErr) console.error('delete-my-account: registrations lookup failed:', column, findErr.message)
      for (const r of found ?? []) {
        regIds.add(r.id)
        const k = phoneKey(r.phone)
        if (k) ownPhones.add(k)
      }
    }
    // What SendGrid reported about mail to the person (email_delivery_events), deleted before the
    // entries are anonymised: every row of those entries, and every row of a mail sent to their
    // address about somebody else's entry (as payer or guardian), found by the address's hash.
    if (regIds.size > 0) {
      const { error: edErr } = await supabaseAdmin.from('email_delivery_events').delete().in('registration_id', [...regIds])
      if (edErr) console.error('delete-my-account: email_delivery_events cleanup failed:', edErr.message)
    }
    if (originalEmail) {
      const { error: edErr } = await supabaseAdmin.from('email_delivery_events').delete()
        .eq('address_sha256', await addressSha256(originalEmail))
      if (edErr) console.error('delete-my-account: email_delivery_events cleanup by address failed:', edErr.message)
    }
    if (regIds.size > 0) {
      const ids = [...regIds]
      const { error: regErr } = await supabaseAdmin.from('registrations').update({
        // start_list (20261030140000_start_list.sql) finds deleted accounts by this exact pair:
        // rename it in both places together (final review M10).
        first_name: 'Usunięte konto',
        last_name: 'Usunięte konto',
        email: null,
        phone: null,
        birth_date: null,
        city: null,
        club: null,
        ice_name: null,
        ice_phone: null,
        nationality: null,
      }).in('id', ids)
      if (regErr) console.error('delete-my-account: registrations anonymization failed:', regErr.message)
      const { error: accErr } = await supabaseAdmin.from('consent_acceptances')
        .update({ ip: null, user_agent: null }).in('registration_id', ids)
      if (accErr) console.error('delete-my-account: consent_acceptances trace cleanup failed:', accErr.message)
      // An added adult's consent request (Plan 4): the token hash, its dates and nothing else
      // useful once the person is gone. consent_requests.registration_id is ON DELETE RESTRICT,
      // so these rows must go before any registration of theirs could ever be deleted.
      const { error: crErr } = await supabaseAdmin.from('consent_requests').delete().in('registration_id', ids)
      if (crErr) console.error('delete-my-account: consent_requests cleanup failed:', crErr.message)
      // A team's name is free text the captain typed, often a family's name. The team stays on the
      // start list (ruling 11), under a neutral name. Released teams too: the row still holds it.
      const { error: teamErr } = await supabaseAdmin.rpc('anonymise_team_names', { p_captain_registration_ids: ids })
      if (teamErr) console.error('delete-my-account: team names cleanup failed:', teamErr.message)
    }

    // 1b-bis. Package transfers (Plan 7, carry T10 a), in one RPC so both halves see one snapshot:
    //   as SENDER, an open invite of an entry anonymised above (or one they sent) is cancelled: its
    //   link would otherwise hand an anonymised entry to whoever holds it;
    //   as RECIPIENT, the open invites to their address are cancelled first (a pending invite must
    //   keep an address, transfers_pending_has_address), then every transfer addressed to them loses
    //   to_email. The rows stay: they are the record of where a package went.
    const { data: forgotten, error: trErr } = await supabaseAdmin.rpc('forget_transfer_parties', {
      p_registration_ids: [...regIds], p_profile_id: profile.id, p_email: originalEmail,
    })
    if (trErr) console.error('delete-my-account: transfers cleanup failed:', trErr.message)
    // V-88: each person whose invite died here is told, once (claimed on cancel_emailed_at), in the
    // „Zaproszenie cofnięte” e-mail without the sender's name: the account is being erased. A send
    // that fails is logged by sendTransferEmail and never stops the deletion.
    for (const inv of forgotten?.sentInvites ?? []) {
      try {
        const { data: tr } = await supabaseAdmin.from('transfers').select('event_id, registration_id').eq('id', inv.id).maybeSingle()
        await sendTransferEmail(supabaseAdmin, inv.id, 'cancel_emailed_at', inv.toEmail, {
          ...transferCancelledEmail({ event: { name: inv.eventName ?? 'zawody' } }),
          tags: mailTags({ kind: 'transfer_cancelled', toRole: 'sender', eventId: tr?.event_id ?? null, registrationIds: [tr?.registration_id], refId: inv.id }),
        })
      } catch (err) {
        console.error('delete-my-account: invite-cancelled e-mail failed:', inv.id, err?.message)
      }
    }

    // 1c. The person as GUARDIAN of someone else's registration (a child, later
    // a group): the guardian fields on that row are THEIR data, the rest of the
    // row is the child's and stays. The acceptances they gave for anyone lose
    // their device traces.
    const guardianKeys = [['guardian_profile_id', profile.id]]
    if (originalEmail) guardianKeys.push(['guardian_email', originalEmail])
    // A child's phone that is the guardian's own number is the guardian's data (final review
    // M-3): it goes from the entry and from its participant; a number typed for the child stays.
    if (ownPhones.size > 0) {
      const childIds = new Set()
      const participantIds = new Set()
      for (const [column, value] of guardianKeys) {
        const { data: kids, error: kErr } = await supabaseAdmin.from('registrations')
          // A child's row has no e-mail (Plan 4: a minor never has one); a row with its own
          // address is a person who gave their own number, even when it is the same one.
          .select('id, phone, participant_id').eq(column, value).is('email', null).not('phone', 'is', null)
        if (kErr) console.error('delete-my-account: guardian phone lookup failed:', column, kErr.message)
        for (const k of kids ?? []) {
          if (!ownPhones.has(phoneKey(k.phone))) continue
          childIds.add(k.id)
          if (k.participant_id) participantIds.add(k.participant_id)
        }
      }
      if (childIds.size > 0) {
        const { error: cpErr } = await supabaseAdmin.from('registrations').update({ phone: null }).in('id', [...childIds])
        if (cpErr) console.error('delete-my-account: child phone cleanup failed:', cpErr.message)
      }
      if (participantIds.size > 0) {
        const { data: parts, error: pErr } = await supabaseAdmin.from('participants')
          .select('id, phone').in('id', [...participantIds])
        if (pErr) console.error('delete-my-account: child participant lookup failed:', pErr.message)
        const same = (parts ?? []).filter((x) => ownPhones.has(phoneKey(x.phone))).map((x) => x.id)
        if (same.length > 0) {
          const { error: ppErr } = await supabaseAdmin.from('participants').update({ phone: null }).in('id', same)
          if (ppErr) console.error('delete-my-account: child participant phone cleanup failed:', ppErr.message)
        }
      }
    }
    // 1c-bis. „Napisz do zawodnika” (Plan 6): subject and body are free text written to this one
    // person, and organizer_messages.filter points at their entry. The row goes, not just the
    // link: a body left behind can still name them, with nothing left to find it by. The message
    // on a child's entry reached the guardian, so it goes too (read before step 1c's update below
    // clears the keys that find those rows); the child's entry stays. The club keeps its record of
    // the act: `message_sent` in organizer_actions holds the ids and the count, never the text,
    // and the registration id in it now names an anonymised row. A bulk message names nobody.
    const messagedIds = new Set(regIds)
    for (const [column, value] of guardianKeys) {
      const { data: kids, error: kErr } = await supabaseAdmin.from('registrations').select('id').eq(column, value)
      if (kErr) console.error('delete-my-account: guardian entries lookup failed:', column, kErr.message)
      for (const k of kids ?? []) messagedIds.add(k.id)
    }
    if (messagedIds.size > 0) {
      const { error: msgErr } = await supabaseAdmin.from('organizer_messages').delete()
        .eq('filter->>kind', 'single').in('filter->>registrationId', [...messagedIds])
      if (msgErr) console.error('delete-my-account: organizer_messages cleanup failed:', msgErr.message)
    }
    for (const [column, value] of guardianKeys) {
      const { error: gErr } = await supabaseAdmin.from('registrations')
        // guardian_removed_at is the organizer's „kontakt opiekuna usunięty” (D4-25): the 30-day
        // contact purge nulls the other guardian fields of every past child entry too.
        .update({ guardian_profile_id: null, guardian_name: 'Usunięte konto', guardian_email: null, guardian_removed_at: new Date().toISOString() })
        .eq(column, value)
      if (gErr) console.error('delete-my-account: guardian fields cleanup failed:', column, gErr.message)
    }
    const { error: actedErr } = await supabaseAdmin.from('consent_acceptances')
      .update({ ip: null, user_agent: null }).eq('accepted_by_profile_id', profile.id)
    if (actedErr) console.error('delete-my-account: acceptances by person cleanup failed:', actedErr.message)
    // The entries they registered for other people (Plan 4 groups): those rows are the other
    // people's and stay, but nothing may keep pointing at this account. A soft delete fires no
    // FK, so ON DELETE SET NULL never runs; this is it, by hand.
    const { error: byErr } = await supabaseAdmin.from('registrations')
      .update({ registered_by_profile_id: null }).eq('registered_by_profile_id', profile.id)
    if (byErr) console.error('delete-my-account: registered_by cleanup failed:', byErr.message)
    // Runner self-service (Plan 8): the audit of their own changes stays (field names, competitions
    // and amounts, no personal value), but no longer names the account that made them.
    const { error: changesErr } = await supabaseAdmin.from('registration_changes')
      .update({ actor_profile_id: null }).eq('actor_profile_id', profile.id)
    if (changesErr) console.error('delete-my-account: registration_changes cleanup failed:', changesErr.message)

    // 1d. Orders (paid registration). Payment records are accounting records,
    // kept 5 years from the end of the year of payment (tax law, Art. 17(3)(b)):
    // amounts, statuses, dpay transaction ids, attempts and refunds all stay.
    // Only the buyer's address and typed name go. buyer_profile_id keeps pointing at the
    // anonymised profile, like registrations.profile_id. payment_events holds
    // the payer address only as email_sha256 and is left as the accounting
    // trail. An operator alert about one of these orders keeps its kind and
    // amounts, and loses any address in its text (a mail provider's error).
    const orderIds = new Set()
    const buyerKeys = [['buyer_profile_id', profile.id]]
    if (originalEmail) buyerKeys.push(['buyer_email', originalEmail])
    for (const [column, value] of buyerKeys) {
      const { data: found, error: findErr } = await supabaseAdmin.from('orders').select('id').eq(column, value)
      if (findErr) console.error('delete-my-account: orders lookup failed:', column, findErr.message)
      for (const o of found ?? []) orderIds.add(o.id)
    }
    if (orderIds.size > 0) {
      const ids = [...orderIds]
      // A pending order is cancelled first (final review M5): a checkout tab still open could
      // otherwise pay it and confirm an anonymised registration nobody can be told about. A
      // payment that still arrives is refunded in full (confirm_order: cancelled → late_refund).
      const { data: pending, error: pendErr } = await supabaseAdmin.from('orders').select('id')
        .in('id', ids).eq('status', 'pending')
      if (pendErr) console.error('delete-my-account: pending orders lookup failed:', pendErr.message)
      for (const o of pending ?? []) {
        const { error: cErr } = await supabaseAdmin.rpc('cancel_order', { p_order_id: o.id, p_reason: 'account_deleted' })
        if (cErr) console.error('delete-my-account: cancel_order failed:', cErr.message)
      }
      // The club's note on an order paid outside the system („gotówka, odebrała Ania”) may name the buyer.
      // A gift voucher order also loses the dedication and „Od kogo” the buyer typed. The voucher row,
      // its code and the place it holds stay: the code is the recipient's bearer right, still redeemable.
      // With buyer_email null no reminder or lost confirmation is ever claimed for the order. A paid
      // extras shop order keeps its lines: the club still hands the goods out, or refunds them.
      const { error: ordErr } = await supabaseAdmin.from('orders')
        .update({ buyer_email: null, buyer_name: null, offline_note: null, gift_dedication: null, gift_from: null }).in('id', ids)
      if (ordErr) console.error('delete-my-account: orders buyer_email cleanup failed:', ordErr.message)
      // The order-level ticks (gift voucher: service regulamin, forfeit sentence; shop: service regulamin,
      // pickup only) stay as evidence of the accepted terms, without the buyer's ip and user agent (as
      // consent_acceptances).
      const { error: oaErr } = await supabaseAdmin.from('order_acceptances')
        .update({ ip: null, user_agent: null }).in('order_id', ids)
      if (oaErr) console.error('delete-my-account: order_acceptances cleanup failed:', oaErr.message)
      // A shop purchase's statements of withdrawal stay, dated and with their products, without the person.
      const { error: swErr } = await supabaseAdmin.from('shop_withdrawals')
        .update({ name: null, email: null }).in('order_id', ids)
      if (swErr) console.error('delete-my-account: shop_withdrawals cleanup failed:', swErr.message)
      const { data: alerts, error: alErr } = await supabaseAdmin.from('operator_alerts')
        .select('id, payload').in('order_id', ids)
      if (alErr) console.error('delete-my-account: operator_alerts lookup failed:', alErr.message)
      for (const a of alerts ?? []) {
        const clean = redactDpay(a.payload)
        if (JSON.stringify(clean) === JSON.stringify(a.payload ?? null)) continue
        const { error: upErr } = await supabaseAdmin.from('operator_alerts').update({ payload: clean }).eq('id', a.id)
        if (upErr) console.error('delete-my-account: operator_alerts redaction failed:', upErr.message)
      }
    }

    // A receipt somebody else asked to be sent to this person's address.
    const { error: receiptErr } = await supabaseAdmin.from('shop_withdrawals').update({ email: null }).eq('email', originalEmail)
    if (receiptErr) console.error('delete-my-account: shop_withdrawals cleanup by address failed:', receiptErr.message)

    // 1d-bis. The log of the regulamin acceptance and the cookie choices stays as evidence, without the
    // device traces (as consent_acceptances above).
    const { error: logErr } = await supabaseAdmin.from('consent_log')
      .update({ ip_inet: null, user_agent: null }).eq('user_id', profile.id)
    if (logErr) console.error('delete-my-account: consent_log trace cleanup failed:', logErr.message)

    // 1e. Withdraw the marketing e-mail consent, if given; its rows stay as evidence. Before step 2,
    // because the RPC refuses a deleted profile. A failure does not stop the deletion:
    // marketing_consent_recipients() leaves deleted profiles out anyway.
    const { error: consentErr } = await supabaseAdmin.rpc('record_marketing_consent', {
      p_profile_id: profile.id,
      p_decision: 'withdrawn',
      p_text_version: null, // copied from the grant, with the text
      p_text: null,
      p_source: 'account_deleted',
    })
    if (consentErr) console.error('delete-my-account: marketing consent withdrawal failed:', consentErr.message)

    // 2. Soft-delete profile (username must be unique — use first 8 chars of UUID)
    const { error: updateError } = await supabaseAdmin
      .from('profiles')
      .update({
        email: null,
        username: 'usuniety-' + profile.id.slice(0, 8),
        display_name: 'Uczestnik anonimowy',
        nickname: null,
        bio: null,
        avatar_url: null,
        phone: null,
        date_of_birth: null,
        gender: null,
        city: null,
        voivodeship: null,
        club_id: null,
        deleted_at: new Date().toISOString(),
      })
      .eq('id', profile.id)

    if (updateError) {
      console.error('profile soft-delete error:', updateError)
      return json({ error: 'Failed to delete account' }, 500, req)
    }

    // 2b. Erase event favorites (soft delete on profile never fires FK cascade — GDPR erasure)
    const { error: favError } = await supabaseAdmin.from('event_favorites').delete().eq('user_id', session.userId)
    // Profile is already soft-deleted at this point; log and continue rather than
    // fail the whole deletion — favorites can be swept manually if this ever fires.
    if (favError) console.error('delete-my-account: favorites cleanup failed:', favError.message)

    // 2c. Erase club membership + membership history (soft delete on profile never fires FK cascade —
    // GDPR erasure). The owner-guard above already blocks deletion while the user owns a club, so no
    // owner rows can be hit here.
    const { error: membershipLogError } = await supabaseAdmin.from('club_membership_log').delete().eq('user_id', session.userId)
    if (membershipLogError) console.error('delete-my-account: club_membership_log cleanup failed:', membershipLogError.message)

    const { error: membersError } = await supabaseAdmin.from('club_members').delete().eq('user_id', session.userId)
    if (membersError) console.error('delete-my-account: club_members cleanup failed:', membersError.message)

    // 2d. Clear stale owner-transfer nominations pointing at the deleted user
    await supabaseAdmin.from('clubs').update({ pending_owner_id: null }).eq('pending_owner_id', session.userId)

    // 2d-bis. Organizer records are kept; only organizer_actions loses the
    // person's device traces. organizer_agreements, organizer_actions,
    // club_payout_history and registration_waitlist are the legal and financial
    // trail of a club, and a soft delete fires no ON DELETE SET NULL, so
    // accepted_by / actor_id / changed_by / requested_by keep pointing at the
    // profile, which survives anonymised.
    //   - organizer_agreements keeps ip and user_agent: they are the evidence
    //     that the contract was concluded, retained for the establishment or
    //     defence of legal claims (Art. 17(3)(e) GDPR).
    //   - organizer_actions has the IP address and browser string nulled: they
    //     identify a device, not the act, and no claim rests on them.
    //   - club_payout_history (the club's IBAN/NIP) and registration_waitlist
    //     (club id + timestamp) carry nothing of the person to strip.
    const { error: actionsTraceErr } = await supabaseAdmin
      .from('organizer_actions').update({ ip: null, user_agent: null }).eq('actor_id', session.userId)
    if (actionsTraceErr) console.error('delete-my-account: organizer_actions trace cleanup failed:', actionsTraceErr.message)

    // 2e. Revoke every session. A soft delete never fires the ON DELETE CASCADE
    // from auth_sessions, so without this the browser that just deleted the
    // account keeps a valid 90-day cookie: auth-me still answers, and
    // update-profile would happily write the erased fields back. The rows also
    // carry the plaintext email, which erasure must not leave behind.
    const { error: sessErr } = await supabaseAdmin.from('auth_sessions').delete().eq('user_id', session.userId)
    if (sessErr) console.error('delete-my-account: session revoke failed:', sessErr.message)

    // 2f. Same for any outstanding login / deletion codes for that address.
    const { error: codesErr } = await supabaseAdmin.from('auth_codes').delete().eq('email', originalEmail)
    if (codesErr) console.error('delete-my-account: auth_codes cleanup failed:', codesErr.message)

    // 3. Retire the address. This REPLACES a supabase.auth.admin ban that could
    // never work: this app does not create auth.users rows (auth-verify-code
    // mints a profile with crypto.randomUUID(), and profiles.id has no FK to
    // auth.users), so updateUserById targeted a non-existent user, failed, and
    // was swallowed — while the dialog told the user the address was blocked
    // for good. Only a hash is stored; see _shared/deletedEmails.js.
    const { error: retireErr } = await retireEmail(supabaseAdmin, originalEmail)
    if (retireErr) {
      // Fatal on purpose: the profile is erased either way, but silently
      // leaving the address re-registrable is the exact bug this replaces.
      console.error('delete-my-account: email retirement failed:', retireErr.message)
      return json({ error: 'Konto usunięte, ale nie udało się zablokować adresu email. Skontaktuj się z nami.' }, 500, req)
    }

    return json({ deleted: true }, 200, req)
  }

  // ── unknown action ─────────────────────────────────────────────────────────
  return json({ error: 'Invalid action. Expected "request" or "confirm".' }, 400, req)
})
