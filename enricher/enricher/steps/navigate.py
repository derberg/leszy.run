"""Pick follow-up URLs from a crawled page's links.

Addresses two recurring failure modes:

1. Aggregator stubs (dostartu.pl/permalink-*, elektronicznezapisy.pl/event/*/signup.html,
   biegiwpolsce.pl, etc.) — the landing URL itself is a thin login/signup shell. The
   useful content lives on the stub's internal subpages ("Opis imprezy", "Regulamin",
   "Dystanse") or on the external organizer site the stub links to.

2. Organizer landing pages — `bacabiegi.pl/` often redirects all real details to
   `/regulamin`, `/oplaty`, `/zapisy`. Crawling only the root wastes the LLM call.

This step inspects the already-crawled page's links and returns up to N follow-up URLs
worth crawling. PDF links are also picked up (they'll be handled by the PDF step).
"""
import re
from datetime import date
from urllib.parse import urljoin, urlparse


# Anchor-text keywords that suggest a subpage contains race-specific information.
# Matched case-insensitively, with accent folding. Ordered from most to least specific.
KEYWORD_SCORES = {
    # Highest value — directly what we want to extract
    "regulamin": 10,
    "opłaty": 9, "oplaty": 9, "opłata": 9, "oplata": 9, "cennik": 9,
    "wpisowe": 8, "pakiet startowy": 8,
    "opis imprezy": 8, "opis zawodów": 8, "opis zawodow": 8,
    # Registration / dates
    "zapisy": 7, "zapisz": 7, "zgłoszenia": 7, "zgloszenia": 7,
    "rejestracja": 7, "termin": 6,
    # Event structure
    "dystans": 6, "dystanse": 6, "trasa": 6, "trasy": 6,
    "kategorie": 5, "program": 5, "harmonogram": 5,
    # General info pages
    "informacje": 4, "info": 4, "o biegu": 5, "o imprezie": 5,
    "opis": 5,
}

# Anchor text that actively indicates junk (skip even if other keywords match)
NEGATIVE_KEYWORDS = {
    "login", "zaloguj", "polityka prywatności", "cookies", "kontakt",
    "wyniki", "galeria", "archiwum", "historia", "facebook", "instagram",
    "youtube", "regulamin serwisu", "regulamin portalu", "regulamin strony",
}

# Hosts where the landing URL itself is a thin shell — always look for subpages/externals.
STUB_HOSTS = {
    "dostartu.pl", "elektronicznezapisy.pl", "biegiwpolsce.pl",
    "datasport.pl", "liveds.datasport.pl", "online.datasport.pl",
    "maratonypolskie.pl", "timekeeper.pl", "competitions.timekeeper.pl",
    "protiming24.pl", "www.protiming24.pl",
    "panel.maratonczykpomiarczasu.pl", "formularz.ultimasport.pl",
    "zmierzymyczas.pl", "www.zmierzymyczas.pl",
    "protimer.pl",
}

# Hosts that are junk destinations for external links (should never follow)
JUNK_EXTERNAL_HOSTS = {
    "facebook.com", "www.facebook.com", "m.facebook.com",
    "instagram.com", "www.instagram.com",
    "twitter.com", "x.com", "youtube.com", "www.youtube.com",
    "tiktok.com", "google.com", "www.google.com",
    "maps.google.com", "goo.gl",
    # aggregators / news we've seen return junk
    "zhihu.com", "baidu.com", "wikipedia.org",
}

# Hosts whose pages cannot be meaningfully analyzed by the LLM audit
# (JS-rendered app shells, auth-walled content). Left alone by the audit.
SOCIAL_HOSTS = {
    "facebook.com", "www.facebook.com", "m.facebook.com", "fb.com", "www.fb.com",
    "instagram.com", "www.instagram.com",
    "twitter.com", "x.com",
    "tiktok.com", "www.tiktok.com",
    "youtube.com", "www.youtube.com", "m.youtube.com", "youtu.be",
}


def is_stub_host(url: str) -> bool:
    try:
        host = (urlparse(url).hostname or "").lower().removeprefix("www.")
        return host in STUB_HOSTS or any(
            host.endswith(f".{d}") for d in STUB_HOSTS
        )
    except Exception:
        return False


def is_social_host(url: str) -> bool:
    """Return True if the URL's host is a social/media platform that the audit should skip."""
    if not url:
        return False
    try:
        host = (urlparse(url).hostname or "").lower().removeprefix("www.")
        if not host:
            return False
        return host in SOCIAL_HOSTS or any(
            host.endswith(f".{d}") for d in SOCIAL_HOSTS
        )
    except Exception:
        return False


def _score_anchor(text: str) -> int:
    """Return keyword-match score for an anchor text. 0 if nothing matches."""
    if not text:
        return 0
    flat = text.lower().strip()

    # Negative filter first
    for neg in NEGATIVE_KEYWORDS:
        if neg in flat:
            return 0

    score = 0
    for kw, val in KEYWORD_SCORES.items():
        if kw in flat:
            score = max(score, val)
    return score


def _is_junk_external(url: str) -> bool:
    try:
        host = (urlparse(url).hostname or "").lower().removeprefix("www.")
        if not host:
            return True
        if host in JUNK_EXTERNAL_HOSTS:
            return True
        # Chinese/Russian/etc. TLDs
        tld = host.rsplit(".", 1)[-1] if "." in host else ""
        if tld in {"cn", "ru", "jp", "kr", "tw", "hk", "kz"}:
            return True
        return False
    except Exception:
        return True


# Path prefixes under which the next segment is an event identifier (slug or id).
# Used to detect internal links that point at a DIFFERENT event than the one being
# enriched — common on timing platforms that list sibling events in page chrome
# (e.g. pomiaryczasu.pl's "Najbliższe zawody" widget links every upcoming race).
EVENT_PREFIXES = {
    "registration", "event", "events", "wydarzenie", "wydarzenia",
    "zawody", "rejestracja", "zapisy", "bieg",
}


def _event_slug(url: str):
    """Return the event-identifying path segment (the one right after a known
    event prefix), lowercased, or None if the URL has no recognizable one."""
    try:
        parts = [p for p in urlparse(url).path.strip("/").split("/") if p]
    except Exception:
        return None
    for i, p in enumerate(parts):
        if p.lower() in EVENT_PREFIXES and i + 1 < len(parts):
            # elektronicznezapisy writes one event as /event/15282.html and
            # /event/15282/signup.html: the extension is not part of the id.
            return re.sub(r"\.(html?|php|aspx?)$", "", parts[i + 1].lower())
    return None


def _is_platform_chrome(base_url: str, candidate_url: str) -> bool:
    """True when base is an event page on a registration platform (a stub host
    with an event slug) and candidate is a page of the same host that names no
    event: the platform's own navigation. elektronicznezapisy's "Cennik"
    (pricelist.html) is its price list for organizers ("1,50 zł brutto od
    zapisanego i opłaconego zawodnika", "123 zł uruchomienie pierwszej
    imprezy"), and reading it gave ten rows the price range 1-123. PDFs are not
    judged here; pdf_belongs_to_event gates them."""
    if not is_stub_host(base_url) or not _event_slug(base_url):
        return False
    try:
        if (urlparse(base_url).hostname or "").lower() != (urlparse(candidate_url).hostname or "").lower():
            return False
    except Exception:
        return False
    return _event_slug(candidate_url) is None


def _is_foreign_event(base_url: str, candidate_url: str) -> bool:
    """True when candidate is the same host as base but identifies a DIFFERENT
    event (different slug under an event prefix). Prevents following sibling-event
    links — the cause of cross-event contamination (IX Bieg Wolności pulling
    Pętla Beskidzka's 54/108 km). Fires only when BOTH URLs expose an event slug,
    so stubs/landing pages with no slug are unaffected."""
    try:
        if (urlparse(base_url).hostname or "").lower() != (urlparse(candidate_url).hostname or "").lower():
            return False
    except Exception:
        return False
    bslug = _event_slug(base_url)
    cslug = _event_slug(candidate_url)
    return bool(bslug and cslug and bslug != cslug)


# Generic race-name words that don't identify WHICH event. Stripped before
# matching a page against an event, so the test keys off distinctive tokens
# (place / proper names) rather than "bieg"/"maraton" that every page shares.
GENERIC_NAME_WORDS = {
    "bieg", "biegu", "biegi", "biegow", "biegowy", "biegowa", "biegowe",
    "marsz", "maraton", "polmaraton", "półmaraton", "pulmaraton",
    "cwiercmaraton", "ćwierćmaraton", "cross", "crossowy", "crossowa",
    "nordic", "walking", "ultra", "run", "running", "bieganie",
    "charytatywny", "charytatywna", "memorial", "memoriał", "edycja",
    "puchar", "grand", "prix", "oraz", "kobiet", "mezczyzn", "mężczyzn",
    "dzieci", "miasta", "gmina", "gminy", "nocny", "nocna", "uliczny",
    "gorski", "górski", "lesny", "leśny", "zawody",
}

_MD_LINK_RE = re.compile(r"\]\((https?://[^)\s]+)\)")
_TOKEN_RE = re.compile(r"[a-z0-9ąćęłńóśźż]+", re.IGNORECASE)


def _distinctive_tokens(name: str) -> list[str]:
    """Tokens from an event name that actually identify it — drop short tokens,
    generic race words, and edition numerals (roman or arabic)."""
    out = []
    for t in _TOKEN_RE.findall((name or "").lower()):
        if len(t) < 4:
            continue
        if t in GENERIC_NAME_WORDS:
            continue
        if t.isdigit():
            continue
        if re.fullmatch(r"[ivxlc]+", t):  # roman edition (vii, xxviii, …)
            continue
        out.append(t)
    return out


def _one_letter_apart(a: str, b: str) -> bool:
    """True when a and b differ by exactly one inserted or deleted letter.
    Substitutions do not count: "gdyński" and "gdański" are different towns."""
    if abs(len(a) - len(b)) != 1:
        return False
    if len(a) > len(b):
        a, b = b, a
    i = 0
    while i < len(a) and a[i] == b[i]:
        i += 1
    return a[i:] == b[i + 1:]


def _token_in_text(token: str, tl: str, words: set, fuzzy: bool) -> bool:
    """Exact substring, or with fuzzy for tokens of 6+ letters a text word one
    letter longer or shorter. Scraped names carry typos: raatiming's "Bieg
    Legionsty" is "Legionisty" in its own regulamin, and the exact test rejected
    that PDF."""
    if token in tl:
        return True
    if not fuzzy or len(token) < 6:
        return False
    return any(_one_letter_apart(token, w) for w in words)


def page_matches_event(event: dict, text: str, fuzzy: bool = False) -> bool:
    """True if a crawled page plausibly describes THIS event — used to gate
    search-discovered pages so a wrong-event SearXNG hit (e.g. Ochabski →
    rundazubra.pl) is not extracted from. Keys off distinctive name tokens: at
    least half (and ≥1) must appear in the page text. If the event name has no
    distinctive tokens we can't judge, so we don't block (return True)."""
    if not text:
        return False
    toks = _distinctive_tokens(event.get("name", ""))
    if not toks:
        return True
    tl = text.lower()
    words = set(_TOKEN_RE.findall(tl))
    hits = sum(1 for t in toks if _token_in_text(t, tl, words, fuzzy))
    return hits >= 1 and hits >= (len(toks) + 1) // 2


def pdf_belongs_to_event(event: dict, text: str) -> bool:
    """True when a PDF discovered by crawling plausibly belongs to THIS event.

    The discovered-PDF fallback exists because the real regulamin is often linked
    from a stub page rather than stored in regulamin_url. But when the event's own
    regulamin is dead, that same crawl walks up to the REGISTRATION PLATFORM's own
    documents and the extractor reads event fields out of them. Measured
    2026-09-14: eleven elektronicznezapisy events whose regulamin was a 30-byte
    error page fell through to regulamin_portalu_internetowego_elektronicznezapisy_pl.pdf
    and polityka-prywatnosci.pdf, and four rows were rewritten from a privacy
    policy — is_kids flipped on three of them, event_types on a fourth.

    A keyword test cannot separate the two: a portal regulamin is a regulamin, and
    looksLikeRegulamin's structural test passes it. What a platform document never
    carries is the race's own name, so this reuses the gate that already guards
    search-discovered pages. An event whose name has no distinctive tokens cannot
    be judged and is not blocked, exactly as in page_matches_event. Only here is a
    one-letter typo in the name forgiven; search gating and verify stay exact.
    A PDF that fails the name test still passes when it states the race date and
    a name stem (_states_date_and_name_stem).
    """
    if not text or not text.strip():
        return False
    if not page_matches_event(event, text, fuzzy=True) and not _states_date_and_name_stem(event, text):
        return False
    if names_a_sibling_race(event, text):
        return False
    return not names_another_edition(event, text)


# An edition number in a race name: "XVIII Bieg Uliczny …". Upper case only, so
# the Polish conjunction "i" is never one.
_LETTER = "A-Za-zĄĆĘŁŃÓŚŹŻąćęłńóśźż"
_ROMAN_RE = re.compile(rf"(?<![{_LETTER}])([IVXLC]+)\.?\s+((?:[{_LETTER}]+\s+){{0,1}}[{_LETTER}]+)")

_MONTHS_GENITIVE = {
    "stycznia": 1, "lutego": 2, "marca": 3, "kwietnia": 4, "maja": 5, "czerwca": 6,
    "lipca": 7, "sierpnia": 8, "września": 9, "wrzesnia": 9, "października": 10,
    "pazdziernika": 10, "listopada": 11, "grudnia": 12,
}
_DATE_RE = re.compile(
    r"(?<!\d)(\d{1,2})\s*(?:[./-]\s*(\d{1,2})\s*[./-]|\s+(" + "|".join(_MONTHS_GENITIVE)
    + r")\s+)\s*((?:19|20)\d{2})(?!\d)",
    re.IGNORECASE,
)
# A date that names a law, not the race: "ustawą z dnia 10 maja 2018 r.".
_LAW_DATE_PREFIX_RE = re.compile(r"(z\s+dnia|ustaw\w*)\s*$", re.IGNORECASE)

# How far before the race a document's latest date must be to count as another
# edition's. A January race takes entries in the November and December before it
# (every date in an earlier year); last year's rules end about a year back.
_OTHER_EDITION_DAYS = 180


def _edition_numeral(name: str):
    """(numeral, the first four letters of the next two name words) of a race name, or None."""
    m = re.search(rf"(?<![{_LETTER}])([IVXLC]+)\.?\s+([{_LETTER}]+)(?:\s+([{_LETTER}]+))?", name or "")
    if not m:
        return None
    words = tuple(w.lower()[:4] for w in m.groups()[1:] if w)
    return m.group(1), words


def _doc_dates(text: str) -> list:
    out = []
    for m in _DATE_RE.finditer(text):
        if _LAW_DATE_PREFIX_RE.search(text[max(0, m.start() - 30):m.start()]):
            continue
        day, month_num, month_name, year = m.groups()
        month = int(month_num) if month_num else _MONTHS_GENITIVE[month_name.lower()]
        try:
            out.append(date(int(year), month, int(day)))
        except ValueError:
            continue
    return out


def _states_date_and_name_stem(event: dict, text: str) -> bool:
    """True when the document states the race's exact date and has a word that
    starts with the first six letters of a distinctive name token.

    Legendarna Dycha Legendarna 5-tka (2027-03-07) runs under the rules of
    "Trylogia Toruńskich Legend": its PDF says "Legend", never "dycha", and the
    2027-01-02 run rejected it. Neither signal is enough alone: a platform
    document can carry a stem, and another race can share the day."""
    try:
        event_date = date.fromisoformat(str(event.get("date") or "")[:10])
    except ValueError:
        return False
    if event_date not in _doc_dates(text):
        return False
    stems = tuple(t[:6] for t in _distinctive_tokens(event.get("name", "")) if len(t) >= 6)
    return any(w.startswith(stems) for w in _TOKEN_RE.findall(text.lower()))


def names_another_edition(event: dict, text: str) -> bool:
    """True when the document is the rules of another edition of this race.

    A race keeps its name every year, so pdf_belongs_to_event's name test passes
    last year's regulamin. XVIII Bieg Uliczny o Łaziskie Liście (2027-05-23) got
    60 zł, its distances and nordic walking from
    Regulamin-XVII-Biegu-Ulicznego-24.05.2026-r.pdf on 2026-11-26.

    Two signals, the first one that speaks decides:
    - the edition number: the document's first lines put a roman numeral before
      the two words that follow the event name's numeral ("XVII Biegu Ulicznego"
      against "XVIII Bieg Uliczny"). Two words, so a section heading
      ("II. TERMIN I MIEJSCE") never reads as an edition. This edition's own
      numeral there keeps the document;
    - the dates: at least two dates in the document, the latest more than
      _OTHER_EDITION_DAYS before the race. A law cited by date ("ustawą z dnia
      10 maja 2018") does not count, and an undated document is never judged.
    """
    if not text:
        return False
    edition = _edition_numeral(event.get("name"))
    if edition:
        numeral, words = edition
        lines = [ln for ln in text.splitlines() if ln.strip()][:_TITLE_LINES]
        found = set()
        for line in lines:
            for m in _ROMAN_RE.finditer(line):
                doc_words = m.group(2).lower().split()
                if len(doc_words) >= len(words) and all(
                    d.startswith(w) for d, w in zip(doc_words, words)
                ):
                    found.add(m.group(1).upper())
        if numeral in found:
            return False
        if found:
            return True

    try:
        event_date = date.fromisoformat(str(event.get("date") or "")[:10])
    except ValueError:
        return False
    dates = _doc_dates(text)
    return len(dates) >= 2 and (event_date - max(dates)).days > _OTHER_EDITION_DAYS


# Words that can stand before a race name in a document's title without naming
# a different race: "REGULAMIN Ultra Świr", "Regulamin biegów górskich …".
_TITLE_FILLER_WORDS = {
    "regulamin", "regulaminu", "regulaminie", "biegów", "biegow", "biegach",
    "biegiem", "zawodów", "zawodow", "imprezy", "imprezie", "edycji", "edycja",
    "górskich", "gorskich", "górskiego", "gorskiego", "trailowego", "trailowych",
    "ulicznego", "ulicznych", "przełajowego", "przelajowego", "zasady", "zasad",
    "organizacji", "udziału", "udzialu", "pod", "nazwą", "nazwa", "nazwie",
    "rozgrywanego", "rozgrywanych", "dotyczący", "dotyczacy",
}

# How far into a document its title can sit. A regulamin names its own race in
# the first lines; a sibling race mentioned further down (a series calendar, a
# combined ranking) says nothing about which race the document is for.
_TITLE_LINES = 8

_WORD_RE = r"[a-ząćęłńóśźż]+"


def names_a_sibling_race(event: dict, text: str) -> bool:
    """True when the document's title names another race of the same series.

    An organizer who runs a series gives every race the same core and a
    different leading word: Fundacja Małopolska Biega runs Wiosenny, Wyspowy and
    Letni Ultra Świr, and b4sport lists all their regulamins in one folder.
    page_matches_event only counts tokens, so for "Letni Ultra Świr" the one
    hit "świr" in Regulamin_Wyspowy_Ultra_Swir_2027.pdf is half the name and
    passes, and the 2026-11-25 run wrote Wyspowy's 65/43/23 km and 90-300 zł
    onto Letni (48h/24h/12h/6h, NW 15,5 km).

    Deliberately narrow: it fires only when the event name's FIRST word is
    distinctive and appears nowhere in the document (not even one letter off),
    the rest of the name is at least two words with a distinctive one among
    them, and one of the document's first lines has that rest of the name
    preceded by some other real word. A town missing from a regulamin, or a
    typo in the scraped name, never meets all of that.
    """
    words = [
        w for w in re.findall(_WORD_RE + r"|\d+", (event.get("name") or "").lower())
        if not w.isdigit() and not re.fullmatch(r"[ivxlc]+", w)
    ]
    if len(words) < 3:
        return False
    lead, rest = words[0], words[1:]
    if lead not in _distinctive_tokens(lead):
        return False
    if not any(_distinctive_tokens(w) for w in rest):
        return False
    tl = text.lower()
    if _token_in_text(lead, tl, set(_TOKEN_RE.findall(tl)), fuzzy=True):
        return False
    pattern = re.compile(
        r"(?<![a-ząćęłńóśźż])(" + _WORD_RE + r")\s+" + r"\s+".join(map(re.escape, rest))
        + r"(?![a-ząćęłńóśźż])"
    )
    lines = [ln for ln in tl.splitlines() if ln.strip()][:_TITLE_LINES]
    for line in lines:
        for m in pattern.finditer(line):
            other = m.group(1)
            if len(other) < 4 or other in GENERIC_NAME_WORDS or other in _TITLE_FILLER_WORDS:
                continue
            return True
    return False


def strip_foreign_event_lines(text: str, self_urls: list) -> str:
    """Remove text lines that link to a DIFFERENT event on the same host — the
    "upcoming events" / sibling-race chrome that timing platforms embed on every
    page (pomiaryczasu's "Najbliższe zawody"). Without this, the LLM reads other
    races' distances (IX Bieg Wolności → Pętla Beskidzka's 54/108 km) straight
    from the page body, where link-following filters can't reach it.

    A line is dropped when it contains a markdown link to a same-host page whose
    event slug differs from every self slug. Lines about the event itself, and
    pages on hosts where we have no self slug (external organizer sites), are
    untouched."""
    if not text:
        return text
    # host (no www.) → set of this event's own slugs
    self_slugs: dict[str, set] = {}
    for u in self_urls or []:
        if not u:
            continue
        try:
            host = (urlparse(u).hostname or "").lower().removeprefix("www.")
        except Exception:
            continue
        slug = _event_slug(u)
        if host and slug:
            self_slugs.setdefault(host, set()).add(slug)
    if not self_slugs:
        return text

    kept = []
    for line in text.split("\n"):
        drop = False
        for link in _MD_LINK_RE.findall(line):
            try:
                host = (urlparse(link).hostname or "").lower().removeprefix("www.")
            except Exception:
                continue
            slug = _event_slug(link)
            if not slug:
                continue
            owned = self_slugs.get(host)
            if owned is not None and slug not in owned:
                drop = True
                break
        if not drop:
            kept.append(line)
    return "\n".join(kept)


# protimer.pl event pages: /bio/<id>/<slug>/<tab>. The "Regulamin" tab (/rule)
# shows the PDF only in <iframe src="/bio/resources/rules/<id>.pdf">, which no
# anchor-link crawl ever sees. The deadline sits in the /page "Informacje" table.
_PROTIMER_EVENT_RE = re.compile(r"^/bio/(\d+)/([^/]+)")


def _protimer_derived(base_url: str) -> tuple[list[str], list[str]]:
    """(pdf_urls, page_urls) implied by a protimer event URL, else empty lists."""
    try:
        parsed = urlparse(base_url)
    except Exception:
        return [], []
    host = (parsed.hostname or "").lower().removeprefix("www.")
    m = _PROTIMER_EVENT_RE.match(parsed.path or "")
    if host != "protimer.pl" or not m:
        return [], []
    origin = f"{parsed.scheme or 'https'}://{parsed.netloc}"
    event_id, slug = m.groups()
    base = f"{origin}/bio/{event_id}/{slug}"
    return [f"{origin}/bio/resources/rules/{event_id}.pdf"], [f"{base}/page", f"{base}/rule"]


def pick_followup_urls(
    base_url: str,
    internal_links: list,
    external_links: list,
    max_internal: int = 4,
    max_external: int = 1,
    include_pdfs: bool = True,
) -> list[str]:
    """Return a short, deduplicated list of URLs worth crawling next.

    - Internal links are ranked by anchor-keyword match; top-N taken.
    - PDF links in internal links are always included (cheap to download later).
    - External links are filtered against junk hosts; top-ranked is included
      (often the organizer's own site when the current URL is a stub).
    """
    chosen: list[str] = []
    seen: set[str] = set()

    def add(url: str):
        if not url or url in seen:
            return
        seen.add(url)
        chosen.append(url)

    # --- Internal links: score by anchor text ---
    scored_internal = []
    pdf_internal = []
    derived_pdfs, derived_pages = _protimer_derived(base_url)
    pdf_internal.extend((11, u) for u in derived_pdfs)
    scored_internal.extend((11, u) for u in derived_pages if u != base_url)
    for link in internal_links or []:
        href = link.get("href", "")
        text = link.get("text", "")
        if not href:
            continue
        # Normalize to absolute
        try:
            absolute = urljoin(base_url, href)
        except Exception:
            continue
        if absolute == base_url:
            continue
        # Skip links that point at a different event on the same host (sibling
        # races listed in page chrome) — including their regulamin PDFs.
        if _is_foreign_event(base_url, absolute):
            continue

        lower = absolute.lower()
        if include_pdfs and lower.endswith(".pdf"):
            # Prefer PDFs whose filename or anchor text mentions regulamin/opłata
            pdf_score = 3  # baseline for any internal PDF
            anchor_score = _score_anchor(text)
            # Filename heuristic
            name_flat = lower.rsplit("/", 1)[-1]
            if "regulamin" in name_flat or "regulation" in name_flat:
                pdf_score = 10
            elif "oplat" in name_flat or "opłat" in name_flat:
                pdf_score = 9
            pdf_internal.append((max(pdf_score, anchor_score), absolute))
            continue

        if _is_platform_chrome(base_url, absolute):
            continue
        score = _score_anchor(text)
        if score > 0:
            scored_internal.append((score, absolute))

    # Top PDFs first (usually the regulamin)
    for _, url in sorted(pdf_internal, key=lambda x: -x[0])[: max(1, max_internal // 2)]:
        add(url)

    # Top non-PDF internal links
    for _, url in sorted(scored_internal, key=lambda x: -x[0])[:max_internal]:
        add(url)

    # --- External links: the organizer's main site from a stub page ---
    if max_external > 0 and external_links:
        scored_external = []
        for link in external_links:
            href = link.get("href", "")
            text = link.get("text", "")
            if not href or _is_junk_external(href):
                continue
            # Score: anchor keyword match + bonus for .pl TLD
            score = _score_anchor(text)
            try:
                host = (urlparse(href).hostname or "").lower()
                if host.endswith(".pl"):
                    score += 2
            except Exception:
                pass
            if score > 0:
                scored_external.append((score, href))

        for _, url in sorted(scored_external, key=lambda x: -x[0])[:max_external]:
            add(url)

    return chosen
