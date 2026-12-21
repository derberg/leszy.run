// RA2/RB1's „Sprawdź” (Plan 7): check-voucher's answer for one code, as the card's voucher state.
// A refusal of the code itself is 'error' and stays on the field. A 429, a server failure or no
// connection is 'unchecked': the form goes on, and create-order (behind the e-mail code) decides
// the code (task 8a review I-1: a guesser can exhaust an event's check budget, and that must not
// lock honest runners out of „Dalej”).
import { callFunction } from './auth.js'

export const NO_CONNECTION = 'Nie udało się połączyć. Spróbuj ponownie.'
// RA1's voucher link waits this long for check-voucher behind its placeholder.
export const KOD_CHECK_TIMEOUT_MS = 8000

/**
 * → { state: 'ok', percent, price, holdsPlace } | { state: 'error', error } | { state: 'unchecked', note }
 * `timeoutMs`: a check with no answer by then is aborted and counts as no connection ('unchecked',
 * like a 429), so a page waiting on it never waits forever.
 */
export async function checkVoucherCode({ slug, categoryId, code }, call = callFunction, { timeoutMs = null } = {}) {
  const controller = timeoutMs ? new AbortController() : null
  let timer = null
  try {
    const request = call('check-voucher', { slug, categoryId, code }, ...(controller ? [{ signal: controller.signal }] : []))
    const r = controller
      ? await Promise.race([request, new Promise((_, reject) => {
        timer = setTimeout(() => { controller.abort(); reject(new Error('timeout')) }, timeoutMs)
      })])
      : await request
    return { state: 'ok', percent: r.data.percent, price: r.data.price, holdsPlace: r.data.holdsPlace === true }
  } catch (err) {
    if (err.status == null) return { state: 'unchecked', note: NO_CONNECTION }
    if (err.status === 429 || err.status >= 500) return { state: 'unchecked', note: err.message }
    return { state: 'error', error: err.message }
  } finally {
    clearTimeout(timer)
  }
}
