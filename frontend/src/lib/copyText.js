/**
 * Copy text to the clipboard from the admin panel.
 *
 * The panel is opened over plain http on `.local` and Tailscale addresses. That is not a
 * secure context, so `navigator.clipboard` is undefined there. This uses the Clipboard API
 * only in a secure context (localhost), and otherwise selects the text in a hidden textarea
 * and runs `document.execCommand('copy')`, which still works over http.
 *
 * The textarea goes inside the open dialog when the clicked button is in one: a Radix dialog
 * traps focus and would pull it back from a textarea on `document.body`, leaving nothing
 * selected to copy.
 *
 * @param {string} text
 * @param {{ win?: any, doc?: any }} [env] injected in tests; defaults to the browser globals
 * @returns {Promise<boolean>} true when the text reached the clipboard
 */
export async function copyText(text, { win = globalThis.window, doc = globalThis.document } = {}) {
  const clipboard = win?.isSecureContext ? win.navigator?.clipboard : undefined
  if (clipboard?.writeText) {
    try {
      await clipboard.writeText(text)
      return true
    } catch {
      // Permission denied or document not focused: try the textarea below.
    }
  }
  if (!doc?.body) return false

  const previous = doc.activeElement
  const host = previous?.closest?.('[role="dialog"]') || doc.body
  const textarea = doc.createElement('textarea')
  textarea.value = text
  textarea.setAttribute('readonly', '')
  textarea.setAttribute('aria-hidden', 'true')
  Object.assign(textarea.style, { position: 'fixed', top: '0', left: '0', opacity: '0', pointerEvents: 'none' })
  host.appendChild(textarea)
  let ok = false
  try {
    textarea.select()
    ok = doc.execCommand('copy') === true
  } catch {
    ok = false
  } finally {
    host.removeChild(textarea)
    if (previous && previous !== doc.body && typeof previous.focus === 'function') previous.focus()
  }
  return ok
}
