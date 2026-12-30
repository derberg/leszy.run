import { NO_SHIPPING, PICKUP_ASK, PICKUP_TITLE } from '@registration/shop.js'
import { linkCls } from './ui.js'

// Where an extras shop's goods are collected, and that nothing is shipped: the first thing on the shop's
// page (Sklep.jsx) and on the order's (ShopOrder.jsx).

/** The place, days and hours of the pickup (shopPage.js pickupView), worded once for the box and for the total. */
export function PickupDetails({ view }) {
  return (
    <div className="text-base leading-snug text-apex-text-bright [overflow-wrap:anywhere]" data-testid="pickup-details">
      <p>Odbiór: <strong>{view.place}</strong></p>
      <ul>{view.hours.map((h) => <li key={h}>{h}</li>)}</ul>
    </div>
  )
}

/** Whom to ask: { email, phone }, either may be null. */
export function ShopContact({ contact }) {
  if (!contact?.email && !contact?.phone) return <p className="text-base">Dane kontaktowe organizatora są na stronie zawodów.</p>
  return (
    <p className="text-base flex flex-wrap gap-x-3 [overflow-wrap:anywhere]" data-testid="shop-contact">
      {contact.email && <a href={`mailto:${contact.email}`} className={linkCls}>{contact.email}</a>}
      {contact.phone && <a href={`tel:${contact.phone.replaceAll(' ', '')}`} className={`${linkCls} whitespace-nowrap`}>{contact.phone}</a>}
    </p>
  )
}

/** `view` null: the club has no pickup place or hours now, so the box says to ask `contact`. */
export function PickupBox({ view, contact = null }) {
  return (
    <section aria-labelledby="shop-pickup" className="border-2 border-apex-yellow bg-apex-surface px-4 py-3 flex flex-col gap-1.5" data-testid="pickup-box">
      <h2 id="shop-pickup" className="font-display font-extrabold text-[28px] leading-none uppercase text-apex-text-bright">{PICKUP_TITLE}</h2>
      <p className="text-lg leading-snug font-bold text-apex-text-bright">{NO_SHIPPING}</p>
      {view
        ? <PickupDetails view={view} />
        : <><p className="text-base leading-snug text-apex-text-bright">{PICKUP_ASK}</p><ShopContact contact={contact} /></>}
    </section>
  )
}
