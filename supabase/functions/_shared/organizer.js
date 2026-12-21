// Shared by the organizer-side registration functions.
import { clientIp } from './clientIp.js'

// Bump together with public/src/legal/organizerAgreement.js (public/tests/unit/agreementVersion.test.js checks it).
export const ORGANIZER_AGREEMENT_VERSION = '2026-12-v8'

/** The caller's active role in the club ('owner' | 'admin' | 'member'), or null. */
export async function clubRole(admin, clubId, userId) {
  const { data } = await admin.from('club_members')
    .select('role').eq('club_id', clubId).eq('user_id', userId).eq('status', 'active').maybeSingle()
  return data?.role ?? null
}

/**
 * What changed in the current agreement version, in Polish, for the „Zaktualizowaliśmy umowę
 * organizatora” e-mail (registration-jobs step agreement_notices) and the club panel's banner.
 * Update it with every ORGANIZER_AGREEMENT_VERSION bump: an agreement change is an update the clubs
 * are told about, never a re-acceptance (§13 ust. 6, owner decision 2026-11-25).
 */
export const AGREEMENT_CHANGES = Object.freeze([
  'Organizator może sprzedawać w Serwisie vouchery prezentowe na start w swoim Wydarzeniu jako własną usługę; Usługodawca sprzedaje je i przyjmuje ich cenę w imieniu i na rzecz Organizatora, tak jak opłaty startowe, i wypłaca ją Organizatorowi (§4a, §7 ust. 1).',
  'Voucher sprzedaje się na płatną konkurencję indywidualną (także dziecięcą), najpóźniej 7 dni przed zamknięciem zapisów, po opłacie startowej z chwili zamówienia; jego ważność (od 7 do 90 dni, nie dłużej niż do zamknięcia zapisów) ustala się przy zamówieniu i później się nie zmienia; voucher jest jednorazowy i może go wykorzystać każdy, kto poda kod i spełnia warunki udziału w konkurencji, a zgłoszenia osoby niepełnoletniej z voucherem dokonuje jej opiekun prawny (§4a ust. 1, 2, 3 i 5).',
  'Sprzedany voucher zajmuje miejsce w limicie konkurencji do wykorzystania, wygaśnięcia albo pełnego zwrotu ceny; do tego czasu konkurencji nie można ukryć ani zmienić jej ceny, limitu nie można obniżyć poniżej zajętych miejsc, a zapisów nie można zamknąć przed końcem ważności voucherów (§4a ust. 4).',
  'Niewykorzystany voucher wygasa bez zwrotu ceny; cena pozostaje należna Organizatorowi, a miejsce wraca do limitu (§4a ust. 6).',
  'Każdy zwrot ceny vouchera, także po jego wykorzystaniu, trafia do osoby, która go kupiła; gdy zwrot anuluje zgłoszenie z voucherem, zawodnik (przy zgłoszeniu osoby niepełnoletniej — jej opiekun prawny) dostaje e-mail o anulowaniu (§4a ust. 7).',
  'Przy zmianie konkurencji zgłoszenia z voucherem dopłaca się kwotę, o jaką opłata startowa nowej konkurencji przewyższa sumę opłaty startowej konkurencji vouchera i dopłat wpłaconych wcześniej za to zgłoszenie, a niezwróconych; przy zmianie na tańszą różnica nie jest zwracana (§4a ust. 8, §6 ust. 8).',
  'Przekazanie pakietu do innej konkurencji wymaga wolnego miejsca w tej konkurencji; miejsca zajęte przez opłacone vouchery liczą się jako zajęte (§4 ust. 4).',
  'Organizator może wysłać kupującemu przypomnienie o voucherze przyciskiem „Wyślij przypomnienie”, najwyżej raz na 24 godziny (§4a ust. 6).',
  'Powierzenie przetwarzania danych obejmuje także sprzedaż voucherów i przypomnienia o ich ważności oraz dane osób, które kupują vouchery: imię, nazwisko, adres e-mail, wybraną okazję, dedykację i podpis „Od kogo” oraz akceptacje; dedykacja i podpis są usuwane 30 dni po Dniu zawodów, a w zamówieniu, które wygasło bez płatności lub zostało anulowane — 30 dni po wygaśnięciu lub anulowaniu (§10 ust. 2, 6, 7 lit. ha i ust. 14 lit. g).',
  'Poprawki zgodności z Serwisem: przycisk akceptacji umowy brzmi „Akceptuję umowę”, a opłaty za przekazanie pakietu nie ustala się, bo Serwis jej nie przewiduje (wstęp, §4 ust. 3).',
  'Zmiany umowy są aktualizacjami: nowa wersja obowiązuje od dnia wysłania informacji e-mailem, a kto się z nią nie zgadza, zgłasza to w ciągu 7 dni na lukasz@leszy.run (§13 ust. 6).',
])

/**
 * The clubs among `clubIds` that accepted the organizer agreement, ANY version → Set of club ids.
 * A later version is an update with a notice e-mail, never a re-acceptance (§13 ust. 6), so the
 * runner's own competition change needs only that the club has the agreement at all
 * (selfServiceActions, and change_competition checks the same in SQL). A club with none: refused.
 */
export async function clubsWithAgreement(admin, clubIds) {
  const ids = [...new Set((clubIds ?? []).filter(Boolean))]
  if (!ids.length) return new Set()
  const { data, error } = await admin.from('organizer_agreements').select('club_id').in('club_id', ids)
  if (error) throw error
  return new Set((data ?? []).map((a) => a.club_id))
}

export async function clubRegistrationEnabled(admin, clubId) {
  const { data } = await admin.from('clubs').select('registration_enabled').eq('id', clubId).maybeSingle()
  return data?.registration_enabled === true
}

// The one validated parser (clientIp.js); re-exported for the functions that import it from here.
export { clientIp }

/**
 * Appends one organizer_actions row. Never throws: a failed insert is logged and answered false,
 * so a caller that must not act unaudited (the CSV export) can refuse.
 * @returns {Promise<boolean>} whether the row was stored
 */
export async function logOrganizerAction(admin, req, { actorId, clubId, eventId = null, action, target = null, payload = null }) {
  try {
    const { error } = await admin.from('organizer_actions').insert({
      actor_id: actorId, club_id: clubId, event_id: eventId, action, target, payload,
      ip: await clientIp(req), user_agent: req.headers.get('user-agent') || null,
    })
    if (!error) return true
    console.error('organizer_actions insert failed:', error.message)
  } catch (err) {
    console.error('organizer_actions insert failed:', err?.message)
  }
  return false
}
