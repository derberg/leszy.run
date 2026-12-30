// The organizer's event as the wizard should show it (P2-R25): after publish,
// a section with staged changes (registration_pending_changes.payload, each
// the validated snake_case value save-registration-section staged) shows the
// staged value, not the live one, so a step that remounts or reloads keeps
// editing what is staged. A section with nothing staged shows live values.
// Returns the input when nothing is staged; the input is never changed.
import { warsawToday } from '../../../supabase/functions/_shared/registration/dates.js'
import { SHOP_FIELDS } from '../../../supabase/functions/_shared/registration/shop.js'

const camelKey = (k) => k.replace(/_([a-z])/g, (_, c) => c.toUpperCase())
const camel = (obj) => Object.fromEntries(Object.entries(obj).map(([k, v]) => [camelKey(k), v]))

function basics(b) {
  const out = camel(b)
  if ('opens_at' in b) out.opensOn = b.opens_at ? warsawToday(new Date(b.opens_at)) : null
  if ('closes_at' in b) out.closesOn = b.closes_at ? warsawToday(new Date(Date.parse(b.closes_at) - 1)) : null
  return out
}

export function stagedEvent(event) {
  const payload = event?.pending?.payload
  if (!payload) return event
  const out = { ...event, settings: { ...event.settings } }

  if (payload.basics) Object.assign(out.settings, basics(payload.basics))
  if (payload.office) {
    const { hours, ...rest } = payload.office
    Object.assign(out.settings, camel(rest))
    if (hours) out.officeHours = hours.map((h) => ({ date: h.date, from: h.from, to: h.to, ...(h.note ? { note: h.note } : {}) }))
  }
  if (payload.competitions) {
    const v = payload.competitions
    if ('pricing_mode' in v) out.settings.pricingMode = v.pricing_mode
    // Staged tiers in the grid's order; a column the publish will create has no id yet, and the
    // items' `prices` name it `new:<index>`, as the section did.
    if (v.tiers) out.tiers = v.tiers.map((t, i) => ({ id: t.id ?? null, endsOn: t.ends_on ?? null, sortOrder: i }))
    if (v.items) {
      const live = new Map((event.competitions ?? []).map((c) => [c.categoryId, c]))
      out.competitions = v.items.map((i) => {
        const was = i.category_id ? live.get(i.category_id) : null
        const { price, hidden, ...rest } = camel(i)
        return {
          ...rest,
          categoryId: i.category_id ?? null,
          priceGrosze: price ?? null,
          taken: was?.taken ?? 0,
          // Places paid gift vouchers hold: never in the staged item, the live row's count.
          held: was?.held ?? 0,
          // Neither is in the staged item, and a team awaiting payment has taken 0: only inUse locks it.
          inUse: was?.inUse ?? false,
          legOrderEnabled: was?.legOrderEnabled ?? false,
          hiddenAt: hidden === true ? (was?.hiddenAt ?? 'staged') : hidden === false ? null : (was?.hiddenAt ?? null),
        }
      })
    }
  }
  if (payload.categories) {
    const v = payload.categories
    if ('age_reckoning' in v) out.settings.ageReckoning = v.age_reckoning
    if (v.age_groups) out.ageGroups = v.age_groups.map(camel)
    if (v.kids_groups) out.kidsGroups = v.kids_groups.map(camel)
  }
  if (payload.extras?.items) {
    // `sold` is the live variant's: a staged list cannot unlock what sold.
    const sold = new Map((event.extras ?? []).flatMap((x) => x.variants ?? []).map((v) => [v.id, v.sold ?? 0]))
    // A shop field the staged item lacks (an older client) is the live one's.
    const live = new Map((event.extras ?? []).map((x) => [x.id, x]))
    const shopFields = (x) => Object.fromEntries(Object.entries(SHOP_FIELDS).map(([key, column]) =>
      [key, (column in x ? x[column] : live.get(x.id)?.[key]) ?? (key === 'shopEnabled' ? false : null)]))
    out.extras = payload.extras.items.map((x) => ({
      id: x.id ?? null, name: x.name, description: x.description ?? null, imageUploadId: x.image_upload_id ?? null, price: x.price, orderUntil: x.order_until,
      categoryIds: x.category_ids ?? [],
      variants: (x.variants ?? []).map((v) => ({ id: v.id ?? null, label: v.label, stock: v.stock, sold: (v.id && sold.get(v.id)) || 0 })),
      ...shopFields(x),
    }))
  }
  if (payload.timing) Object.assign(out.settings, camel(payload.timing))
  if (payload.payments) Object.assign(out.settings, camel(payload.payments))
  if (payload.form) {
    if ('form_fields' in payload.form) out.settings.formFields = payload.form.form_fields
    // legOrderLive: what the staged value is compared with (legOrderToSend).
    const legs = payload.form.leg_order
    if (legs) {
      out.competitions = (out.competitions ?? []).map((c) => (c.categoryId in legs
        ? { ...c, legOrderLive: !!c.legOrderEnabled, legOrderEnabled: legs[c.categoryId] }
        : c))
    }
    if (payload.form.consents) {
      out.consents = [
        ...(event.consents ?? []).filter((k) => k.kind !== 'custom'),
        // `accepted` is the live consent's: a staged list cannot unlock it.
        ...payload.form.consents.map((k) => ({
          id: k.id ?? null, kind: 'custom', text: k.text, minorsOnly: k.minorsOnly === true,
          accepted: !!(k.id && (event.consents ?? []).some((l) => l.id === k.id && l.accepted)),
        })),
      ]
    }
  }
  return out
}
