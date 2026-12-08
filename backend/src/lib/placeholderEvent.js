// A platform's demo event: the sample a timing company publishes to show its
// sign-up page off. etiming.pl lists "Marathon Przykładowy" in "Przykładowo"
// ("Example Marathon" in "Exampleton") as an ordinary upcoming event, so it
// reached the admin queue on 2026-12-08 with a regulamin and no registration.
// "przykładow-" (example) and lorem ipsum name no real race or town: on
// 2026-12-08 that demo was the only row of scraper_all or calendar_events
// whose name or location carried either.
const PLACEHOLDER = /przyk[lł]adow|lorem ipsum/i

export function looksPlaceholder({ name, location } = {}) {
  return PLACEHOLDER.test(name || '') || PLACEHOLDER.test(location || '')
}
