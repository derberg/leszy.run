import { awaitsEnrichment } from '../lib/awaitsEnrichment.js'
import { plausibleDeadline } from '../lib/registrationDeadline.js'
import { previousEditionFill, sourceDistancesUpdate } from '../lib/previousEditionDistances.js'
import { scrape as scrapeMaratonypolskie } from './sources/maratonypolskie.js'
import { scrape as scrapeDatasport } from './sources/datasport.js'
import { scrape as scrapeElektronicznezapisy } from './sources/elektronicznezapisy.js'
import { scrape as scrapeDostartu } from './sources/dostartu.js'
import { scrape as scrapeTimekeeper } from './sources/timekeeper.js'
import { scrape as scrapeSupersport } from './sources/supersport.js'
import { scrape as scrapeZmierzymyczas } from './sources/zmierzymyczas.js'
import { scrape as scrapeB4sport } from './sources/b4sport.js'
import { scrape as scrapeRaatiming } from './sources/raatiming.js'
import { scrape as scrapeLumisport } from './sources/lumisport.js'
import { scrape as scrapeProtiming24 } from './sources/protiming24.js'
import { scrape as scrapeSuperczas } from './sources/superczas.js'
import { scrape as scrapeBgtimesport } from './sources/bgtimesport.js'
import { scrape as scrapeRajsportactive } from './sources/rajsportactive.js'
import { scrape as scrapeSporttime } from './sources/sporttime.js'
import { scrape as scrapeWbtiming } from './sources/wbtiming.js'
import { scrape as scrapeCzasomierzyk } from './sources/czasomierzyk.js'
import { scrape as scrapeKepasport } from './sources/kepasport.js'
import { scrape as scrapeInessport } from './sources/inessport.js'
import { scrape as scrapeAleczas } from './sources/aleczas.js'
import { scrape as scrapeMaratonczykpomiarczasu } from './sources/maratonczykpomiarczasu.js'
import { scrape as scrapeTiming4u } from './sources/timing4u.js'
import { scrape as scrapeZapisyonline } from './sources/zapisyonline.js'
import { scrape as scrapeFoxter } from './sources/foxter.js'
import { scrape as scrapeHerkules } from './sources/herkules.js'
import { scrape as scrapeZapisyvaldano } from './sources/zapisyvaldano.js'
import { scrape as scrapePomiaryczasu } from './sources/pomiaryczasu.js'
import { scrape as scrapePifsport } from './sources/pifsport.js'
import { scrape as scrapeEgepard } from './sources/egepard.js'
import { scrape as scrapeTimesport } from './sources/timesport.js'
import { scrape as scrapePlustiming } from './sources/plustiming.js'
import { scrape as scrapeBiegnijmy } from './sources/biegnijmy.js'
import { scrape as scrapeMotivato } from './sources/motivato.js'
import { scrape as scrapeBiegigorskie } from './sources/biegigorskie.js'
import { scrape as scrapeChronotex } from './sources/chronotex.js'
import { scrape as scrapeRaxero } from './sources/raxero.js'
import { scrape as scrapeBotaniczna5 } from './sources/botaniczna5.js'
import { scrape as scrapeStstiming } from './sources/ststiming.js'
import { scrape as scrapeBiegiwlkp } from './sources/biegiwlkp.js'
import { scrape as scrapeUltimasport } from './sources/ultimasport.js'
import { scrape as scrapeCatchtime } from './sources/catchtime.js'
import { scrape as scrapeZapisyinfo } from './sources/zapisyinfo.js'
import { scrape as scrapeEtiming } from './sources/etiming.js'
import { SOURCE_PRIORITY, jaccardSimilarity, nameContainsName, citiesMatch, citiesConflict, tokenize, distinguishingTags, hasDistinguishingConflict, nameDistancesConflict, mergesBySignup } from './dedup.js'
import { supabase } from '../lib/supabaseClient.js'
import { enrichFromUrl, isDostartuLikeUrl } from './apiEnrich.js'
import { TRACKED_FIELDS, missingTrackedFields, missingRequiredFields, isReadyToAccept } from '@leszyrun/ui/eventCompleteness'
import { wakesSnoozed } from '../lib/calendarSnooze.js'
import { looksNonPolish } from '../lib/polishLocation.js'
import { looksVirtual } from '../lib/virtualEvent.js'
import { looksPlaceholder } from '../lib/placeholderEvent.js'
import { isBannedSeries } from '../lib/bannedSeries.js'
import { regulaminUrlUpdate } from '../lib/publishRegulamin.js'
import { priceUpdate, atestUpdate } from '../lib/publishOwnRecord.js'
import { eventUrl, registrationAndWebsite } from '../lib/notEventUrl.js'
import { fullNameForCut } from '../lib/cutName.js'
import { looksMultisport } from '../lib/multisportEvent.js'
import { looksNonRunningSport } from '../lib/nonRunningSport.js'
import { looksWalkingRally, looksUnracedRajd } from '../lib/walkingRally.js'
import { looksTrainingOrClass } from '../lib/trainingSession.js'
import { decideDateMove, rowKeys, warsawToday, collectSaDates, resolveRow, collisionFinder, applyDateMove, refileByDate } from '../lib/publishDateMove.js'
import { fuzzyMatchIn } from './publishFuzzy.js'
import { fetchAllRows } from '../lib/fetchAllRows.js'

// Sources that handle their own API enrichment in-scraper (avoid double API calls)
const SELF_ENRICHING_SOURCES = new Set(['dostartu', 'elektronicznezapisy'])

const sources = [
  {
    name: 'maratonypolskie',
    scrape: scrapeMaratonypolskie,
    table: 'scraper_maratonypolskie',
    // name: a recovered full name (wantsEvent in the source) must re-queue the merge.
    // event_types: so must a type read from the discipline icon of a known row.
    knownColumns: 'source_id, name, event_types',
    // The icon gives one coarse type; the enricher's richer list in scraper_all
    // (["trail","ultra"], ["nordic walking","trail"]) must survive a refresh.
    additiveFields: ['event_types'],
    // A known row re-listed for a cut name whose icon now gives no type keeps
    // the type it stored.
    notFetchedWhenKnown: ['event_types'],
    mapRow: (raw) => ({
      name: raw.name,
      date: raw.date,
      location: raw.location || null,
      distances: raw.distances || null,
      event_types: raw.event_types && raw.event_types.length > 0 ? raw.event_types : null,
      source_id: raw.source_id || null,
      source_url: raw.source_url || null,
    }),
  },
  {
    name: 'datasport',
    scrape: scrapeDatasport,
    table: 'scraper_datasport',
    // A "Panel zapisów" page publishes its race categories only through the
    // stats JSON, so rows stored before that was read have no distances. They
    // are read again while the race is still ahead, and so are rows with no
    // regulamin_url, because organizers upload the rules after listing the
    // distances. regulamin_url is read back too, so a re-check that finds no
    // anchor keeps the stored PDF instead of deleting it (see
    // keepStoredRegulamin in sources/datasport.js). The fee and the deadline
    // come from the fee tables of the same page and follow the same two rules
    // (keepStoredTiers).
    knownColumns: 'source_id, date, distances, regulamin_url, price_from, price_to, registration_deadline',
    // The regulamin (step 8.1) knows these better than the page's headings and
    // fee tables, so a re-merged row only fills what is still empty. is_kids is
    // here because datasport never states it: the merge defaults it to false,
    // which would erase the true the enrichment found (22 rows on 2026-12-30).
    fillOnlyFields: ['distances', 'price_from', 'price_to', 'registration_deadline', 'is_kids'],
    mapRow: (raw) => ({
      name: raw.name,
      date: raw.date,
      location: raw.location || null,
      distances: raw.distances || null,
      registration_url: raw.registration_url || null,
      regulamin_url: raw.regulamin_url || null,
      price_from: raw.price_from ?? null,
      price_to: raw.price_to ?? null,
      registration_deadline: raw.registration_deadline || null,
      source_id: raw.source_id,
      source_url: raw.source_url || null,
    }),
  },
  {
    name: 'elektronicznezapisy',
    scrape: scrapeElektronicznezapisy,
    table: 'scraper_elektronicznezapisy',
    // The Cennik opens after the event page is published, so the scraper re-reads
    // future-dated rows that still have no distances, no price or no regulamin.
    knownColumns: 'source_id, date, distances, price_from, regulamin_urls, regulamin_url',
    mapRow: (raw) => ({
      name: raw.name,
      date: raw.date,
      location: raw.location || null,
      distances: raw.distances || null,
      registration_url: raw.registration_url || null,
      regulamin_urls: raw.regulamin_urls && raw.regulamin_urls.length > 0 ? raw.regulamin_urls : null,
      regulamin_url: raw.regulamin_url || null,
      external_website: raw.external_website || null,
      known_source_link: raw.known_source_link || null,
      website: raw.website || null,
      is_kids: raw.is_kids || false,
      price_from: raw.price_from ?? null,
      price_to: raw.price_to ?? null,
      registration_deadline: raw.registration_deadline || null,
      lat: raw.lat ?? null,
      lng: raw.lng ?? null,
      source_id: raw.source_id,
      source_url: raw.source_url || null,
    }),
  },
  {
    name: 'dostartu',
    scrape: scrapeDostartu,
    table: 'scraper_dostartu',
    // Every known event is re-read each run, and organizers add the statute,
    // fee tiers and deadline after listing it. Reading these back lets
    // changedKnownFields clear merged_at when one of them changes, otherwise the
    // new value stays in scraper_dostartu (17534 got its statute that way).
    knownColumns: 'source_id, regulamin_url, registration_deadline, distances, price_from, price_to, website',
    mapRow: (raw) => ({
      name: raw.name,
      date: raw.date,
      registration_deadline: raw.registration_deadline || null,
      location: raw.location || null,
      lat: raw.lat || null,
      lng: raw.lng || null,
      distances: raw.distances || null,
      event_type: raw.event_type || null,
      registration_url: raw.registration_url || null,
      regulamin_url: raw.regulamin_url || null,
      website: raw.website || null,
      is_kids: raw.is_kids || false,
      price_from: raw.price_from ?? null,
      price_to: raw.price_to ?? null,
      source_id: raw.source_id,
      source_url: raw.source_url || null,
    }),
  },
  {
    name: 'timekeeper',
    scrape: scrapeTimekeeper,
    table: 'scraper_timekeeper',
    // scrape() now emits price_from/price_to off the "Koszt uczestnictwa" card, but
    // scraper_timekeeper has neither column, so they are dropped here and no published
    // row changes yet. Mapping them before the columns exist fails every insert with
    // `column "price_from" of relation "scraper_timekeeper" does not exist`, which is
    // why they are left out rather than added optimistically. One migration opens it:
    //
    //   ALTER TABLE scraper_timekeeper ADD COLUMN IF NOT EXISTS price_from numeric;
    //   ALTER TABLE scraper_timekeeper ADD COLUMN IF NOT EXISTS price_to   numeric;
    //
    // then add `price_from: raw.price_from ?? null` and `price_to: raw.price_to ?? null`
    // below and re-scrape; the rest of the pipeline already carries a 0 through
    // (toIntPrice keeps it, priceUpdate skips only null and undefined).
    mapRow: (raw) => ({
      name: raw.name,
      date: raw.date,
      location: raw.location || null,
      distances: raw.distances || null,
      registration_url: raw.registration_url || null,
      regulamin_url: raw.regulamin_url || null,
      website: raw.website || null,
      source_id: raw.source_id,
      source_url: raw.source_url || null,
    }),
  },
  {
    name: 'supersport',
    scrape: scrapeSupersport,
    table: 'scraper_supersport',
    mapRow: (raw) => ({
      name: raw.name,
      date: raw.date,
      location: raw.location || null,
      distances: raw.distances || null,
      registration_url: raw.registration_url || null,
      regulamin_url: raw.regulamin_url || null,
      website: raw.website || null,
      is_kids: raw.is_kids || false,
      source_id: raw.source_id,
      source_url: raw.source_url || null,
    }),
  },
  {
    name: 'zmierzymyczas',
    scrape: scrapeZmierzymyczas,
    table: 'scraper_zmierzymyczas',
    // Registration opens after the event page is published, so the scraper re-reads
    // future-dated rows that still have no registration_url.
    knownColumns: 'source_id, date, registration_url',
    // Columns added in 20261214140000_scraper_zmierzymyczas_portal.sql.
    mapRow: (raw) => ({
      name: raw.name,
      date: raw.date,
      location: raw.location || null,
      voivodeship: raw.voivodeship || null,
      distances: raw.distances || null,
      registration_url: raw.registration_url || null,
      registration_deadline: raw.registration_deadline || null,
      regulamin_url: raw.regulamin_url || null,
      website: raw.website || null,
      is_kids: raw.is_kids || false,
      event_types: raw.event_types && raw.event_types.length > 0 ? raw.event_types : null,
      price_from: raw.price_from ?? null,
      price_to: raw.price_to ?? null,
      source_id: raw.source_id,
      source_url: raw.source_url || null,
    }),
  },
  {
    name: 'b4sport',
    scrape: scrapeB4sport,
    table: 'scraper_b4sport',
    // date: a reused registration form is a new edition or a moved date, see
    // editionKey() in sources/b4sport.js. regulamin_url and website are read
    // back so a re-emitted row does not erase them.
    knownColumns: 'source_id, date, regulamin_url, website',
    mapRow: (raw) => ({
      name: raw.name,
      date: raw.date,
      location: raw.location || null,
      distances: raw.distances || null,
      registration_url: raw.registration_url || null,
      regulamin_url: raw.regulamin_url || null,
      website: raw.website || null,
      source_id: raw.source_id,
      source_url: raw.source_url || null,
    }),
  },
  {
    name: 'raatiming',
    scrape: scrapeRaatiming,
    table: 'scraper_raatiming',
    mapRow: (raw) => ({
      name: raw.name,
      date: raw.date,
      distances: raw.distances || null,
      registration_url: raw.registration_url || null,
      regulamin_url: raw.regulamin_url || null,
      website: raw.website || null,
      source_id: raw.source_id,
      source_url: raw.source_url || null,
    }),
  },
  {
    name: 'lumisport',
    scrape: scrapeLumisport,
    table: 'scraper_lumisport',
    // The regulamin link is read from the product page, which the scraper fetches
    // only for a new slug, so a known row comes back with regulamin_url null.
    // existingRowUpdate leaves the stored value alone instead of writing that null.
    notFetchedWhenKnown: ['regulamin_url'],
    mapRow: (raw) => ({
      name: raw.name,
      date: raw.date,
      location: raw.location || null,
      distances: raw.distances || null,
      registration_url: raw.registration_url || null,
      regulamin_url: raw.regulamin_url || null,
      website: raw.website || null,
      is_kids: raw.is_kids || false,
      price_from: raw.price_from ?? null,
      price_to: raw.price_to ?? null,
      source_id: raw.source_id,
      source_url: raw.source_url || null,
    }),
  },
  {
    name: 'protiming24',
    scrape: scrapeProtiming24,
    table: 'scraper_protiming24',
    mapRow: (raw) => ({
      name: raw.name,
      date: raw.date,
      location: raw.location || null,
      distances: raw.distances || null,
      registration_url: raw.registration_url || null,
      regulamin_url: raw.regulamin_url || null,
      website: raw.website || null,
      is_kids: raw.is_kids || false,
      event_types: raw.event_types && raw.event_types.length > 0 ? raw.event_types : null,
      source_id: raw.source_id,
      source_url: raw.source_url || null,
    }),
  },
  {
    name: 'superczas',
    scrape: scrapeSuperczas,
    table: 'scraper_superczas',
    mapRow: (raw) => ({
      name: raw.name,
      date: raw.date,
      location: raw.location || null,
      distances: raw.distances || null,
      registration_url: raw.registration_url || null,
      registration_deadline: raw.registration_deadline || null,
      regulamin_url: raw.regulamin_url || null,
      website: raw.website || null,
      is_kids: raw.is_kids || false,
      event_types: raw.event_types && raw.event_types.length > 0 ? raw.event_types : null,
      source_id: raw.source_id,
      source_url: raw.source_url || null,
    }),
  },
  {
    name: 'bgtimesport',
    scrape: scrapeBgtimesport,
    table: 'scraper_bgtimesport',
    mapRow: (raw) => ({
      name: raw.name,
      date: raw.date,
      location: raw.location || null,
      distances: raw.distances || null,
      registration_url: raw.registration_url || null,
      regulamin_url: raw.regulamin_url || null,
      website: raw.website || null,
      is_kids: raw.is_kids || false,
      price_from: raw.price_from ?? null,
      price_to: raw.price_to ?? null,
      event_types: raw.event_types && raw.event_types.length > 0 ? raw.event_types : null,
      source_id: raw.source_id,
      source_url: raw.source_url || null,
    }),
  },
  {
    name: 'rajsportactive',
    scrape: scrapeRajsportactive,
    table: 'scraper_rajsportactive',
    mapRow: (raw) => ({
      name: raw.name,
      date: raw.date,
      location: raw.location || null,
      distances: raw.distances || null,
      registration_url: raw.registration_url || null,
      regulamin_url: raw.regulamin_url || null,
      website: raw.website || null,
      is_kids: raw.is_kids || false,
      event_types: raw.event_types && raw.event_types.length > 0 ? raw.event_types : null,
      source_id: raw.source_id,
      source_url: raw.source_url || null,
    }),
  },
  {
    name: 'sporttime',
    scrape: scrapeSporttime,
    table: 'scraper_sporttime',
    mapRow: (raw) => ({
      name: raw.name,
      date: raw.date,
      location: raw.location || null,
      distances: raw.distances || null,
      registration_url: raw.registration_url || null,
      regulamin_url: raw.regulamin_url || null,
      website: raw.website || null,
      is_kids: raw.is_kids || false,
      event_types: raw.event_types && raw.event_types.length > 0 ? raw.event_types : null,
      price_from: raw.price_from ?? null,
      price_to: raw.price_to ?? null,
      lat: raw.lat ?? null,
      lng: raw.lng ?? null,
      source_id: raw.source_id,
      source_url: raw.source_url || null,
    }),
  },
  {
    name: 'wbtiming',
    scrape: scrapeWbtiming,
    table: 'scraper_wbtiming',
    mapRow: (raw) => ({
      name: raw.name,
      date: raw.date,
      location: raw.location || null,
      distances: raw.distances || null,
      registration_url: raw.registration_url || null,
      regulamin_url: raw.regulamin_url || null,
      website: raw.website || null,
      is_kids: raw.is_kids || false,
      event_types: raw.event_types && raw.event_types.length > 0 ? raw.event_types : null,
      price_from: raw.price_from ?? null,
      price_to: raw.price_to ?? null,
      lat: raw.lat ?? null,
      lng: raw.lng ?? null,
      source_id: raw.source_id,
      source_url: raw.source_url || null,
    }),
  },
  {
    name: 'czasomierzyk',
    scrape: scrapeCzasomierzyk,
    table: 'scraper_czasomierzyk',
    mapRow: (raw) => ({
      name: raw.name,
      date: raw.date,
      location: raw.location || null,
      distances: raw.distances || null,
      registration_url: raw.registration_url || null,
      regulamin_url: raw.regulamin_url || null,
      website: raw.website || null,
      is_kids: raw.is_kids || false,
      event_types: raw.event_types && raw.event_types.length > 0 ? raw.event_types : null,
      price_from: raw.price_from ?? null,
      price_to: raw.price_to ?? null,
      lat: raw.lat ?? null,
      lng: raw.lng ?? null,
      source_id: raw.source_id,
      source_url: raw.source_url || null,
    }),
  },
  {
    name: 'kepasport',
    scrape: scrapeKepasport,
    table: 'scraper_kepasport',
    mapRow: (raw) => ({
      name: raw.name,
      date: raw.date,
      location: raw.location || null,
      distances: raw.distances || null,
      registration_url: raw.registration_url || null,
      regulamin_url: raw.regulamin_url || null,
      website: raw.website || null,
      is_kids: raw.is_kids || false,
      event_types: raw.event_types && raw.event_types.length > 0 ? raw.event_types : null,
      price_from: raw.price_from ?? null,
      price_to: raw.price_to ?? null,
      lat: raw.lat ?? null,
      lng: raw.lng ?? null,
      source_id: raw.source_id,
      source_url: raw.source_url || null,
    }),
  },
  {
    name: 'inessport',
    scrape: scrapeInessport,
    table: 'scraper_inessport',
    // A race announced before sign-ups open gets its form link from the
    // "Zapisy od" date, but a link that appears on a row the pipeline already
    // holds would never leave this table without being compared here.
    knownColumns: 'source_id, date, registration_url',
    mapRow: (raw) => ({
      name: raw.name,
      date: raw.date,
      location: raw.location || null,
      distances: raw.distances || null,
      registration_url: raw.registration_url || null,
      regulamin_url: raw.regulamin_url || null,
      website: raw.website || null,
      is_kids: raw.is_kids || false,
      event_types: raw.event_types && raw.event_types.length > 0 ? raw.event_types : null,
      price_from: raw.price_from ?? null,
      price_to: raw.price_to ?? null,
      lat: raw.lat ?? null,
      lng: raw.lng ?? null,
      source_id: raw.source_id,
      source_url: raw.source_url || null,
    }),
  },
  {
    name: 'aleczas',
    scrape: scrapeAleczas,
    table: 'scraper_aleczas',
    mapRow: (raw) => ({
      name: raw.name,
      date: raw.date,
      location: raw.location || null,
      distances: raw.distances || null,
      registration_url: raw.registration_url || null,
      regulamin_url: raw.regulamin_url || null,
      website: raw.website || null,
      is_kids: raw.is_kids || false,
      event_types: raw.event_types && raw.event_types.length > 0 ? raw.event_types : null,
      price_from: raw.price_from ?? null,
      price_to: raw.price_to ?? null,
      registration_deadline: raw.registration_deadline || null,
      lat: raw.lat ?? null,
      lng: raw.lng ?? null,
      source_id: raw.source_id,
      source_url: raw.source_url || null,
    }),
  },
  {
    name: 'maratonczykpomiarczasu',
    scrape: scrapeMaratonczykpomiarczasu,
    table: 'scraper_maratonczykpomiarczasu',
    // registration_url, date and name let a calendar card find the row it was
    // stored as before the site moved (assignIds in the source), so the id stays.
    knownColumns: 'source_id, registration_url, date, name',
    mapRow: (raw) => ({
      name: raw.name,
      date: raw.date,
      location: raw.location || null,
      voivodeship: raw.voivodeship || null,
      distances: raw.distances || null,
      registration_url: raw.registration_url || null,
      regulamin_url: raw.regulamin_url || null,
      website: raw.website || null,
      is_kids: raw.is_kids || false,
      event_types: raw.event_types && raw.event_types.length > 0 ? raw.event_types : null,
      price_from: raw.price_from ?? null,
      price_to: raw.price_to ?? null,
      registration_deadline: raw.registration_deadline || null,
      lat: raw.lat ?? null,
      lng: raw.lng ?? null,
      source_id: raw.source_id,
      source_url: raw.source_url || null,
    }),
  },
  {
    name: 'timing4u',
    scrape: scrapeTiming4u,
    table: 'scraper_timing4u',
    mapRow: (raw) => ({
      name: raw.name,
      date: raw.date,
      location: raw.location || null,
      distances: raw.distances || null,
      registration_url: raw.registration_url || null,
      registration_deadline: raw.registration_deadline || null,
      regulamin_url: raw.regulamin_url || null,
      website: raw.website || null,
      is_kids: raw.is_kids || false,
      event_types: raw.event_types && raw.event_types.length > 0 ? raw.event_types : null,
      price_from: raw.price_from ?? null,
      price_to: raw.price_to ?? null,
      lat: raw.lat ?? null,
      lng: raw.lng ?? null,
      source_id: raw.source_id,
      source_url: raw.source_url || null,
    }),
  },
  {
    name: 'zapisyonline',
    scrape: scrapeZapisyonline,
    table: 'scraper_zapisyonline',
    // Read back so scrape() can re-check future rows stored without a regulamin.
    knownColumns: 'source_id, date, regulamin_url, registration_deadline',
    // A re-check emits only what it re-read; mapping it to the full row would
    // write null over the stored distances, prices, website and lat/lng.
    mapRow: (raw) => raw.partial ? {
      name: raw.name,
      date: raw.date,
      regulamin_url: raw.regulamin_url,
      ...(raw.registration_deadline ? { registration_deadline: raw.registration_deadline } : {}),
      source_id: raw.source_id,
    } : ({
      name: raw.name,
      date: raw.date,
      location: raw.location || null,
      voivodeship: raw.voivodeship || null,
      distances: raw.distances || null,
      registration_url: raw.registration_url || null,
      registration_deadline: raw.registration_deadline || null,
      regulamin_url: raw.regulamin_url || null,
      website: raw.website || null,
      is_kids: raw.is_kids || false,
      event_types: raw.event_types && raw.event_types.length > 0 ? raw.event_types : null,
      price_from: raw.price_from ?? null,
      price_to: raw.price_to ?? null,
      lat: raw.lat ?? null,
      lng: raw.lng ?? null,
      source_id: raw.source_id,
      source_url: raw.source_url || null,
    }),
  },
  {
    name: 'foxter',
    scrape: scrapeFoxter,
    table: 'scraper_foxter',
    mapRow: (raw) => ({
      name: raw.name,
      date: raw.date,
      location: raw.location || null,
      distances: raw.distances || null,
      registration_url: raw.registration_url || null,
      registration_deadline: raw.registration_deadline || null,
      regulamin_url: raw.regulamin_url || null,
      website: raw.website || null,
      is_kids: raw.is_kids || false,
      event_types: raw.event_types && raw.event_types.length > 0 ? raw.event_types : null,
      price_from: raw.price_from ?? null,
      price_to: raw.price_to ?? null,
      lat: raw.lat ?? null,
      lng: raw.lng ?? null,
      source_id: raw.source_id,
      source_url: raw.source_url || null,
    }),
  },
  {
    name: 'herkules',
    scrape: scrapeHerkules,
    table: 'scraper_herkules',
    mapRow: (raw) => ({
      name: raw.name,
      date: raw.date,
      location: raw.location || null,
      distances: raw.distances || null,
      registration_url: raw.registration_url || null,
      regulamin_url: raw.regulamin_url || null,
      website: raw.website || null,
      is_kids: raw.is_kids || false,
      event_types: raw.event_types && raw.event_types.length > 0 ? raw.event_types : null,
      source_id: raw.source_id,
      source_url: raw.source_url || null,
    }),
  },
  {
    name: 'zapisyvaldano',
    scrape: scrapeZapisyvaldano,
    table: 'scraper_zapisyvaldano',
    mapRow: (raw) => ({
      name: raw.name,
      date: raw.date,
      location: raw.location || null,
      distances: raw.distances || null,
      registration_url: raw.registration_url || null,
      registration_deadline: raw.registration_deadline || null,
      regulamin_url: raw.regulamin_url || null,
      website: raw.website || null,
      is_kids: raw.is_kids || false,
      event_types: raw.event_types && raw.event_types.length > 0 ? raw.event_types : null,
      price_from: raw.price_from ?? null,
      price_to: raw.price_to ?? null,
      lat: raw.lat ?? null,
      lng: raw.lng ?? null,
      source_id: raw.source_id,
      source_url: raw.source_url || null,
    }),
  },
  {
    name: 'pomiaryczasu',
    scrape: scrapePomiaryczasu,
    table: 'scraper_pomiaryczasu',
    knownColumns: 'source_id, registration_url, website',
    mapRow: (raw) => ({
      name: raw.name,
      date: raw.date,
      location: raw.location || null,
      distances: raw.distances || null,
      registration_url: raw.registration_url || null,
      registration_deadline: raw.registration_deadline || null,
      regulamin_url: raw.regulamin_url || null,
      website: raw.website || null,
      is_kids: raw.is_kids || false,
      event_types: raw.event_types && raw.event_types.length > 0 ? raw.event_types : null,
      price_from: raw.price_from ?? null,
      price_to: raw.price_to ?? null,
      lat: raw.lat ?? null,
      lng: raw.lng ?? null,
      source_id: raw.source_id,
      source_url: raw.source_url || null,
    }),
  },
  {
    name: 'pifsport',
    scrape: scrapePifsport,
    table: 'scraper_pifsport',
    mapRow: (raw) => ({
      name: raw.name,
      date: raw.date,
      location: raw.location || null,
      distances: raw.distances || null,
      registration_url: raw.registration_url || null,
      registration_deadline: raw.registration_deadline || null,
      regulamin_url: raw.regulamin_url || null,
      website: raw.website || null,
      is_kids: raw.is_kids || false,
      event_types: raw.event_types && raw.event_types.length > 0 ? raw.event_types : null,
      price_from: raw.price_from ?? null,
      price_to: raw.price_to ?? null,
      lat: raw.lat ?? null,
      lng: raw.lng ?? null,
      source_id: raw.source_id,
      source_url: raw.source_url || null,
    }),
  },
  {
    name: 'egepard',
    scrape: scrapeEgepard,
    table: 'scraper_egepard',
    mapRow: (raw) => ({
      name: raw.name,
      date: raw.date,
      location: raw.location || null,
      distances: raw.distances || null,
      registration_url: raw.registration_url || null,
      registration_deadline: raw.registration_deadline || null,
      regulamin_url: raw.regulamin_url || null,
      website: raw.website || null,
      is_kids: raw.is_kids || false,
      event_types: raw.event_types && raw.event_types.length > 0 ? raw.event_types : null,
      price_from: raw.price_from ?? null,
      price_to: raw.price_to ?? null,
      lat: raw.lat ?? null,
      lng: raw.lng ?? null,
      source_id: raw.source_id,
      source_url: raw.source_url || null,
    }),
  },
  {
    name: 'timesport',
    scrape: scrapeTimesport,
    table: 'scraper_timesport',
    mapRow: (raw) => ({
      name: raw.name,
      date: raw.date,
      location: raw.location || null,
      voivodeship: raw.voivodeship || null,
      distances: raw.distances || null,
      registration_url: raw.registration_url || null,
      registration_deadline: raw.registration_deadline || null,
      regulamin_url: raw.regulamin_url || null,
      website: raw.website || null,
      is_kids: raw.is_kids || false,
      event_types: raw.event_types && raw.event_types.length > 0 ? raw.event_types : null,
      price_from: raw.price_from ?? null,
      price_to: raw.price_to ?? null,
      lat: raw.lat ?? null,
      lng: raw.lng ?? null,
      source_id: raw.source_id,
      source_url: raw.source_url || null,
    }),
  },
  {
    name: 'plustiming',
    scrape: scrapePlustiming,
    table: 'scraper_plustiming',
    mapRow: (raw) => ({
      name: raw.name,
      date: raw.date,
      location: raw.location || null,
      distances: raw.distances || null,
      registration_url: raw.registration_url || null,
      registration_deadline: raw.registration_deadline || null,
      regulamin_url: raw.regulamin_url || null,
      website: raw.website || null,
      is_kids: raw.is_kids || false,
      event_types: raw.event_types && raw.event_types.length > 0 ? raw.event_types : null,
      price_from: raw.price_from ?? null,
      price_to: raw.price_to ?? null,
      lat: raw.lat ?? null,
      lng: raw.lng ?? null,
      source_id: raw.source_id,
      source_url: raw.source_url || null,
    }),
  },
  {
    name: 'biegnijmy',
    scrape: scrapeBiegnijmy,
    table: 'scraper_biegnijmy',
    mapRow: (raw) => ({
      name: raw.name,
      date: raw.date,
      location: raw.location || null,
      distances: raw.distances || null,
      registration_url: raw.registration_url || null,
      registration_deadline: raw.registration_deadline || null,
      regulamin_url: raw.regulamin_url || null,
      website: raw.website || null,
      is_kids: raw.is_kids || false,
      event_types: raw.event_types && raw.event_types.length > 0 ? raw.event_types : null,
      price_from: raw.price_from ?? null,
      price_to: raw.price_to ?? null,
      lat: raw.lat ?? null,
      lng: raw.lng ?? null,
      source_id: raw.source_id,
      source_url: raw.source_url || null,
    }),
  },
  {
    name: 'motivato',
    scrape: scrapeMotivato,
    table: 'scraper_motivato',
    // A type read from the surface of a known row must re-queue the merge.
    knownColumns: 'source_id, event_types',
    // The surface gives one coarse type; it never replaces the enricher's list.
    additiveFields: ['event_types'],
    // The enricher knows these better than the listing card, whose "zapisy" link
    // is often not a sign-up page, so a re-merged row only fills what is empty.
    fillOnlyFields: ['distances', 'registration_url', 'registration_deadline', 'regulamin_url', 'website', 'is_kids'],
    mapRow: (raw) => ({
      name: raw.name,
      date: raw.date,
      location: raw.location || null,
      distances: raw.distances || null,
      registration_url: raw.registration_url || null,
      registration_deadline: raw.registration_deadline || null,
      regulamin_url: raw.regulamin_url || null,
      website: raw.website || null,
      is_kids: raw.is_kids || false,
      event_types: raw.event_types && raw.event_types.length > 0 ? raw.event_types : null,
      price_from: raw.price_from ?? null,
      price_to: raw.price_to ?? null,
      lat: raw.lat ?? null,
      lng: raw.lng ?? null,
      source_id: raw.source_id,
      source_url: raw.source_url || null,
    }),
  },
  {
    name: 'biegigorskie',
    scrape: scrapeBiegigorskie,
    table: 'scraper_biegigorskie',
    mapRow: (raw) => ({
      name: raw.name,
      date: raw.date,
      location: raw.location || null,
      distances: raw.distances || null,
      registration_url: raw.registration_url || null,
      registration_deadline: raw.registration_deadline || null,
      regulamin_url: raw.regulamin_url || null,
      website: raw.website || null,
      is_kids: raw.is_kids || false,
      event_types: raw.event_types && raw.event_types.length > 0 ? raw.event_types : null,
      price_from: raw.price_from ?? null,
      price_to: raw.price_to ?? null,
      lat: raw.lat ?? null,
      lng: raw.lng ?? null,
      source_id: raw.source_id,
      source_url: raw.source_url || null,
    }),
  },
  {
    name: 'chronotex',
    scrape: scrapeChronotex,
    table: 'scraper_chronotex',
    mapRow: (raw) => ({
      name: raw.name,
      date: raw.date,
      location: raw.location || null,
      distances: raw.distances || null,
      registration_url: raw.registration_url || null,
      registration_deadline: raw.registration_deadline || null,
      regulamin_url: raw.regulamin_url || null,
      website: raw.website || null,
      is_kids: raw.is_kids || false,
      event_types: raw.event_types && raw.event_types.length > 0 ? raw.event_types : null,
      price_from: raw.price_from ?? null,
      price_to: raw.price_to ?? null,
      source_id: raw.source_id,
      source_url: raw.source_url || null,
    }),
  },
  {
    name: 'raxero',
    scrape: scrapeRaxero,
    table: 'scraper_raxero',
    mapRow: (raw) => ({
      name: raw.name,
      date: raw.date,
      location: raw.location || null,
      distances: raw.distances || null,
      registration_url: raw.registration_url || null,
      registration_deadline: raw.registration_deadline || null,
      regulamin_url: raw.regulamin_url || null,
      website: raw.website || null,
      is_kids: raw.is_kids || false,
      event_types: raw.event_types && raw.event_types.length > 0 ? raw.event_types : null,
      price_from: raw.price_from ?? null,
      price_to: raw.price_to ?? null,
      lat: raw.lat ?? null,
      lng: raw.lng ?? null,
      source_id: raw.source_id,
      source_url: raw.source_url || null,
    }),
  },
  {
    name: 'botaniczna5',
    scrape: scrapeBotaniczna5,
    table: 'scraper_botaniczna5',
    mapRow: (raw) => ({
      name: raw.name,
      date: raw.date,
      location: raw.location || null,
      voivodeship: raw.voivodeship || null,
      distances: raw.distances || null,
      registration_url: raw.registration_url || null,
      registration_deadline: raw.registration_deadline || null,
      regulamin_url: raw.regulamin_url || null,
      website: raw.website || null,
      is_kids: raw.is_kids || false,
      event_types: raw.event_types && raw.event_types.length > 0 ? raw.event_types : null,
      price_from: raw.price_from ?? null,
      price_to: raw.price_to ?? null,
      lat: raw.lat ?? null,
      lng: raw.lng ?? null,
      source_id: raw.source_id,
      source_url: raw.source_url || null,
    }),
  },
  {
    name: 'ststiming',
    scrape: scrapeStstiming,
    table: 'scraper_ststiming',
    mapRow: (raw) => ({
      name: raw.name,
      date: raw.date,
      location: raw.location || null,
      distances: raw.distances || null,
      registration_url: raw.registration_url || null,
      registration_deadline: raw.registration_deadline || null,
      regulamin_url: raw.regulamin_url || null,
      website: raw.website || null,
      is_kids: raw.is_kids || false,
      event_types: raw.event_types && raw.event_types.length > 0 ? raw.event_types : null,
      price_from: raw.price_from ?? null,
      price_to: raw.price_to ?? null,
      lat: raw.lat ?? null,
      lng: raw.lng ?? null,
      source_id: raw.source_id,
      source_url: raw.source_url || null,
    }),
  },
  {
    name: 'biegiwlkp',
    scrape: scrapeBiegiwlkp,
    table: 'scraper_biegiwlkp',
    mapRow: (raw) => ({
      name: raw.name,
      date: raw.date,
      location: raw.location || null,
      voivodeship: raw.voivodeship || null,
      distances: raw.distances || null,
      registration_url: raw.registration_url || null,
      registration_deadline: raw.registration_deadline || null,
      regulamin_url: raw.regulamin_url || null,
      website: raw.website || null,
      is_kids: raw.is_kids || false,
      event_types: raw.event_types && raw.event_types.length > 0 ? raw.event_types : null,
      price_from: raw.price_from ?? null,
      price_to: raw.price_to ?? null,
      lat: raw.lat ?? null,
      lng: raw.lng ?? null,
      source_id: raw.source_id,
      source_url: raw.source_url || null,
    }),
  },
  {
    name: 'ultimasport',
    scrape: scrapeUltimasport,
    table: 'scraper_ultimasport',
    mapRow: (raw) => ({
      name: raw.name,
      date: raw.date,
      location: raw.location || null,
      distances: raw.distances || null,
      registration_url: raw.registration_url || null,
      registration_deadline: raw.registration_deadline || null,
      regulamin_url: raw.regulamin_url || null,
      website: raw.website || null,
      is_kids: raw.is_kids || false,
      event_types: raw.event_types && raw.event_types.length > 0 ? raw.event_types : null,
      price_from: raw.price_from ?? null,
      price_to: raw.price_to ?? null,
      lat: raw.lat ?? null,
      lng: raw.lng ?? null,
      source_id: raw.source_id,
      source_url: raw.source_url || null,
    }),
  },
  {
    name: 'catchtime',
    scrape: scrapeCatchtime,
    table: 'scraper_catchtime',
    mapRow: (raw) => ({
      name: raw.name,
      date: raw.date,
      location: raw.location || null,
      distances: raw.distances || null,
      registration_url: raw.registration_url || null,
      registration_deadline: raw.registration_deadline || null,
      regulamin_url: raw.regulamin_url || null,
      website: raw.website || null,
      is_kids: raw.is_kids || false,
      event_types: raw.event_types && raw.event_types.length > 0 ? raw.event_types : null,
      price_from: raw.price_from ?? null,
      price_to: raw.price_to ?? null,
      lat: raw.lat ?? null,
      lng: raw.lng ?? null,
      source_id: raw.source_id,
      source_url: raw.source_url || null,
    }),
  },
  {
    name: 'zapisyinfo',
    scrape: scrapeZapisyinfo,
    table: 'scraper_zapisyinfo',
    mapRow: (raw) => ({
      name: raw.name,
      date: raw.date,
      location: raw.location || null,
      distances: raw.distances || null,
      registration_url: raw.registration_url || null,
      registration_deadline: raw.registration_deadline || null,
      regulamin_url: raw.regulamin_url || null,
      website: raw.website || null,
      is_kids: raw.is_kids || false,
      event_types: raw.event_types && raw.event_types.length > 0 ? raw.event_types : null,
      price_from: raw.price_from ?? null,
      price_to: raw.price_to ?? null,
      lat: raw.lat ?? null,
      lng: raw.lng ?? null,
      source_id: raw.source_id,
      source_url: raw.source_url || null,
    }),
  },
  {
    name: 'etiming',
    scrape: scrapeEtiming,
    table: 'scraper_etiming',
    mapRow: (raw) => ({
      name: raw.name,
      date: raw.date,
      location: raw.location || null,
      distances: raw.distances || null,
      registration_url: raw.registration_url || null,
      registration_deadline: raw.registration_deadline || null,
      regulamin_url: raw.regulamin_url || null,
      website: raw.website || null,
      is_kids: raw.is_kids || false,
      event_types: raw.event_types && raw.event_types.length > 0 ? raw.event_types : null,
      price_from: raw.price_from ?? null,
      price_to: raw.price_to ?? null,
      lat: raw.lat ?? null,
      lng: raw.lng ?? null,
      source_id: raw.source_id,
      source_url: raw.source_url || null,
    }),
  },
]

async function runPipeline({ force = [], only = [] } = {}) {
  if (!supabase) {
    console.error('[pipeline] Supabase not configured, cannot store scraped data')
    return { sources: [] }
  }

  console.log('[pipeline] Starting scrape run...')
  const results = { sources: [] }

  const activeSources = only.length
    ? sources.filter(s => only.includes(s.name))
    : sources

  for (const source of activeSources) {
    const stats = { source: source.name, found: 0, upserted: 0, errors: [] }

    try {
      const isForced = force.includes(source.name)
      let knownIds = new Set()
      let knownRows = new Map()
      if (isForced) {
        const { error: deleteError } = await supabase.from(source.table).delete().not('id', 'is', null)
        if (deleteError) throw new Error(`Force clear failed: ${deleteError.message}`)
        console.log(`[pipeline] ${source.name}: FORCE mode — cleared table`)
      } else {
        // A known source_id says the row exists, not that it is complete. A source
        // that wants to re-check incomplete rows declares `knownColumns` and reads
        // the stored values back through knownRows. Tables differ in shape, so the
        // default stays the id-only select every table supports.
        // Paged: PostgREST caps a response at 1000 rows, and an id past the cap
        // would look new (a needless detail fetch, or a duplicate row for b4sport's
        // editionKey). A failed read throws: an empty known set would re-insert
        // the whole table.
        const existing = await fetchAllRows(
          () => supabase.from(source.table).select(source.knownColumns || 'source_id').order('id'),
          { label: `${source.table} known ids` },
        )
        knownIds = new Set(existing.map(r => r.source_id))
        knownRows = new Map(existing.map(r => [r.source_id, r]))
        console.log(`[pipeline] ${source.name}: ${knownIds.size} events already in DB`)
      }

      let rawEvents = await source.scrape({ knownIds, knownRows })
      stats.found = rawEvents.length

      // API-enrich any events whose registration_url points to a known API platform
      // (dostartu, zapisy.mktime.pl, zapisy.o-timing.pl). Skip sources that already
      // do this in-scraper to avoid redundant API calls.
      if (!SELF_ENRICHING_SOURCES.has(source.name)) {
        let enrichCount = 0
        for (let j = 0; j < rawEvents.length; j++) {
          if (!isDostartuLikeUrl(rawEvents[j].registration_url)) continue
          if (enrichCount === 0) {
            console.log(`[pipeline] ${source.name}: API-enriching dostartu-linked event(s)`)
          }
          rawEvents[j] = await enrichFromUrl(rawEvents[j])
          enrichCount++
          await new Promise(r => setTimeout(r, 300))
        }
      }

      const rows = []
      for (const raw of rawEvents) {
        try {
          const row = source.mapRow(raw)
          if (row.name && row.date) rows.push(row)
        } catch (err) {
          stats.errors.push({ raw: raw.name, message: err.message })
        }
      }

      // Split into new rows (insert) and existing rows (selective update).
      // Full upsert on existing rows resets merged_at to null, causing
      // merge to re-process the same events every run.
      const newRows = rows.filter(r => !knownIds.has(r.source_id))
      const existingRows = rows.filter(r => knownIds.has(r.source_id))

      // Insert new rows
      for (let i = 0; i < newRows.length; i += 50) {
        const batch = newRows.slice(i, i + 50)
        const { error } = await supabase
          .from(source.table)
          .insert(batch)

        if (error) {
          stats.errors.push({ raw: null, message: `Batch insert failed: ${error.message}` })
        } else {
          stats.upserted += batch.length
        }
      }

      // Update existing rows but preserve merged_at so merge doesn't re-process
      // them — unless the row actually changed, in which case the merge has to
      // see it again or the new value never leaves this table.
      for (const row of existingRows) {
        const { source_id } = row
        const fields = existingRowUpdate(row, source)
        const changed = changedKnownFields(row, knownRows.get(source_id), source.knownColumns)
        if (changed.length > 0) {
          fields.merged_at = null
          console.log(`[pipeline] ${source.name}:${source_id} changed ${changed.join(', ')} — queued for re-merge`)
        }
        const { error } = await supabase
          .from(source.table)
          .update(fields)
          .eq('source_id', source_id)

        if (error) {
          stats.errors.push({ raw: row.name, message: `Update failed: ${error.message}` })
        } else {
          stats.upserted++
        }
      }
    } catch (err) {
      stats.errors.push({ raw: null, message: `Source failed: ${err.message}` })
    }

    results.sources.push(stats)
    console.log(`[pipeline] ${source.name}: found=${stats.found} upserted=${stats.upserted} errors=${stats.errors.length}`)
  }

  console.log('[pipeline] Scrape run complete (raw data stored in source tables)')
  return results
}

// The columns the selective UPDATE of a known row writes: every mapped field but
// source_id, minus a null in a column the source lists in notFetchedWhenKnown.
// Such a source reads that column only on a row's first scrape, so its null on a
// known row means "not fetched", not "gone", and writing it would erase the stored
// value (lumisport's regulamin_url did, on every run).
export function existingRowUpdate(row, source) {
  const { source_id, ...fields } = row
  for (const column of source?.notFetchedWhenKnown || []) {
    if (fields[column] == null) delete fields[column]
  }
  return fields
}

// Which of a source's knownColumns does this freshly scraped row actually change?
//
// run-merge reads raw rows only where merged_at IS NULL, and the existing-row
// update below deliberately preserves merged_at so an unchanged row is not
// re-merged every night. That combination silently swallowed the whole point of
// a re-check: a recovered registration_url landed in scraper_<source> and stopped
// there, never reaching scraper_all or calendar_events. Clearing merged_at on a
// row whose value actually changed puts it back in front of the merge without
// re-merging the thousands that did not.
//
// Only knownColumns can be compared, because only those were read back. A source
// that declares none is unchanged in behaviour, which is most of them (nine declare it).
export function changedKnownFields(row, known, knownColumns) {
  if (!knownColumns || !known) return []
  const columns = String(knownColumns).split(',').map((c) => c.trim()).filter(Boolean)
  // null and undefined are the same absence here: a scraper omits a field it did
  // not find, and the column holds NULL. Treating those as different would clear
  // merged_at on every run for every row. An array column (event_types) is
  // compared by value: two equal arrays are never the same object.
  const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null)
  // A value the source dropped is stored but queues nothing: the merge skips an empty
  // value, so the re-merge could not deliver it, only write the other raw fields over
  // the enriched ones (dostartu's statute address of a file nobody uploaded).
  const gone = (v) => v == null || v === '' || (Array.isArray(v) && v.length === 0)
  return columns.filter((c) => c !== 'source_id' && !gone(row[c]) && !same(row[c], known[c]))
}

// --- Helpers for scraper_all dedup ---

// A terrain type already stored (the enricher read the regulamin) is not joined
// by a different one from the source: ["uliczny"] never becomes ["uliczny","trail"].
const ADDITIVE_TERRAIN = new Set(['trail', 'ocr', 'uliczny'])

/**
 * An array field a source only adds to (its `additiveFields`): the stored values
 * plus the incoming ones, or null when the incoming adds nothing, so the merge
 * leaves the row alone instead of replacing a richer list with a shorter one.
 */
export function unionArray(existing, incoming) {
  const have = Array.isArray(existing) ? existing : []
  const hasTerrain = have.some((v) => ADDITIVE_TERRAIN.has(v))
  const added = (incoming || []).filter((v) => !have.includes(v) && !(hasTerrain && ADDITIVE_TERRAIN.has(v)))
  return added.length > 0 ? [...have, ...added] : null
}

function isEmpty(val) {
  return val === null || val === undefined ||
    (Array.isArray(val) && val.length === 0) ||
    val === ''
}

/**
 * Coerce a raw scraper price to the integer `scraper_all` stores.
 *
 * 21 of the 23 scraper tables hold price as `numeric` while `scraper_all` and
 * `calendar_events` are `integer`, so a fractional price reached Postgres as-is and
 * failed the whole row's merge with `invalid input syntax for type integer: "75.03"`.
 * The row then sat unmerged indefinitely — dostartu 16890 charges exactly that,
 * a 75 zł fee plus the platform's service cut.
 *
 * Rounds to the nearest złoty, except that a positive price never becomes 0: 0 is the
 * signal for a genuinely free event, and some organizers publish 1-grosz placeholder
 * tiers (0.01, 0.1) that would otherwise be published as "free".
 */
function toIntPrice(val) {
  if (val === null || val === undefined || val === '') return null
  const n = Number(val)
  if (!Number.isFinite(n) || n < 0) return null
  const rounded = Math.round(n)
  return rounded === 0 && n > 0 ? 1 : rounded
}

/**
 * Fields that the scraper_all dedup can overwrite when a higher-priority source arrives.
 * These are raw fields before normalization.
 */
const RAW_MERGE_FIELDS = [
  'name', 'date', 'registration_deadline', 'location', 'voivodeship',
  'lat', 'lng', 'distances', 'event_type', 'event_types',
  'registration_url', 'regulamin_url', 'regulamin_urls', 'website',
  'is_kids', 'price_from', 'price_to',
]

/**
 * Does the incoming raw row get to REPLACE the stored values, or only fill gaps?
 *
 * Two ways to win:
 *  - higher source priority (a better source outranks the stored primary), or
 *  - a self-refresh: same source AND same source_id, i.e. this is a fresh fetch
 *    of the very record the stored row was built from. Priority only decides who
 *    wins BETWEEN sources; comparing a source against itself is always a tie, so
 *    without this branch a scraper bug is PERMANENT — fixing the scraper yields a
 *    corrected value that arrives at equal priority and is skipped because the
 *    existing value is non-empty. That stranded 19 consent-form regulamin_urls
 *    in scraper_all after the zmierzymyczas picker was fixed.
 *
 * @returns {boolean}
 */
/**
 * The registration deadline a raw scraper row or a scraper_all row may carry
 * into the next table: the scraper's value only when it is plausible for the
 * row's date (src/lib/registrationDeadline.js), otherwise none. Scrapers check
 * nothing themselves, and elektronicznezapisy, lumisport and others have handed
 * over the previous edition's deadline or the day registration opened.
 */
/**
 * A volunteer sign-up form, not a race. b4sport's "Wolontariat - Turbacz
 * Winter Trail 2025" was published as an event (2026-12-14). Only a name that
 * STARTS with the volunteer word: "Bieg Wolontariatu" and "Bieg Wolontariuszy"
 * are races, and the form's name carries a race word too ("Trail"), so a
 * race-word exemption would not work (reviewer, 2026-12-14).
 */
export function looksVolunteerForm(name) {
  return /^\s*wolontar/i.test(name || '')
}

export function rowDeadline(raw) {
  return plausibleDeadline(raw?.end_date || raw?.registration_deadline || null, raw?.date)
}

export function incomingWinsOver(existing, incoming) {
  if (existing.source === incoming.source && existing.source_id === incoming.source_id) return true
  return getPriority(incoming.source) < getPriority(existing.source)
}

/**
 * The scraper_all columns a raw row writes onto the row it matched.
 *
 * A winning source replaces stored values, except in its `fillOnlyFields`, which
 * only fill an empty one. That is for a field the regulamin describes better than
 * the source's page: on 2026-12-30 a re-merge of datasport's stored rows would
 * have replaced "8 km, 14 km, 29 km, 42 km, 72 km, 102 km" with
 * "42.2 km, 21.1 km" (13025) and 37 fee ranges read from the regulamin.
 *
 * @returns {{ updates: object, overwrittenFields: string[], filledFields: string[] }}
 */
export function mergeRawFields(existing, row, source, incomingWins) {
  const updates = {}
  const overwrittenFields = []
  const filledFields = []
  const scraperAuthoritative = new Set(source.overwriteFields || [])
  const additive = new Set(source.additiveFields || [])
  const fillOnly = new Set(source.fillOnlyFields || [])
  // price_from and price_to are one range: half of it is never filled from
  // another document than the half already stored.
  const hasPrice = !isEmpty(existing.price_from) || !isEmpty(existing.price_to)
  for (const key of RAW_MERGE_FIELDS) {
    let newVal = row[key]
    if (newVal === null || newVal === undefined) continue
    if (Array.isArray(newVal) && newVal.length === 0) continue
    if (additive.has(key)) {
      newVal = unionArray(existing[key], newVal)
      if (!newVal) continue
    }
    if (fillOnly.has(key)) {
      const stored = key === 'price_from' || key === 'price_to' ? hasPrice : !isEmpty(existing[key])
      if (stored) continue
      updates[key] = newVal
      filledFields.push(key)
      continue
    }

    if (incomingWins || scraperAuthoritative.has(key)) {
      updates[key] = newVal
      if (!isEmpty(existing[key]) && JSON.stringify(existing[key]) !== JSON.stringify(newVal)) {
        overwrittenFields.push(key)
      }
    } else if (isEmpty(existing[key])) {
      updates[key] = newVal
      filledFields.push(key)
    }
  }
  return { updates, overwrittenFields, filledFields }
}

function mergeSourceLinks(existingLinks, newLink) {
  const links = Array.isArray(existingLinks) ? [...existingLinks] : []
  // Dedupe by (source, source_id) pair — same source can legitimately have
  // multiple distinct registration URLs for one umbrella event (e.g. 5km/10km
  // variants). Matching only on source overwrites prior same-source entries.
  const idx = links.findIndex(l => l.source === newLink.source && l.source_id === newLink.source_id)
  if (idx >= 0) {
    links[idx] = newLink
  } else {
    links.push(newLink)
  }
  return links
}

function getPriority(source) {
  return SOURCE_PRIORITY[source] ?? 99
}

/** Does `row` hold this record's source link by mistake (another town, or another distance)? */
export function staleLink(row, event) {
  if (mergesBySignup(row, event)) return false // joined by sign-up, whatever the town says
  if (citiesConflict(row.location, event.location)) return true
  const own = row.source === event.source && String(row.source_id) === String(event.source_id)
  return !own && nameDistancesConflict(row.name, event.name)
}

/**
 * The name step of findScraperAllMatch, on `candidates` of the event's own date.
 * Returns { row, reason, score } or null.
 */
export function bestNameMatch(candidates, event) {
  let best = null  // { row, reason, score }
  const considerCandidate = (c, reason, score) => {
    if (!best || score > best.score) best = { row: c, reason, score }
  }

  // Pre-compute distinguishing tags for the incoming event (audience, distance,
  // style). Candidates with a tag conflict in any of these categories are
  // semantically distinct and must not merge regardless of name similarity.
  const eventTags = distinguishingTags(event)

  for (const c of candidates) {
    // One dostartu sign-up is one event: above every name score.
    if (mergesBySignup(c, event)) {
      considerCandidate(c, 'dostartu-signup', 2)
      continue
    }
    // Distinguishing-tag guard — kids vs adult, Półmaraton vs Maraton,
    // Bieg vs NW, etc. all rejected here even if jaccard is high.
    const candidateTags = distinguishingTags(c)
    if (hasDistinguishingConflict(eventTags, candidateTags)) continue
    // Same date, similar name, different town: two races. Every town runs a
    // "Bieg Niepodległości" on 11 November.
    if (citiesConflict(c.location, event.location)) continue

    const jaccard = jaccardSimilarity(c.name, event.name)
    const locMatch = citiesMatch(c.location, event.location)

    if (jaccard > 0.6) considerCandidate(c, `jaccard=${jaccard.toFixed(2)}`, jaccard)
    else if (locMatch && jaccard > 0.35) considerCandidate(c, `city+jaccard=${jaccard.toFixed(2)}`, jaccard)
    else if (locMatch && tokenize(c.name).length <= 3 && tokenize(event.name).length <= 3 && jaccard > 0.25) considerCandidate(c, `short+city+jaccard=${jaccard.toFixed(2)}`, jaccard)
    else if (locMatch && nameContainsName(c.name, event.name)) considerCandidate(c, 'city+name-inside-name', jaccard)
    else if (locMatch) {
      // Short-vs-long name with same city: ≥75% of shorter tokens in longer (exact or prefix)
      const tokC = tokenize(c.name)
      const tokE = tokenize(event.name)
      if (tokC.length >= 2 && tokE.length >= 2) {
        const containment = (shorter, longer) => {
          const setL = new Set(longer)
          let hits = 0
          for (const t of shorter) {
            if (setL.has(t)) { hits++; continue }
            if (longer.some(l => l.startsWith(t) || t.startsWith(l))) hits++
          }
          return hits / shorter.length
        }
        if (tokC.length <= tokE.length && tokC.length <= 5 && containment(tokC, tokE) >= 0.75) considerCandidate(c, `containment(c→e)=${containment(tokC, tokE).toFixed(2)}`, jaccard)
        else if (tokE.length <= tokC.length && tokE.length <= 5 && containment(tokE, tokC) >= 0.75) considerCandidate(c, `containment(e→c)=${containment(tokE, tokC).toFixed(2)}`, jaccard)
      }
    }
  }

  return best
}

/**
 * Find a match in scraper_all for the given raw event.
 * Returns { row, reason } or null. The reason string is for diagnostics —
 * "source_link" / "legacy_source" for exact matches, fuzzy matches expose
 * the threshold that fired (e.g. "city+jaccard=0.42") so a dry-run reader
 * can judge whether the merge is correct.
 */
async function findScraperAllMatch(event) {
  if (!supabase) return null
  let detachFrom = null

  // 1. Exact source match in source_links
  if (event.source_id) {
    const { data } = await supabase
      .from('scraper_all')
      .select('*')
      .contains('source_links', JSON.stringify([{ source: event.source, source_id: event.source_id }]))

    // A link held by a row in another town was attached by a name-only match
    // before citiesConflict existed. Detach it and match afresh, or the event
    // stays inside the wrong row forever. The same goes for a race of another distance
    // (nameDistancesConflict), unless the row is this record's own: then the source renamed it.
    if (data && data.length > 0) {
      if (!staleLink(data[0], event)) return { row: data[0], reason: 'source_link' }
      detachFrom = data[0]
    }

    // Legacy fallback
    const { data: legacy } = await supabase
      .from('scraper_all')
      .select('*')
      .eq('source', event.source)
      .eq('source_id', event.source_id)
      .single()

    if (legacy && !detachFrom) return { row: legacy, reason: 'legacy_source' }
  }

  // 2. Cross-source fuzzy match: same date + name similarity. Collects ALL
  //    candidates that pass any threshold and returns the one with the highest
  //    jaccard. Prevents weaker fuzzy matches from "winning" just because they
  //    appeared earlier in the candidates list (e.g. when a kids run on the
  //    same day grabs the umbrella event before the actual race row is checked).
  const { data: candidates } = await supabase
    .from('scraper_all')
    .select('*')
    .eq('date', event.date)

  if (!candidates) return detachFrom ? { row: null, detachFrom } : null

  const best = bestNameMatch(candidates.filter(c => c.id !== detachFrom?.id), event)
  if (!best) return detachFrom ? { row: null, detachFrom } : null
  return { row: best.row, reason: best.reason, detachFrom }
}

/**
 * Phase 1: Merge all raw scraper tables into scraper_all with priority-based dedup.
 * Processes sources in priority order (dostartu first).
 */
async function mergeIntoScraperAll({ dryRun = false } = {}) {
  if (!supabase) return { sources: [] }

  console.log('[merge:phase1] Merging raw tables → scraper_all...')

  // Skip non-running events (cycling, MTB, triathlon, gravel, SUP, skating, etc.)
  // Non-running: cycling (incl. English "bike"), triathlon family, gravel/enduro,
  // SUP, skating, and all swimming (open water / ice / winter swim, PL "pływanie",
  // "morsowanie"). "Run & Bike" is guarded below — it keeps a running leg.
  //
  // "kręcenie" (pedalling) names a ride, not a run, but carries no cycling keyword
  // of its own. Datasport 12725 "Poranne Kręcenie" (Jakuszyce, 25 km, 2026-09-25)
  // reached calendar_events as `uliczny` this way — it is a Friday warm-up ride of
  // the 12. Rowerowy Bieg Piastów weekend, and datasport exposes no discipline
  // field to gate on. Both spellings are matched: the datasport pages are
  // ISO-8859-2 and diacritics do not always survive.
  // triathlon, duathlon and aquathlon are NOT here. They lived here wrapped in
  // \b, which cannot match a compound name such as CROSSDUATHLON, so they moved
  // to looksMultisport() where the boundary is dropped deliberately.
  // Swimming in Polish (pływanie, pływackie, …) moved to looksNonRunningSport(),
  // which matches the adjective too and starts the word with a Unicode-aware
  // lookbehind instead of \b.
  // cyclo matches anywhere inside a word (\w*cyclo\w*), so CYCLOCROSS and a glued
  // prefix like PROTOURCYCLOCROSS are both caught. maratonczykpomiarczasu filed
  // the ten PROTOUR CYCLOCROSS CUP 2026/27 rounds as running events.
  // Volunteer sign-up forms are not here: see looksVolunteerForm().
  const SKIP_KEYWORDS = /\b(\w*cyclo\w*|mtb|rowerow[aey]?|kolarsk[aie]?|kolarski|rajd rowerowy|bike|kręceni[ae]|kreceni[ae]|gravel|gravelow[aey]?|enduro|sup race|swim\w*|open water|morsowani\w*|wrotkars[a-z]*|jumping zoo|skill lab|turniej|3v3)\b/i

  const today = new Date().toISOString().split('T')[0]

  const sortedSources = [...sources].sort(
    (a, b) => (SOURCE_PRIORITY[a.name] ?? 99) - (SOURCE_PRIORITY[b.name] ?? 99)
  )

  const results = { sources: [] }

  for (const source of sortedSources) {
    const stats = { source: source.name, total: 0, created: 0, updated: 0, detached: 0, skipped: 0, skippedReasons: { non_running: 0, past_date: 0, junk: 0, foreign: 0, virtual: 0 }, errors: [], createdNames: [], updatedNames: [], rows: [] }

    try {
      // Fetch only unmerged rows from raw table (paginated)
      const allRows = []
      let from = 0
      const pageSize = 1000
      while (true) {
        const { data, error } = await supabase
          .from(source.table)
          .select('*')
          .is('merged_at', null)
          .order('id')
          .range(from, from + pageSize - 1)

        if (error) { stats.errors.push({ message: `Fetch failed: ${error.message}` }); break }
        if (!data || data.length === 0) break
        allRows.push(...data)
        if (data.length < pageSize) break
        from += pageSize
      }

      stats.total = allRows.length
      console.log(`[merge:phase1] ${source.name}: processing ${allRows.length} raw events`)

      for (const raw of allRows) {
        try {
          // maratonypolskie publishes "Smak Maraton" filler entries with leading "<num>-<num>" — junk, never merge.
          const isSmakMaratonJunk = source.name === 'maratonypolskie'
            && raw.name && /^\s*\d+-\d+\s+smak\s+maraton\b/i.test(raw.name)

          // maratonypolskie "Cross Maraton u Ryśka" (Wieluń) — repeatedly rejected, block by name pattern.
          const isRyskaJunk = source.name === 'maratonypolskie'
            && raw.name && /u\s+Ryśka\b/i.test(raw.name)

          // "ITMB Wieczorem" weekly training run (seen on maratonypolskie, and on biegiwpolsce before it was dropped) —
          // repeatedly rejected; the site renders both "ITMBWieczorem" and "Itmb Wieczorem",
          // so match whitespace-insensitively and for any source.
          const isItmbJunk = raw.name && /itmbwieczorem/i.test(raw.name.replace(/\s+/g, ''))

          // "Wtorki Biegowe - Maraton na Raty" recurring weekly run series (seen on
          // maratonypolskie, and on biegiwpolsce before it was dropped) — repeatedly rejected, block by name for any source.
          const isWtorkiJunk = raw.name && /wtorkibiegowe/i.test(raw.name.replace(/\s+/g, ''))
          // A recurring run the operator banned by name (lib/bannedSeries.js).
          const isBanned = isBannedSeries(raw.name)
          // A platform's demo event (lib/placeholderEvent.js).
          const isPlaceholder = looksPlaceholder(raw)

          // "Run & Bike" (bieg + rower relay) keeps a running leg — exempt it from
          // the `bike` keyword so it isn't wrongly dropped as a cycling event.
          const isRunBike = raw.name && /\brun\s*&?\s*bike\b|biegowo[- ]?rowerow/i.test(raw.name)

          // Races run outside Poland. dostartu and the other registration
          // platforms carry a handful of Czech and Slovak border races, and this
          // calendar is Polish: the geocoder is locked to countrycodes=pl, so a
          // foreign row can never get a voivodeship, can never be ready to
          // accept, and returns to the geocode failure list and the pre-publish
          // review queue every night for a field that does not exist. Drop it at
          // the merge instead. See looksNonPolish() for why the event NAME is
          // deliberately not evidence.
          const isForeign = looksNonPolish(raw)

          // Races run virtually. See looksVirtual() for what counts as one and
          // why a hybrid with an on-site edition survives.
          const isVirtual = looksVirtual(raw)

          // Triathlon, duathlon and aquathlon. A run&bike keeps its exemption
          // inside looksMultisport(), which is why isRunBike does not guard it.
          const isMultisport = looksMultisport(raw)

          // Skiing (bieg narciarski is a ski race), ski touring, snowboard,
          // pumptrack and off-road motor rallies. See lib/nonRunningSport.js.
          const isOtherSport = looksNonRunningSport(raw.name)

          // A rajd pieszy: walked, not raced. A name that also carries a run or
          // a nordic walking race keeps its exemption inside looksWalkingRally().
          const isWalkingRally = looksWalkingRally(raw)
          const isVolunteerForm = looksVolunteerForm(raw.name)
          // A training session, workshop or class (lib/trainingSession.js).
          const isTraining = looksTrainingOrClass(raw.name)

          // Skip non-running events and past events — mark merged so they don't re-appear
          if ((raw.name && SKIP_KEYWORDS.test(raw.name) && !isRunBike) || isMultisport || isOtherSport || isWalkingRally || isVolunteerForm || isTraining || (raw.date && raw.date < today) || isForeign || isVirtual || isSmakMaratonJunk || isRyskaJunk || isItmbJunk || isWtorkiJunk || isBanned || isPlaceholder) {
            stats.skipped++
            if ((raw.name && SKIP_KEYWORDS.test(raw.name)) || isMultisport || isOtherSport || isWalkingRally || isVolunteerForm || isTraining) stats.skippedReasons.non_running++
            else if (raw.date && raw.date < today) stats.skippedReasons.past_date++
            else if (isForeign) stats.skippedReasons.foreign++
            else if (isVirtual) stats.skippedReasons.virtual++
            else if (isSmakMaratonJunk || isRyskaJunk || isItmbJunk || isWtorkiJunk || isBanned || isPlaceholder) stats.skippedReasons.junk++
            if (!dryRun) {
              await supabase.from(source.table).update({ merged_at: new Date().toISOString() }).eq('id', raw.id)
            }
            continue
          }

          // Snapshot raw row for dry-run quality reporting (post-skip)
          stats.rows.push({
            name: raw.name,
            date: raw.date,
            location: raw.location || null,
            voivodeship: raw.voivodeship || null,
            distances: raw.distances || null,
            event_types: raw.event_types || null,
            event_type: raw.event_type || null,
            is_kids: raw.is_kids || false,
            price_from: toIntPrice(raw.price_from),
            price_to: toIntPrice(raw.price_to),
            has_registration_url: !!raw.registration_url,
            has_regulamin_url: !!(raw.regulamin_url || (raw.regulamin_urls && raw.regulamin_urls[0])),
            has_website: !!(raw.website || raw.external_website),
            has_lat_lng: raw.lat != null && raw.lng != null,
            registration_deadline: rowDeadline(raw),
            source_id: raw.source_id,
          })

          // A site root is never a sign-up form (lib/notEventUrl.js): it moves to
          // website when that is empty, else it is dropped.
          const urls = registrationAndWebsite(
            eventUrl(raw.registration_url),
            eventUrl(raw.website) || eventUrl(raw.external_website),
          )

          // Build a unified row from raw data + source-specific field mappings
          const row = {
            name: raw.name,
            date: raw.date,
            registration_deadline: rowDeadline(raw),
            location: raw.location || null,
            voivodeship: raw.voivodeship || null,
            lat: raw.lat || null,
            lng: raw.lng || null,
            distances: raw.distances || null,
            event_type: raw.event_type || null,
            event_types: raw.event_types || null,
            // A search or map link is never the event's (lib/notEventUrl.js).
            registration_url: urls.registration_url,
            regulamin_url: eventUrl(raw.regulamin_url || (raw.regulamin_urls && raw.regulamin_urls[0])),
            regulamin_urls: raw.regulamin_urls || null,
            website: urls.website,
            is_kids: raw.is_kids || false,
            price_from: toIntPrice(raw.price_from),
            price_to: toIntPrice(raw.price_to),
            source: source.name,
            source_id: raw.source_id,
            source_url: raw.source_url || null,
          }

          const match = await findScraperAllMatch(row)
          const existing = match?.row || null
          const matchReason = match?.reason || null
          const sourceLink = { source: source.name, source_id: raw.source_id, source_url: raw.source_url || null }
          const now = new Date().toISOString()

          if (match?.detachFrom) {
            const stale = match.detachFrom
            console.log(`[merge] ${source.name}:${raw.source_id} (${raw.location}) detached from "${stale.name}" (${stale.location})`)
            stats.detached++
            if (!dryRun) {
              const kept = (stale.source_links || []).filter(l => !(l.source === source.name && l.source_id === raw.source_id))
              const { error } = await supabase.from('scraper_all').update({ source_links: kept }).eq('id', stale.id)
              if (error) stats.errors.push({ name: raw.name, message: error.message })
            }
          }

          if (existing) {
            // Safe against enricher work: the loop below skips null/undefined
            // incoming values, so a scraper that does not supply a field never
            // clears what the enricher filled, and any field that DOES change
            // nulls the enriched_* stamps so enrichment re-runs on top.
            const incomingWins = incomingWinsOver(existing, {
              source: source.name,
              source_id: raw.source_id,
            })

            const { updates, overwrittenFields, filledFields } = mergeRawFields(existing, row, source, incomingWins)

            if (incomingWins) {
              updates.source = source.name
              updates.source_id = raw.source_id
              updates.source_url = raw.source_url || null
            }

            updates.source_links = mergeSourceLinks(existing.source_links, sourceLink)
            updates.merged_at = now

            // If new data landed (fill or overwrite), null out enrichment
            // timestamps so enrichers re-process the row. A fresh URL or
            // regulamin PDF can yield prices/deadlines/distances the
            // previous enrichment pass couldn't see.
            if (filledFields.length > 0 || overwrittenFields.length > 0) {
              updates.enriched_at = null
              updates.enriched_regulamin_at = null
              updates.enriched_search_at = null
            }

            const matchEntry = {
              raw_name: raw.name,
              raw_date: raw.date,
              raw_source_id: raw.source_id,
              raw_location: raw.location || null,
              matched_id: existing.id,
              matched_name: existing.name,
              matched_date: existing.date,
              matched_source: existing.source,
              matched_source_id: existing.source_id,
              matched_location: existing.location || null,
              reason: matchReason,
              incoming_wins: incomingWins,
              overwrite_fields: overwrittenFields,
              fill_fields: filledFields,
            }

            if (dryRun) {
              stats.updated++
              stats.updatedNames.push(matchEntry)
            } else {
              const { error } = await supabase
                .from('scraper_all')
                .update(updates)
                .eq('id', existing.id)

              if (error) stats.errors.push({ name: raw.name, message: error.message })
              else {
                stats.updated++
                stats.updatedNames.push(matchEntry)
                await supabase.from(source.table).update({ merged_at: now }).eq('id', raw.id)
              }
            }
          } else {
            row.source_links = [sourceLink]
            row.merged_at = now

            const createEntry = {
              name: raw.name,
              date: raw.date,
              location: raw.location || null,
              source_id: raw.source_id,
            }

            if (dryRun) {
              stats.created++
              stats.createdNames.push(createEntry)
            } else {
              const { error } = await supabase
                .from('scraper_all')
                .insert(row)

              if (error) stats.errors.push({ name: raw.name, message: error.message })
              else {
                stats.created++
                stats.createdNames.push(createEntry)
                await supabase.from(source.table).update({ merged_at: now }).eq('id', raw.id)
              }
            }
          }
        } catch (err) {
          stats.errors.push({ name: raw.name, message: err.message })
        }
      }
    } catch (err) {
      stats.errors.push({ message: `Source failed: ${err.message}` })
    }

    results.sources.push(stats)
    console.log(`[merge:phase1] ${source.name}: created=${stats.created} updated=${stats.updated} detached=${stats.detached} errors=${stats.errors.length}`)
  }

  return results
}

/**
 * Phase 3: Push scraper_all rows into calendar_events.
 * No fuzzy dedup — just skip rows already present (exact source_links match).
 * New rows go in as 'pending' for admin review.
 */
// `sources`: publish only scraper_all rows whose primary source is in the list
// (run-publish.js --source a,b). Every other row is left alone, so one fixed
// scraper can be published without the rest of the calendar riding along.
async function publishToCalendar({ dryRun = false, sources = null, includeUnenriched = false } = {}) {
  if (!supabase) return { created: 0, skipped: 0, errors: [{ message: 'Supabase not configured' }] }

  console.log('[publish] Reading scraper_all...')

  // Fetch all scraper_all rows (paginated)
  const allRows = []
  let from = 0
  const pageSize = 1000
  while (true) {
    const { data, error } = await supabase
      .from('scraper_all')
      .select('*')
      .order('id')
      .range(from, from + pageSize - 1)

    if (error) return { created: 0, skipped: 0, errors: [{ message: `Fetch failed: ${error.message}` }] }
    if (!data || data.length === 0) break
    allRows.push(...data)
    if (data.length < pageSize) break
    from += pageSize
  }

  if (sources && sources.length) {
    const keep = new Set(sources)
    const before = allRows.length
    allRows.splice(0, allRows.length, ...allRows.filter((r) => keep.has(r.source)))
    console.log(`[publish] --source ${[...keep].join(',')}: ${allRows.length} of ${before} scraper_all rows`)
  }

  console.log(`[publish] ${allRows.length} rows in scraper_all`)

  // A site root is never a sign-up form (lib/notEventUrl.js). scraper_all rows
  // merged before that rule still carry one (Zimowy Bieg Zbója,
  // https://www.biegzboja.pl/, 2026-12-14), and the merge never revisits them.
  for (let i = 0; i < allRows.length; i++) {
    const r = allRows[i]
    const urls = registrationAndWebsite(r.registration_url, r.website)
    if (urls.registration_url !== (r.registration_url || null) || urls.website !== (r.website || null)) {
      allRows[i] = { ...r, ...urls }
    }
  }

  // Fetch existing calendar_events with fields needed for both dedup AND
  // diff-based updates. Index by every source+source_id pair (primary + every
  // entry in source_links) so cross-source merges still find the existing row.
  // Rejected events are tracked separately so we never resurrect their data.
  const existingByLink = new Map()  // 'source:source_id' → ce row (non-rejected: active/pending/cancelled)
  const rejectedKeys = new Set()    // 'source:source_id' from rejected events
  // Every calendar_events row, searched for the previous edition of a race
  // that has no distances (lib/previousEditionDistances.js).
  const editionPool = []
  from = 0
  while (true) {
    const { data, error } = await supabase
      .from('calendar_events')
      .select('id, name, date, status, source, source_id, source_links, locked_fields, community_locked_fields, location, voivodeship, lat, lng, distances, distances_copied_from, event_type, registration_url, regulamin_url, website, price_from, price_to, registration_deadline, atest, snoozed_at')
      .order('id')
      .range(from, from + pageSize - 1)

    // Never go on without the existing rows: every scraper_all row would then
    // look new and be inserted again (a missing column, e.g. code that runs
    // before its migration, used to end the read here silently).
    if (error) return { created: 0, updated: 0, unchanged: 0, rejectedSkipped: 0, fuzzySkipped: 0, errors: [{ message: `calendar_events read failed: ${error.message}` }] }
    if (!data || data.length === 0) break
    for (const r of data) {
      editionPool.push(r)
      const keys = []
      if (r.source && r.source_id) keys.push(`${r.source}:${r.source_id}`)
      const links = Array.isArray(r.source_links) ? r.source_links : []
      for (const l of links) {
        if (l.source && l.source_id) keys.push(`${l.source}:${l.source_id}`)
      }
      if (r.status === 'rejected') {
        for (const k of keys) rejectedKeys.add(k)
      } else {
        for (const k of keys) existingByLink.set(k, r)
      }
    }
    if (data.length < pageSize) break
    from += pageSize
  }

  console.log(`[publish] ${existingByLink.size} live + ${rejectedKeys.size} rejected source+source_id pairs in calendar_events`)

  // Fetch name+date+location+event_type from calendar_events for fuzzy dedup.
  // Pending rows are loaded too but only a date move compares against them
  // (fuzzyMatchIn includePending); inserts keep comparing with the others.
  // event_type (which contains 'dzieci' when applicable) enables the
  // distinguishing-tag guard so we don't collapse semantically-distinct
  // events (kids vs adult, half vs full marathon).
  const existingByDate = new Map()
  from = 0
  while (true) {
    const { data, error } = await supabase
      .from('calendar_events')
      .select('id, name, date, status, location, event_type, source_links')
      .in('status', ['active', 'rejected', 'cancelled', 'pending'])
      .order('id')
      .range(from, from + pageSize - 1)

    if (error) break
    if (!data || data.length === 0) break
    for (const r of data) {
      const group = existingByDate.get(r.date) || []
      group.push(r)
      existingByDate.set(r.date, group)
    }
    if (data.length < pageSize) break
    from += pageSize
  }

  console.log(`[publish] ${[...existingByDate.values()].reduce((s, g) => s + g.length, 0)} calendar_events loaded for fuzzy dedup`)

  function fuzzyMatch(saEvent, opts) {
    return fuzzyMatchIn(existingByDate, saEvent, opts)
  }

  // Helper — given a calendar_events row and a fresh scraper_all row, build
  // the set of fields to update. Conservative rules to protect admin curation:
  //
  //   - Scalars (location, voivodeship, lat, lng, prices, deadline)
  //     and URLs (registration_url, website; regulamin_url follows its
  //     record, see lib/publishRegulamin.js):
  //       FILL IF EMPTY only — never overwrite existing values. If admin
  //       wants a fresh scraper value to win, they remove the CE value or
  //       lock-then-edit. Avoids regressing facebook→lumisport-or-back kind
  //       of decisions.
  //
  //   - distances (text[] in CE, comma string in scraper_all):
  //       FILL IF EMPTY, or UPGRADE if scraper has strictly more distances
  //       than CE (catches scrapers seeing newly-added race categories).
  //       Distances copied from a previous edition count as empty
  //       (sourceDistancesUpdate in lib/previousEditionDistances.js).
  //
  //   - event_type (text[]):
  //       ADDITIVE MERGE — never drop existing tags; add scraper's new ones
  //       and 'dzieci' if is_kids is true.
  //
  // Always respects ce.locked_fields.
  function buildUpdateRow(ce, raw) {
    const locked = new Set(Array.isArray(ce.locked_fields) ? ce.locked_fields : [])
    const upd = {}
    // Per-field decisions surfaced in the dry-run log so the operator can see
    // what data the publisher chose NOT to write. Each entry: { field, reason,
    // ce_value, sa_value }. Reasons: 'locked', 'already_populated', 'unchanged',
    // 'no_new_data', 'lower_count' (for distances), 'terrain_conflict' (event_type).
    const skipped = []

    function fillIfEmpty(field, newVal) {
      if (locked.has(field)) {
        if (newVal !== null && newVal !== undefined && newVal !== '') {
          skipped.push({ field, reason: 'locked', ce_value: ce[field], sa_value: newVal })
        }
        return
      }
      if (newVal === null || newVal === undefined) return
      if (typeof newVal === 'string' && !newVal.trim()) return
      const cur = ce[field]
      if (cur !== null && cur !== undefined && cur !== '') {
        // CE already has a value and it differs from sa value → silent drop
        // by design, but log it so the operator can spot mass-overrides.
        if (cur !== newVal) {
          skipped.push({ field, reason: 'already_populated', ce_value: cur, sa_value: newVal })
        }
        return
      }
      upd[field] = newVal
    }

    // A name the listing cut with "..." takes the full one (lib/cutName.js).
    const fullName = fullNameForCut(ce.name, raw.name)
    if (fullName) {
      const communityLocked = Array.isArray(ce.community_locked_fields) && ce.community_locked_fields.includes('name')
      if (locked.has('name') || communityLocked) skipped.push({ field: 'name', reason: 'locked', ce_value: ce.name, sa_value: fullName })
      else upd.name = fullName
    }
    fillIfEmpty('location', raw.location || null)
    fillIfEmpty('voivodeship', raw.voivodeship || null)
    fillIfEmpty('lat', raw.lat ?? null)
    fillIfEmpty('lng', raw.lng ?? null)
    fillIfEmpty('registration_url', raw.registration_url || null)
    // regulamin_url follows the row's own record, cleared included (lib/publishRegulamin.js).
    {
      const step = regulaminUrlUpdate(ce, raw)
      Object.assign(upd, step.upd)
      skipped.push(...step.skipped)
    }
    fillIfEmpty('website', raw.website || null)
    fillIfEmpty('registration_deadline', rowDeadline(raw))
    // Prices and the atest follow the row's own record; other matched records
    // only fill an empty value (lib/publishOwnRecord.js).
    for (const step of [priceUpdate(ce, raw), atestUpdate(ce, raw)]) {
      Object.assign(upd, step.upd)
      skipped.push(...step.skipped)
    }

    // distances: scraper_all stores comma string, ce stores text[]
    const distancesStep = sourceDistancesUpdate(ce, raw.distances)
    Object.assign(upd, distancesStep.upd)
    skipped.push(...distancesStep.skipped)

    // event_type: additive merge (preserve curated tags), but never mix
    // conflicting terrain types — if CE says "trail", an incoming "uliczny"
    // is dropped (and vice versa). Add 'dzieci' from is_kids.
    if (locked.has('event_type')) {
      const saTypes = raw.event_types || raw.event_type
      if (saTypes && (Array.isArray(saTypes) ? saTypes.length : true)) {
        skipped.push({ field: 'event_type', reason: 'locked', ce_value: ce.event_type, sa_value: saTypes })
      }
    } else {
      const TERRAIN_TYPES = new Set(['trail', 'ocr', 'uliczny'])
      let saTypes = raw.event_types || raw.event_type || []
      if (!Array.isArray(saTypes)) saTypes = [saTypes]
      saTypes = saTypes.filter(Boolean)
      if (raw.is_kids && !saTypes.includes('dzieci')) saTypes.push('dzieci')
      if (saTypes.length > 0) {
        const ceTypes = Array.isArray(ce.event_type) ? ce.event_type : []
        const ceTerrain = ceTypes.find(t => TERRAIN_TYPES.has(t))
        const merged = new Set(ceTypes)
        const droppedTerrain = []
        for (const t of saTypes) {
          if (TERRAIN_TYPES.has(t) && ceTerrain && t !== ceTerrain) {
            droppedTerrain.push(t)
            continue
          }
          merged.add(t)
        }
        const mergedArr = [...merged]
        if (mergedArr.length !== ceTypes.length || !ceTypes.every(t => merged.has(t))) {
          upd.event_type = mergedArr
        }
        if (droppedTerrain.length > 0) {
          skipped.push({ field: 'event_type', reason: `terrain_conflict_with_${ceTerrain}`, ce_value: ce.event_type, sa_value: droppedTerrain })
        }
      }
    }

    return { upd, skipped }
  }

  // Completeness is defined once, in @leszyrun/ui/eventCompleteness, and the
  // admin list reads that same rule. This file used to redefine it over six
  // fields and ignore locked_fields, so run-publish printed "missing:
  // regulamin_url" on a row whose admin badge already said ready to accept.
  //
  // Returns what the pre-publish review step selects on: the empty fields, the
  // readiness verdict, and the values the row would carry AFTER publish.
  function completenessOf(obj) {
    return {
      missing: missingTrackedFields(obj),
      missing_required: missingRequiredFields(obj),
      ready: isReadyToAccept(obj),
      projected: Object.fromEntries(
        [...TRACKED_FIELDS, 'locked_fields'].map((f) => [f, obj[f] ?? null])
      ),
    }
  }

  let created = 0, updated = 0, unchanged = 0, rejectedSkipped = 0, fuzzySkipped = 0, rajdSkipped = 0, awaitingEnrichment = 0
  const errors = []
  const fuzzyLog = []
  const createdLog = []
  const updatedLog = []
  const dateMoveLog = []  // every date move made or refused, for the report
  const editionCopyLog = []  // distances copied from a previous edition, and near misses

  // A race left with no distances takes its previous edition's. Returns the
  // fields to write (or null) and logs the copy and the near misses.
  function copyPreviousEdition(row, { ceId = null, source = null, sourceId = null } = {}) {
    const { write, match, nearMisses } = previousEditionFill(row, editionPool, today)
    if (write || nearMisses.length) {
      editionCopyLog.push({
        name: row.name,
        date: row.date,
        location: row.location ?? null,
        ce_id: ceId,
        source,
        source_id: sourceId,
        copied: Boolean(write),
        from: write ? match : null,
        near_misses: nearMisses,
      })
    }
    return write
  }
  const now = new Date().toISOString()
  const today = warsawToday()

  // Dates of every scraper_all row that resolves to each CE row. Two rows that
  // disagree move nothing (decideDateMove 'conflicting_sources').
  const saDatesByCe = collectSaDates(allRows, existingByLink, rejectedKeys)
  const findDateCollision = (ce) => collisionFinder(existingByDate, ce, fuzzyMatchIn)

  for (const raw of allRows) {
    // Resolve existing CE row by primary source or any source_links entry
    const links = Array.isArray(raw.source_links) ? raw.source_links : []
    const candidateKeys = []
    if (raw.source && raw.source_id) candidateKeys.push(`${raw.source}:${raw.source_id}`)
    for (const l of links) {
      if (l.source && l.source_id) candidateKeys.push(`${l.source}:${l.source_id}`)
    }

    // Rejected events: never insert OR update — admin killed them. A row that
    // also belongs to a live event keeps updating that one (resolveRow).
    const { ce: existingCE, rejected } = resolveRow(candidateKeys, existingByLink, rejectedKeys)
    if (rejected) {
      rejectedSkipped++
      continue
    }

    // A rajd nothing marks as raced: a ramble or a bike tour. Here and not at
    // the merge, because only scraper_all carries the nordic walking tag that
    // keeps a raced rajd. See looksUnracedRajd().
    if (looksUnracedRajd(raw)) {
      rajdSkipped++
      continue
    }

    // Existing row → diff & update path
    if (existingCE) {
      const { upd, skipped: skippedFields } = buildUpdateRow(existingCE, raw)

      // The date: a moved race takes its source's new date. See publishDateMove.js.
      const dateMove = existingCE.id
        ? decideDateMove({
            ce: existingCE,
            sa: raw,
            today,
            saDates: saDatesByCe.get(existingCE.id),
            findCollision: findDateCollision(existingCE),
          })
        : null
      applyDateMove({ ce: existingCE, sa: raw, decision: dateMove, upd, skipped: skippedFields, log: dateMoveLog })
      // What the source brought, before a copy is added: only that wakes a snoozed row.
      const fromSource = { ...upd }
      if (existingCE.id) {
        const copy = copyPreviousEdition({ ...existingCE, ...upd }, { ceId: existingCE.id, source: raw.source, sourceId: raw.source_id })
        if (copy) Object.assign(upd, copy)
      }
      if (Object.keys(upd).length === 0) {
        unchanged++
        if (skippedFields.length > 0) {
          // Even when nothing was written, surface skipped fields so the operator
          // can spot data they expected to land but didn't.
          updatedLog.push({
            name: existingCE.name,
            date: existingCE.date,
            ce_id: existingCE.id,
            source: raw.source,
            source_id: raw.source_id,
            fields: [],
            skipped: skippedFields,
            no_op: true,
          })
        }
        continue
      }
      // Skip if we don't have a real id yet (just-inserted within this batch)
      if (!existingCE.id) {
        unchanged++
        continue
      }
      upd.last_verified_at = now
      // A snoozed event (PÓŹNIEJ in the review queue) comes back once it gains data it lacked.
      // Distances copied from the previous edition are no news from the organizer.
      if (wakesSnoozed(existingCE, fromSource)) upd.snoozed_at = null

      // Per-field write detail: old (CE) value → new (scraper) value, so the
      // operator can see what actually changes and whether it overwrites an
      // existing value (overwrite=true) or just fills an empty field.
      const writtenFields = Object.keys(upd).filter(k => k !== 'last_verified_at' && k !== 'snoozed_at')
      const writes = writtenFields.map(field => {
        const ceVal = existingCE[field]
        return {
          field,
          ce_value: ceVal ?? null,
          sa_value: upd[field],
          overwrite: ceVal !== null && ceVal !== undefined && ceVal !== '' &&
            !(Array.isArray(ceVal) && ceVal.length === 0),
        }
      })

      // Completeness of the row AFTER this update lands.
      const completeness = completenessOf({ ...existingCE, ...upd })

      if (dryRun) {
        updated++
        updatedLog.push({
          name: existingCE.name,
          date: existingCE.date,
          ce_id: existingCE.id,
          source: raw.source,
          source_id: raw.source_id,
          fields: writtenFields,
          writes,
          skipped: skippedFields,
          ...completeness,
        })
        // Re-filed in the dry run too, so its fuzzy matches agree with --apply.
        if (upd.date) refileByDate(existingByDate, existingCE.id, existingCE.date, upd.date)
      } else {
        const { error } = await supabase
          .from('calendar_events')
          .update(upd)
          .eq('id', existingCE.id)
        if (error) {
          errors.push({ name: existingCE.name, message: `update failed: ${error.message}` })
        } else {
          updated++
          updatedLog.push({
            name: existingCE.name,
            date: existingCE.date,
            ce_id: existingCE.id,
            source: raw.source,
            source_id: raw.source_id,
            fields: writtenFields,
            writes,
            skipped: skippedFields,
            ...completeness,
          })
          // Refresh in-memory cache so a later scraper_all row matching the same
          // CE doesn't re-update with the same values
          for (const k of candidateKeys) existingByLink.set(k, { ...existingCE, ...upd })
          // A moved row now sits on its new date for the fuzzy dedup.
          if (upd.date) refileByDate(existingByDate, existingCE.id, existingCE.date, upd.date)
        }
      }
      continue
    }

    // Fuzzy dedup: same date + similar name + same city already in calendar_events
    const fuzzy = fuzzyMatch(raw)
    if (fuzzy) {
      fuzzySkipped++
      fuzzyLog.push({
        sa_name: raw.name,
        sa_source: raw.source,
        sa_source_id: raw.source_id,
        date: raw.date,
        sa_location: raw.location,
        ce_name: fuzzy.matched.name,
        ce_location: fuzzy.matched.location,
        reason: fuzzy.reason,
      })
      // Stitch the scraper_all row into the matched CE's source_links so the
      // exact lookup finds it on the next run and fuzzy never fires again.
      if (!dryRun && fuzzy.matched.id && raw.source && raw.source_id) {
        const updatedLinks = mergeSourceLinks(fuzzy.matched.source_links, { source: raw.source, source_id: raw.source_id })
        await supabase.from('calendar_events').update({ source_links: updatedLinks }).eq('id', fuzzy.matched.id)
        existingByLink.set(`${raw.source}:${raw.source_id}`, { ...fuzzy.matched, source_links: updatedLinks })
      }
      continue
    }

    // A new event waits until the enricher has read it (see awaitsEnrichment).
    if (awaitsEnrichment(raw, { includeUnenriched })) {
      awaitingEnrichment++
      continue
    }

    // Normalize event_type to array and represent kids as an explicit type.
    // calendar_events has no is_kids column in current schema.
    let eventType = raw.event_types || raw.event_type || []
    if (!Array.isArray(eventType)) {
      eventType = [eventType]
    }
    eventType = eventType.filter(Boolean)
    if (raw.is_kids) {
      const base = Array.isArray(eventType) ? eventType : []
      if (!base.includes('dzieci')) {
        base.push('dzieci')
      }
      eventType = base
    }
    let distances = raw.distances || []
    if (!Array.isArray(distances)) {
      distances = String(distances)
        .split(',')
        .map(d => d.trim())
        .filter(Boolean)
    }

    const row = {
      name: raw.name,
      date: raw.date,
      location: raw.location || null,
      voivodeship: raw.voivodeship || null,
      lat: raw.lat || null,
      lng: raw.lng || null,
      event_type: eventType,
      distances,
      registration_url: raw.registration_url || null,
      regulamin_url: raw.regulamin_url || null,
      registration_deadline: rowDeadline(raw),
      price_from: raw.price_from ?? null,
      price_to: raw.price_to ?? null,
      website: raw.website || null,
      atest: raw.atest ?? null,
      source: raw.source,
      source_id: raw.source_id,
      source_url: raw.source_url || null,
      source_links: links,
      status: 'pending',
      scraped_at: now,
      last_verified_at: now,
    }
    const copy = copyPreviousEdition(row, { source: raw.source, sourceId: raw.source_id })
    if (copy) Object.assign(row, copy)

    if (dryRun) {
      created++
      createdLog.push({ name: raw.name, date: raw.date, location: raw.location, voivodeship: raw.voivodeship, source: raw.source, source_id: raw.source_id, ...completenessOf(row) })
    } else {
      const { data: inserted, error } = await supabase
        .from('calendar_events')
        .insert(row)
        .select('id')
        .single()

      if (error) {
        errors.push({ name: raw.name, message: error.message })
      } else {
        created++
        createdLog.push({ name: raw.name, date: raw.date, location: raw.location, voivodeship: raw.voivodeship, source: raw.source, source_id: raw.source_id, ...completenessOf(row) })
        // Track so we don't insert dupes from same batch — also enables update path
        // for the just-inserted row if a later scraper_all row maps to the same CE.
        const insertedCE = {
          id: inserted?.id || null,
          name: raw.name,
          date: raw.date,
          location: raw.location || null,
          voivodeship: raw.voivodeship || null,
          distances: row.distances,
          distances_copied_from: row.distances_copied_from ?? null,
          event_type: eventType,
          registration_url: raw.registration_url || null,
          regulamin_url: raw.regulamin_url || null,
          website: raw.website || null,
          price_from: raw.price_from ?? null,
          price_to: raw.price_to ?? null,
          registration_deadline: rowDeadline(raw),
          atest: raw.atest ?? null,
          locked_fields: [],
        }
        if (raw.source && raw.source_id) existingByLink.set(`${raw.source}:${raw.source_id}`, insertedCE)
        for (const l of links) {
          if (l.source && l.source_id) existingByLink.set(`${l.source}:${l.source_id}`, insertedCE)
        }
        // Also track for fuzzy dedup within same batch
        const group = existingByDate.get(raw.date) || []
        group.push({ name: raw.name, date: raw.date, location: raw.location })
        existingByDate.set(raw.date, group)
      }
    }
  }

  console.log(`[publish] Done: created=${created} updated=${updated} unchanged=${unchanged} rejectedSkipped=${rejectedSkipped} rajdSkipped=${rajdSkipped} fuzzySkipped=${fuzzySkipped} awaitingEnrichment=${awaitingEnrichment} errors=${errors.length}`)

  if (fuzzyLog.length > 0) {
    console.log(`\n--- Fuzzy-skipped events (${fuzzyLog.length}) ---`)
    for (const f of fuzzyLog) {
      console.log(`  "${f.sa_name}" (${f.sa_source}:${f.sa_source_id}) on ${f.date}`)
      console.log(`    matched existing: "${f.ce_name}"`)
      console.log(`    sa_location: ${JSON.stringify(f.sa_location)} | ce_location: ${JSON.stringify(f.ce_location)}`)
      console.log(`    reason: ${f.reason}`)
    }
  }

  return { created, updated, unchanged, rejectedSkipped, rajdSkipped, fuzzySkipped, awaitingEnrichment, errors, fuzzyLog, createdLog, updatedLog, dateMoveLog, editionCopyLog }
}

export { runPipeline, mergeIntoScraperAll, publishToCalendar, toIntPrice, sources }
