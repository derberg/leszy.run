// The public results as a printable PDF, drawn in the browser with pdf-lib from resultsSections()
// (resultsExport.js). A4, landscape when a table is wide (checkpoints, a relay squad). pdf-lib,
// fontkit and the Rajdhani fonts are loaded on demand, so the results page carries none of them
// until somebody exports.

const A4_SHORT = 595.28
const A4_LONG = 841.89
const MARGIN = 32
const BODY = 9
const LINE = 11
const PAD = 3
const FOOTER = 22
// A relay squad of 10 with bibs runs to about 250 characters: room for it whole.
const MAX_LINES = 8

const clean = (v) => (v == null ? '' : String(v).replace(/\s+/g, ' ').trim())

const plDate = (iso) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso ?? '')
  return m ? `${m[3]}.${m[2]}.${m[1]}` : clean(iso)
}

const warsawStamp = (d) => d.toLocaleString('pl-PL', {
  timeZone: 'Europe/Warsaw', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
})

// Wraps text into lines no wider than max; a word longer than a line is cut with „…”.
function wrap(text, font, size, max, maxLines = MAX_LINES) {
  const words = clean(text).split(' ').filter(Boolean)
  const lines = []
  let cur = ''
  for (const w of words) {
    const next = cur ? `${cur} ${w}` : w
    if (font.widthOfTextAtSize(next, size) <= max) { cur = next; continue }
    if (cur) lines.push(cur)
    cur = w
  }
  if (cur) lines.push(cur)
  const cut = (s) => {
    if (font.widthOfTextAtSize(s, size) <= max) return s
    let t = s
    while (t.length > 0 && font.widthOfTextAtSize(`${t}…`, size) > max) t = t.slice(0, -1)
    return `${t.trimEnd()}…`
  }
  const out = lines.slice(0, maxLines).map(cut)
  if (lines.length > maxLines) out[maxLines - 1] = cut(`${out[maxLines - 1]}…`)
  return out.length ? out : ['']
}

const wide = (s) => s.columns.length > 8 || s.columns.some(c => c.key === 'squad')

/**
 * @param {{ sections: Array, event: { name?: string, date?: string|null, location?: string|null },
 *   generatedAt?: Date, fonts: { regular: Uint8Array, bold: Uint8Array } }} p
 * @returns {Promise<Uint8Array>}
 */
export async function buildResultsPdf({ sections, event, generatedAt = new Date(), fonts }) {
  const [{ PDFDocument, rgb }, fontkitMod] = await Promise.all([import('pdf-lib'), import('@pdf-lib/fontkit')])
  const doc = await PDFDocument.create()
  doc.registerFontkit(fontkitMod.default ?? fontkitMod)
  const regular = await doc.embedFont(fonts.regular, { subset: true })
  const bold = await doc.embedFont(fonts.bold, { subset: true })
  const black = rgb(0, 0, 0)
  const grey = rgb(0.4, 0.4, 0.4)
  const line = rgb(0.78, 0.78, 0.78)
  const shade = rgb(0.92, 0.92, 0.92)
  doc.setTitle(`Wyniki — ${clean(event?.name)}`)

  const landscape = sections.some(wide)
  const PAGE_W = landscape ? A4_LONG : A4_SHORT
  const PAGE_H = landscape ? A4_SHORT : A4_LONG
  const usable = PAGE_W - 2 * MARGIN

  let page
  let y
  const newPage = () => {
    page = doc.addPage([PAGE_W, PAGE_H])
    y = PAGE_H - MARGIN
  }
  const room = (h) => y - h >= MARGIN + FOOTER

  const widths = (cols) => {
    const total = cols.reduce((s, c) => s + c.weight, 0)
    return cols.map(c => (c.weight / total) * usable)
  }

  const rowLayout = (cols, ws, cells, font, header) => cols.map((c, i) =>
    wrap(header ? c.title : cells[c.key], font, BODY, ws[i] - (i > 0 && cols[i - 1].right ? 4 : 2) * PAD, header ? 2 : MAX_LINES))

  const drawRow = (cols, ws, cells, { header = false } = {}) => {
    const font = header ? bold : regular
    const layout = rowLayout(cols, ws, cells, font, header)
    const h = Math.max(...layout.map(l => l.length)) * LINE + 2 * PAD
    if (header) page.drawRectangle({ x: MARGIN, y: y - h, width: usable, height: h, color: shade })
    let x = MARGIN
    cols.forEach((c, i) => {
      layout[i].forEach((t, k) => {
        const w = font.widthOfTextAtSize(t, BODY)
        // A left-aligned cell right after a right-aligned one (Netto → Status, Nr → Zawodnik)
        // would touch it: it gets a gap of its own.
        const gap = i > 0 && cols[i - 1].right ? 3 * PAD : PAD
        const tx = c.right ? x + ws[i] - PAD - w : x + gap
        page.drawText(t, { x: tx, y: y - PAD - (k + 1) * LINE + 2.5, size: BODY, font, color: black })
      })
      x += ws[i]
    })
    page.drawLine({ start: { x: MARGIN, y: y - h }, end: { x: MARGIN + usable, y: y - h }, thickness: 0.5, color: line })
    y -= h
  }
  const rowHeight = (cols, ws, cells, header = false) =>
    Math.max(...rowLayout(cols, ws, cells, header ? bold : regular, header).map(l => l.length)) * LINE + 2 * PAD

  newPage()
  page.drawText(wrap(event?.name || 'Wyniki', bold, 16, usable, 1)[0], { x: MARGIN, y: y - 16, size: 16, font: bold, color: black })
  y -= 22
  const sub = [plDate(event?.date), clean(event?.location), `Wygenerowano ${warsawStamp(generatedAt)}`].filter(Boolean).join(' · ')
  page.drawText(wrap(sub, regular, BODY, usable, 1)[0], { x: MARGIN, y: y - 10, size: BODY, font: regular, color: grey })
  y -= 14

  if (!sections.length) {
    y -= 10
    page.drawText('Brak wyników.', { x: MARGIN, y: y - 10, size: BODY, font: regular, color: grey })
  }

  for (const s of sections) {
    const ws = widths(s.columns)
    const headH = rowHeight(s.columns, ws, null, true)
    if (!room(30 + headH + LINE + 2 * PAD)) newPage()
    y -= 12
    page.drawText(wrap(s.title, bold, 12, usable, 1)[0], { x: MARGIN, y: y - 12, size: 12, font: bold, color: black })
    y -= 18
    drawRow(s.columns, ws, null, { header: true })
    if (!s.rows.length) {
      page.drawText('Brak wyników.', { x: MARGIN, y: y - 12, size: BODY, font: regular, color: grey })
      y -= 16
    }
    for (const cells of s.rows) {
      if (!room(rowHeight(s.columns, ws, cells))) {
        newPage()
        drawRow(s.columns, ws, null, { header: true })
      }
      drawRow(s.columns, ws, cells)
    }
  }

  const pages = doc.getPages()
  pages.forEach((p, i) => {
    const left = 'LESZY.RUN'
    p.drawText(left, { x: MARGIN, y: MARGIN - 10, size: 8, font: regular, color: grey })
    const text = `Strona ${i + 1} z ${pages.length}`
    const w = regular.widthOfTextAtSize(text, 8)
    p.drawText(text, { x: PAGE_W - MARGIN - w, y: MARGIN - 10, size: 8, font: regular, color: grey })
  })
  return doc.save()
}

/** Builds the PDF and saves it under `filename`. */
export async function downloadResultsPdf({ sections, event, filename }) {
  const [{ default: regularUrl }, { default: boldUrl }] = await Promise.all([
    import('../../og-fonts/Rajdhani-Medium.ttf?url'),
    import('../../og-fonts/Rajdhani-SemiBold.ttf?url'),
  ])
  const load = async (url) => {
    const res = await fetch(url)
    if (!res.ok) throw new Error('Nie udało się wczytać czcionki.')
    return new Uint8Array(await res.arrayBuffer())
  }
  const [regular, bold] = await Promise.all([load(regularUrl), load(boldUrl)])
  const bytes = await buildResultsPdf({ sections, event, fonts: { regular, bold } })
  const href = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }))
  const link = document.createElement('a')
  link.href = href
  link.download = filename
  link.style.display = 'none'
  document.body.appendChild(link)
  try {
    link.click()
  } finally {
    link.remove()
    // As downloadCsv: revoking at once can cancel the download in Safari.
    setTimeout(() => URL.revokeObjectURL(href), 1000)
  }
}
