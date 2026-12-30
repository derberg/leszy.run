// The extras shop („Sklepik”) in the public app's read model (/api/event).
//
// No import from supabase/: a Vercel Function (public/api/*) may not reach outside public/. So the flag
// and the strip are copied from _shared/registration/shop.js, and public/tests/unit/shopFeatures.test.js
// fails when a copy differs.
import { moneyLiveForApi, withoutMoneyFeatures } from './moneyFeatures.js'

export const SHOP_FLAG = false

const LOCAL_SUPABASE = /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/|$)/

const warsawDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Warsaw', year: 'numeric', month: '2-digit', day: '2-digit' })
/** Today's Warsaw day, 'YYYY-MM-DD' (warsawToday in _shared/registration/dates.js). */
export const warsawDay = () => warsawDate.format(new Date())

/**
 * Is the shop live for this /api/event request? With the flag false only on the local test stack, as
 * shopLiveFor (moneyLive.js) answers the edge functions.
 * @param {Record<string, string|undefined>} env process.env
 * @param {string|null} offHeader the request's x-registration-money value
 */
export function shopLiveForApi(env, offHeader) {
  if (!moneyLiveForApi(env, offHeader)) return false
  if (SHOP_FLAG) return true
  return env?.REGISTRATION_MONEY_TEST === 'on' && LOCAL_SUPABASE.test(String(env?.VITE_SUPABASE_URL ?? '').trim()) && offHeader !== 'off'
}

/** rawForShop (shop.js): producer data only while live, `shopPickup` only while a shop product is on sale. */
export function withShop(raw, { live, today }) {
  const extras = (raw.extras ?? []).map(({ producer, ...x }) => ({
    ...x, shopEnabled: live && x.shopEnabled === true, ...(live && producer ? { producer } : {}),
  }))
  const onSale = raw.state !== 'closed' && extras.some((x) => x.shopEnabled && Boolean(x.orderUntil) && x.orderUntil >= today)
  return { ...raw, extras, shopPickup: onSale ? (raw.shopPickup ?? null) : null }
}

/**
 * registration_public's document as the public may see it now: without the money features or the shop
 * while they are off. /api/event serves it and the shop's link preview (api/event-page.js) asks it.
 */
export function publicEvent(data, env, offHeader) {
  const shown = moneyLiveForApi(env, offHeader) ? data : withoutMoneyFeatures(data)
  return withShop(shown, { live: shopLiveForApi(env, offHeader), today: warsawDay() })
}
