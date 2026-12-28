import { useRef, useState } from 'react'
import { useLocation } from 'react-router-dom'
import { callFunction } from '../../lib/auth.js'
import {
  canRemind, consentTag, EDIT_EMAIL_LOCKED, editEmailLabel, editEmailSaved, editEmailTarget, hiddenNote, remindAriaLabel, remindError, remindLabel,
} from '../../lib/consentTag.js'
import AcceptPrompt from './AcceptPrompt.jsx'
import EditConsentEmail from './EditConsentEmail.jsx'
import MetaLine from './MetaLine.jsx'

// One registered person on RA5 (Zamowienie for a paid order, Zapisano for a free one) and RB4: the
// name, competition · group · start, and in a group the regulamin tag („✓ REGULAMIN” / „✓ OPIEKUN” /
// „CZEKA NA ZGODĘ” / „PODPISANY W BIURZE”). An added adult still awaiting gets „Wyślij
// przypomnienie →” in their row, and the row's name is in the button's accessible name
// (remind-consent: a new link, the old one stops working; 3 per registration per 24 h). After a
// send the control stays off for the page's life: a second click would spend another of the 3 and
// kill the link just sent. A page that unmounts this row and comes back (RB4's steps) holds that
// itself: `sent` and `onSent`. A 409 means the person accepted (or the link ended) meanwhile, so
// the page reads the people again. Above it a line says the person is not on the start list yet, and
// „Popraw adres e-mail” (where the server allows it, `canFixAddress`) opens the address field, which
// the confirmation e-mail's link (?popraw=<registration id>) opens at once.

const TAG_CLS = {
  accepted: 'border-apex-yellow-dim text-apex-yellow',
  guardian: 'border-apex-yellow-dim text-apex-yellow',
  awaiting: 'border-apex-cyan text-apex-cyan-text',
  office: 'border-apex-border-bright text-apex-text-bright',
}

function RemindConsent({ registrationId, name, onStale, sent: sentBefore = false, onSent }) {
  const [busy, setBusy] = useState(false)
  const [sentNow, setSentNow] = useState(false)
  const sent = sentBefore || sentNow
  const [error, setError] = useState(null)
  const inFlight = useRef(false)

  async function send() {
    if (inFlight.current || sent) return
    inFlight.current = true
    setBusy(true)
    setError(null)
    try {
      await callFunction('remind-consent', { registrationId })
      setSentNow(true)
      onSent?.(registrationId)
    } catch (err) {
      setError(remindError(err))
      if (err.status === 409) onStale?.()
    } finally {
      inFlight.current = false
      setBusy(false)
    }
  }

  return (
    <div className="flex flex-col gap-1">
      <button type="button" onClick={send} disabled={busy || sent} data-testid="remind-consent" aria-label={remindAriaLabel(name)}
        className="self-start whitespace-nowrap text-left text-base font-bold text-apex-yellow hover:text-apex-yellow-bright underline-offset-2 hover:underline disabled:opacity-50 disabled:no-underline disabled:cursor-default">
        {remindLabel()}
      </button>
      {/* Always in the tree, so its text is announced when it changes. */}
      <span className="text-sm text-apex-text-bright" role="status" aria-live="polite" data-testid="remind-status">
        {sent ? 'Przypomnienie wysłane.' : ''}
      </span>
      {error && <span className="text-sm text-apex-red" role="alert" data-testid="remind-error">{error}</span>}
    </div>
  )
}

function AwaitingConsent({ person, registrationId, name, onStale, reminded, onReminded }) {
  const targeted = editEmailTarget(useLocation().search) === registrationId
  const [open, setOpen] = useState(targeted && person.canFixAddress === true)
  // Kept here, not in the field: after the save the server may no longer offer the edit.
  const [saved, setSaved] = useState(null)
  return (
    <div className="flex flex-col gap-2 pt-2.5 mt-2.5 border-t border-apex-border">
      <p className="text-base text-apex-text" data-testid="hidden-note">{hiddenNote(person)}</p>
      {open && person.canFixAddress && (
        <EditConsentEmail registrationId={registrationId} name={name} onStale={onStale} onClose={() => setOpen(false)}
          onSaved={(r) => { setSaved(r); setOpen(false); onStale?.() }} />
      )}
      {!open && person.canFixAddress && (
        <button type="button" onClick={() => { setSaved(null); setOpen(true) }} data-testid="edit-consent-email-open"
          aria-label={`${editEmailLabel(person)}: ${name}`}
          className="self-start whitespace-nowrap text-left text-base font-bold text-apex-yellow hover:text-apex-yellow-bright underline-offset-2 hover:underline">
          {editEmailLabel(person)} →
        </button>
      )}
      {targeted && !person.canFixAddress && !saved && <p className="text-sm text-apex-text-bright" data-testid="edit-consent-email-locked">{EDIT_EMAIL_LOCKED}</p>}
      {/* Always in the tree, so its text is announced when it changes. */}
      <span className="text-sm text-apex-text-bright" role="status" aria-live="polite" data-testid="edit-consent-email-saved">
        {saved ? editEmailSaved(saved) : ''}
      </span>
      <RemindConsent registrationId={registrationId} name={name} onStale={onStale} sent={reminded} onSent={onReminded} />
    </div>
  )
}

/**
 * @param {{ person: { role?, consentState?, mine?, canFixAddress? }, registrationId?: string, name: string,
 *   meta: Array<string|null>, showTag: boolean, testId: string, onStale?: () => void,
 *   reminded?: boolean, onReminded?: (registrationId: string) => void, menu?: import('react').ReactNode,
 *   footer?: import('react').ReactNode }} p
 * `menu`: the runner's „⋯” at the right end of the name line (RA5, EntryActions); `footer`: what the
 * page adds under the person (RA5: an open surcharge, a pending transfer, the last change's result).
 */
export default function RegisteredPerson({ person, registrationId, name, meta, showTag, testId, onStale, reminded, onReminded, menu, footer }) {
  // The viewer's own entry waiting for them (`needsMyConsent`, AcceptPrompt) is theirs to accept, not to remind.
  const tag = showTag || person.needsMyConsent ? consentTag(person) : null
  return (
    <div className="border border-apex-border-mid bg-apex-surface p-3.5" data-testid={testId}>
      <div className="flex justify-between items-start gap-3">
        <span className="min-w-0 block text-lg font-bold text-apex-text-bright [overflow-wrap:anywhere]">{name}</span>
        {(tag || menu) && (
          <div className="shrink-0 flex items-center gap-2">
            {tag && (
              <span className={`mt-0.5 border px-1.5 py-0.5 font-mono text-xs uppercase whitespace-nowrap ${TAG_CLS[tag.kind]}`}
                data-testid="consent-tag" data-kind={tag.kind}>
                <span aria-hidden="true">{tag.label}</span>
                <span className="sr-only">{tag.srLabel}</span>
              </span>
            )}
            {menu}
          </div>
        )}
      </div>
      <MetaLine parts={meta} />
      {person.needsMyConsent && registrationId && (
        <div className="pt-2.5 mt-2.5 border-t border-apex-border">
          <AcceptPrompt registrationId={registrationId} minor={person.role === 'minor'} name={name} />
        </div>
      )}
      {tag && !person.needsMyConsent && canRemind(person) && registrationId && (
        <AwaitingConsent person={person} registrationId={registrationId} name={name} onStale={onStale} reminded={reminded} onReminded={onReminded} />
      )}
      {footer}
    </div>
  )
}
