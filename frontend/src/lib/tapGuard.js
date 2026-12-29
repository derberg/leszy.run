// The second tap of a double tap lands where the first one did. By then the list has moved up, or
// a menu or dialog has closed or opened, so it would press a button nobody aimed at: the next
// lap's „Zalicz”, the next runner's „META”. Such a tap is dropped here, once for the whole panel.
//
// Everything else goes through, above all a tap on another runner: two who cross the line together
// are both tapped within half a second, and the neighbour's button is a finger's width away. What
// tells the two apart is whether the button was there, in sight, at the first tap. A repeat on the
// same button goes through too, so a button that saves is disabled until its save is done
// (useRowSaves.js), and on a slow link, where the rows would move later than this, they are kept
// in place (useHeldOrder.js).

export const DOUBLE_TAP_MS = 500
const SAME_SPOT_PX = 40
const GRID_PX = 8
const ACTIONABLE = 'button, a, [role=button], [role=menuitem], [role=option], [role=tab], input, select, textarea, label'

/**
 * Is `tap` the tail of the double tap that began with `last`?
 * @typedef {{ target: unknown, rect: { left: number, right: number, top: number, bottom: number }, seen: Array<[number, number]> }} Near
 *   an actionable element around a tap: its box, and the points where it was the one in sight
 * @param {null|{ time: number, x: number, y: number, target: unknown, near: Near[] }} last the last
 *   accepted tap, `near` as of the moment it went down; its `time` moves on with every dropped
 *   one, so a triple tap is dropped to its end
 * @param {{ time: number, x: number, y: number, target: unknown }} tap `target`: the actionable
 *   element under the finger, null when there is none (the backdrop of a dialog that just opened)
 */
export function isStrayTap(last, tap) {
  return !!last
    && tap.time - last.time < DOUBLE_TAP_MS
    && Math.hypot(tap.x - last.x, tap.y - last.y) <= SAME_SPOT_PX
    && tap.target !== last.target
    && !last.near.some(n => n.target === tap.target && wasAt(n, tap))
}

// The box alone is not enough: a card behind an open menu has one there too.
const wasAt = ({ rect, seen }, { x, y }) =>
  x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom
  && seen.some(([sx, sy]) => Math.abs(sx - x) < GRID_PX && Math.abs(sy - y) < GRID_PX)

/** The actionable elements in sight around a point, before the tap there has changed anything. */
function lookAround(doc, x, y) {
  const near = new Map()
  for (let dx = -SAME_SPOT_PX; dx <= SAME_SPOT_PX; dx += GRID_PX) {
    for (let dy = -SAME_SPOT_PX; dy <= SAME_SPOT_PX; dy += GRID_PX) {
      const target = doc.elementFromPoint(x + dx, y + dy)?.closest(ACTIONABLE)
      if (!target) continue
      if (!near.has(target)) near.set(target, { target, rect: target.getBoundingClientRect(), seen: [] })
      near.get(target).seen.push([x + dx, y + dy])
    }
  }
  return [...near.values()]
}

/** Touch only: a mouse or a keyboard is never held back, so the desktop behaves as before. */
export function installTapGuard(doc = document) {
  let last = null
  let near = []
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
    if (stray) { last.time = tap.time; drop(e) } else near = lookAround(doc, tap.x, tap.y)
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
    last = { ...tap, near }
  })
}
