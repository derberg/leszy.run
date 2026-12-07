// The per-runner results e-mail of a relay: standings, each runner's numbers, and the message.
// Pure (no network), unit tested in backend/test/raceDayRelay.test.js.
import { lapTime, pace, km, lapsWord } from './relay.js'

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))

/**
 * Team places and every runner's laps and fastest lap from the counted laps.
 * Teams rank by laps done, then by when their last lap closed (as computeTeamResults).
 * A lap's time is from the team's previous counted lap (the gun for the first) to its close.
 * @param {{ team_id: string, participant_id: string|null, closed_at: string }[]} laps counted, not removed
 * @param {number} gun epoch ms
 * @returns {{ place: Map<string, number>, teamLaps: Map<string, number>, teams: number, runner: Map<string, { laps: number, bestMs: number|null }> }}
 */
export function relayStandings(laps, gun) {
  const byTeam = new Map()
  for (const l of laps) {
    if (!byTeam.has(l.team_id)) byTeam.set(l.team_id, [])
    byTeam.get(l.team_id).push({ at: Date.parse(l.closed_at), who: l.participant_id })
  }
  const runner = new Map()
  for (const list of byTeam.values()) {
    list.sort((a, b) => a.at - b.at)
    let prev = gun
    for (const l of list) {
      const d = l.at - prev; prev = l.at
      if (!l.who) continue
      const r = runner.get(l.who) || { laps: 0, bestMs: null }
      r.laps++; r.bestMs = r.bestMs == null ? d : Math.min(r.bestMs, d)
      runner.set(l.who, r)
    }
  }
  const order = [...byTeam.entries()].sort((a, b) => (b[1].length - a[1].length) || (a[1].at(-1).at - b[1].at(-1).at))
  return {
    place: new Map(order.map(([id], i) => [id, i + 1])),
    teamLaps: new Map(order.map(([id, l]) => [id, l.length])),
    teams: order.length,
    runner,
  }
}

/**
 * One runner's e-mail.
 * @param {object} r { firstName, gender ('K'|'M'|null: neutral wording), emoji, bib (null: no personal link), team, place, teams, teamLaps, laps, bestMs }
 * @param {object} cfg email config (see README): eventName, where, intro, organizer {name,url}, ps, signature
 * @param {{ lapMeters: number, resultsUrl: string }} ctx
 * @returns {{ subject: string, html: string, text: string }}
 */
export function renderResultsMail(r, cfg, ctx) {
  // Feminine, masculine, or (gender unknown) a sentence with no gendered verb.
  const g = (f, m, n) => (r.gender === 'K' ? f : r.gender === 'M' ? m : n)
  const ran = r.laps > 0
  const personal = ran
    ? `<p>🏃 <b>Twój wynik:</b> ${r.laps} ${lapsWord(r.laps)}, czyli <b>${km(r.laps * ctx.lapMeters)}</b>.<br>
⚡ Najszybsze okrążenie: <b>${lapTime(r.bestMs)}</b>, tempo <b>${pace(r.bestMs, ctx.lapMeters)}</b>.</p>`
    : `<p>🏃 W naszym pomiarze nie mamy przypisanego Ci żadnego okrążenia. ${g('Jeśli biegłaś, odpisz', 'Jeśli biegłeś, odpisz', 'Jeśli to pomyłka, odpisz')} na tego maila, a poprawimy wynik.</p>`
  // No bib, no personal link (`?nr=null` would find nobody): the button opens the results.
  const hasBib = r.bib != null && r.bib !== ''
  const link = hasBib ? `${ctx.resultsUrl}?nr=${encodeURIComponent(r.bib)}` : ctx.resultsUrl
  const html = `<div style="font-family:Arial,sans-serif;max-width:600px;margin:auto;color:#222;line-height:1.5">
${cfg.banner ? `<p style="font-size:26px;text-align:center;margin:0">${cfg.banner}</p>` : ''}
<h2 style="text-align:center;margin:8px 0 16px">Gratulujemy udziału ${esc(cfg.eventNameLocative || `w ${cfg.eventName}`)}!</h2>
<p>Cześć ${esc(r.firstName)}${r.emoji ? ` ${esc(r.emoji)}` : ''}!</p>
<p>${g(
    `Byłaś z nami ${esc(cfg.where || '')}${ran ? ' i pobiegłaś w sztafecie' : ''}`,
    `Byłeś z nami ${esc(cfg.where || '')}${ran ? ' i pobiegłeś w sztafecie' : ''}`,
    `${ran ? 'Dziękujemy za wspólny bieg w sztafecie' : 'Dziękujemy za obecność'} ${esc(cfg.where || '')}`.trim(),
  )}. ${cfg.intro || ''}</p>
<div style="background:#f3f8f1;border-left:4px solid #2d5a27;padding:12px 16px;margin:16px 0">
<p style="margin:0 0 6px">👥 <b>Twoja drużyna: ${esc(r.team)}</b></p>
<p style="margin:0">🏅 Miejsce: <b>${r.place}</b> na ${r.teams} ${teamsWord(r.teams)}<br>
🔁 Okrążenia: <b>${r.teamLaps}</b> × ${ctx.lapMeters} m = <b>${km(r.teamLaps * ctx.lapMeters)}</b></p>
</div>
${personal}
<p style="text-align:center;margin:24px 0"><a href="${esc(link)}" style="background:#2d5a27;color:#fff;padding:12px 22px;text-decoration:none;font-weight:bold">${hasBib ? 'Zobacz swój wynik i udostępnij' : 'Zobacz wyniki'}</a></p>
${hasBib ? `<p style="font-size:14px;text-align:center;margin-top:-12px"><a href="${esc(ctx.resultsUrl)}">Wszystkie wyniki</a></p>` : ''}
${cfg.organizer ? `<p>Wielkie podziękowania dla organizatora — ${cfg.organizer.url ? `<a href="${esc(cfg.organizer.url)}">${esc(cfg.organizer.name)}</a>` : esc(cfg.organizer.name)} — za świetną imprezę!</p>` : ''}
<p>${cfg.closing || 'Do zobaczenia na trasie!'}</p>
<p>${esc(cfg.signature || 'Ekipa LESZY.RUN')} 🌲</p>
${cfg.ps ? `<hr style="border:none;border-top:1px solid #ddd;margin:24px 0"><p style="font-size:11px;line-height:1.4;color:#777">${cfg.ps}</p>` : ''}
</div>`
  return { subject: cfg.subject, html: `<html><meta charset="utf-8"><body>${html}</body></html>`, text: htmlToText(html) }
}

/** Polish accusative plural of "drużyna" after "na N": 1 drużynę, 2–4 drużyny, 5+ drużyn. */
export function teamsWord(n) {
  if (n === 1) return 'drużynę'
  const d = n % 10, h = n % 100
  return d >= 2 && d <= 4 && !(h >= 12 && h <= 14) ? 'drużyny' : 'drużyn'
}

export function htmlToText(html) {
  return html
    .replace(/<br\s*\/?>/g, '\n')
    .replace(/<\/(p|h2|div)>/g, '\n\n')
    .replace(/<a href="([^"]+)"[^>]*>([^<]+)<\/a>/g, '$2: $1')
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .split('\n').map(l => l.trim()).join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/** "j***@example.com": enough to tell addresses apart in a log, never the address. */
export const maskEmail = (e) => (e ? `${e[0]}***@${e.split('@')[1] ?? '?'}` : '')

/**
 * Why a runner gets no e-mail, or null. Skips are keyed on the participant id (--skip-ids) as well
 * as the bib (--skip-bibs), because a participant without a bib can only be named by id.
 * @param {{ p: { id: string, bib_number: number|null, withdrawn_at?: string|null }, to: string|null, reg: { consent_state?: string }|null, hasPlace: boolean, includeAwaiting: boolean }} r
 * @param {{ skipBibs: Set<number>, skipIds: Set<string> }} opts
 */
export function skipReason({ p, to, reg, hasPlace, includeAwaiting }, { skipBibs, skipIds }) {
  if (p.withdrawn_at) return 'withdrawn'
  if (skipIds.has(p.id)) return '--skip-ids'
  if (p.bib_number != null && skipBibs.has(p.bib_number)) return '--skip-bibs'
  if (!to) return 'no address'
  if (reg?.consent_state === 'awaiting' && !includeAwaiting) return 'consent awaiting'
  if (!hasPlace) return 'team has no lap'
  return null
}

/**
 * The sent log: one participant id per line for each runner SendGrid accepted, and a line
 * `test <iso time>` for each test send. Number-only lines are bibs, from logs written before ids.
 * @param {string} text
 * @returns {{ ids: Set<string>, bibs: Set<number>, testSent: boolean }}
 */
export function parseSentLog(text) {
  const out = { ids: new Set(), bibs: new Set(), testSent: false }
  for (const line of String(text).split('\n').map(l => l.trim()).filter(Boolean)) {
    if (line.startsWith('test')) out.testSent = true
    else if (/^\d+$/.test(line)) out.bibs.add(Number(line))
    else out.ids.add(line)
  }
  return out
}

export const sentLogLine = (p) => `${p.id}\n`
export const testLogLine = (at = new Date()) => `test ${at.toISOString()}\n`

/** Already sent in an earlier run of this log. */
export const isSent = (log, p) => log.ids.has(p.id) || (p.bib_number != null && log.bibs.has(p.bib_number))

/**
 * Send to every row not in the log: `gap` ms between messages and `pause` ms after every
 * `batch` accepted ones (counted on successes only, so a failure never repeats the pause).
 * `record` is called only after `send` resolved (SendGrid accepted it).
 */
export async function sendAll(rows, { log, send, record, sleep, batch, pause, gap = 2000, say = console.log }) {
  let sent = 0, failed = 0, already = 0
  for (const r of rows) {
    if (isSent(log, r.p)) { already++; continue }
    let ok = false
    try {
      await send(r)
      record(r)
      sent++; ok = true
    } catch (err) {
      failed++
      say(`FAIL ${r.p.bib_number != null ? `#${r.p.bib_number}` : `id ${r.p.id}`}: ${err.message}`)
    }
    await sleep(gap)
    if (ok && sent % batch === 0) { say(`sent ${sent}`); await sleep(pause) }
  }
  return { sent, failed, already }
}
