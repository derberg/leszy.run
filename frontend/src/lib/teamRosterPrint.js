// The printable team list for the race office: one table per relay category with the team
// number (the baton's), name, captain with bib, and the rest of the squad. Opened in a new
// window and printed by the browser ("Zapisz jako PDF" in the print dialog), so Polish
// letters print as they are, with no font to embed.
import { personText, bibText } from './teamRoster.js'

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))

export function teamRosterHtml(eventName, roster) {
  const sections = roster.filter(r => r.teams.length).map(({ category, teams }) => `
<h2>${esc(category.name)}</h2>
<table>
  <thead><tr><th class="n">Nr</th><th>Drużyna</th><th>Kapitan</th><th>Skład</th><th class="box">Pałka</th></tr></thead>
  <tbody>
${teams.map(t => `    <tr>
      <td class="n">${t.number}</td>
      <td class="team">${esc(t.text)}</td>
      <td>${t.captain ? `<b>${esc(personText(t.captain))}</b>${bibText(t.captain) ? `<br><span class="bib">${esc(bibText(t.captain))}</span>` : ''}` : '—'}</td>
      <td>${t.members.filter(p => p !== t.captain).map(p => esc(personText(p)) + (bibText(p) ? ` <span class="bib">${esc(bibText(p))}</span>` : '')).join('<br>') || '—'}</td>
      <td class="box"></td>
    </tr>`).join('\n')}
  </tbody>
</table>`).join('\n')
  return `<!doctype html>
<html lang="pl"><head><meta charset="utf-8"><title>Drużyny — ${esc(eventName)}</title>
<style>
  @page { size: A4; margin: 12mm; }
  body { font-family: Arial, Helvetica, sans-serif; font-size: 11pt; color: #000; }
  h1 { font-size: 16pt; margin: 0 0 8pt; }
  h2 { font-size: 13pt; margin: 14pt 0 6pt; }
  table { width: 100%; border-collapse: collapse; }
  th, td { border: 1px solid #000; padding: 4pt 6pt; text-align: left; vertical-align: top; }
  th { background: #eee; }
  tr { page-break-inside: avoid; }
  .n { width: 28pt; text-align: center; font-weight: bold; font-size: 13pt; }
  .team { font-weight: bold; }
  .bib { font-family: "Courier New", monospace; }
  .box { width: 40pt; }
</style></head>
<body>
<h1>${esc(eventName)} — drużyny</h1>
${sections || '<p>Brak drużyn.</p>'}
</body></html>`
}

// One card per team, to cut out and hand to the captain: the baton's number (the team number),
// the team, and every member with their bib, the captain first. Cards never split across pages.
export function teamCardsHtml(eventName, roster) {
  const cards = roster.flatMap(({ category, teams }) => teams.map(t => `
<div class="card">
  <div class="head">
    <div class="baton"><span>Pałka nr</span><b>${t.number}</b></div>
    <div class="title">
      <div class="team">${esc(t.text)}</div>
      <div class="meta">${esc(category.name)} · ${esc(eventName)}</div>
    </div>
  </div>
  <table>
    <thead><tr><th class="bibcol">Nr startowy</th><th>Zawodnik</th></tr></thead>
    <tbody>
${t.members.map(p => `      <tr><td class="bibcol">${p.bibNumber != null ? esc(p.bibNumber) : '—'}</td><td>${esc(personText(p))}${p === t.captain ? ' <span class="kpt">(kapitan)</span>' : ''}</td></tr>`).join('\n')}
    </tbody>
  </table>
</div>`)).join('\n')
  return `<!doctype html>
<html lang="pl"><head><meta charset="utf-8"><title>Kartki drużyn — ${esc(eventName)}</title>
<style>
  @page { size: A4; margin: 10mm; }
  body { font-family: Arial, Helvetica, sans-serif; font-size: 11pt; color: #000; margin: 0; }
  .card { border: 1px dashed #000; padding: 8pt 10pt; margin: 0 0 8mm; page-break-inside: avoid; break-inside: avoid; }
  .head { display: flex; align-items: center; gap: 12pt; margin-bottom: 6pt; }
  .baton { border: 2px solid #000; padding: 2pt 10pt; text-align: center; min-width: 60pt; }
  .baton span { display: block; font-size: 9pt; text-transform: uppercase; letter-spacing: 1pt; }
  .baton b { display: block; font-size: 30pt; line-height: 1.05; }
  .team { font-size: 15pt; font-weight: bold; }
  .meta { font-size: 9pt; color: #333; }
  table { width: 100%; border-collapse: collapse; }
  th, td { border: 1px solid #000; padding: 3pt 6pt; text-align: left; }
  th { background: #eee; font-size: 9pt; }
  .bibcol { width: 70pt; text-align: center; font-family: "Courier New", monospace; font-weight: bold; font-size: 14pt; }
  th.bibcol { font-family: Arial, Helvetica, sans-serif; font-size: 9pt; }
  .kpt { font-size: 9pt; color: #333; }
</style></head>
<body>
${cards || '<p>Brak drużyn.</p>'}
</body></html>`
}

function printHtml(html) {
  const w = window.open('', '_blank')
  if (!w) return false
  w.document.open()
  w.document.write(html)
  w.document.close()
  w.focus()
  setTimeout(() => w.print(), 200)
  return true
}

export const printTeamRoster = (eventName, roster) => printHtml(teamRosterHtml(eventName, roster))
export const printTeamCards = (eventName, roster) => printHtml(teamCardsHtml(eventName, roster))
