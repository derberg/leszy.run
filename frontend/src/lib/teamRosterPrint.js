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

export function printTeamRoster(eventName, roster) {
  const w = window.open('', '_blank')
  if (!w) return false
  w.document.open()
  w.document.write(teamRosterHtml(eventName, roster))
  w.document.close()
  w.focus()
  setTimeout(() => w.print(), 200)
  return true
}
