// RA5 and RB4: each person's regulamin state. The person registering and an added adult who
// accepted „✓ REGULAMIN”; one who signed in the office „PODPISANY W BIURZE”; a child „✓ OPIEKUN” (the guardian
// accepted for them), or, in a team whose captain named the child's parent, „CZEKA NA OPIEKUNA” until
// that parent accepts; an added adult who has not accepted yet „CZEKA NA ZGODĘ”, with
// „Wyślij przypomnienie do <imię> →” (remind-consent, 3 per registration per 24 h).
// `role` and `consentState` come from order-status lines and my-event-registrations rows.

/**
 * Every person of a group carries a tag, the payer's own row too (RB4).
 * @param {{ role?: string, consentState?: string, needsMyConsent?: boolean }} p → { kind, label, srLabel } | null
 */
export function consentTag({ role, consentState, needsMyConsent } = {}) {
  if (needsMyConsent) return { kind: 'awaiting', label: 'CZEKA NA AKCEPTACJĘ', srLabel: 'czeka na Twoją akceptację' }
  // A team's child whose parent is not the captain waits for that parent (or their paper consent).
  if (role === 'minor' && consentState === 'awaiting') return { kind: 'awaiting', label: 'CZEKA NA OPIEKUNA', srLabel: 'czeka na zgodę rodzica lub opiekuna' }
  if (role === 'minor' && consentState === 'office') return { kind: 'office', label: 'ZGODA W BIURZE', srLabel: 'zgoda opiekuna podpisana w biurze zawodów' }
  if (role === 'minor') return { kind: 'guardian', label: '✓ OPIEKUN', srLabel: 'zgoda opiekuna' }
  if (consentState === 'awaiting') return { kind: 'awaiting', label: 'CZEKA NA ZGODĘ', srLabel: 'czeka na zgodę na regulamin' }
  if (consentState === 'office') return { kind: 'office', label: 'PODPISANY W BIURZE', srLabel: 'regulamin podpisany w biurze zawodów' }
  if (consentState === 'accepted') return { kind: 'accepted', label: '✓ REGULAMIN', srLabel: 'regulamin zaakceptowany' }
  return null
}

/** Only an added adult, or a child whose named parent has not answered, still awaiting can be reminded. */
export const canRemind = (p) => (p?.role === 'adult' || p?.role === 'minor') && p?.consentState === 'awaiting'

// Inside the person's row, so the visible text needs no name; the accessible name carries it.
export const remindLabel = () => 'Wyślij przypomnienie →'
export const remindAriaLabel = (name) => `Wyślij przypomnienie do: ${name}`

// An entry somebody else made that waits for the viewer (`needsMyConsent`): the way to accept it
// without the e-mailed link. `minor` is a child whose named parent the viewer is.
export const acceptPath = (registrationId) => `/zgoda?zapis=${encodeURIComponent(registrationId)}`
export const acceptLabel = ({ minor }) => (minor ? 'Zaakceptuj udział dziecka' : 'Zaakceptuj regulamin')
export const acceptNote = ({ minor }) => (minor
  ? 'Udział dziecka czeka na zgodę rodzica lub opiekuna. Do tego czasu nie widać go na liście startowej.'
  : 'Zapis czeka na akceptację regulaminu. Do tego czasu nie widać go na liście startowej.')

// Under a person still awaiting: what the tag means for the start list.
export const hiddenNote = (p) => (p?.role === 'minor'
  ? 'Tego dziecka nie widać jeszcze na liście startowej. Rodzic lub opiekun musi dać zgodę: z linku w e-mailu albo po zalogowaniu.'
  : 'Tej osoby nie widać jeszcze na liście startowej. Musi zaakceptować regulamin: z linku w e-mailu albo po zalogowaniu.')
/** ?popraw=<registration id>: the confirmation e-mail's link to one person's address field. */
export const editEmailTarget = (search) => new URLSearchParams(search ?? '').get('popraw')
export const editEmailLabel = (p) => (p?.role === 'minor' ? 'Popraw adres e-mail opiekuna' : 'Popraw adres e-mail')
export const EDIT_EMAIL_LOCKED = 'Tego adresu nie można tu zmienić. Napisz do organizatora zawodów.'
export const editEmailSaved = ({ sent }) => (sent
  ? 'Adres zapisany. Nowy link wysłany, poprzedni już nie działa.'
  : 'Adres zapisany, ale e-mail z linkiem jeszcze nie wyszedł. Spróbujemy ponownie w ciągu pół godziny.')

/** RA5's headline: nobody is told they are on the list while one of them is not. */
export const doneHeadline = (people) => ((people ?? []).some((p) => !p.cancelled && !p.transferred && p.consentState === 'awaiting')
  ? 'Zgłoszenie przyjęte' : 'Jesteście na liście')

const OFFLINE = 'Nie udało się połączyć. Spróbuj ponownie.'
const SEND_FAILED = 'Nie udało się wysłać przypomnienia. Spróbuj ponownie później.'

/**
 * remind-consent's refusal as the row shows it, always in Polish: 409 / 429 / 502 carry the
 * server's own Polish text; 401, 404 and any other 5xx answer in English, so they are replaced.
 */
export function remindError(err) {
  if (!err || err.status == null) return OFFLINE
  if (err.status === 401) return 'Zaloguj się ponownie, żeby wysłać przypomnienie.'
  if (err.status === 404) return 'Nie znaleźliśmy tego zgłoszenia.'
  if (err.status === 502 && err.code === 'email_failed') return err.message || SEND_FAILED
  if (err.status >= 500) return SEND_FAILED
  if (err.status === 409 || err.status === 429) return err.message
  return SEND_FAILED
}

/** edit-consent-email's refusal as the field shows it: 409 / 422 / 429 carry the server's Polish text. */
export function editEmailError(err) {
  if (!err || err.status == null) return OFFLINE
  if (err.status === 401) return 'Zaloguj się ponownie, żeby poprawić adres.'
  if (err.status === 404) return 'Nie znaleźliśmy tego zgłoszenia.'
  if ([409, 422, 429].includes(err.status)) return err.message
  return 'Nie udało się zapisać adresu. Spróbuj ponownie później.'
}

/**
 * The tags are a group's: shown only when the page lists somebody other than the viewer (a
 * solo runner, or an added adult looking at their own entry, sees none).
 */
export const showsConsentTags = (people) => (people ?? []).some((p) => p.mine !== true && p.role && p.role !== 'self')

/** RA5's group column: the kids' group when the person has one, otherwise the age class. */
export const personGroupLabel = (p) => p?.kidsGroupLabel ?? p?.ageGroupLabel ?? null

const ROLE_ORDER = { self: 0, adult: 1, minor: 2 }

/**
 * RA5's people in the order the form had them: the person registering first, then the added
 * adults, then the children, each kept in the server's order (which follows no person). Cancelled
 * entries come after every live one, in the same order among themselves (user decision 2026-11-02).
 */
export function orderPeople(people) {
  return (people ?? []).map((p, i) => [p, i])
    .sort(([a, i], [b, j]) => (a.cancelled === true) - (b.cancelled === true)
      || (ROLE_ORDER[a.role] ?? 1) - (ROLE_ORDER[b.role] ?? 1) || i - j)
    .map(([p]) => p)
}
