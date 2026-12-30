import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { formatPln } from '@registration/money.js'
import { PICKUP_CHANGED, PICKUP_MISSING } from '@registration/shop.js'
import { CancelOrder, PayDeadline, usePayOrder } from '../../components/registration/OrderActions.jsx'
import PageTop from '../../components/registration/PageTop.jsx'
import { PickupBox, PickupDetails, ShopContact } from '../../components/registration/PickupBox.jsx'
import ShopWithdrawal from '../../components/registration/ShopWithdrawal.jsx'
import Tick from '../../components/registration/Tick.jsx'
import { primaryBtn, secondaryBtn, sectionCls } from '../../components/registration/ui.js'
import { endedAsksClub, orderPickup, shopEndedText, shopOrderItems, shopOrderState } from '../../lib/shopOrder.js'
import { shopOpen, shopPath } from '../../lib/shopPage.js'
import { eventPath } from './RegistrationEventPage.jsx'

// The order page (/zamowienie/:orderId) of an extras shop order (order-status kind 'shop'): extras bought
// without an entry, for pickup on site only. The pickup box comes first while the order waits for its
// payment and once it is paid. The buyer is no participant, so nothing here speaks of an entry.
//
// pending   → the pickup, „Opłać do …”, the products, „Zapłać”, „Anuluj zamówienie”; past the deadline,
//             before the expiry job ran, „Czas na wpłatę minął” without them. The club changed the pickup since the
//             buyer's tick: a new tick before „Zapłać” (pay-order refuses without it). It has none now: no „Zapłać”
// paid      → the pickup, the products (one refunded in full struck off, a part refund with the pieces
//             left, a withdrawn one with its date), „Odstąp od umowy tutaj”, the contact
// withdrawn → paid, and every product withdrawn from or refunded: no pickup, the club returns the money
// refunded  → every product given back: nothing to collect
// expired / cancelled → why, what became of a payment that came too late, and „Wróć do sklepiku” while the shop sells something

const headlineCls = 'font-display font-extrabold text-[32px] leading-none uppercase'

function Items({ items }) {
  return (
    <ul className="flex flex-col" data-testid="shop-order-items">
      {shopOrderItems(items).map((i) => {
        const name = <>{i.label} <span className="whitespace-nowrap">× {i.qty}</span></>
        const notes = [
          i.withdrawable && i.left < i.qty && `Do odbioru: ${i.left} szt.`,
          i.refundedLabel && `Zwrócono ${i.refundedLabel}`,
          i.withdrawnLabel && `Odstąpienie od umowy złożone ${i.withdrawnLabel}`,
        ].filter(Boolean)
        return (
          <li key={i.lineId} className="py-2 border-b border-apex-border flex flex-col gap-0.5" data-testid="shop-order-item">
            <div className={`flex justify-between gap-3 text-base ${i.gone ? '' : 'text-apex-text-bright'}`}>
              {i.gone ? <del className="min-w-0 [overflow-wrap:anywhere]">{name}</del> : <span className="min-w-0 [overflow-wrap:anywhere]">{name}</span>}
              <span className="font-mono whitespace-nowrap">{i.amountLabel}</span>
            </div>
            {notes.length > 0 && <span className="text-sm">{notes.join(' · ')}</span>}
          </li>
        )
      })}
    </ul>
  )
}

function Total({ label, grosze, testId }) {
  return (
    <div className="flex justify-between items-baseline gap-3 py-1 text-lg font-bold text-apex-text-bright">
      <span>{label}</span><span className="font-mono whitespace-nowrap" data-testid={testId}>{formatPln(grosze)}</span>
    </div>
  )
}

/** The products and what they cost; `refunded` is what came back of it. */
function Products({ order, refunded = 0 }) {
  return (
    <section aria-label="Produkty">
      <Items items={order.shop.items} />
      <Total label="Razem" grosze={order.total} testId="shop-order-total" />
      {refunded > 0 && <Total label="Zwrócono" grosze={refunded} testId="shop-order-refunded-total" />}
    </section>
  )
}

function Contact({ contact }) {
  return (
    <section className="flex flex-col gap-1.5">
      <h2 className={sectionCls}>Kontakt z organizatorem</h2>
      <ShopContact contact={contact} />
    </section>
  )
}

function Pending({ orderId, order, raw, polling, back, onAgain }) {
  const { pickup, pickupChanged, pickupRemoved } = order.shop
  const view = orderPickup(order.shop)
  // The pickup the tick was given for: another change while the page is open empties it.
  const [tickedFor, setTickedFor] = useState(null)
  const [missing, setMissing] = useState(false)
  const shown = JSON.stringify(pickup)
  const ticked = pickupChanged && tickedFor === shown
  // `closed` turns true on a page left open past the deadline, too.
  const { busy, message, code, closed: timeup, pay } = usePayOrder({
    orderId, order, raw, onAgain, tick: ticked ? { pickupOnly: true, shownPickup: pickup } : null,
  })
  // A refused „Zapłać” whose reason the page now shows itself: brought onto the screen instead of the message.
  const toldHere = (code === 'pickup_changed' && pickupChanged) || (code === 'pickup_missing' && pickupRemoved)
  const told = useRef(null)
  useEffect(() => { if (toldHere) told.current?.scrollIntoView({ block: 'nearest', behavior: 'instant' }) }, [toldHere, shown])

  const payOrAsk = () => {
    setMissing(pickupChanged && !ticked)
    if (!pickupChanged || ticked) pay()
  }
  return (
    <>
      <PickupBox view={view} contact={order.shop.contact} />
      <div className={`border p-[18px] flex flex-col gap-1 ${timeup ? 'border-apex-border-bright' : 'border-apex-cyan'}`}>
        {!timeup && <span className="font-mono text-xs uppercase text-apex-cyan-text">Do zapłaty · {formatPln(order.total)}</span>}
        <h1 className={`${headlineCls} text-apex-text-bright`}>{timeup ? 'Czas na wpłatę minął' : 'Zamówienie czeka na wpłatę'}</h1>
        {!timeup && <PayDeadline expiresAt={order.expiresAt} />}
      </div>
      <Products order={order} />
      {timeup && <p className="text-base">Tego zamówienia nie można już opłacić. Jeśli wpłata jest w drodze, sprawdź je ponownie za kilka minut.</p>}
      {!timeup && pickupRemoved && (
        <p ref={told} className="scroll-my-24 text-lg text-apex-text-bright" role="status" data-testid="order-no-pickup">{PICKUP_MISSING}</p>
      )}
      {!timeup && pickupChanged && (
        <section ref={told} aria-label="Zmiana odbioru" className="scroll-my-24 border-2 border-apex-yellow bg-apex-surface px-4 py-3.5 flex flex-col gap-3" data-testid="order-pickup-changed">
          <p className="text-lg font-bold text-apex-text-bright" role="status">{PICKUP_CHANGED}</p>
          <PickupDetails view={view} />
          <Tick id="order-pickup-tick" checked={ticked} error={missing ? 'Zaznacz, że odbierzesz zamówienie na miejscu.' : null}
            onChange={(on) => { setTickedFor(on ? shown : null); setMissing(false) }}>{view.tick}</Tick>
        </section>
      )}
      {!timeup && !pickupRemoved && (
        <>
          <button type="button" onClick={payOrAsk} disabled={busy} className={primaryBtn} data-testid="order-pay">{busy ? 'Chwileczkę…' : 'Zapłać'}</button>
          <p className="text-base">Zamówione sztuki trzymamy dla Ciebie do terminu wpłaty. Potem zamówienie wygaśnie.</p>
        </>
      )}
      {message && !toldHere && <p className="text-apex-red-text text-base [overflow-wrap:anywhere]" role="alert">{message}</p>}
      {polling
        ? <span className="font-mono text-xs uppercase text-apex-muted" data-testid="order-checking" aria-live="polite">Sprawdzamy płatność…</span>
        : <button type="button" onClick={onAgain} className={secondaryBtn} data-testid="order-recheck">Sprawdź ponownie</button>}
      {timeup ? back : <CancelOrder orderId={orderId} onDone={onAgain} copy={CANCEL_COPY} />}
    </>
  )
}

const CANCEL_COPY = {
  label: 'Anuluj zamówienie',
  question: 'Na pewno anulować zamówienie?',
  // Never that nothing was paid: a payment notice may be late.
  text: 'Zamówione sztuki wrócą do sprzedaży. Jeśli wpłata jest w drodze, zwrócimy ją w całości.',
}

/** In the pickup's place once every product was withdrawn from: the buyer must not come for them. */
function Withdrawn() {
  return (
    <div className="border-2 border-apex-yellow bg-apex-surface px-4 py-3 flex flex-col gap-1.5" data-testid="shop-order-withdrawn">
      <h2 className="font-display font-extrabold text-[28px] leading-none uppercase text-apex-text-bright">Nie ma nic do odbioru</h2>
      <p className="text-base leading-snug text-apex-text-bright">Odstąpienie od umowy jest złożone. Pieniądze zwraca organizator. Jeśli masz już produkty, zapytaj go, jak je oddać.</p>
    </div>
  )
}

function Paid({ orderId, order, raw, refunded, withdrawn, race, onAgain }) {
  const seller = raw?.club?.legalName ?? raw?.club?.name
  return (
    <>
      {withdrawn ? <Withdrawn /> : <PickupBox view={orderPickup(order.shop)} contact={order.shop.contact} />}
      <div className="bg-apex-yellow text-apex-ink p-[18px] flex flex-col gap-1">
        <span className="font-mono text-xs uppercase">Opłacone · {formatPln(order.total)}</span>
        <h1 className={headlineCls}>Zamówienie opłacone</h1>
        <span className="text-base font-semibold [overflow-wrap:anywhere]">{order.event.name}</span>
      </div>
      <Products order={order} refunded={refunded} />
      {seller && <p className="text-base [overflow-wrap:anywhere]" data-testid="shop-seller">Sprzedawca: {seller}</p>}
      <ShopWithdrawal orderId={orderId} order={order} onAgain={onAgain} />
      <Contact contact={order.shop.contact} />
      {race}
    </>
  )
}

function Returned({ order, refunded, race }) {
  return (
    <>
      <div className="border border-apex-border-bright p-[18px] flex flex-col gap-1" data-testid="shop-order-returned">
        <span className="font-mono text-xs uppercase text-apex-muted">Zwrot · {formatPln(refunded)}</span>
        <h1 className={`${headlineCls} text-apex-text-bright`}>Zamówienie zwrócone</h1>
        <p className="text-base">Organizator zwrócił całą wpłatę. Nie ma już nic do odbioru.</p>
      </div>
      <p className="text-base">Pieniądze wracają tą samą drogą, którą zostały wysłane, zwykle w ciągu kilku dni roboczych.</p>
      <Products order={order} refunded={refunded} />
      <Contact contact={order.shop.contact} />
      {race}
    </>
  )
}

function Ended({ order, back }) {
  return (
    <>
      <div className="border border-apex-border-bright p-[18px] flex flex-col gap-2">
        <h1 className={`${headlineCls} text-apex-text-bright`}>{order.status === 'expired' ? 'Zamówienie wygasło' : 'Zamówienie anulowane'}</h1>
        <p className="text-lg text-apex-text-bright">{shopEndedText(order)}</p>
      </div>
      {endedAsksClub(order) && <Contact contact={order.shop.contact} />}
      {back}
    </>
  )
}

const TEST_ID = { pending: 'pending', paid: 'paid', withdrawn: 'paid', refunded: 'refunded', expired: 'ended', cancelled: 'ended' }

/** @param {{ orderId: string, order: object, raw: object|null, polling: boolean, onAgain: () => void }} props */
export default function ShopOrder({ orderId, order, raw, polling, onAgain }) {
  const { state, refunded } = shopOrderState(order)
  const slug = raw?.slug ?? order.event.slug
  const race = slug ? <Link to={eventPath(slug)} className={secondaryBtn} data-testid="order-event-link">Strona zawodów</Link> : null
  // Until /api/event answers, the shop: its page says so itself when nothing is on sale.
  // An outline while a payment may still be on its way: a second purchase is not the next step then.
  const backCls = state === 'pending' ? secondaryBtn : `${primaryBtn} flex items-center justify-center`
  const back = slug && (!raw || shopOpen(raw))
    ? <Link to={shopPath(slug)} className={backCls} data-testid="shop-order-again">Wróć do sklepiku</Link>
    : race
  return (
    <div className="flex flex-col gap-4" data-testid={`shop-order-${TEST_ID[state]}`}>
      <PageTop back={slug ? { to: eventPath(slug), label: 'Zawody' } : null} right={order.event.name} />
      {state === 'pending' && <Pending orderId={orderId} order={order} raw={raw} polling={polling} back={back} onAgain={onAgain} />}
      {(state === 'paid' || state === 'withdrawn') && (
        <Paid orderId={orderId} order={order} raw={raw} refunded={refunded} withdrawn={state === 'withdrawn'} race={race} onAgain={onAgain} />
      )}
      {state === 'refunded' && <Returned order={order} refunded={refunded} race={race} />}
      {(state === 'expired' || state === 'cancelled') && <Ended order={order} back={back} />}
    </div>
  )
}
