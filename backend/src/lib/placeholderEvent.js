// A platform's demo event: the sample a timing company publishes to show its
// sign-up page off. etiming.pl lists "Marathon Przykładowy" in "Przykładowo"
// ("Example Marathon" in "Exampleton") as an ordinary upcoming event, so it
// reached the admin queue on 2026-12-08 with a regulamin and no registration.
// "przykładow-" (example) and lorem ipsum name no real race or town: on
// 2026-12-08 that demo was the only row of scraper_all or calendar_events
// whose name or location carried either.
const PLACEHOLDER = /przyk[lł]adow|lorem ipsum/i

// A date a timing company holds for a race that has no name yet. chronotex.pl
// listed two on 2026-12-16 ("Nazwa zawodów: REZERWACJA" in Futoma and
// Jadowniki, no organizer, registration closed), and both reached the admin
// queue. Only a name that is nothing but the word: a real race may mention a
// reservation somewhere in its name.
const RESERVATION = /^\s*rezerwacja(\s+terminu)?\s*$/i

// A registration platform's test event. dostartu listed "Sylwestrowy bieg
// testowy" (3621) and "Zawody testowe dla MKTeam" (17752), both active on the
// public calendar on 2026-12-17; datasport ("Test PKO", "Test importu 2025",
// "Test Voucherów 2025"), egepard ("Test_2026") and zapisyonline ("Biegi górskie
// w Falenicy - test") had been rejected by hand before. Three shapes: the
// adjective testow- anywhere, a name that starts with the word Test, and one
// that ends in "- test". The Cooper test ("Test Coopera", a 12-minute run) is a
// real event and is kept.
const L = 'a-ząćęłńóśźż'
const TEST_EVENT = new RegExp(
  `(?<![${L}])testow|^\\s*test(?![${L}])(?!.*coopera)|[-–—]\\s*test\\s*$`,
  'iu',
)

export function looksPlaceholder({ name, location } = {}) {
  return PLACEHOLDER.test(name || '') || PLACEHOLDER.test(location || '') || RESERVATION.test(name || '') ||
    TEST_EVENT.test(name || '')
}
