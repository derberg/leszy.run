import { useEffect, useState } from 'react'
import { Link, useLocation, useParams } from 'react-router-dom'
import useSeo from '../../hooks/useSeo.js'
import { callFunction } from '../../lib/auth.js'
import { eventPageModel } from '../../lib/eventPageModel.js'
import PageTop from '../../components/registration/PageTop.jsx'
import DoneActions from '../../components/registration/DoneActions.jsx'
import MarketingConsentCard from '../../components/MarketingConsentCard.jsx'
import RegisteredPerson from '../../components/registration/RegisteredPerson.jsx'
import { doneHeadline, orderPeople, personGroupLabel, showsConsentTags } from '../../lib/consentTag.js'
import { captainTeamPath } from '../../lib/teamPage.js'
import { linkCls } from '../../components/registration/ui.js'
import EntryActions from '../../components/registration/EntryActions.jsx'
import RegistrationShell from './RegistrationShell.jsx'
import { eventPath } from './RegistrationEventPage.jsx'

// RA5 (free events): the session's own confirmed registrations for this event,
// from my-event-registrations — never from the address bar, which carries no
// person. No bib anywhere (spec §2: bibs are never shown to runners). Actions:
// „Dodaj do kalendarza” and „Napisz do organizatora” (the event's contact
// address, never a person's). In a group each person carries the regulamin tag
// („✓ REGULAMIN” / „✓ OPIEKUN” / „CZEKA NA ZGODĘ”), and an added adult who has not
// accepted gets „Wyślij przypomnienie do <imię> →”. A row the server lets the session hand on
// (its own adult entry, a team's as captain, transfers on and today ≤ the organizer's last day;
// Plan 7 ruling 3) offers „Przekaż pakiet” to RA6, and shows „Czeka na <adres>” while an invite is
// open. A child's row never does. With it, the runner's own „Zmień konkurencję” / „Popraw dane”
// where the server offers them (`actions`, selfService.js); all three sit behind the „⋯” at the end
// of the name line, and an open surcharge's „Zapłać” under the person (EntryActions); after a
// change the rows are read again.

function Done({ raw }) {
  const model = eventPageModel(raw)
  const { search } = useLocation()
  const [state, setState] = useState({ status: 'loading', rows: [] })
  // Bumped when a reminder answers 409 (the person accepted meanwhile): the rows are read again.
  const [reads, setReads] = useState(0)

  useEffect(() => {
    let active = true
    callFunction('my-event-registrations', { slug: raw.slug })
      .then((r) => { if (active) setState({ status: 'ok', rows: r.data ?? [] }) })
      .catch((err) => { if (active) setState((s) => (s.status === 'ok' ? s : { status: err.status === 401 ? 'anon' : 'error', rows: [] })) })
    return () => { active = false }
  }, [raw.slug, reads])

  const loginHref = `/login?from=${encodeURIComponent(`/events/${raw.slug}/zapisano${search}`)}`

  if (state.status === 'loading') {
    return <div className="flex flex-col gap-4" aria-busy="true"><div className="h-28 bg-apex-surface" /><div className="h-16 bg-apex-surface" /></div>
  }
  if (state.status !== 'ok' || state.rows.length === 0) {
    return (
      <div className="flex flex-col gap-4" data-testid="done-empty">
        <PageTop back={{ to: eventPath(raw.slug), label: 'Zawody' }} right={model.title} />
        <p className="text-lg text-apex-text-bright">
          {state.status === 'anon' ? 'Zaloguj się, żeby zobaczyć swój zapis.'
            : state.status === 'error' ? 'Nie udało się wczytać zapisu. Odśwież stronę.'
              : 'Nie masz zapisu na te zawody.'}
        </p>
        {state.status === 'anon' && <Link to={loginHref} className={linkCls}>Zaloguj się</Link>}
      </div>
    )
  }

  const rows = orderPeople(state.rows)
  const first = rows[0]
  const tags = showsConsentTags(rows)
  const teamName = rows.find((r) => r.teamName)?.teamName ?? null

  return (
    <div className="flex flex-col gap-4" data-testid="done">
      <PageTop right="KROK 3/3" />
      <div className="bg-apex-yellow text-apex-ink p-[18px] flex flex-col gap-1">
        <span className="font-mono text-xs uppercase">Zapis potwierdzony</span>
        <span className="font-display font-extrabold text-4xl leading-none uppercase">{doneHeadline(rows)}</span>
        <span className="text-base font-semibold">{[model.title, model.dateLabel?.split(' · ')[0]].filter(Boolean).join(' · ')}</span>
      </div>
      {teamName && <p className="text-lg text-apex-text-bright" data-testid="done-team">Drużyna: <strong className="[overflow-wrap:anywhere]">{teamName}</strong></p>}
      {rows.map((r) => (
        <EntryActions key={r.id} entry={{ ...r, name: `${r.firstName} ${r.lastName}` }} slug={raw.slug}
          onChanged={() => setReads((n) => n + 1)} variant="card">
          {({ menu, details }) => (
            <RegisteredPerson person={r} registrationId={r.id} name={`${r.firstName} ${r.lastName}`} showTag={tags}
              onStale={() => setReads((n) => n + 1)} testId="done-person" menu={menu} footer={details}
              meta={[r.competition, personGroupLabel(r), r.startTime ? `start ${r.startTime}` : null]} />
          )}
        </EntryActions>
      ))}
      <DoneActions model={model} raw={raw} eventHref={eventPath(raw.slug)} teamHref={captainTeamPath(raw.slug, rows)}
        first={{ uid: first.id, name: `${first.firstName} ${first.lastName}`, competition: first.competition, startTime: first.startTime }} />
      <MarketingConsentCard source="registration" />
    </div>
  )
}

function Seo({ raw }) {
  useSeo({ title: `Zapisano — ${raw.name}`, path: eventPath(raw.slug), noindex: true })
  return null
}

export default function Zapisano() {
  const { slug } = useParams()
  return (
    <RegistrationShell slug={slug}>
      {(raw) => <><Seo raw={raw} /><Done raw={raw} /></>}
    </RegistrationShell>
  )
}
