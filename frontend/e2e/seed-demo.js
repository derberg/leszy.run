// Seeds the isolated stack with an event to explore: 6 checked-in runners,
// one race started and timed from fake reads (two finishes in a chip tie,
// one runner still on course, one never started). Prints the event's paths.
//
//   node frontend/e2e/seed-demo.js
import { api, seedEvent, checkIn, publishReads, pass } from './lib/stack.js'

const RUNNERS = [
  { firstName: 'Anna', lastName: 'Borowik', gender: 'K', club: 'KB Las' },
  { firstName: 'Piotr', lastName: 'Dąbek', club: 'KB Las' },
  { firstName: 'Ewa', lastName: 'Jodłowska', gender: 'K' },
  { firstName: 'Marek', lastName: 'Świerk', club: 'Leszy Team' },
  { firstName: 'Ola', lastName: 'Grabowska', gender: 'K' },
  { firstName: 'Jan', lastName: 'Modrzew' },
]

const { event, category, people } = await seedEvent({ name: 'Eksploracja', runners: RUNNERS, minFinishSeconds: 5 })
await checkIn(event.id, people.slice(0, 5))
await api.post(`/categories/${category.id}/races`)
const [anna, piotr, ewa, marek] = people
await publishReads([
  ...pass(anna.rfidEpc, 0), ...pass(piotr.rfidEpc, 0), ...pass(ewa.rfidEpc, 300), ...pass(marek.rfidEpc, 500),
  ...pass(anna.rfidEpc, 6000), ...pass(piotr.rfidEpc, 6100), ...pass(ewa.rfidEpc, 8000),
])
await new Promise((ok) => setTimeout(ok, 4000)) // the last finish pass closes 2 s after its peak

console.log(JSON.stringify({
  event: `/events/${event.id}`,
  participants: `/events/${event.id}?tab=participants`,
  race: `/events/${event.id}/race`,
  results: `/events/${event.id}/results`,
}, null, 2))
