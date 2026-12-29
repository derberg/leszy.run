// The second tap of a double tap must not act on something else: the first one
// may have removed a card, closed a sheet or a toast, and whatever moved under
// the finger would get a tap meant for the thing before it. One guard for the
// whole app, for touch only: a mouse and a keyboard are never affected.

const REPEAT_MS = 500
const REPEAT_PX = 40
const ACTIONABLE = 'button, a, [role=button], input, select, textarea, label'

/**
 * @typedef {{ time: number, x: number, y: number, element: unknown }} Tap
 *   element: what the tap would press, null for nothing
 * @param {Tap | null} last the tap before, whose element was pressed
 * @param {Tap} tap
 * @returns {boolean} true when the tap follows at once, at the same place, but
 *   on another element. The same element passes: useOnce() and act() decide there.
 */
export function isStrayTap(last, tap) {
  return !!last
    && tap.time - last.time < REPEAT_MS
    && Math.hypot(tap.x - last.x, tap.y - last.y) <= REPEAT_PX
    && tap.element !== last.element
}

/** A label stands for its field: the browser clicks the field right after the label. */
function pressed(target) {
  const el = target.closest?.(ACTIONABLE) ?? null
  return el?.control ?? el
}

/** Installed once, in main.jsx, before React listens. */
export function installTapGuard(doc) {
  let last = null // the last tap that pressed something
  let tap = null // the tap in progress: where, when, and the one before it
  const stray = (e) => tap && isStrayTap(tap.before, { ...tap, element: pressed(e.target) })
  const swallow = (e) => {
    e.preventDefault()
    e.stopImmediatePropagation()
  }

  doc.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse') { tap = null; return }
    tap = { time: e.timeStamp, x: e.clientX, y: e.clientY, before: last }
    // Each further tap of a series keeps it going, a swallowed one and one on a
    // disabled button too: the third tap is no more meant than the second.
    if (isStrayTap(last, { ...tap, element: undefined })) last = { ...last, time: tap.time }
  }, true)

  // mousedown gives the focus, so a swallowed tap has to stop here already
  doc.addEventListener('mousedown', (e) => { if (stray(e)) swallow(e) }, true)

  doc.addEventListener('click', (e) => {
    if (!tap || e.detail === 0) return // mouse, keyboard or a script
    if (stray(e)) return swallow(e)
    const element = pressed(e.target)
    if (element) last = { time: e.timeStamp, x: tap.x, y: tap.y, element }
  }, true)
}
