// The second tap of a double tap lands where the first one did. By then the list has moved up, or
// a menu or dialog has closed or opened, so it would press a button nobody aimed at: the next
// lap's „Zalicz”, the next runner's „META”. Such a tap is dropped here, once for the whole panel.
//
// Everything else goes through, above all a tap on another runner: two who cross the line together
// are both tapped within half a second. A repeat on the same button goes through too, so a button
// that saves is disabled until its save is done (useRowSaves.js), and on a slow link, where the
// rows would move later than this, they are kept in place (useHeldList.js).

export const DOUBLE_TAP_MS = 500
const SAME_SPOT_PX = 40
const ACTIONABLE = 'button, a, [role=button], [role=menuitem], [role=option], [role=tab], input, select, textarea, label'

/**
 * Is `tap` the tail of the double tap that began with `last`?
 * @param {null|{ time: number, x: number, y: number, target: unknown }} last the last accepted tap;
 *   its `time` moves on with every dropped one, so a triple tap is dropped to its end
 * @param {{ time: number, x: number, y: number, target: unknown }} tap `target`: the actionable
 *   element under the finger, null when there is none (the backdrop of a dialog that just opened)
 */
export function isStrayTap(last, tap) {
  return !!last
    && tap.time - last.time < DOUBLE_TAP_MS
    && Math.hypot(tap.x - last.x, tap.y - last.y) <= SAME_SPOT_PX
    && tap.target !== last.target
}

/** Touch only: a mouse or a keyboard is never held back, so the desktop behaves as before. */
export function installTapGuard(doc = document) {
  let last = null
  let touch = false
  let pressed = false // a finger went down since the last click; a label's click on its input has none
  let stray = false
  const read = (e) => ({ time: performance.now(), x: e.clientX, y: e.clientY, target: e.target.closest?.(ACTIONABLE) ?? null })
  const drop = (e) => { if (e.cancelable) e.preventDefault(); e.stopImmediatePropagation() }
  const on = (type, fn) => doc.addEventListener(type, fn, { capture: true, passive: false })

  // Decided when the finger goes down: Radix opens a menu and closes a dialog on pointerdown.
  on('pointerdown', (e) => {
    touch = e.pointerType === 'touch'
    pressed = true
    stray = false
    if (!touch) { last = null; return }
    const tap = read(e)
    stray = isStrayTap(last, tap)
    if (stray) { last.time = tap.time; drop(e) }
  })
  // Everything the browser makes of a dropped tap: the focus comes with mousedown, and a cancelled
  // touchend stops the click as well.
  for (const type of ['pointerup', 'touchend', 'mousedown', 'mouseup']) on(type, (e) => { if (stray) drop(e) })
  on('click', (e) => {
    if (!touch || !pressed) return
    pressed = false
    const tap = read(e)
    // Asked again: the list can move while the finger is down.
    if (stray || isStrayTap(last, tap)) { last.time = tap.time; drop(e); return }
    last = tap
  })
}
