import { useEffect, useState } from 'react'
import useSeo from '../../hooks/useSeo.js'
import { callFunction } from '../../lib/auth.js'
import { formatPln } from '@registration/money.js'
import { giftValidUntilLabel } from '@registration/giftVouchers.js'
import { sectionTitle } from './fields.jsx'
import EntryActions from '../../components/registration/EntryActions.jsx'
import AcceptPrompt from '../../components/registration/AcceptPrompt.jsx'
import ActionMenu from '../../components/ActionMenu.jsx'
import { cardLinks, linksInHeader } from '../../lib/zapisyCard.js'

// „Moje zapisy”: the registration events the session bought an order for or is on an entry of,
// from my-registrations (upcoming first, then past). At the end of each person's line a „⋯” menu of
// the runner's own actions („Zmień konkurencję”, „Popraw dane”, „Przekaż pakiet”), and under it an
// open surcharge's „Zapłać” (EntryActions), where the server offers them.
//
// The card's links, „Zamówienie” (each order's page) and „Twój zapis(y)” (/zapisano, when an entry is
// confirmed), close every person's „⋯”, after that person's actions behind a divider (the links
// alone for a person with no action), so each person has exactly one „⋯”. Only a card with no person
// line (an order only) puts them in a „⋯” at the end of the header line.
//
// An entry somebody else made that waits for the viewer (`needsMyConsent`) comes first in its card, with
// „Zaakceptuj regulamin” (AcceptPrompt): the e-mailed link is never the only way.
//
// „Kupione vouchery” (my-registrations' `vouchers`): the gift vouchers the session paid for, in any
// status, active first; each with its code, „ważny do” and a link to its order page (PDF, texts).
// Hidden when there is none.

/** '2026-12-06' → '06.12.2026', no time zone involved. */
export function dayLabel(isoDate) {
  if (!isoDate) return null
  const [y, m, d] = isoDate.split('-')
  return `${d}.${m}.${y}`
}

function expiryLabel(iso) {
  if (!iso) return null
  return new Date(iso).toLocaleString('pl-PL', {
    timeZone: 'Europe/Warsaw', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit',
  })
}

function OrderBadge({ status, cancelled }) {
  if (cancelled) {
    return <span className="whitespace-nowrap px-1.5 py-0.5 text-[9px] font-mono border border-apex-border-bright text-apex-muted">ANULOWANE</span>
  }
  return status === 'paid'
    ? <span className="whitespace-nowrap px-1.5 py-0.5 text-[9px] font-mono border border-apex-green-dim text-apex-green bg-apex-green-bg">OPŁACONE</span>
    : <span className="whitespace-nowrap px-1.5 py-0.5 text-[9px] font-mono border border-apex-yellow-dim text-apex-yellow">DO ZAPŁATY</span>
}

function Skeleton() {
  return (
    <div className="space-y-3" aria-busy="true" data-testid="zapisy-loading">
      {[0, 1].map((i) => (
        <div key={i} className="border border-apex-border p-3 space-y-2">
          <div className="h-4 w-2/3 bg-apex-surface" />
          <div className="h-3 w-1/3 bg-apex-surface" />
          <div className="h-3 w-1/2 bg-apex-surface" />
        </div>
      ))}
    </div>
  )
}

function EventCard({ ev, today, onChanged }) {
  const past = ev.eventDate != null && ev.eventDate < today
  const links = cardLinks(ev)
  const inHeader = linksInHeader(ev)
  return (
    <article data-testid="zapisy-event" className="border border-apex-border border-l-2 hover:border-l-apex-yellow p-3 transition-colors">
      <div className="flex items-center gap-3 min-w-0">
        <span className={`font-mono text-[11px] font-semibold flex-shrink-0 ${past ? 'text-apex-muted' : 'text-apex-yellow'}`}>
          {dayLabel(ev.eventDate)}{ev.firstStartTime && !past ? ` · ${ev.firstStartTime}` : ''}
        </span>
        <a href={`/events/${ev.slug}`} className="flex-1 min-w-0 truncate font-display font-bold text-sm uppercase text-apex-text-bright no-underline hover:text-apex-yellow">
          {ev.eventName}
        </a>
        {inHeader && links.length > 0 && (
          <ActionMenu label={`Zgłoszenie: ${ev.eventName}`} items={links} size="sm" itemWeight="font-medium" testId="zapisy-card-menu" />
        )}
      </div>

      {ev.people.length > 0 && (
        <ul className="mt-2 space-y-1">
          {ev.people.map((p) => (
            <li key={p.id} className="text-xs min-w-0" data-testid="zapisy-person">
              <EntryActions entry={{ ...p, name: `${p.firstName} ${p.lastName}` }} slug={ev.slug} onChanged={onChanged}
                links={links}>
                {({ menu, details }) => (<>
                  <div className="flex items-center justify-between gap-2 min-w-0 min-h-7">
                    <div className="flex items-center gap-2 min-w-0">
                      <span className={`truncate ${p.mine ? 'text-apex-text-bright' : 'text-apex-text'}`}>
                        {p.firstName} {p.lastName}
                        {p.competition && <span className="text-apex-muted" data-testid="zapisy-competition"> · {p.competition}</span>}
                      </span>
                      {p.needsMyConsent && (
                        <span className="whitespace-nowrap flex-shrink-0 px-1.5 py-0.5 text-[9px] font-mono border border-apex-cyan text-apex-cyan-text" data-testid="zapisy-awaiting">
                          CZEKA NA AKCEPTACJĘ
                        </span>
                      )}
                      {p.status === 'pending_payment' && (
                        <span className="whitespace-nowrap flex-shrink-0 font-mono text-[9px] text-apex-muted">czeka na wpłatę</span>
                      )}
                    </div>
                    {menu}
                  </div>
                  {p.needsMyConsent && (
                    <div className="mt-1.5 mb-2 border border-apex-cyan bg-apex-surface p-3">
                      <AcceptPrompt registrationId={p.id} minor={p.asGuardian} name={`${p.firstName} ${p.lastName}`} />
                    </div>
                  )}
                  {details}
                </>)}
              </EntryActions>
            </li>
          ))}
        </ul>
      )}

      {ev.orders.length > 0 && (
        <ul className="mt-2 space-y-1">
          {ev.orders.map((o) => (
            <li key={o.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
              <OrderBadge status={o.status} cancelled={o.cancelled} />
              <span className="font-mono text-[11px] text-apex-text-bright whitespace-nowrap">{formatPln(o.total)}</span>
              {o.refunded > 0 && (
                <span className="font-mono text-[10px] text-apex-muted whitespace-nowrap" data-testid="zapisy-refunded">zwrot {formatPln(o.refunded)}</span>
              )}
              {o.status === 'pending' && o.expiresAt && (
                <span className="font-mono text-[10px] text-apex-muted whitespace-nowrap">do {expiryLabel(o.expiresAt)}</span>
              )}
            </li>
          ))}
        </ul>
      )}
    </article>
  )
}

const VOUCHER_STATUS_CLS = {
  aktywny: 'bg-apex-yellow text-apex-ink border border-apex-yellow',
  wykorzystany: 'border border-apex-cyan text-apex-cyan-text',
  'wygasły': 'border border-apex-border-bright text-apex-muted',
  'zwrócony': 'border border-apex-border-bright text-apex-muted',
  // A full refund of it is reserved or pending at dpay: the code does not work meanwhile.
  'zwrot w toku': 'border border-apex-border-bright text-apex-text-bright',
}

function VoucherRow({ v }) {
  const active = v.status === 'aktywny'
  return (
    <li data-testid="zapisy-voucher" className="border border-apex-border border-l-2 hover:border-l-apex-yellow p-3 transition-colors">
      <div className="flex items-center gap-3 min-w-0">
        <span className={`font-mono text-[11px] font-semibold flex-shrink-0 ${active ? 'text-apex-yellow' : 'text-apex-muted'}`}>
          {dayLabel(v.eventDate)}
        </span>
        <a href={`/events/${v.slug}`} className="flex-1 min-w-0 truncate font-display font-bold text-sm uppercase text-apex-text-bright no-underline hover:text-apex-yellow">
          {v.eventName}
        </a>
        <span data-testid="zapisy-voucher-status" className={`whitespace-nowrap flex-shrink-0 px-1.5 py-0.5 text-[9px] font-mono uppercase ${VOUCHER_STATUS_CLS[v.status] ?? VOUCHER_STATUS_CLS['wygasły']}`}>
          {v.status}
        </span>
      </div>
      <div className="mt-2 flex items-center justify-between gap-3 min-w-0 text-xs">
        <div className="min-w-0 flex flex-col gap-0.5">
          <span className="truncate text-apex-text">
            {v.competition}
            <span className="text-apex-muted whitespace-nowrap"> · ważny do {giftValidUntilLabel(v.validUntil)}</span>
          </span>
          <span className={`font-mono text-[13px] tracking-wider ${active ? 'text-apex-text-bright' : 'text-apex-muted'}`} data-testid="zapisy-voucher-code">
            {v.code}
          </span>
        </div>
        <a href={`/zamowienie/${v.orderId}`} className="whitespace-nowrap flex-shrink-0 px-2.5 py-1.5 border border-apex-border-mid text-apex-text-bright font-mono text-[11px] uppercase no-underline hover:border-apex-yellow hover:text-apex-yellow">
          Zamówienie
        </a>
      </div>
    </li>
  )
}

function VoucherSection({ vouchers }) {
  if (vouchers.length === 0) return null
  return (
    <div className="mt-8" data-testid="zapisy-vouchers">
      <div className={sectionTitle}>Kupione vouchery</div>
      <ul className="space-y-3">
        {vouchers.map((v) => <VoucherRow key={v.orderId} v={v} />)}
      </ul>
    </div>
  )
}

export default function Zapisy() {
  useSeo({ title: 'Moje zapisy — Leszy.run', path: '/profil/zapisy', noindex: true })
  const [state, setState] = useState({ status: 'loading', events: [], vouchers: [] })
  // Bumped after a change or an edit: the list is read again (the list stays on screen meanwhile).
  const [reads, setReads] = useState(0)

  useEffect(() => {
    let active = true
    callFunction('my-registrations', {})
      .then((r) => { if (active) setState({ status: 'ok', events: r.data ?? [], vouchers: r.vouchers ?? [] }) })
      .catch(() => { if (active) setState((s) => (s.status === 'ok' ? s : { status: 'error', events: [], vouchers: [] })) })
    return () => { active = false }
  }, [reads])

  // Warsaw calendar day, the same rule the function sorts by.
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/Warsaw' })

  return (
    <section>
      <div className={sectionTitle}>Moje zapisy</div>
      {state.status === 'loading' && <Skeleton />}
      {state.status === 'error' && (
        <p className="font-sans text-sm text-apex-red py-4">Nie udało się wczytać zapisów. Odśwież stronę.</p>
      )}
      {state.status === 'ok' && state.events.length === 0 && (
        <p className="font-sans text-sm text-apex-muted py-4" data-testid="zapisy-empty">
          Nie masz jeszcze zapisów na zawody.{' '}
          <a href="/kalendarz" className="whitespace-nowrap text-apex-yellow underline">Kalendarz biegów</a>
        </p>
      )}
      {state.status === 'ok' && state.events.length > 0 && (
        <div className="space-y-3" data-testid="zapisy-list">
          {state.events.map((ev) => <EventCard key={ev.eventId} ev={ev} today={today} onChanged={() => setReads((n) => n + 1)} />)}
        </div>
      )}
      {state.status === 'ok' && <VoucherSection vouchers={state.vouchers} />}
    </section>
  )
}
