#!/usr/bin/env node
// Per-runner results e-mail of a relay, from Supabase (the data the public results show).
// DRY RUN BY DEFAULT: writes previews and a recipient list, sends nothing. --send sends.
//
//   cd backend && node --env-file=../.env scripts/race-day/results-email.js --race-run <id> --config mail.json --out <dir>
//   ... --send --test-to <your address> --bib <n>      one message, rendered for bib n, to a test address
//   ... --send --sent-log <dir>/sent.log                everyone, in batches; bibs in the log are never sent again
import { mkdirSync, writeFileSync, readFileSync, existsSync, appendFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseArgs, uuid, num, die, table } from './lib/host.js'
import { relayStandings, renderResultsMail, maskEmail } from './lib/resultsMail.js'
import { lapTime } from './lib/relay.js'

const usage = `Usage: node --env-file=../.env scripts/race-day/results-email.js --race-run <id> --config <mail.json> --out <dir>
       [--preview 3] [--skip-bibs 12,40] [--include-awaiting] [--send [--test-to <address> --bib <n>] [--sent-log <file>] [--batch 10] [--pause 20]]

Env: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY; for --send also SENDGRID_API_KEY, SENDGRID_FROM_EMAIL.
Skips: removed or withdrawn („Nie startuje”) runners, --skip-bibs (the no-shows the operator
confirmed: audit-attribution.js lists runners with no lap), anyone without an address, and an
added adult whose registration consent is still 'awaiting' (they have not seen the runner data
information and the public results hide them); --include-awaiting sends to them too. A relay
runner's own result is always 'dns' (they never get a start or finish of their own), so that
status says nothing and is not used. A child's entry goes to the guardian's address.
See the README for mail.json.`

const args = parseArgs(process.argv.slice(2), { usage, flags: ['send', 'include-awaiting'] })
const rr = uuid(args['race-run'], 'race-run')
if (!args.config || !args.out) die(usage)
const cfg = JSON.parse(readFileSync(args.config, 'utf8'))
for (const k of ['subject', 'eventName', 'replyTo']) if (!cfg[k]) die(`mail.json needs "${k}"`)
const U = process.env.SUPABASE_URL, K = process.env.SUPABASE_SERVICE_ROLE_KEY
if (!U || !K) die('SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required (node --env-file=../.env)')

async function rest(path, { all = false } = {}) {
  const out = []
  for (let from = 0; ; from += 1000) {
    const res = await fetch(`${U}/rest/v1/${path}`, { headers: { apikey: K, Authorization: `Bearer ${K}`, Range: `${from}-${from + 999}` } })
    if (!res.ok) die(`Supabase ${path.split('?')[0]}: ${res.status} ${await res.text()}`)
    const rows = await res.json()
    out.push(...rows)
    if (!all || rows.length < 1000) return out
  }
}
async function rpc(fn, body) {
  const res = await fetch(`${U}/rest/v1/rpc/${fn}`, { method: 'POST', headers: { apikey: K, Authorization: `Bearer ${K}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  // Fail loudly: an empty answer would send every runner „Twoja drużyna” instead of the team's name.
  if (!res.ok) die(`Supabase rpc ${fn}: ${res.status} ${await res.text()}`)
  return res.json()
}

const [run] = await rest(`race_runs?id=eq.${rr}&select=started_at,category_id`)
if (!run?.started_at) die('race run not found in Supabase or not started')
const [cat] = await rest(`categories?id=eq.${run.category_id}&select=event_id,team_lap_meters`)
const [ev] = await rest(`events?id=eq.${cat.event_id}&select=slug,name`)
const lapMeters = num(cfg.lapMeters, 'lapMeters', cat.team_lap_meters)
if (!lapMeters) die('no lap length: set categories.team_lap_meters or "lapMeters" in mail.json')
const laps = await rest(`team_laps?race_run_id=eq.${rr}&deleted_at=is.null&status=eq.counted&select=team_id,participant_id,closed_at&order=closed_at`, { all: true })
const people = await rest(`participants?event_id=eq.${cat.event_id}&category_id=eq.${run.category_id}&removed_at=is.null&select=id,bib_number,first_name,gender,emoji,email,team_id,registration_id,withdrawn_at`, { all: true })
const names = Object.fromEntries((await rpc('results_team_names', { p_event_id: cat.event_id })).map(t => [t.team_id, t.name]))
const regIds = people.map(p => p.registration_id).filter(Boolean)
const regs = new Map()
for (let i = 0; i < regIds.length; i += 50) {
  for (const r of await rest(`registrations?id=in.(${regIds.slice(i, i + 50).join(',')})&select=id,email,guardian_email,consent_state`)) regs.set(r.id, r)
}

const st = relayStandings(laps, Date.parse(run.started_at))
const skipBibs = new Set(String(args['skip-bibs'] || '').split(',').filter(Boolean).map(Number))
const site = (process.env.PUBLIC_SITE_URL || 'https://www.leszy.run').replace(/\/$/, '')
const ctx = { lapMeters, resultsUrl: `${site}/events/${ev.slug}/results` }

const rows = people.filter(p => p.team_id).sort((a, b) => a.bib_number - b.bib_number).map(p => {
  const reg = p.registration_id ? regs.get(p.registration_id) : null
  // A child's entry carries the guardian's address; the guardian gets the child's e-mail.
  const to = reg?.guardian_email || p.email || reg?.email || null
  const me = st.runner.get(p.id) || { laps: 0, bestMs: null }
  const skip = p.withdrawn_at ? 'withdrawn' : skipBibs.has(p.bib_number) ? '--skip-bibs' : !to ? 'no address' : reg?.consent_state === 'awaiting' && !args['include-awaiting'] ? 'consent awaiting' : !st.place.has(p.team_id) ? 'team has no lap' : null
  return {
    p, to, skip, guardian: !!reg?.guardian_email,
    view: { firstName: p.first_name, gender: p.gender, emoji: p.emoji, bib: p.bib_number, team: names[p.team_id] || 'Twoja drużyna', place: st.place.get(p.team_id), teams: st.teams, teamLaps: st.teamLaps.get(p.team_id) || 0, laps: me.laps, bestMs: me.bestMs },
  }
})

mkdirSync(args.out, { recursive: true })
for (const r of rows.filter(r => !r.skip).slice(0, num(args.preview, 'preview', 3))) writeFileSync(join(args.out, `preview-${r.p.bib_number}.html`), renderResultsMail(r.view, cfg, ctx).html)
const csv = ['bib;team;place;team_laps;laps;best;to;guardian;skip', ...rows.map(r => [r.p.bib_number, r.view.team, r.view.place ?? '', r.view.teamLaps, r.view.laps, r.view.bestMs ? lapTime(r.view.bestMs) : '', maskEmail(r.to), r.guardian ? 'yes' : '', r.skip ?? ''].map(v => `"${String(v).replace(/"/g, '""')}"`).join(';'))]
writeFileSync(join(args.out, 'recipients.csv'), csv.join('\n') + '\n')
const send = rows.filter(r => !r.skip)
console.log(`${ev.name}: ${laps.length} laps, ${st.teams} teams, ${lapMeters} m a lap. To send: ${send.length}. Skipped: ${rows.length - send.length}.`)
table(rows.filter(r => r.skip).map(r => ({ bib: r.p.bib_number, team: r.view.team, skip: r.skip })))
console.log(`Previews and recipients.csv (addresses masked) in ${args.out}`)

if (!args.send) { console.log('\nDry run: nothing sent. Check the previews, then --send --test-to <your address> --bib <n>.'); process.exit(0) }
const SG = process.env.SENDGRID_API_KEY, FROM = process.env.SENDGRID_FROM_EMAIL
if (!SG || !FROM) die('SENDGRID_API_KEY and SENDGRID_FROM_EMAIL are required to send')
const fromEmail = FROM.includes('<') ? FROM.split('<')[1].replace(/[>"\s]/g, '') : FROM.trim()

async function sendOne(view, to) {
  const m = renderResultsMail(view, cfg, ctx)
  const res = await fetch('https://api.sendgrid.com/v3/mail/send', {
    method: 'POST',
    headers: { Authorization: `Bearer ${SG}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      personalizations: [{ to: [{ email: to }] }],
      from: { email: fromEmail, name: cfg.fromName || 'LESZY.RUN' },
      reply_to: { email: cfg.replyTo },
      subject: m.subject,
      content: [{ type: 'text/plain', value: m.text }, { type: 'text/html', value: m.html }],
      tracking_settings: { click_tracking: { enable: false }, open_tracking: { enable: false } },
    }),
  })
  // Status only: SendGrid's error body can quote the recipient's address.
  if (res.status !== 202) throw new Error(`SendGrid ${res.status}`)
}

if (args['test-to']) {
  const bib = num(args.bib, 'bib', send[0]?.p.bib_number)
  const r = rows.find(x => x.p.bib_number === bib) || die(`no bib ${bib}`)
  await sendOne(r.view, args['test-to'])
  console.log(`Test for #${bib} sent to ${maskEmail(args['test-to'])}. Nobody else got anything.`)
  process.exit(0)
}

if (!args['sent-log']) die('--send to everyone needs --sent-log <file> (it is what stops a second send)')
const log = args['sent-log']
const done = new Set(existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean).map(Number) : [])
const batch = num(args.batch, 'batch', 10), pause = num(args.pause, 'pause', 20) * 1000
let n = 0, failed = 0
for (const r of send) {
  if (done.has(r.p.bib_number)) continue
  try {
    await sendOne(r.view, r.to)
    appendFileSync(log, `${r.p.bib_number}\n`)
    n++
  } catch (err) {
    failed++
    console.log(`FAIL #${r.p.bib_number}: ${err.message}`)
  }
  await new Promise(res => setTimeout(res, 2000))
  if (n && n % batch === 0) { console.log(`sent ${n}`); await new Promise(res => setTimeout(res, pause)) }
}
console.log(`DONE: sent ${n}, failed ${failed}, already in the log ${done.size}.`)
