import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { slugify } from '@registration/slug.js'
import { validateSection } from '@registration/sections.js'
import { giftVoucherWarnings } from '@registration/giftVouchers.js'
import TownSearch from '../../../../components/registration/TownSearch.jsx'
import EmailInput from '../../../../components/registration/EmailInput.jsx'
import { findAddressPin } from '../../../../lib/townSearch.js'
import { uploadDocument, uploadPoster } from '../../../../lib/organizer.js'
import { resizePoster } from '../../../../lib/resizePoster.js'
import { publicFileUrl } from '../../../../lib/registrationFiles.js'
import { btnGhost, errorClass, fieldInput, fieldLabel } from '../../settingsUi.js'
import { FieldError, GiftVoucherNotes, InfoTip, MonoHint, sectionErrors } from '../wizardUi.jsx'

const DraggableMap = lazy(() => import('../../../../components/DraggableMap.jsx'))

const REGULAMIN_MAX = 10 * 1024 * 1024
const POSTER_MAX = 15 * 1024 * 1024
const DESCRIPTION_MAX = 5000
const DONATION_TIP = 'Przy zapisie zawodnik może dopłacić do opłaty startowej dowolną kwotę na cel zbiórki. Dopłata trafia do organizatora razem z opłatą startową.'

function initialForm(s) {
  return {
    name: s.name ?? '',
    slug: s.slug ?? '',
    eventDate: s.eventDate ?? '',
    firstStartTime: s.firstStartTime ? s.firstStartTime.slice(0, 5) : '',
    opensOn: s.opensOn ?? '',
    closesOn: s.closesOn ?? '',
    townLabel: s.townLabel ?? '',
    townArea: s.townArea ?? '',
    placeDetails: s.placeDetails ?? '',
    lat: s.lat == null ? null : Number(s.lat),
    lng: s.lng == null ? null : Number(s.lng),
    isCharity: !!s.isCharity,
    charityGoal: s.charityGoal ?? '',
    charityUrl: s.charityUrl ?? '',
    charityPercent: s.charityPercent == null ? '' : String(s.charityPercent),
    description: s.description ?? '',
    websiteUrl: s.websiteUrl ?? '',
    donationsEnabled: !!s.donationsEnabled,
    regulaminKind: s.regulaminKind ?? 'pdf',
    regulaminUrl: s.regulaminUrl ?? '',
    regulaminUploadId: s.regulaminUploadId ?? null,
    posterUploadId: s.posterUploadId ?? null,
    // Typed by the organizer, never prefilled from anyone's profile (P2-R19).
    contactEmail: s.contactEmail ?? '',
    contactPhone: s.contactPhone ?? '',
  }
}

const orNull = (v) => (v === '' ? null : v)

// The whole basics section as save-registration-section takes it. The slug
// goes only when it differs from the stored one and is not the one the
// server just refused as taken: save_registration_section applies the
// section in one transaction, so a refused slug would hold back every other
// basics field with it. The registration window goes only as a pair.
function basicsValue(f, { state, savedSlug, refusedSlug }) {
  const value = {
    name: f.name,
    eventDate: orNull(f.eventDate),
    firstStartTime: orNull(f.firstStartTime),
    townLabel: orNull(f.townLabel),
    townArea: orNull(f.townArea),
    placeDetails: orNull(f.placeDetails),
    lat: f.lat,
    lng: f.lng,
    isCharity: f.isCharity,
    charityGoal: orNull(f.charityGoal),
    charityUrl: orNull(f.charityUrl.trim()),
    charityPercent: f.charityPercent.trim() === '' ? null : Number(f.charityPercent),
    description: orNull(f.description),
    websiteUrl: orNull(f.websiteUrl.trim()),
    donationsEnabled: f.donationsEnabled,
    regulaminKind: f.regulaminKind,
    regulaminUrl: orNull(f.regulaminUrl),
    regulaminUploadId: f.regulaminUploadId,
    posterUploadId: f.posterUploadId,
    contactEmail: orNull(f.contactEmail.trim()),
    contactPhone: orNull(f.contactPhone.trim()),
  }
  if (state === 'draft' && f.slug !== savedSlug && f.slug !== refusedSlug) value.slug = f.slug
  if (!!f.opensOn === !!f.closesOn) {
    value.opensOn = orNull(f.opensOn)
    value.closesOn = orNull(f.closesOn)
  }
  return value
}

const kb = (bytes) => `${Math.max(1, Math.round(bytes / 1024))} KB`

function readDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const r = new FileReader()
    r.onload = () => resolve(r.result)
    r.onerror = () => reject(new Error('Nie udało się odczytać pliku.'))
    r.readAsDataURL(blob)
  })
}

function FilePick({ label, accept, onFile, disabled, testId }) {
  const input = useRef(null)
  return (
    <>
      <button type="button" className={btnGhost} disabled={disabled} onClick={() => input.current?.click()}>{label}</button>
      <input ref={input} type="file" accept={accept} className="hidden" data-testid={testId}
        onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) onFile(f) }} />
    </>
  )
}

export default function Podstawy({ event, liveEvent, queue, saveState, readOnly, reload, reportInvalid }) {
  const settings = event.settings
  // The club's public contact from its Ustawienia (get-registration-event).
  const club = event.clubContact ?? {}
  const [form, setForm] = useState(() => initialForm(settings))
  const formRef = useRef(form) // the latest form, for writes that finish after an await
  const [localErrors, setLocalErrors] = useState({})
  const [uploading, setUploading] = useState(null) // 'regulamin' | 'poster'
  const [uploadError, setUploadError] = useState({})
  const errors = { ...sectionErrors(saveState, 'basics'), ...localErrors }
  const isDraft = settings.state === 'draft'
  const uploads = new Map((event.uploads ?? []).map((u) => [u.id, u]))
  // Active gift vouchers (owner/admin): a date or close that differs from the live one is warned about.
  const live = (liveEvent ?? event).settings
  const giftNotes = (field, edited, was) => (!isDraft && edited !== (was ?? '')
    ? giftVoucherWarnings([{ field }], event.giftVoucherHolds) : [])

  // Input that does not validate yet keeps the organizer on this step (P2-R27).
  useEffect(() => {
    reportInvalid?.('basics', Object.keys(localErrors).length ? localErrors : null)
  }, [localErrors, reportInvalid])
  useEffect(() => () => reportInvalid?.('basics', null), [reportInvalid])

  // A slug the server refused (taken) or the shape check refuses: shown under
  // the field until it changes, and left out of the saves meanwhile.
  const refusedRef = useRef(null) // { slug, message }

  // The town search pins the town's centre. The address in „Szczegóły miejsca”
  // moves the pin to the venue when Nominatim finds it on that street of that
  // town; otherwise the pin stays where it was.
  const pinnedFor = useRef(`${settings.townLabel ?? ''}|${settings.placeDetails ?? ''}`)
  async function pinAddress(f) {
    const key = `${f.townLabel}|${f.placeDetails}`
    if (readOnly || !f.townLabel || !f.placeDetails.trim() || key === pinnedFor.current) return
    pinnedFor.current = key
    let pin = null
    try { pin = await findAddressPin(f.placeDetails, f.townLabel) } catch { return }
    const now = formRef.current
    if (!pin || `${now.townLabel}|${now.placeDetails}` !== key) return
    apply({ ...now, lat: pin.lat, lng: pin.lng })
  }

  function pickTown(c, { rest }) {
    const f = formRef.current
    const details = !rest || f.placeDetails.includes(rest)
      ? f.placeDetails
      : [f.placeDetails.trim(), rest].filter(Boolean).join('\n')
    const next = { ...f, townLabel: c.label, townArea: c.area || '', lat: c.lat, lng: c.lng, placeDetails: details }
    apply(next)
    pinnedFor.current = ''
    pinAddress(next)
  }

  function apply(next) {
    formRef.current = next
    setForm(next)
    const ctx = { state: settings.state }
    const refused = refusedRef.current?.slug === next.slug ? refusedRef.current : null
    let value = basicsValue(next, { state: settings.state, savedSlug: settings.slug, refusedSlug: refused?.slug })
    let result = validateSection('basics', value, ctx)
    let slugError = refused?.message ?? null
    if (!result.ok && result.errors.slug && 'slug' in value) {
      slugError = result.errors.slug
      const { slug: _dropped, ...rest } = value
      value = rest
      result = validateSection('basics', value, ctx)
    }
    // An address still being typed waits; everything else saves meanwhile.
    const typing = {}
    for (const field of ['contactEmail', 'contactPhone', 'charityUrl', 'charityPercent', 'websiteUrl']) {
      if (result.ok || !result.errors[field]) continue
      typing[field] = result.errors[field]
      const { [field]: _dropped, ...rest } = value
      value = rest
      result = validateSection('basics', value, ctx)
    }
    setLocalErrors({
      ...(result.ok ? {} : result.errors),
      ...(slugError ? { slug: slugError } : {}),
      ...typing,
    })
    if (result.ok) queue('basics', value)
  }

  // The server refused the slug: save everything else without it.
  const serverSlugError = saveState.error?.section === 'basics' ? saveState.error.fields?.slug : null
  useEffect(() => {
    if (!serverSlugError || formRef.current.slug === settings.slug) return
    refusedRef.current = { slug: formRef.current.slug, message: serverSlugError }
    apply(formRef.current)
  }, [serverSlugError]) // eslint-disable-line react-hooks/exhaustive-deps

  const set = (field) => (e) => {
    const v = e?.target ? (e.target.type === 'checkbox' ? e.target.checked : e.target.value) : e
    const prev = formRef.current
    const next = { ...prev, [field]: v }
    // The address follows the name until someone edits it.
    if (field === 'name' && isDraft && prev.slug === slugify(prev.name)) next.slug = slugify(v)
    apply(next)
  }

  async function onRegulamin(file) {
    setUploadError({})
    if (file.size > REGULAMIN_MAX || !/\.pdf$/i.test(file.name)) {
      setUploadError({ regulamin: 'Regulamin musi być plikiem PDF do 10 MB.' })
      return
    }
    setUploading('regulamin')
    try {
      const { uploadId } = await uploadDocument(settings.eventId, 'regulamin', file)
      apply({ ...formRef.current, regulaminKind: 'pdf', regulaminUploadId: uploadId })
      reload()
    } catch (err) {
      setUploadError({ regulamin: err.message })
    } finally {
      setUploading(null)
    }
  }

  async function onPoster(file) {
    setUploadError({})
    if (file.size > POSTER_MAX) {
      setUploadError({ poster: 'Plakat może mieć najwyżej 15 MB.' })
      return
    }
    setUploading('poster')
    try {
      const jpeg = await resizePoster(file)
      const { uploadId } = await uploadPoster(settings.eventId, await readDataUrl(jpeg), file.name)
      apply({ ...formRef.current, posterUploadId: uploadId })
      reload()
    } catch (err) {
      setUploadError({ poster: err.message })
    } finally {
      setUploading(null)
    }
  }

  const regulamin = form.regulaminUploadId ? uploads.get(form.regulaminUploadId) : null
  const poster = form.posterUploadId ? uploads.get(form.posterUploadId) : null
  const segClass = (on) => `whitespace-nowrap font-mono text-[13px] px-3 py-1.5 ${on ? 'bg-apex-yellow text-apex-ink' : 'text-apex-text hover:text-apex-text-bright'}`

  return (
    <fieldset disabled={readOnly} className="space-y-8 min-w-0">
      <div className="grid gap-4 grid-cols-[repeat(auto-fit,minmax(min(100%,200px),1fr))] items-start">
        <div className="col-span-full">
          <label htmlFor="ev-name" className={fieldLabel}>Nazwa</label>
          <input id="ev-name" className={fieldInput} value={form.name} onChange={set('name')} />
          <FieldError message={errors.name} />
        </div>
        <div className="col-span-full">
          <label htmlFor="ev-slug" className={fieldLabel}>Adres strony</label>
          <div className="flex items-center border border-apex-border-mid bg-apex-bg focus-within:border-apex-yellow-dim min-w-0">
            <span className="pl-3.5 font-mono text-sm text-apex-muted whitespace-nowrap">leszy.run/events/</span>
            <input id="ev-slug" className="flex-1 min-w-0 bg-transparent py-2.5 pr-3.5 pl-0.5 font-mono text-[15px] text-apex-text-bright outline-none disabled:opacity-60"
              value={form.slug} disabled={!isDraft} onChange={set('slug')} />
          </div>
          <MonoHint>Po publikacji nie da się zmienić</MonoHint>
          <FieldError message={errors.slug} />
        </div>
        <div>
          <label htmlFor="ev-date" className={fieldLabel}>Data wydarzenia</label>
          <input id="ev-date" type="date" className={fieldInput} value={form.eventDate} onChange={set('eventDate')} />
          <FieldError message={errors.eventDate} />
          <GiftVoucherNotes lines={giftNotes('basics.event_date', form.eventDate, live.eventDate)} />
        </div>
        <div>
          <label htmlFor="ev-start" className={fieldLabel}>Start pierwszej konkurencji</label>
          <input id="ev-start" type="time" className={fieldInput} value={form.firstStartTime} onChange={set('firstStartTime')} />
          <FieldError message={errors.firstStartTime} />
        </div>
        <div>
          <label htmlFor="ev-opens" className={fieldLabel}>Zapisy otwarte od</label>
          <input id="ev-opens" type="date" className={fieldInput} value={form.opensOn} onChange={set('opensOn')} />
          <FieldError message={errors.opensOn} />
        </div>
        <div>
          <label htmlFor="ev-closes" className={fieldLabel}>Zapisy online do</label>
          <input id="ev-closes" type="date" className={fieldInput} value={form.closesOn} onChange={set('closesOn')} />
          <FieldError message={errors.closesOn} />
          <GiftVoucherNotes lines={giftNotes('basics.closes_at', form.closesOn, live.closesOn)} />
        </div>
      </div>

      <div>
        <label htmlFor="ev-description" className={fieldLabel}>Opis wydarzenia</label>
        <textarea id="ev-description" rows={6} maxLength={DESCRIPTION_MAX} className={`${fieldInput} resize-y`}
          value={form.description} onChange={set('description')} />
        <MonoHint>{form.description.length} / {DESCRIPTION_MAX}</MonoHint>
        <FieldError message={errors.description} />
      </div>

      <div className="max-w-[640px]">
        <label htmlFor="ev-website" className={fieldLabel}>Strona wydarzenia</label>
        <input id="ev-website" type="url" inputMode="url" autoComplete="off" placeholder="https://" className={fieldInput}
          value={form.websiteUrl} onChange={set('websiteUrl')} />
        <MonoHint>Na stronie zapisów pod opisem: „Więcej informacji: …”</MonoHint>
        <FieldError message={errors.websiteUrl} />
      </div>

      <div className="grid gap-4 grid-cols-[repeat(auto-fit,minmax(min(100%,280px),1fr))] items-start">
        <div className="space-y-4 min-w-0">
          <TownSearch id="ev-town" townLabel={form.townLabel} townArea={form.townArea} disabled={readOnly}
            onPick={pickTown} />
          <div>
            <label htmlFor="ev-place" className={fieldLabel}>Szczegóły miejsca</label>
            <textarea id="ev-place" rows={3} className={`${fieldInput} resize-y`} value={form.placeDetails} onChange={set('placeDetails')}
              onBlur={() => pinAddress(formRef.current)} />
            <FieldError message={errors.placeDetails} />
          </div>
        </div>
        <div className="min-w-0">
          <span className={fieldLabel}>Start / meta na mapie</span>
          <Suspense fallback={<div className="h-[200px] border border-apex-border bg-apex-surface" />}>
            <DraggableMap lat={form.lat} lng={form.lng} height={200}
              onChange={(lat, lng) => { if (!readOnly) apply({ ...formRef.current, lat, lng }) }} />
          </Suspense>
        </div>
      </div>

      <div className="space-y-3">
        <label className="flex items-center gap-2.5 font-sans text-base text-apex-text-bright min-h-9">
          <input type="checkbox" className="w-[18px] h-[18px] accent-apex-yellow" checked={form.isCharity} onChange={set('isCharity')} />
          Wydarzenie charytatywne
        </label>
        {form.isCharity && (
          <div className="pl-7 space-y-3 max-w-[640px]">
            <div>
              <label htmlFor="ev-goal" className={fieldLabel}>Cel</label>
              <input id="ev-goal" className={fieldInput} value={form.charityGoal} onChange={set('charityGoal')} />
              <FieldError message={errors.charityGoal
                ?? (form.charityUrl.trim() && !form.charityGoal.trim() ? 'Podaj nazwę celu: na stronie zapisów to ona prowadzi do strony celu.' : null)} />
            </div>
            <div>
              <label htmlFor="ev-goal-percent" className={fieldLabel}>Jaki procent dochodu trafia na cel?</label>
              <div className="flex items-center gap-2">
                <input id="ev-goal-percent" type="number" inputMode="numeric" min="1" max="100" step="1" className={`${fieldInput} max-w-[120px]`}
                  value={form.charityPercent} onChange={set('charityPercent')} />
                <span className="font-mono text-base text-apex-text-bright">%</span>
              </div>
              <MonoHint>Jeśli podasz, pokażemy na stronie zapisów: „{form.charityPercent || '100'}% dochodu trafia na: …”</MonoHint>
              <FieldError message={errors.charityPercent} />
            </div>
            <div>
              <label htmlFor="ev-goal-url" className={fieldLabel}>Strona celu</label>
              <input id="ev-goal-url" type="url" inputMode="url" autoComplete="off" placeholder="https://" className={fieldInput}
                value={form.charityUrl} onChange={set('charityUrl')} />
              <FieldError message={errors.charityUrl} />
            </div>
            <div className="flex flex-wrap items-center gap-2.5">
              <label className="flex items-center gap-2.5 font-sans text-base text-apex-text-bright min-h-9">
                <input type="checkbox" className="w-[18px] h-[18px] accent-apex-yellow" checked={form.donationsEnabled} onChange={set('donationsEnabled')} />
                Pozwól dopłacić darowiznę przy zapisie
              </label>
              <InfoTip mark="?" label="Co oznacza darowizna przy zapisie" testId="donation-tip">{DONATION_TIP}</InfoTip>
            </div>
          </div>
        )}
      </div>

      <div className="grid gap-4 grid-cols-[repeat(auto-fit,minmax(min(100%,300px),1fr))] items-start">
        <div className="min-w-0">
          <span className={fieldLabel}>Regulamin zawodów</span>
          <div role="group" aria-label="Regulamin zawodów" className="flex w-max border border-apex-border-mid mb-2">
            <button type="button" className={segClass(form.regulaminKind === 'pdf')} aria-pressed={form.regulaminKind === 'pdf'}
              onClick={() => apply({ ...formRef.current, regulaminKind: 'pdf' })}>PLIK PDF</button>
            <button type="button" className={segClass(form.regulaminKind === 'link')} aria-pressed={form.regulaminKind === 'link'}
              onClick={() => apply({ ...formRef.current, regulaminKind: 'link' })}>LINK</button>
          </div>
          {form.regulaminKind === 'pdf' ? (
            <>
              <div className="flex items-center justify-between gap-3 min-h-[52px] px-3 border border-apex-border-mid bg-apex-bg">
                {regulamin ? (
                  <span className="min-w-0 truncate">
                    <a href={publicFileUrl(regulamin.path)} target="_blank" rel="noreferrer" data-testid="regulamin-file"
                      className="font-sans text-base text-apex-text-bright underline">regulamin.pdf</a>
                    <span className="font-mono text-xs text-apex-muted"> · {kb(regulamin.meta?.bytes ?? 0)}</span>
                  </span>
                ) : (
                  <span className="font-mono text-xs text-apex-muted">{uploading === 'regulamin' ? 'Wysyłanie…' : 'Brak pliku'}</span>
                )}
                <FilePick label={regulamin ? 'Podmień' : 'Wybierz plik'} accept="application/pdf,.pdf" testId="regulamin-input"
                  disabled={readOnly || !!uploading} onFile={onRegulamin} />
              </div>
              <MonoHint>PDF · do 10 MB</MonoHint>
              {uploadError.regulamin && <p className={`${errorClass} mt-1.5`}>{uploadError.regulamin}</p>}
            </>
          ) : (
            <>
              <input aria-label="Link do regulaminu" className={fieldInput} placeholder="https://" value={form.regulaminUrl} onChange={set('regulaminUrl')} />
              <FieldError message={errors.regulaminUrl} />
            </>
          )}
        </div>
        <div className="min-w-0">
          <span className={fieldLabel}>Plakat</span>
          <div className="flex items-center gap-3 min-h-[104px] p-2.5 border border-dashed border-apex-border-bright bg-apex-bg">
            {poster ? (
              <img src={publicFileUrl(poster.path)} alt="" className="w-16 h-[84px] object-cover border border-apex-border-mid flex-none" />
            ) : (
              <div className="w-16 h-[84px] border border-apex-border-mid bg-apex-surface flex-none" />
            )}
            <div className="min-w-0 flex flex-col gap-1">
              {poster ? (
                <>
                  <span data-testid="poster-file" className="truncate font-sans text-base text-apex-text-bright">{poster.meta?.fileName ?? 'plakat.jpg'}</span>
                  <span className="font-mono text-xs text-apex-muted">{poster.meta?.width}×{poster.meta?.height} · BEZ GPS</span>
                </>
              ) : (
                <span className="font-mono text-xs text-apex-muted">{uploading === 'poster' ? 'Wysyłanie…' : 'Brak plakatu'}</span>
              )}
              <div>
                <FilePick label={poster ? 'Podmień' : 'Wybierz plik'} accept="image/jpeg,image/png,image/webp" testId="poster-input"
                  disabled={readOnly || !!uploading} onFile={onPoster} />
              </div>
            </div>
          </div>
          <MonoHint>JPG · PNG · WEBP · do 15 MB · min. 1200 px</MonoHint>
          {uploadError.poster && <p className={`${errorClass} mt-1.5`}>{uploadError.poster}</p>}
        </div>
      </div>

      <div className="max-w-[640px] grid sm:grid-cols-2 gap-5">
        <div className="min-w-0">
          <label htmlFor="ev-contact" className={fieldLabel}>E-mail kontaktowy organizatora</label>
          <EmailInput id="ev-contact" autoComplete="off" className={fieldInput} value={form.contactEmail}
            onChange={set('contactEmail')} required error={errors.contactEmail} errorClassName="text-apex-red font-sans text-sm mt-1.5" />
          {/* Offered, never filled in by itself (P2-R19): the organizer picks the address. */}
          {!form.contactEmail && club.email && !readOnly && (
            <button type="button" className="mt-1.5 font-sans text-sm text-apex-yellow hover:underline text-left break-all" data-testid="use-club-email"
              onClick={() => set('contactEmail')(club.email)}>
              Wpisz e-mail klubu: {club.email}
            </button>
          )}
        </div>
        <div className="min-w-0">
          <label htmlFor="ev-phone" className={fieldLabel}>Telefon kontaktowy</label>
          <input id="ev-phone" type="text" inputMode="tel" autoComplete="off" maxLength={40} className={fieldInput}
            placeholder={club.phone ?? 'np. +48 600 100 200'} value={form.contactPhone} onChange={set('contactPhone')} />
          <MonoHint>{club.phone ? `Puste: telefon klubu ${club.phone}` : 'Opcjonalnie'}</MonoHint>
          <FieldError message={errors.contactPhone} />
        </div>
      </div>
    </fieldset>
  )
}
