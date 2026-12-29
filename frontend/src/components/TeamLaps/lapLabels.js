// Words, tips and time formats of the relay laps, shared by the desktop panel and the phone
// and tablet cards.

export const clock = (v) => new Date(v).toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit', second: '2-digit' })
export const clockTenths = (v) => `${clock(v)}.${Math.floor(new Date(v).getMilliseconds() / 100)}`
export const fullName = (p) => `#${p?.bibNumber ?? '—'} ${p?.firstName ?? ''} ${p?.lastName ?? ''}`.trim()

export const VIEWS = [
  ['teams', 'Drużyny', 'Okrążenia pod każdą drużyną. Rozwiń drużynę strzałką.'],
  ['runners', 'Biegacze', 'Okrążenia każdej drużyny pogrupowane według zawodników.'],
  ['stream', 'Strumień', 'Wszystkie okrążenia wszystkich drużyn w jednej liście, najnowsze na górze.'],
]
export const TIPS = {
  laps: 'Okrążenia drużyny, które liczą się do wyniku.',
  last: 'Czas od strzału do ostatniego zaliczonego okrążenia.',
  gap: 'Ile drużyna traci do lidera: okrążenia, a przy tej samej liczbie okrążeń czas.',
  removedButton: 'Pokaż okrążenia odrzucone przyciskiem „Odrzuć”. Nie liczą się do wyniku.',
  peak: 'Najsilniejszy odczyt w tym przejściu. Prawdziwe przejście pod anteną to zwykle −30…−63 dBm; słabszy szczyt jest podejrzany, np. pałka leżąca kilka metrów od anteny.',
  sameLap: 'Inne okrążenie tej drużyny jest bardzo blisko w czasie. To prawdopodobnie jedno okrążenie: zalicz jedno, odrzuć drugie.',
  missed: 'To okrążenie trwało ponad 1,7 raza dłużej niż zwykle w tej drużynie. Mogło połknąć okrążenie, którego pałki nie wykryto: dodaj brakujące „+ Okrążenie” albo zatwierdź, jeśli było naprawdę takie długie.',
}
// Why a lap waits in „Do decyzji” (decisionReason) and what each answer does.
export const REASONS = {
  candidate: ['Chip bez pałki', 'Chip zawodnika przeszedł pod anteną, a pałki nie wykryto. „Zalicz”, jeśli to było okrążenie; „Odrzuć”, jeśli nie (np. zawodnik czekał w strefie zmian).'],
  no_runner: ['Pałka bez biegacza', 'Pałka zamknęła okrążenie, ale nie wiadomo, kto je biegł. Wybierz zawodnika z listy albo „Zatwierdź” bez zawodnika. Okrążenie już się liczy.'],
  long: ['Długie okrążenie', TIPS.missed],
}
export const SOURCE_TIPS = {
  baton: 'Policzone automatycznie z przejścia pałki pod anteną.',
  chip: 'Wykryte z chipa zawodnika, bez pałki.',
  manual: 'Dodane ręcznie w panelu.',
}
export const STATE_TIPS = {
  liczone: 'Liczy się do wyniku drużyny.',
  zatwierdzone: 'Liczy się do wyniku, a operator je sprawdził.',
  kandydat: 'Możliwe okrążenie: zawodnik przebiegł pod anteną, ale pałki nie wykryto. Nie liczy się, dopóki nie klikniesz „Zalicz”.',
  odrzucone: 'Nie liczy się do wyniku: ktoś kliknął przy nim „Odrzuć”. Wiersz zostaje, bo usunięcie nie dotarłoby do innych komputerów; „Przywróć” znowu wlicza je do wyniku.',
}

export const SOURCE = { baton: 'pałka', chip: 'chip', manual: 'ręcznie' }
export const stateOf = (l) => l.deletedAt ? 'odrzucone' : l.status === 'candidate' ? 'kandydat' : l.reviewedAt ? 'zatwierdzone' : 'liczone'
export const STATE_CLASS = {
  odrzucone: 'text-apex-red border-apex-red/40',
  kandydat: 'text-apex-cyan border-apex-cyan/40',
  zatwierdzone: 'text-green-400 border-green-700',
  liczone: 'text-apex-muted border-apex-border',
}

export const FLAG_TIPS = {
  no_pass: 'Brak wpisu wolontariusza',
  no_lap: 'Wolontariusz zapisał przejście, antena nie policzyła okrążenia',
}
