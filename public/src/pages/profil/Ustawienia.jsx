import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import useSeo from '../../hooks/useSeo.js'
import { useProfil } from './context.js'
import useClub from '../../hooks/useClub.js'
import { manageMember } from '../../lib/clubs.js'
import DangerZone from './DangerZone.jsx'
import MarketingConsentText, { MarketingConsentLabel } from '../../components/MarketingConsentText.jsx'
import { consentErrorMessage, decideMarketingConsent, getMarketingConsent } from '../../lib/marketingConsent.js'
import { PUBLIC_CLUB_PAGE_SHIPPED } from '../../lib/clubPage.js'
import {
  sectionTitle,
  EditableField,
  EditablePhoneField,
  VOIVODESHIP_OPTIONS,
  GENDER_LABELS,
} from './fields.jsx'

function Row({ label, children }) {
  return (
    <div>
      <div className="text-[9px] font-mono text-apex-muted mb-0.5">{label}</div>
      {children}
    </div>
  )
}

// The marketing consent is a log of its own, not a profile field, so it is read and saved apart from
// handleSave. The box shows the new answer while it is being saved and springs back when that fails.
// While saving it is dimmed, not disabled: a disabled box would drop the keyboard focus.
function MarketingConsentSetting() {
  const [granted, setGranted] = useState(null) // null until the state is read
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState(null)

  useEffect(() => {
    let active = true
    getMarketingConsent()
      .then((status) => { if (active) setGranted(status === 'granted') })
      .catch(() => { if (active) setError('Nie udało się odczytać zgody. Odśwież stronę.') })
    return () => { active = false }
  }, [])

  async function change(next) {
    if (saving) return
    setSaving(true)
    setError(null)
    setGranted(next)
    try {
      const status = await decideMarketingConsent(next ? 'granted' : 'withdrawn', 'settings')
      setGranted(status === 'granted')
    } catch (err) {
      setGranted(!next)
      setError(consentErrorMessage(err))
    } finally {
      setSaving(false)
    }
  }

  return (
    <div data-testid="marketing-consent-setting" aria-busy={saving}
      className={`flex items-start gap-2 mb-3 ${saving ? 'opacity-50 pointer-events-none' : ''}`}>
      <input
        id="marketing-consent"
        type="checkbox"
        checked={!!granted}
        disabled={granted === null}
        onChange={(e) => change(e.target.checked)}
        aria-describedby="marketing-consent-text"
        className="mt-0.5 accent-apex-yellow"
      />
      <div className="space-y-1">
        <label htmlFor="marketing-consent" className="block font-sans text-xs text-apex-text cursor-pointer"><MarketingConsentLabel /></label>
        <MarketingConsentText id="marketing-consent-text" size="text-xs" />
        {error && <p role="alert" className="text-apex-red-text font-sans text-xs">{error}</p>}
      </div>
    </div>
  )
}

export default function Ustawienia() {
  useSeo({ title: 'Ustawienia — Leszy.run', path: '/profil/ustawienia', noindex: true })

  const { profile, handleSave } = useProfil()
  const { club, me, reload: reloadClub } = useClub()
  const [visBusy, setVisBusy] = useState(false)
  const [visError, setVisError] = useState(null)
  const [prefError, setPrefError] = useState(null)

  // handleSave throws now, so a checkbox that fires it must catch — otherwise a
  // rejected save is an unhandled rejection and the box silently springs back.
  async function savePref(field, value) {
    setPrefError(null)
    try {
      await handleSave(field, value)
    } catch (err) {
      setPrefError(err.message || 'Nie udało się zapisać ustawienia.')
    }
  }

  const privacy = profile?.privacy_settings ?? {}
  const savePrivacy = (patch) => savePref('privacy_settings', { ...privacy, ...patch })

  async function toggleHiddenPublic(checked) {
    if (!club) return
    setVisBusy(true)
    setVisError(null)
    try {
      await manageMember(club.id, 'set-visibility', { hidden_public: checked })
      await reloadClub()
    } catch (err) {
      setVisError(err.message)
    } finally {
      setVisBusy(false)
    }
  }

  return (
    <div className="max-w-md space-y-10">
      {/* Dane osobowe */}
      <section>
        <div className={sectionTitle}>Dane osobowe</div>
        <div className="space-y-3">
          <Row label="Imię i nazwisko">
            <EditableField fieldKey="display_name" value={profile?.display_name} onSave={handleSave} />
          </Row>
          <Row label="Pseudonim (na publicznej stronie klubu)">
            <EditableField fieldKey="nickname" value={profile?.nickname} onSave={handleSave} />
          </Row>
          <Row label="Klub">
            <div className="flex items-center gap-2">
              <span className="font-sans text-sm text-apex-text">
                {profile?.club || <span className="text-apex-muted italic">brak klubu</span>}
              </span>
              <Link
                to="/profil/klub"
                data-testid="link-manage-club"
                className="font-mono text-[10px] text-apex-yellow hover:underline"
              >
                Zarządzaj klubem
              </Link>
            </div>
          </Row>
          <Row label="Płeć">
            <EditableField
              fieldKey="gender"
              value={profile?.gender}
              displayValue={GENDER_LABELS[profile?.gender]}
              onSave={handleSave}
              options={[
                { value: 'M', label: 'Mężczyzna' },
                { value: 'F', label: 'Kobieta' },
                { value: 'X', label: 'Inna' },
              ]}
            />
          </Row>
          <Row label="Data urodzenia">
            <EditableField fieldKey="date_of_birth" value={profile?.date_of_birth} onSave={handleSave} type="date" />
          </Row>
          <Row label="Telefon">
            <EditablePhoneField value={profile?.phone} onSave={handleSave} />
          </Row>
          <Row label="Miejscowość">
            <EditableField fieldKey="city" value={profile?.city} onSave={handleSave} />
          </Row>
          <Row label="Województwo">
            <EditableField
              fieldKey="voivodeship"
              value={profile?.voivodeship}
              onSave={handleSave}
              options={VOIVODESHIP_OPTIONS}
            />
          </Row>
        </div>
      </section>

      {/* Powiadomienia i prywatność */}
      <section>
        <div className={sectionTitle}>Powiadomienia i prywatność</div>
        <label className="flex items-start gap-2 cursor-pointer mb-3">
          <input
            data-testid="toggle-weekly-digest"
            type="checkbox"
            checked={!!profile?.weekly_digest}
            onChange={(e) => savePref('weekly_digest', e.target.checked)}
            className="mt-0.5 accent-apex-yellow"
          />
          <span className="font-sans text-xs text-apex-text">
            Cotygodniowe podsumowanie e-mailem
            <span className="block text-[10px] text-apex-muted">W poniedziałek, gdy w obserwowanych biegach ruszą zapisy albo zbliża się ich koniec.</span>
          </span>
        </label>
        <MarketingConsentSetting />
        <label className="flex items-start gap-2 cursor-pointer">
          <input
            data-testid="toggle-club-visibility"
            type="checkbox"
            checked={(profile?.privacy_settings?.favorites ?? true) !== false}
            onChange={(e) => savePrivacy({ favorites: e.target.checked })}
            className="mt-0.5 accent-apex-yellow"
          />
          <span className="font-sans text-xs text-apex-text">
            Pokazuj klubowiczom co obserwuję
            <span className="block text-[10px] text-apex-muted">Członkowie Twojego klubu widzą, które biegi obserwujesz.</span>
          </span>
        </label>
        <div className="mt-4 mb-1 font-display font-bold text-[10px] tracking-widest uppercase text-apex-muted">
          Profil publiczny (leszy.run/u/{profile?.username || '…'})
        </div>
        <label className="flex items-start gap-2 cursor-pointer">
          <input
            data-testid="toggle-public-display-name"
            type="checkbox"
            checked={(privacy.display_name ?? true) !== false}
            onChange={(e) => savePrivacy({ display_name: e.target.checked })}
            className="mt-0.5 accent-apex-yellow"
          />
          <span className="font-sans text-xs text-apex-text">
            Pokazuj imię i nazwisko
            <span className="block text-[10px] text-apex-muted">Gdy wyłączone, na profilu publicznym zostaje sama nazwa użytkownika.</span>
          </span>
        </label>
        <label className="flex items-start gap-2 cursor-pointer mt-3">
          <input
            data-testid="toggle-public-club"
            type="checkbox"
            checked={(privacy.club ?? true) !== false}
            onChange={(e) => savePrivacy({ club: e.target.checked })}
            className="mt-0.5 accent-apex-yellow"
          />
          <span className="font-sans text-xs text-apex-text">
            Pokazuj mój klub
          </span>
        </label>
        <label className="flex items-start gap-2 cursor-pointer mt-3">
          <input
            data-testid="toggle-public-bio"
            type="checkbox"
            checked={(privacy.bio ?? true) !== false}
            onChange={(e) => savePrivacy({ bio: e.target.checked })}
            className="mt-0.5 accent-apex-yellow"
          />
          <span className="font-sans text-xs text-apex-text">
            Pokazuj opis o mnie
          </span>
        </label>
        {/* Both decide only what the parked public club page shows. */}
        {PUBLIC_CLUB_PAGE_SHIPPED && (
          <>
            <label className="flex items-start gap-2 cursor-pointer mt-3">
              <input
                data-testid="toggle-club-nickname"
                type="checkbox"
                checked={profile?.privacy_settings?.club_public_name === 'nickname'}
                onChange={(e) => savePrivacy({ club_public_name: e.target.checked ? 'nickname' : 'display' })}
                className="mt-0.5 accent-apex-yellow"
              />
              <span className="font-sans text-xs text-apex-text">
                Na publicznej stronie klubu pokazuj tylko pseudonim
                <span className="block text-[10px] text-apex-muted">Zamiast Twojego imienia i nazwiska.</span>
              </span>
            </label>
            {club && (
              <label className="flex items-start gap-2 cursor-pointer mt-3">
                <input
                  data-testid="toggle-hidden-public"
                  type="checkbox"
                  checked={!!me?.hidden_public}
                  disabled={visBusy}
                  onChange={(e) => toggleHiddenPublic(e.target.checked)}
                  className="mt-0.5 accent-apex-yellow"
                />
                <span className="font-sans text-xs text-apex-text">
                  Nie pokazuj mnie na publicznej stronie klubu
                  <span className="block text-[10px] text-apex-muted">Twój wpis zniknie z listy członków na publicznej stronie klubu.</span>
                </span>
              </label>
            )}
          </>
        )}
        {visError && <p className="text-apex-red font-sans text-xs mt-2">{visError}</p>}
        {prefError && <p data-testid="pref-error" className="text-apex-red font-sans text-xs mt-2">{prefError}</p>}
      </section>

      {/* Twoje dane i konto */}
      <section>
        <div className={sectionTitle}>Twoje dane i konto</div>
        <DangerZone />
      </section>
    </div>
  )
}
