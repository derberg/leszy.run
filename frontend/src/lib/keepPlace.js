// On a phone and a tablet a list to tap keeps its place on the screen. The race cards stand above
// the audit and the laps above the overview, and everything up there changes while the operator
// taps: a finish adds a line, another category starts, a lap waits for a decision. A button that
// slides away under the finger loses the tap, so the page is scrolled by as much as the button
// moved, before anything is painted. Browsers have scroll anchoring for this, but Safari on iOS
// does not, and it knows nothing of what is being tapped (index.css turns it off, so that there
// is one mechanism and it is the same everywhere).
//
// A list takes part with `data-keep` on it. Its value is what the operator chose to see (filter,
// search, order): a new value is a new list, and nothing is held.

const NEAR_MS = 5000 // how long the last tap says where the next one goes
const OWN_MS = 300 // what a tap outside the lists has just opened or closed may move them
const ARRIVE_MS = 3000 // a page still loading at its top is not scrolled away from it
const SCROLLING_MS = 150

/**
 * How far to scroll. `rows`: the buttons known from before and still there, in their old order,
 * each with its place then and now.
 * @param {Array<{ x: number, y: number, moved: number }>} rows `x`, `y`: on the screen before the
 *   change; `moved`: how far down the page it went
 * @param {{ x: number, y: number }} focus where the next tap is expected
 * @param {boolean} reordered some changed places: then the ones that moved least tell what the
 *   page did, the others were moved by the list itself
 */
export function shiftToUndo(rows, focus, reordered) {
  if (!rows.length) return 0
  const far = (r) => (reordered ? Math.abs(r.moved) : Math.hypot(r.x - focus.x, r.y - focus.y))
  return rows.reduce((a, b) => (far(b) < far(a) ? b : a)).moved
}

export function installKeepPlace(win = window) {
  const doc = win.document
  const desktop = win.matchMedia('(min-width: 1024px)')
  const now = () => win.performance.now()
  let seen = { rows: [] } // the buttons near the screen: { el, scope, x, top } with `top` on the page
  let y = win.scrollY // where the operator has the page
  let scrolledAt = -Infinity
  let tap = null // { x, y, at, inList }, a dialog counts as the list: it does not move the page
  let path = null
  let arrivedAt = 0
  let touched = false
  const gap = { top: 0, bottom: 0 } // empty space added where the page cannot scroll that far
  let settle

  const setGap = (side, px) => {
    const main = doc.querySelector('main')
    gap[side] = main ? Math.min(Math.max(0, Math.round(px)), win.innerHeight) : 0
    if (main) main.style[side === 'top' ? 'marginTop' : 'marginBottom'] = gap[side] ? `${gap[side]}px` : ''
  }
  // Another list, page or layout: nothing is held, and no empty space is left behind.
  const clearGaps = () => { if (gap.top) setGap('top', 0); if (gap.bottom) setGap('bottom', 0) }
  const maxScroll = () => doc.documentElement.scrollHeight - win.innerHeight

  function remember() {
    const all = [...doc.querySelectorAll('[data-keep] button')]
    const h = win.innerHeight
    const at = win.scrollY
    // A list of hundreds: only what a scroll of one screen can bring up.
    let from = 0
    for (let to = all.length; from < to;) {
      const mid = (from + to) >> 1
      if (all[mid].getBoundingClientRect().bottom < -h) from = mid + 1; else to = mid
    }
    const rows = []
    for (const el of all.slice(from)) {
      const r = el.getBoundingClientRect()
      if (r.top > 2 * h) break
      if (r.height) rows.push({ el, scope: el.closest('[data-keep]').dataset.keep, x: r.left + r.width / 2, half: r.height / 2, top: r.top + at })
    }
    seen = { rows, width: win.innerWidth }
    y = at
  }

  function scrollTo(target) {
    if (target < 0) { setGap('top', gap.top - target); target = 0 }
    else if (gap.top) { // what came in above fills the empty space first
      const used = Math.min(gap.top, target)
      setGap('top', gap.top - used)
      target -= used
    }
    // The page may first use the extra space to fill the screen, so ask again.
    for (let i = 0; i < 3 && target > maxScroll(); i++) setGap('bottom', gap.bottom + target - maxScroll())
    win.scrollTo({ top: target, behavior: 'instant' })
  }

  function check() {
    if (desktop.matches) {
      clearGaps()
      seen = { rows: [] }
      return
    }
    const t = now()
    if (win.location.pathname !== path) {
      path = win.location.pathname
      arrivedAt = t
      touched = false
      clearGaps()
      seen = { rows: [] }
    }
    const loading = !touched && y <= 0 && t - arrivedAt < ARRIVE_MS
    const own = tap && !tap.inList && t - tap.at < OWN_MS
    const known = seen.rows.filter(r => r.el.isConnected && r.el.closest('[data-keep]')?.dataset.keep === r.scope)
    if (seen.rows.length && !known.length) clearGaps()
    else if (seen.width === win.innerWidth && !loading && !own && t - scrolledAt > SCROLLING_MS) {
      const rows = known
        .map(r => ({ el: r.el, x: r.x, y: r.top + r.half - y, top: r.top }))
        .filter(r => r.y > 0 && r.y < win.innerHeight)
      const reordered = rows.some((r, i) => i && !(rows[i - 1].el.compareDocumentPosition(r.el) & win.Node.DOCUMENT_POSITION_FOLLOWING))
      const at = win.scrollY
      for (const r of rows) r.moved = r.el.getBoundingClientRect().top + at - r.top
      const focus = tap && t - tap.at < NEAR_MS ? tap : { x: win.innerWidth / 2, y: win.innerHeight / 2 }
      const target = y + shiftToUndo(rows, focus, reordered)
      // Also when nothing moved on the page: one that got shorter has scrolled by itself.
      if (rows.length && Math.abs(target - at) >= 1) scrollTo(target)
    }
    remember()
    mutations.takeRecords()
  }

  /** Once the operator scrolls, the empty space goes: unseen, or not at all. */
  function dropGaps() {
    if (gap.top && win.scrollY >= gap.top) {
      const at = win.scrollY - gap.top
      setGap('top', 0)
      win.scrollTo({ top: at, behavior: 'instant' })
    }
    if (gap.bottom) setGap('bottom', gap.bottom - (maxScroll() - win.scrollY))
    remember()
    mutations.takeRecords()
  }

  const mutations = new win.MutationObserver(check)
  mutations.observe(doc.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['class', 'style', 'hidden'] })
  new win.ResizeObserver(check).observe(doc.body)
  win.addEventListener('scroll', () => {
    if (Math.abs(win.scrollY - y) < 1) return // our own
    y = win.scrollY
    scrolledAt = now()
    clearTimeout(settle)
    settle = setTimeout(() => { if (!desktop.matches) dropGaps() }, 2 * SCROLLING_MS)
  }, { passive: true })
  doc.addEventListener('pointerdown', (e) => {
    touched = true
    tap = { x: e.clientX, y: e.clientY, at: now(), inList: !e.target.closest?.('#root') || !!e.target.closest('[data-keep]') }
  }, { capture: true, passive: true })
}
