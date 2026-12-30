import { useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import Navbar from './Navbar.jsx'
import useSeo from '../hooks/useSeo.js'
import { callFunction } from '../lib/auth.js'

/**
 * The page an e-mail's „Wypisz się” opens (?u=<profile id>&t=<token>): one button switches that list
 * off, no login.
 * @param {{ fn: string, title: string, question: string, consequence: string, done: string, invalid: string }} p
 * `fn` is the edge function that takes { u, t }; the rest is what this list's page says.
 */
export default function UnsubscribePage({ fn, title, question, consequence, done, invalid }) {
  useSeo({ title, noindex: true })
  const [params] = useSearchParams()
  const u = params.get('u')
  const t = params.get('t')
  // 'ask' first, never on load: a mail scanner that opens the link must not unsubscribe anyone.
  // A mail client's own one-click button POSTs to the function directly (List-Unsubscribe-Post).
  const [state, setState] = useState(u && t ? 'ask' : 'invalid')
  const [error, setError] = useState(null)

  function unsubscribe() {
    setState('working')
    callFunction(fn, { u, t })
      .then(() => setState('done'))
      .catch((err) => {
        setError(err.message)
        setState(err.status === 400 ? 'invalid' : 'failed')
      })
  }

  return (
    <>
      <Navbar />
      <main id="main-content" className="min-h-screen flex items-center justify-center px-6">
        <div className="text-center max-w-md" aria-live="polite">
          {state === 'ask' && (
            <>
              <h1 className="font-display font-extrabold text-2xl md:text-3xl tracking-wider uppercase text-apex-text-bright mb-3">
                {question}
              </h1>
              <p className="text-apex-text mb-8">{consequence}</p>
              <button type="button" onClick={unsubscribe} className="whitespace-nowrap font-display font-bold text-sm tracking-widest uppercase px-6 py-3 bg-apex-yellow text-apex-ink hover:bg-apex-yellow-bright transition-all">
                Wypisz mnie
              </button>
            </>
          )}
          {state === 'working' && (
            <div className="space-y-3" aria-label="Wypisywanie">
              <div className="h-8 bg-apex-surface-2 animate-pulse mx-auto w-3/4" />
              <div className="h-4 bg-apex-surface-2 animate-pulse mx-auto w-2/3" />
            </div>
          )}
          {state === 'done' && (
            <>
              <h1 className="font-display font-extrabold text-2xl md:text-3xl tracking-wider uppercase text-apex-text-bright mb-3">
                Wypisano
              </h1>
              <p className="text-apex-text mb-8">{done}</p>
            </>
          )}
          {state === 'invalid' && (
            <>
              <h1 className="font-display font-extrabold text-2xl md:text-3xl tracking-wider uppercase text-apex-text-bright mb-3">
                Nieprawidłowy link
              </h1>
              <p className="text-apex-text mb-8">{invalid}</p>
            </>
          )}
          {state === 'failed' && (
            <>
              <h1 className="font-display font-extrabold text-2xl md:text-3xl tracking-wider uppercase text-apex-text-bright mb-3">
                Nie udało się
              </h1>
              <p className="text-apex-text mb-8">{error || 'Spróbuj ponownie za chwilę.'}</p>
            </>
          )}
          {(state === 'done' || state === 'invalid' || state === 'failed') && (
            <Link to="/profil/ustawienia" className="inline-block whitespace-nowrap font-display font-bold text-sm tracking-widest uppercase px-6 py-3 border-2 border-apex-border text-apex-text-bright hover:border-apex-yellow hover:text-apex-yellow transition-all">
              Ustawienia profilu
            </Link>
          )}
        </div>
      </main>
    </>
  )
}
