"""Relevance gate for search-discovered URLs.

A candidate that a search engine produced is confirmed against the content the
pipeline already holds, before `_merge_urls` is allowed to adopt it. Organizer-
declared and deterministically derived URLs never reach this module.

The gate deliberately does not call `audit.process_url`. That function fetches
the page again, and it classifies any non-HTML response as dead, so it cannot
judge a regulamin PDF at all.
"""
import re
import unicodedata
from dataclasses import dataclass
from typing import Optional
from urllib.parse import urlparse

from enricher.steps.audit_prompt import build_full_prompt
from enricher.steps.audit_verdict import call_audit_llm
from enricher.steps.crawl import drop_menu_lines
from enricher.steps.navigate import _ROMAN_RE, _edition_numeral, page_matches_event


# Polish stopwords and event-generic terms that shouldn't count as distinctive
# matches between an event name and a URL slug.
_URL_SLUG_STOPWORDS = frozenset({
    # articles / generic
    "bieg", "biegu", "biegi", "run", "running", "race", "marathon",
    "polska", "polski", "edycja", "jubileuszowy", "międzynarodowy",
    # numerals often as roman or ordinals in names
    "pierwsza", "druga", "trzecia", "prima",
    # years
    "2024", "2025", "2026", "2027", "2028",
    # descriptors
    "open", "challenge", "festiwal", "cup", "grand", "prix",
})


_POLISH_FOLD = str.maketrans({
    "ą": "a", "Ą": "A",
    "ć": "c", "Ć": "C",
    "ę": "e", "Ę": "E",
    "ł": "l", "Ł": "L",
    "ń": "n", "Ń": "N",
    "ó": "o", "Ó": "O",
    "ś": "s", "Ś": "S",
    "ź": "z", "Ź": "Z",
    "ż": "z", "Ż": "Z",
})


def _normalize_for_slug_match(s: str) -> str:
    """Lowercase + fold Polish letters + strip combining marks.

    Makes "Kołobrzeska Odyseja" → "kolobrzeska odyseja" which substring-matches
    against "kolobrzeskaodyseja.pl" (after stripping non-alnum).

    Note: Polish `ł` / `ó` / `ś` etc. are precomposed codepoints that NFKD does
    NOT decompose, so we map them explicitly via a translation table.
    """
    import unicodedata
    s = s.translate(_POLISH_FOLD)
    s = unicodedata.normalize("NFKD", s)
    s = "".join(c for c in s if not unicodedata.combining(c))
    return s.lower()


def url_slug_matches_event(url: str, event: dict) -> bool:
    """Return True if the URL's host+path contains at least 2 distinctive tokens
    from the event name (or 1 distinctive name-token + the location). Used to
    rescue `uncertain` verdicts when the URL strongly identifies the event.
    """
    import re
    from urllib.parse import urlparse

    name = _normalize_for_slug_match(event.get("name") or "")
    location = _normalize_for_slug_match(event.get("location") or "")
    u = urlparse(url)
    host_path = _normalize_for_slug_match((u.hostname or "") + " " + (u.path or ""))
    # Collapse everything to a letter-digit bag so "kolobrzeska-odyseja" and
    # "kolobrzeskaodyseja" both match.
    url_bag = re.sub(r"[^a-z0-9]+", "", host_path)
    if not url_bag:
        return False

    def _tokens(text: str):
        for t in re.split(r"\W+", text):
            if len(t) >= 4 and t not in _URL_SLUG_STOPWORDS:
                yield t

    name_hits = sum(1 for t in _tokens(name) if t in url_bag)
    loc_hits = sum(1 for t in _tokens(location) if t in url_bag)

    return name_hits >= 2 or (name_hits >= 1 and loc_hits >= 1)


# plus-timing.pl answers every automated client with a JavaScript challenge
# ("Please wait while your request is being verified..."), so no page content
# is ever readable and the gate rejected every one of its forms, including
# zuk-2027 for XIII Zimowy Ultramaraton Karkonoski (2026-11-09). Its form
# addresses name the edition (/zgloszenia/<slug>-<year>/). The operator's
# ruling (2026-11-10): a /zgloszenia/ address carrying the event's year is
# taken as this edition's form. The challenge is never bypassed.
_PLUS_TIMING_HOSTS = {"plus-timing.pl"}
CHALLENGE_MARKER = "please wait while your request is being verified"


def is_plus_timing_form_for_event_year(url: str, event: dict) -> bool:
    """True for a plus-timing /zgloszenia/ form whose slug carries the event's year."""
    year = str(event.get("date") or "")[:4]
    if not url or len(year) != 4 or not year.isdigit():
        return False
    try:
        parts = urlparse(url)
    except Exception:
        return False
    host = (parts.hostname or "").lower().removeprefix("www.")
    if host not in _PLUS_TIMING_HOSTS:
        return False
    segs = [s for s in parts.path.split("/") if s]
    if len(segs) < 2 or segs[0].lower() != "zgloszenia":
        return False
    return re.search(rf"(?<!\d){year}(?!\d)", segs[1]) is not None


def _fold_ascii(text: str) -> str:
    import unicodedata
    t = unicodedata.normalize("NFKD", (text or "").lower().replace("ł", "l"))
    return "".join(c for c in t if not unicodedata.combining(c))


# In a name: "Półmaraton", "Pół Maraton", "Half Marathon", "1/2 Maratonu".
_HALF = re.compile(r"\bhalf|\bpol[\s-]?maraton|1/2")
_FULL = re.compile(r"maraton|marathon")
_HALF_PHRASE = re.compile(r"\bhalf[\s-]*marathon|\bpol[\s-]?maraton\w*|1/2\s*maraton\w*")
# In an address: never "1/2", which every dated path holds (/2026/11/24/).
_ADDR_HALF = re.compile(r"(?<![a-z])half|half-?marathon|pol-?maraton")
# A marathon of its own: a host label or path segment that is exactly the word
# (marathon.poznan.pl), never a name that merely contains it
# (maratonczykpomiarczasu.pl, a timing company that hosts every distance).
_ADDR_FULL = re.compile(r"(^|[./])(marathon|maraton)([./]|$)")


def race_kind_conflict(event: dict, url: str) -> bool:
    """A marathon's candidate whose address is a half marathon's, or the reverse.

    Poznań runs a half marathon in April and a marathon in October on sister
    sites; on 2026-12-09 the model confirmed
    halfmarathon.poznan.pl/strefa-zawodnika/zgloszenia/ as Poznań Maraton's
    sign-up page ("the official domain, the Poznań Maraton logo"). The address
    says which race it serves, so it decides before the model is asked.
    """
    name = _fold_ascii(event.get("name") or "")
    parsed = urlparse(url or "")
    address = _fold_ascii(f"{parsed.hostname or ''}{parsed.path}")
    # A name that holds both (Silesia Ultramarathon, Marathon, Half Marathon)
    # is one event over both kinds, and either site serves it.
    name_half = bool(_HALF.search(name))
    name_full = bool(_FULL.search(_HALF_PHRASE.sub(" ", name)))
    if name_half and name_full:
        return False
    if name_full and _ADDR_HALF.search(address):
        return True
    if name_half and _ADDR_FULL.search(address) and not _ADDR_HALF.search(address):
        return True
    return False


# --- What the page is, decided before the model (2026-12-14 audit) -----------

_REG_WORD = re.compile(
    r"zapis|rejestr|zgłosz|zglos|formularz|registration|register|sign.?up|entry", re.I,
)
# Button words a form page shows as text (the submit button is not a link).
_REG_BUTTON = re.compile(r"zapisz\s+si|zarejestruj|formularz\s+zg[lł]osz|wy[sś]lij\s+zg[lł]osz", re.I)
_MD_LINK_FULL = re.compile(r"\[([^\]]*)\]\(([^)\s]*)[^)]*\)")


# Visible text shorter than this is too little to say a page offers no sign-up.
_SHORT_PAGE = 300
_SCRIPT_BLOCK = re.compile(r"<(script|style)\b[^>]*>.*?</\1>", re.I | re.S)
_TAG = re.compile(r"<[^>]+>")
_SCRIPT_SRC = re.compile(r"<script\b[^>]*\bsrc\s*=", re.I)
# The empty element a single-page app mounts into.
_APP_MOUNT = re.compile(
    r"<(\w+)\b[^>]*(?:\bid\s*=\s*[\"'](?:app|root|__next|__nuxt)[\"']|\bdata-reactroot\b|\bng-app\b|\bng-version\b)[^>]*>\s*</\1>",
    re.I,
)


def _visible_text(content: str) -> str:
    text = _TAG.sub(" ", _SCRIPT_BLOCK.sub(" ", content))
    text = _MD_LINK_FULL.sub(lambda m: m.group(1), text)
    return re.sub(r"\s+", " ", text).strip()


def _looks_like_app_shell(content: str) -> bool:
    return bool(_SCRIPT_SRC.search(content) and _APP_MOUNT.search(content))


def offers_registration(url: str, content: str, links: Optional[list] = None) -> bool:
    """Whether anything on the page could be a way to sign up.

    Cheap and permissive: any registration word in the address, in a link's
    label or address, a form button's text, or a link to a form or registration
    platform. Only a page with none of these is refused before the model: the
    miastosuwalki.pl article (/artykul/…) Suwałki got as its registration_url on
    2026-12-14 describes the race and links nothing to sign up with.
    """
    from enricher.steps.discover import PLATFORM_HOSTS, _host_in, is_form_url

    def on_signup_host(u):
        return is_form_url(u) or _host_in(u, PLATFORM_HOSTS)
    # A sign-up that is a JavaScript widget leaves nothing in the page to find:
    # an app shell (<div id="app"></div><script src=…>) or a page with almost no
    # text. Not refused here; the model judges it (reviewer, 2026-12-14).
    if _looks_like_app_shell(content or "") or len(_visible_text(content or "")) < _SHORT_PAGE:
        return True
    if on_signup_host(url):
        return True
    parsed = urlparse(url or "")
    if _REG_WORD.search(f"{parsed.hostname or ''} {parsed.path} {parsed.query}"):
        return True
    pairs = [(m.group(1), m.group(2)) for m in _MD_LINK_FULL.finditer(content or "")]
    pairs += [((l or {}).get("text") or "", (l or {}).get("href") or "") for l in (links or [])]
    for label, href in pairs:
        if _REG_WORD.search(label or "") or _REG_WORD.search(urlparse(href or "").path or ""):
            return True
        if href and on_signup_host(href):
            return True
    return bool(_REG_BUTTON.search(content or ""))


_ROMAN_VALUES = {"I": 1, "V": 5, "X": 10, "L": 50, "C": 100}


def _roman_to_int(numeral: str) -> int:
    total = 0
    for i, ch in enumerate(numeral):
        v = _ROMAN_VALUES[ch]
        nxt = _ROMAN_VALUES.get(numeral[i + 1], 0) if i + 1 < len(numeral) else 0
        total += -v if v < nxt else v
    return total


def page_names_other_edition(event: dict, text: str) -> bool:
    """The page puts another edition's numeral before the race's name and names
    neither this edition nor the race's year.

    IX Półmaraton Świebody i Sulecha (2027-03-21) got the page of the VIII edition
    ("VIII Półmaraton Świebody i Sulecha … 29.03.2026") on 2026-12-14, and the
    model confirmed it. navigate.names_another_edition reads a document's first
    lines only; a web page starts with its menu, so here the whole text counts.
    This edition in Roman or Arabic ("24. Maraton Komandosa", "24-ty …") or the
    event's year anywhere on the page keeps it: a race's own page often links
    last year's results ("Wyniki: XXIII Maraton Komandosa") and writes its own
    numeral in digits or not at all (reviewer, 2026-12-14). Same rule as
    pageNamesOtherEdition() in backend/scripts/lib/verify-url.js.
    """
    edition = _edition_numeral(event.get("name"))
    if not edition or not text:
        return False
    numeral, words = edition
    found = set()
    for m in _ROMAN_RE.finditer(text):
        doc_words = m.group(2).lower().split()
        if len(doc_words) >= len(words) and all(d.startswith(w) for d, w in zip(doc_words, words)):
            found.add(m.group(1).upper())
    if not found or numeral in found:
        return False
    arabic = re.compile(rf"(?<!\d){_roman_to_int(numeral)}(?:\.|-?[^\W\d_]{{1,3}})?\s+{re.escape(words[0])}", re.I)
    if arabic.search(text):
        return False
    year = str(event.get("date") or "")[:4]
    if year.isdigit() and int(year) in page_years(text):
        return False
    return True


_URLISH = re.compile(r"\]\([^)]*\)|https?://\S+")
# A law or regulation cited by date ("ustawą z dnia 10 maja 2018", "Dz. U. z
# 2024 r."), and a copyright line: years that say nothing about the edition.
_NOT_EDITION_YEAR = re.compile(r"(z\s+dnia|ustaw\w*|dz\.\s*u\.?|rozporz\w*)[^\n]{0,40}", re.I)
_COPYRIGHT_LINE = re.compile(r"^.*(©|copyright|wszelkie prawa).*$", re.I | re.M)
_SEASON = re.compile(r"(?<!\d)(20\d\d)\s*[/-]\s*((?:20)?\d\d)(?!\d)")
_YEAR = re.compile(r"(?<!\d)(20\d\d)(?!\d)")


def page_years(text: str) -> set:
    """Years the page states about itself: no link targets, laws or copyright."""
    t = _COPYRIGHT_LINE.sub(" ", text or "")
    t = _URLISH.sub(" ", t)
    t = _NOT_EDITION_YEAR.sub(" ", t)
    years = set()
    for m in _SEASON.finditer(t):
        a, b = int(m.group(1)), m.group(2)
        b = int(b) if len(b) == 4 else (a // 100) * 100 + int(b)
        if 0 < b - a <= 1:  # a winter season, "2026/2027" or "2026/27"
            years.update({a, b})
    years.update(int(y) for y in _YEAR.findall(t))
    return years


# How long before a race its page may date things in the previous year: a
# January race opens registration in the autumn.
_LEAD_DAYS = 183


def page_misses_event_year(event: dict, text: str) -> bool:
    """The page is another edition's.

    Years near the event's (three before to one after) appear on it, the
    event's is not one, and nothing ties it to this race's day. An undated page
    is left to the model; a winter race's season page ("2026/27") holds its year.

    Reviewer, 2026-12-14: for Zimowy Bieg Zbója (2027-01-10) a page reading
    "Zimowy Bieg 10 stycznia. Zapisy od 1.12.2026", or "wyniki 2026, zapisy na
    10 stycznia", was refused, which is how every January to March race's page
    looks in December. So:
      - the race's day and month with no year keeps the page;
      - a full date in another year counts against it unless it falls in the
        half year before the race (a sign-up window); IX Półmaraton Świebody i
        Sulecha (2027-03-21) got a page stating 29.03.2026, which still refuses it;
      - a race in January to March whose page names only the year before, with
        no full date of another edition, is left to the model.
    Same rule as pageMissesEventYear() in backend/scripts/lib/verify-url.js.
    """
    from datetime import date as _date
    from enricher.steps.date_mentions import date_mentions
    m = re.match(r"^(\d{4})-(\d{2})-(\d{2})", str(event.get("date") or ""))
    if not m:
        return False
    year, month, day = int(m.group(1)), int(m.group(2)), int(m.group(3))
    near = {y for y in page_years(text) if year - 3 <= y <= year + 1}
    if not near or year in near:
        return False
    mentions = date_mentions(_NOT_EDITION_YEAR.sub(" ", _URLISH.sub(" ", text or "")))
    if any(d["year"] is None and d["month"] == month and d["from"] <= day <= d["to"] for d in mentions):
        return False
    try:
        race = _date(year, month, day)
    except ValueError:
        return False
    for d in mentions:
        y = d["year"]
        if y is None or y == year or not (year - 3 <= y <= year + 1):
            continue
        try:
            at = _date(y, d["month"], d["from"])
        except ValueError:
            continue
        if not (at < race and (race - at).days <= _LEAD_DAYS):
            return True
    if month <= 3 and all(y == year - 1 for y in near):
        return False
    return True


_REGULAMIN_ENTRY = re.compile(r"regulamin\w*\s+([^\n\]\(|]{3,120})", re.I)
_ENTRY_STOP = re.compile(r"\s[-–—]\s|\d|\(|,|:")
_REGULAMIN_BODY = re.compile(
    r"organizator|zgłoszeni|zgloszeni|opłat|oplat|nagrod|klasyfikac|postanowieni|pomiar czasu|uczestni",
    re.I,
)


def is_regulamin_listing(text: str) -> bool:
    """A page that lists the regulamins of several races without being one.

    turbacztrail.pl/regulaminy/ (2026-12-14) holds "Regulamin Turbacz Summer
    Trail - 3 lipca 2027" and "Regulamin Turbacz Winter Trail - 13-14 lutego
    2027" and no rules of its own. Two or more entries naming different races,
    and no body a regulamin has (paragraphs, sections on the organizer, entries,
    fees, prizes), make it a list.
    """
    if not text:
        return False
    names = set()
    for m in _REGULAMIN_ENTRY.finditer(text):
        head = _ENTRY_STOP.split(m.group(1), 1)[0]
        words = [w for w in re.findall(r"[^\W\d_]{3,}", head.lower())][:4]
        if words:
            names.add(" ".join(words))
    if len(names) < 2:
        return False
    if text.count("§") >= 2:
        return False
    body = {m.group(0).lower()[:6] for m in _REGULAMIN_BODY.finditer(text)}
    return len(body) < 3


@dataclass
class VerifyResult:
    """Outcome of one gate run. `ok` is the only field callers must honour."""
    ok: bool
    verdict: str          # match | mismatch | uncertain | no_content | error
    confidence: float
    reasoning: str
    llm_called: bool = False


def verify_search_candidate(
    event: dict,
    field: str,
    url: str,
    content: Optional[str],
    config,
    links: Optional[list] = None,
) -> VerifyResult:
    """Confirm that a search-discovered URL belongs to this event.

    `content` is whatever the pipeline already extracted for the URL: crawled
    markdown for an HTML candidate, or the text pulled out of a PDF, a .docx or
    a Google Drive file. Passing extracted text rather than the raw response is
    what lets the gate judge a document candidate.

    Only a `match` verdict returns ok=True. Every other outcome drops the
    candidate, which leaves the field empty for a later run to retry.
    """
    unreadable = not content or not content.strip() or CHALLENGE_MARKER in content.lower()
    if field == "registration_url" and unreadable and is_plus_timing_form_for_event_year(url, event):
        return VerifyResult(
            ok=True, verdict="match", confidence=0.8,
            reasoning="plus-timing form behind a bot challenge; its slug carries the event year.",
        )

    if race_kind_conflict(event, url):
        return VerifyResult(
            ok=False, verdict="mismatch", confidence=1.0,
            reasoning="The address is for a half marathon and the race is a marathon, or the reverse.",
        )

    if not content or not content.strip():
        return VerifyResult(
            ok=False, verdict="no_content", confidence=1.0,
            reasoning="No extracted content for the candidate, so it cannot be confirmed.",
        )

    # Free rejection first. The token check never approves a candidate on its
    # own: a name match says nothing about which edition the page describes, and
    # a previous year's page is the failure this gate exists to catch.
    if not page_matches_event(event, content):
        return VerifyResult(
            ok=False, verdict="mismatch", confidence=1.0,
            reasoning="Event name tokens are absent from the content.",
        )

    if page_names_other_edition(event, content):
        return VerifyResult(
            ok=False, verdict="mismatch", confidence=1.0,
            reasoning="The page names another edition of the race and never this one.",
        )
    if page_misses_event_year(event, content):
        return VerifyResult(
            ok=False, verdict="mismatch", confidence=1.0,
            reasoning="The page states years around the event's, and not the event's own.",
        )
    if field == "registration_url" and not offers_registration(url, content, links):
        return VerifyResult(
            ok=False, verdict="mismatch", confidence=1.0,
            reasoning="Nothing on the page offers sign-up: no form, platform or registration link.",
        )
    if field == "regulamin_url" and is_regulamin_listing(content):
        return VerifyResult(
            ok=False, verdict="mismatch", confidence=1.0,
            reasoning="The page lists the regulamins of several races and is none of them.",
        )

    # The model reads the first max_page_chars; a menu must not take them.
    prompt_content = drop_menu_lines(content) if len(content) > config.max_page_chars else content
    verdict = call_audit_llm(
        build_full_prompt(
            event, field, url,
            crawled_content=prompt_content,
            max_content_chars=config.max_page_chars,
        ),
        config,
    )

    if verdict is None:
        return VerifyResult(
            ok=False, verdict="error", confidence=0.0,
            reasoning="Verdict call failed or returned unparseable JSON.",
            llm_called=True,
        )

    if verdict.verdict == "uncertain" and url_slug_matches_event(url, event):
        return VerifyResult(
            ok=True, verdict="match",
            confidence=max(verdict.confidence, 0.75),
            reasoning=verdict.reasoning + " (promoted via URL-slug match)",
            llm_called=True,
        )

    return VerifyResult(
        ok=verdict.verdict == "match",
        verdict=verdict.verdict,
        confidence=verdict.confidence,
        reasoning=verdict.reasoning,
        llm_called=True,
    )
