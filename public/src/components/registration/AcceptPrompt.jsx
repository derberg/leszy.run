import { Link } from 'react-router-dom'
import { acceptLabel, acceptNote, acceptPath } from '../../lib/consentTag.js'
import { primaryBtn } from './ui.js'

// An entry somebody else made that waits for the signed-in person („needsMyConsent”): what it waits
// for and the button to /zgoda?zapis=<id>, which needs no e-mailed link. On „Moje zapisy”, RA5 and
// the event page.

/** @param {{ registrationId: string, minor?: boolean, name: string }} p */
export default function AcceptPrompt({ registrationId, minor = false, name }) {
  return (
    <div className="flex flex-col gap-2.5" data-testid="accept-prompt">
      <p className="text-base leading-snug text-apex-text">{acceptNote({ minor })}</p>
      <Link to={acceptPath(registrationId)} aria-label={`${acceptLabel({ minor })}: ${name}`} data-testid="accept-link"
        className={`${primaryBtn} flex items-center justify-center text-center whitespace-nowrap no-underline sm:w-auto sm:self-start sm:px-8`}>
        {acceptLabel({ minor })}
      </Link>
    </div>
  )
}
