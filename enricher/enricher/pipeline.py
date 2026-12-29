import asyncio
import re
import time
from datetime import datetime, timedelta, timezone
from typing import Optional
from urllib.parse import urlparse

from supabase import create_client

from enricher.config import Config
from enricher.run_logger import RunLogger
from enricher.steps.validate_urls import validate_urls, UrlStatus
from enricher.steps.date_mentions import date_mentions
from enricher.steps.discover import (
    discover_from_pages, _host_in, PLATFORM_HOSTS, AGGREGATOR_HOSTS,
)
from enricher.steps.search import search_missing_urls, search_seed_urls
from enricher.steps.crawl import crawl_pages, crawl_url_list, check_browser
from enricher.steps.pdf import download_pdf, extract_pdf_text, cleanup_pdf
from enricher.steps.docs import extract_regulamin_doc

# Regulamin URL kinds handled outside the HTML crawler (binary files / Drive
# aggregator folders): a PDF goes through download_pdf, the rest through
# extract_regulamin_doc. Anything not in here is crawled as an HTML page.
_NON_CRAWL_KINDS = ("pdf", "docx", "drive_folder", "drive_file")
_DOC_KINDS = ("docx", "drive_folder", "drive_file")
from enricher.steps.llm import call_ollama, build_prompt, LLMTimeout
from enricher.steps.merge import build_updates, atest_claim_from, race_site_root
from enricher.steps.navigate import (
    pick_followup_urls, is_stub_host, is_social_host, strip_foreign_event_lines,
    pdf_belongs_to_event,
)
from enricher.steps.regex_prepass import extract_hints
from enricher.steps.verify import (
    verify_search_candidate, _normalize_for_slug_match, _URL_SLUG_STOPWORDS,
)

# How many page crawls a run must attempt before a 0% success rate is read as a
# broken crawler rather than a run that happened to hit only dead sites.
_CRAWL_SHUTOUT_MIN_ATTEMPTS = 5

# The fields a regulamin is the authority on. A second extraction pass carries
# over only the ones the regulamin itself answered — the URL answers, and every
# field the document is silent about, stay with the pass that produced them.
_REGULAMIN_FIELDS = (
    "distances", "event_types", "price_from", "price_to",
    "registration_deadline", "voivodeship", "location", "is_kids",
)


def _url_key(url: str) -> str:
    """A URL reduced to the document it addresses, for "did we already read this?".

    http vs https, a www. prefix and a trailing slash are three spellings of one
    page, and a redirect makes the difference routine: working_urls holds the
    address the URL redirected TO, while _merge_urls stores the raw candidate.
    Comparing those two verbatim says "not read yet" about a document this run
    just extracted, and pays for a second crawl and a second LLM pass to learn
    nothing.
    """
    try:
        parts = urlparse(url)
    except ValueError:
        return url or ""
    host = (parts.hostname or "").lower().removeprefix("www.")
    key = host + parts.path.rstrip("/")
    return f"{key}?{parts.query}" if parts.query else key


_TEXT_URL_RE = re.compile(r"https?://[^\s<>\"'()\[\]]+")


def _same_host_links(text: str, doc_url: Optional[str], limit: int = 2) -> list[str]:
    """Pages a regulamin names on its own host, e.g. the organizer's event page.

    A link on the document's own host is the organizer's; Facebook, Google
    Forms and map links in the same text are not price sources. PDFs are
    skipped, and so is the document itself.
    """
    if not text or not doc_url:
        return []
    doc_host = (urlparse(doc_url).hostname or "").lower().removeprefix("www.")
    if not doc_host:
        return []
    links = []
    for raw in _TEXT_URL_RE.findall(text):
        url = raw.rstrip(".,;:")
        try:
            host = (urlparse(url).hostname or "").lower().removeprefix("www.")
        except ValueError:
            continue
        if host != doc_host or url.lower().endswith(".pdf"):
            continue
        if _url_key(url) == _url_key(doc_url) or url in links:
            continue
        links.append(url)
    return links[:limit]


_CURRENCY_RE = re.compile(r"zł|\bpln\b|złot", re.IGNORECASE)


def _page_names_event(text: str, event: dict) -> bool:
    """The page carries the event's own name: 2+ distinctive name words.

    Words match on a 6-letter stem, since Polish inflects the name in running
    text ("Poranny Bieg po Plantach" → "Porannym Biegu po Plantach").
    """
    page = _normalize_for_slug_match(text or "")
    stems = {
        t[:6] for t in re.split(r"\W+", _normalize_for_slug_match(event.get("name") or ""))
        if len(t) >= 4 and t not in _URL_SLUG_STOPWORDS
    }
    return sum(1 for s in stems if s in page) >= 2


def _own_race_pages(event: dict, doc_url: str) -> list[str]:
    """The row's declared pages on the regulamin's own host, e.g. the organizer's
    page for this town and date. The site root is left out (it sells every race
    of a series), and so are platforms, whose pages are not the organizer's."""
    if _host_in(doc_url, PLATFORM_HOSTS + AGGREGATOR_HOSTS):
        return []
    doc_host = _url_key(doc_url).split("/")[0]
    pages = []
    for url in (event.get("website"), event.get("registration_url")):
        if not url or not urlparse(url).path.strip("/") or url.lower().endswith(".pdf"):
            continue
        if _url_key(url).split("/")[0] != doc_host or _url_key(url) == _url_key(doc_url):
            continue
        if _url_key(url) not in {_url_key(p) for p in pages}:
            pages.append(url)
    return pages


def _page_is_for_event_date(text: str, event: dict) -> bool:
    """The page states the event's full date and no later one. A calendar or a
    price list of a series names the later races too."""
    days = {
        (m["year"], m["month"], d)
        for m in date_mentions(text) if m["year"] for d in (m["from"], m["to"])
    }
    try:
        own = datetime.fromisoformat(str(event.get("date")))
    except ValueError:
        return False
    return bool(days) and max(days) == (own.year, own.month, own.day)


async def _read_regulamin(
    url: str, config: Config
) -> tuple[Optional[str], Optional[str], Optional[UrlStatus]]:
    """Fetch one regulamin: (html_content, doc_text, status); at most one text is set.

    Same branching as Step 4, for a URL that has no UrlStatus yet: classify it,
    then download+extract a PDF / docx / Drive item, or crawl an HTML page. A
    dead URL is not fetched at all, exactly as Step 3 leaves dead URLs uncrawled.
    """
    status = validate_urls({"regulamin_url": url}, timeout=config.url_timeout).get("regulamin_url")
    if status and status.status == "dead":
        return None, None, status
    kind = status.kind if status else None
    final = (status.final_url or url) if status else url

    if kind == "pdf":
        pdf_path = await download_pdf(final)
        if pdf_path:
            text = extract_pdf_text(pdf_path, max_chars=config.max_pdf_chars)
            cleanup_pdf(pdf_path)
            if text:
                return None, text, status
        # download failed — a PDF-looking URL that serves a page still has text
    elif kind in _DOC_KINDS:
        return None, await extract_regulamin_doc(final, kind, max_chars=config.max_pdf_chars), status

    crawled = await crawl_pages({"regulamin_url": final}, max_chars=config.max_page_chars)
    result = crawled.get("regulamin_url")
    return (result.content if result else None), None, status


async def process_event(event: dict, config: Config) -> dict:
    """Process a single event through all enrichment steps. Returns result dict."""
    result = {"id": event["id"], "name": event["name"], "updates": {}, "steps": {}}

    # Step 1: Validate existing URLs (registration + regulamin only).
    url_fields = {
        k: event.get(k) for k in ["registration_url", "regulamin_url", "regulamin_urls"]
    }
    url_statuses = validate_urls(url_fields, timeout=config.url_timeout)
    result["steps"]["validate"] = {
        "urls_checked": len(url_statuses),
        "dead": [k for k, v in url_statuses.items() if v.status == "dead"],
        "url_map": {k: v for k, v in url_fields.items() if v},
        "is_pdf": [k for k, v in url_statuses.items() if v.is_pdf],
    }

    # Determine which URL fields are missing or dead
    missing = []
    working_urls = {}  # field → url (alive ones for crawling)

    for field in ["registration_url", "regulamin_url"]:
        url = event.get(field)
        status = url_statuses.get(field)
        if not url or (status and status.status == "dead"):
            missing.append(field)
        elif status:
            final = status.final_url or url
            working_urls[field] = final

    # Stub registration URLs (thin login shells) carry no real content, but
    # their subpages / linked PDFs often hold the regulamin. We crawl those
    # below to *discover the regulamin PDF*, not to harvest fields from them.
    stub_fields = []
    url = working_urls.get("registration_url")
    if url and is_stub_host(url) and "registration_url" not in missing:
        stub_fields.append("registration_url")

    # Step 2: Search for missing URLs (registration_url / regulamin_url only)
    search_candidates = {}
    search_queue = list(missing)

    # Step 2a: read pages about the race (news articles, the organizer's post)
    # and take the sign-up form, the regulamin and the organizer's page they
    # link. Only what this finds nothing for goes to the one-result search.
    discovered = {}
    discovered_website = None
    # The event's own website is read first. VI Biegowe Grand Prix Krainy Dobrej
    # Energii (2026-11-29) links its regulamin PDF only from its website, and a
    # search on its truncated name never found that page.
    own_website = event.get("website")
    if own_website and is_social_host(own_website):
        own_website = None
    if search_queue:
        seeds = search_seed_urls(event, config)
        if own_website:
            seeds = [own_website] + [u for u in seeds if u != own_website]
        found = discover_from_pages(event, seeds) if seeds else {}
        discovered = {f: found.get(f) for f in search_queue if found.get(f)}
        discovered_website = found.get("website")
        result["steps"]["discover"] = {
            "seeds": len(seeds),
            "pages": len(found.get("visited", [])),
            "found": discovered,
            "website": discovered_website,
            "source_pages": found.get("source_pages", []),
        }
        search_queue = [f for f in search_queue if f not in discovered]

    if search_queue:
        search_candidates = search_missing_urls(event, search_queue, config)
        result["steps"]["search"] = {
            "queries": len(search_queue),
            "engine": "brave" if config.brave_api_key else "searxng",
            "found": search_candidates,
        }
        for field, url in search_candidates.items():
            if field in missing:
                working_urls[field] = url

        # A regulamin found by search has no UrlStatus yet, so Step 4 wouldn't know
        # whether to download+extract it (pdf/docx/drive) or let Step 3 crawl it
        # (html). Validate the found URL so its `kind` is classified exactly like an
        # event-provided regulamin — this is what makes "search → enrich from the
        # regulamin" work for non-HTML regulamins too.
    search_candidates.update(discovered)
    for field, url in discovered.items():
        working_urls[field] = url
    if search_candidates:
        searched_reg = search_candidates.get("regulamin_url")
        if searched_reg and "regulamin_url" not in url_statuses:
            reg_status = validate_urls({"regulamin_url": searched_reg}, timeout=config.url_timeout)
            if "regulamin_url" in reg_status:
                status = reg_status["regulamin_url"]
                url_statuses["regulamin_url"] = status
                working_urls["regulamin_url"] = status.final_url or searched_reg
                result["steps"].setdefault("search", {})["regulamin_kind"] = status.kind

    # Where each candidate came from. Only a search-derived URL is gated later:
    # a scraper column carries the organizer's own declaration, and a page
    # reached from one inherits that. Snapshot the search URLs now, because
    # Step 4 can add a discovered PDF to search_candidates further down.
    search_urls = {u for u in search_candidates.values() if u}
    candidate_origin = {f: "search" for f, u in search_candidates.items() if u}
    # A form taken from a page about this edition skips the verify gate: the
    # gate reads the page at the URL, and a Microsoft or Google form shows a
    # script shell. The page it came from already had to name the race, its
    # town and its year. A discovered regulamin is still read and judged.
    if discovered.get("registration_url"):
        candidate_origin["registration_url"] = "discovered"

    # Step 3: Crawl web pages (exclude PDF regulamins)
    crawl_urls = {}
    for field, url in working_urls.items():
        if field == "regulamin_url":
            status = url_statuses.get("regulamin_url")
            if status and status.kind in _NON_CRAWL_KINDS:
                continue  # PDF / docx / Drive — handled in Step 4, not crawlable HTML
        crawl_urls[field] = url
    # With no regulamin, Step 3c falls back to the website, so crawl it.
    # Kamieński Bieg Niepodległości (2026-11-11) has only a website that says
    # 'bieg główny na dystansie 5 kilometrów', and it published with no distance.
    if own_website and "regulamin_url" in missing and own_website not in crawl_urls.values():
        crawl_urls["website"] = own_website

    crawled = await crawl_pages(crawl_urls, max_chars=config.max_page_chars)
    crawled_content = {k: v.content for k, v in crawled.items() if v}
    skipped_pdf = [k for k in working_urls if k not in crawl_urls]
    result["steps"]["crawl"] = {
        "pages": len([v for v in crawled.values() if v]),
        "total_chars": sum(v.chars for v in crawled.values() if v),
        "skipped_pdf": skipped_pdf,
        "failed": [k for k, v in crawled.items() if not v],
    }

    # Step 3b: Navigate — for stubs and landing pages, follow keyword-matched
    # internal links and (when on a stub) the top external organizer link.
    # This is what rescues events where the "registration page" is a thin
    # login stub but the real content lives on subpages like "Opis Imprezy".
    followup_urls: list[str] = []
    # Each entry is (pdf_url, parent_origin, parent_field). A PDF linked from a
    # search result is search-derived; one linked from a scraper-declared page
    # is not. parent_field says which page linked it (Step 4 reads a PDF linked
    # from the regulamin page as that regulamin's own document).
    followup_from_pdf_links: list[tuple[str, str, str]] = []
    followup_pdf_seen: set[str] = set()
    # Which kind of page each followup was reached from, so a rejected search
    # hit on the same host does not take the declared page's subpages with it.
    followup_origin: dict[str, str] = {}
    for field, url in crawl_urls.items():
        crawl_result = crawled.get(field)
        if not crawl_result:
            continue
        is_stub = is_stub_host(url)
        max_internal = 4 if is_stub else 3
        max_external = 1 if is_stub else 0
        picked = pick_followup_urls(
            base_url=crawl_result.url,
            internal_links=crawl_result.internal_links,
            external_links=crawl_result.external_links,
            max_internal=max_internal,
            max_external=max_external,
        )
        parent_origin = "search" if url in search_urls else "scraper"
        for u in picked:
            # Separate PDFs — they go through the PDF pipeline, not crawl
            if u.lower().endswith(".pdf"):
                if u not in followup_pdf_seen:
                    followup_pdf_seen.add(u)
                    followup_from_pdf_links.append((u, parent_origin, field))
            elif u not in followup_urls and u not in crawl_urls.values():
                followup_urls.append(u)
                followup_origin[u] = parent_origin

    # Cap followups globally to keep runtime bounded
    followup_urls = followup_urls[:5]
    followup_from_pdf_links = followup_from_pdf_links[:2]

    followup_crawled = {}
    if followup_urls:
        followup_crawled = await crawl_url_list(followup_urls, max_chars=config.max_page_chars)
        for url, cr in followup_crawled.items():
            if cr and cr.content:
                # Merge into crawled_content under a synthetic field key
                crawled_content[f"followup:{url}"] = cr.content
        result["steps"]["navigate"] = {
            "followed": len(followup_urls),
            "followup_urls": followup_urls,
            "pdf_candidates": len(followup_from_pdf_links),
            "pdf_candidate_urls": [u for u, _, _ in followup_from_pdf_links],
            "successful": len([v for v in followup_crawled.values() if v]),
        }

    # Step 4: Extract from PDF regulamin (primary, or from followup PDF links)
    pdf_text = None
    pdf_path = None
    regulamin_url = working_urls.get("regulamin_url")
    regulamin_status = url_statuses.get("regulamin_url")

    regulamin_kind = regulamin_status.kind if regulamin_status else None

    # Primary: current regulamin_url if it's a PDF
    if regulamin_url and regulamin_kind == "pdf":
        pdf_path = await download_pdf(regulamin_url)
        if pdf_path:
            pdf_text = extract_pdf_text(pdf_path, max_chars=config.max_pdf_chars)
            result["steps"]["pdf"] = {"source": "existing", "extracted_chars": len(pdf_text) if pdf_text else 0}
            cleanup_pdf(pdf_path)
        elif regulamin_url:
            fallback = await crawl_pages({"regulamin_url": regulamin_url}, max_chars=config.max_page_chars)
            if fallback.get("regulamin_url"):
                crawled_content["regulamin_url"] = fallback["regulamin_url"].content
                result["steps"]["pdf"] = {"source": "fallback_crawl", "extracted_chars": fallback["regulamin_url"].chars}

    # docx / Google Drive folder or file — extract text ourselves (the HTML crawler
    # would only see a binary blob or the Drive SPA shell). Feeds pdf_text, which
    # downstream treats as the authoritative regulamin document text.
    elif regulamin_url and regulamin_kind in _DOC_KINDS:
        pdf_text = await extract_regulamin_doc(regulamin_url, regulamin_kind, max_chars=config.max_pdf_chars)
        result["steps"]["pdf"] = {"source": f"doc:{regulamin_kind}", "extracted_chars": len(pdf_text) if pdf_text else 0}

    # Fallback: try PDFs discovered on crawled pages (often the real regulamin
    # is linked as a PDF from an aggregator stub page)
    #
    # Fields come only from a document this run keeps. A discovered PDF is read
    # when it becomes the regulamin candidate (the event has none, or a dead one,
    # and nothing else is on offer) or when the event's own regulamin page links
    # it. Any other PDF is a guess whose URL is never stored, and reading it
    # writes another document's figures. Letni Ultra Świr (2027-08-27) declares
    # an HTML regulamin; the 2026-11-25 run read Regulamin_Wyspowy_Ultra_Swir_2027.pdf
    # off its b4sport registration page and wrote that race's 65/43/23 km and
    # 90-300 zł, while the PDF's URL went nowhere.
    if not pdf_text and followup_from_pdf_links:
        for pdf_url, parent_origin, parent_field in followup_from_pdf_links:
            offered = "regulamin_url" in missing and search_candidates.get("regulamin_url") in (None, pdf_url)
            if not offered and parent_field != "regulamin_url":
                result["steps"].setdefault("pdf_skipped", []).append(pdf_url)
                continue
            p = await download_pdf(pdf_url)
            if p:
                text = extract_pdf_text(p, max_chars=config.max_pdf_chars)
                cleanup_pdf(p)
                if text and not pdf_belongs_to_event(event, text):
                    # A platform's own regulamin or privacy policy, reached by
                    # crawling up from a dead event regulamin. Extracting event
                    # fields from it rewrites the row with someone else's document.
                    result["steps"].setdefault("pdf_rejected", []).append(pdf_url)
                    continue
                if text:
                    pdf_text = text
                    result["steps"]["pdf"] = {"source": "discovered", "url": pdf_url, "extracted_chars": len(text)}
                    # The event has no working regulamin: offer this one.
                    if offered:
                        search_candidates["regulamin_url"] = pdf_url
                        candidate_origin["regulamin_url"] = parent_origin
                    break

    # Step 3c: Clean crawled content before it reaches the regex pre-pass and the
    # LLM (both read crawled_content). Two guards:
    #   1. Relevance gate — every search-derived candidate is confirmed against
    #      the content we extracted for it, and dropped unless the verdict is a
    #      match. A wrong-event hit (Ochabski → rundazubra.pl) and a previous
    #      edition of the right race are both rejected here.
    #   2. Foreign-event line stripping — remove "upcoming events" / sibling-race
    #      chrome (pomiaryczasu's "Najbliższe zawody") so other races' distances
    #      don't leak into extraction (IX Bieg Wolności → Pętla's 54/108 km).
    self_urls = [
        working_urls.get("registration_url"), event.get("registration_url"),
        event.get("source_url"),
    ]

    def _host(u):
        try:
            return (urlparse(u).hostname or "").lower().removeprefix("www.")
        except Exception:
            return ""

    discovered_pdf_url = result["steps"].get("pdf", {}).get("url")

    def _candidate_content(field: str, url: str) -> Optional[str]:
        """The text the gate judges this candidate against.

        A document candidate is judged on its extracted text. Reading the raw
        response instead lets an event-name token in PDF metadata stand in as
        evidence, which is how a wrong regulamin passes an unaided byte match.
        """
        status = url_statuses.get(field)
        if status and status.kind in _NON_CRAWL_KINDS:
            return pdf_text
        if url == discovered_pdf_url:
            return pdf_text
        return crawled_content.get(field)

    dropped_irrelevant = []
    dropped_hosts = set()
    rejected_sites = []
    verify_log = []
    for field, url in list(search_candidates.items()):
        if not url or candidate_origin.get(field) != "search":
            continue
        content = _candidate_content(field, url)
        page = crawled.get(field) if crawled.get(field) and crawled[field].url == url else None
        links = (page.internal_links + page.external_links) if page else None
        res = verify_search_candidate(event, field, url, content, config, links=links)
        verify_log.append({
            "field": field, "url": url, "verdict": res.verdict,
            "confidence": res.confidence, "reasoning": res.reasoning,
            "llm_called": res.llm_called,
        })
        if res.ok:
            continue
        search_candidates.pop(field, None)
        working_urls.pop(field, None)
        crawled_content.pop(field, None)
        dropped_irrelevant.append(url)
        rejected_sites.append((url, content))
        if _host(url):
            dropped_hosts.add(_host(url))
        # A rejected document must not reach extraction either, or its
        # distances and prices land on this event through the regex pre-pass.
        if content is pdf_text and pdf_text is not None:
            pdf_text = None

    # A rejected search page's own subpages were crawled as followups (e.g.
    # rundazubra.pl/trasa carries the wrong event's 21 km). Drop everything from a
    # rejected host so those distances don't leak in through the followups.
    #
    # Never the row's own declared pages, nor the pages reached from them: on
    # 2026-12-14 a rejected regulamin .docx on biegzboja.pl took Zimowy Bieg
    # Zbója's declared registration page and its /oplaty-startowe (169-219 zł)
    # with it. The organizer's own site is not wrong because a search hit on it
    # was the wrong document.
    declared = {
        u for u in (
            event.get("registration_url"), event.get("regulamin_url"),
            event.get("website"), event.get("source_url"),
        ) if u
    }
    declared |= {
        u for f, u in working_urls.items()
        if u and candidate_origin.get(f) != "search" and u not in dropped_irrelevant
    }
    if dropped_hosts:
        for key in list(crawled_content.keys()):
            is_followup = key.startswith("followup:")
            url = key.removeprefix("followup:") if is_followup else working_urls.get(key)
            if url in declared or (is_followup and followup_origin.get(url) == "scraper"):
                continue
            if url and _host(url) in dropped_hosts:
                crawled_content.pop(key, None)
                if url not in dropped_irrelevant:
                    dropped_irrelevant.append(url)

    for key in list(crawled_content.keys()):
        crawled_content[key] = strip_foreign_event_lines(crawled_content[key], self_urls)

    result["steps"]["clean"] = {
        "dropped_irrelevant_search_pages": dropped_irrelevant,
    }
    result["steps"]["verify"] = {
        "checked": len(verify_log),
        "kept": len([v for v in verify_log if v["verdict"] == "match"]),
        "dropped": len(dropped_irrelevant),
        "candidates": verify_log,
    }

    # Field extraction reads the REGULAMIN whenever there is one — never the
    # registration page, website, or navigated followups alongside it. Those are
    # used to FIND the regulamin (and to confirm/replace URLs), but
    # distances/prices/deadline/types/kids come from the rules document. The
    # regulamin is either a downloaded PDF (pdf_text) or, when it's an HTML page,
    # crawled_content["regulamin_url"].
    regulamin_content = {}
    if crawled_content.get("regulamin_url"):
        regulamin_content["regulamin_url"] = crawled_content["regulamin_url"]

    # When there is no regulamin at all — none declared by the scraper, none
    # found by search — the rule above leaves extraction with nothing to read and
    # the row publishes empty. Some organizers never publish a rules document and
    # state the fee on the registration page instead: X-RUN Wielki Finał
    # (2026-10-04) is sold on a WooCommerce product page that says 60-260 PLN,
    # already crawled in Step 3 and then discarded here. Fall back to that page.
    # It stays a SECONDARY source: had_content below still means "we read a
    # regulamin", so the LLM does not become authoritative on
    # event_types/is_kids off a shop page.
    extraction_content = dict(regulamin_content)
    if not regulamin_content and not pdf_text:
        for field in ("registration_url", "website"):
            if crawled_content.get(field):
                extraction_content[field] = crawled_content[field]
    result["steps"]["clean"]["fallback_sources"] = [
        k for k in extraction_content if k != "regulamin_url"
    ]

    # Step 4.5: Regex pre-pass — extract obvious prices/deadlines from regulamin
    prepass_texts = list(extraction_content.values())
    if pdf_text:
        prepass_texts.append(pdf_text)
    hints = extract_hints(prepass_texts, event_date=event.get("date"))
    result["steps"]["prepass"] = {k: v for k, v in hints.items() if v is not None}

    # Step 5: LLM extraction (regulamin content only; scraper distances as anchors)
    prompt = build_prompt(event, extraction_content, pdf_text, config, hints=hints)
    llm_result = call_ollama(prompt, config)
    duration = llm_result.pop("_duration_s", None) if llm_result else None
    result["steps"]["llm"] = {
        "model": config.ollama_model,
        "duration_s": duration,
        "success": llm_result is not None,
    }

    # Backfill LLM fields from regex hints when LLM missed them (never override
    # a concrete LLM value — the regex is a safety net, not authoritative).
    # Critically: this must run even when the LLM call FAILED (timed out, etc.)
    # — otherwise valid prepass hits like "70 zł / do dnia 24.09.2026" extracted
    # from the PDF get thrown away with the failed llm_result. Promote None to
    # an empty dict so the merge step sees the hints regardless.
    if llm_result is None:
        llm_result = {}
    for key in ("price_from", "price_to", "registration_deadline"):
        if llm_result.get(key) in (None, "") and hints.get(key) is not None:
            llm_result[key] = hints[key]

    # Step 5b: Price fallback. A regulamin that says nothing about a fee still
    # shuts the registration page out of extraction above, and the price stays
    # empty. XIII Poranny Bieg po Plantach Krakowskich (2026-11-21) published
    # with price_from null: its PDF names no fee, the registration page is a
    # Google Form, and the page that says "Udział w biegu jest bezpłatny" is
    # https://kardiologiaprewencyjna.eu/page/run, named only inside the
    # regulamin and on the regulamin's own host. Read such an organizer page
    # with the regex pre-pass, for the price only. Registration pages and
    # websites stay out (they list ticket variants and sibling races, see
    # above), except the race's own dated page on the regulamin's host: the
    # Survival Race KIDS regulamin (survivalrace.pl, Toruń 2027-08-22) links no
    # page, and the row's website says "bilety od 69,95 zł". A regulamin on a
    # timing/registration platform links platform pages, not the organizer's; a
    # page that does not name this event is not its page; and "bezpłatny" only counts when the page names no amount at
    # all, so a free kids' race cannot zero out a paid main race.
    reg_doc_url = discovered_pdf_url or working_urls.get("regulamin_url")
    if (
        (regulamin_content or pdf_text)
        and llm_result.get("price_from") in (None, "")
        and llm_result.get("price_to") in (None, "")
        and reg_doc_url
        and not is_stub_host(reg_doc_url)
        and _host(reg_doc_url) not in config.aggregator_domains
    ):
        organizer_pages = _same_host_links(
            "\n".join([*regulamin_content.values(), pdf_text or ""]), reg_doc_url
        )
        linked = {_url_key(u) for u in organizer_pages}
        own_pages = [u for u in _own_race_pages(event, reg_doc_url) if _url_key(u) not in linked]
        price_texts = []
        if organizer_pages or own_pages:
            pages = await crawl_url_list(organizer_pages + own_pages, max_chars=config.max_page_chars)
            price_texts = [
                text for url, text in (
                    (u, strip_foreign_event_lines(cr.content, self_urls))
                    for u, cr in pages.items() if cr and cr.content
                )
                if _page_names_event(text, event)
                and (url not in own_pages or _page_is_for_event_date(text, event))
            ]
        price_hints = extract_hints(price_texts, event_date=event.get("date"))
        if price_hints["price_from"] == 0 and any(_CURRENCY_RE.search(t) for t in price_texts):
            price_hints["price_from"] = price_hints["price_to"] = None
        result["steps"]["price_fallback"] = {
            "organizer_pages": organizer_pages,
            "own_pages": own_pages,
            "price_from": price_hints["price_from"],
        }
        if price_hints["price_from"] is not None:
            llm_result["price_from"] = price_hints["price_from"]
            llm_result["price_to"] = price_hints["price_to"]

    # Step 6: Smart merge. had_content reflects whether we had REGULAMIN content
    # to read — that's what makes the LLM authoritative on event_types/is_kids.
    had_content = bool(regulamin_content or pdf_text)
    trusted = {
        f for f, u in discovered.items() if u and search_candidates.get(f) == u
    }
    # A PDF from a crawled page was read in Step 4 and passed
    # pdf_belongs_to_event (and the verify gate, if search-derived). The merge
    # step's own check token-matches raw bytes, which a compressed PDF never
    # passes: XXI Bieg Mikołajów i Mikołajek (2026-12-05) lost its regulamin.
    if discovered_pdf_url and search_candidates.get("regulamin_url") == discovered_pdf_url:
        trusted.add("regulamin_url")
    trusted = frozenset(trusted)
    updates = build_updates(
        event, llm_result or {}, url_statuses, search_candidates, config, had_content,
        trusted_fields=trusted,
    )
    if discovered_website and not event.get("website") and "website" not in updates:
        updates["website"] = discovered_website
    # A rejected hit on the race's own site (an older edition's page) still
    # gives the site itself (race_site_root in merge.py).
    if not event.get("website") and "website" not in updates:
        for url, content in rejected_sites:
            site = race_site_root(event, url, content, config)
            if site:
                updates["website"] = site
                break

    # The course atest, from the regulamin only (never the registration-page
    # fallback): backend/scripts/run-atest.js checks it against the PZLA register.
    if had_content:
        claim = atest_claim_from(
            (llm_result or {}).get("atest"), [*regulamin_content.values(), pdf_text or ""]
        )
        if claim is not None and claim != event.get("atest_claim"):
            updates["atest_claim"] = claim

    # Which regulamin's text actually fed the extraction above. A merge-step pick
    # that addresses none of these was never opened in this run. Both spellings
    # of the URL count as read — the raw one the merge step stores and the one it
    # redirected to, which is what working_urls holds.
    read_regulamin_urls = set()
    if had_content:
        read_status = url_statuses.get("regulamin_url")
        if read_status:
            read_regulamin_urls.update(
                _url_key(u) for u in (read_status.url, read_status.final_url) if u
            )
        if working_urls.get("regulamin_url"):
            read_regulamin_urls.add(_url_key(working_urls["regulamin_url"]))
    if pdf_text and discovered_pdf_url:
        read_regulamin_urls.add(_url_key(discovered_pdf_url))

    # Step 6b: Read a regulamin this run only just discovered.
    #
    # When the event carried none, extraction runs off the registration page
    # (the Step 3c fallback) and the LLM lifts a rules-document link out of it.
    # _merge_urls writes that link and run_pipeline stamps enriched_at, so
    # fetch_events' default query (enriched_at IS NULL) never comes back for the
    # row. ZPGS 2027 (2027-01-16, b4sport:13127) published with price_from and
    # registration_deadline null for exactly that reason: b4sport hides the fee
    # behind its own checkout, and the regulamin the run stored says 230 zł and
    # 14.01.2027. Open it now and extract again from the document itself.
    picked_regulamin = updates.get("regulamin_url")
    if picked_regulamin and _url_key(picked_regulamin) not in read_regulamin_urls:
        reg_html, reg_doc, reg_status = await _read_regulamin(picked_regulamin, config)
        result["steps"]["regulamin_pass"] = {
            "url": picked_regulamin,
            "extracted_chars": len(reg_html or reg_doc or ""),
        }

        # A PDF this run discovered gets the guard Step 4 puts on a discovered
        # PDF. Crawling up from a page often lands on the PLATFORM's own
        # regulamin or privacy policy, which carries no race name, and reading
        # event fields out of one rewrites the row with someone else's document.
        # _merge_urls' verify_url_relevance is not that guard: it returns True on
        # any 4xx or network error, and it token-matches the raw response bytes.
        if reg_doc and reg_status and reg_status.kind == "pdf" and not pdf_belongs_to_event(event, reg_doc):
            result["steps"]["regulamin_pass"]["rejected"] = "not this event"
            reg_doc = None

        # Step 3c's cleaning applies to this page too. A regulamin page carries
        # the same "Najbliższe zawody" sibling-race chrome as every other page on
        # the host (IX Bieg Wolności → Pętla's 54/108 km), and this pass writes
        # with regulamin authority, so an uncleaned leak here OVERWRITES the
        # scraper's distances rather than merely sitting beside them.
        if reg_html:
            reg_html = strip_foreign_event_lines(reg_html, self_urls)

        if reg_html or reg_doc:
            reg_content = {"regulamin_url": reg_html} if reg_html else {}
            reg_texts = list(reg_content.values())
            if reg_doc:
                reg_texts.append(reg_doc)
            reg_hints = extract_hints(reg_texts, event_date=event.get("date"))
            result["steps"]["regulamin_pass"]["prepass"] = {
                k: v for k, v in reg_hints.items() if v is not None
            }

            reg_llm = call_ollama(
                build_prompt(event, reg_content, reg_doc, config, hints=reg_hints), config
            ) or {}
            reg_llm.pop("_duration_s", None)
            for key in ("price_from", "price_to", "registration_deadline"):
                if reg_llm.get(key) in (None, "") and reg_hints.get(key) is not None:
                    reg_llm[key] = reg_hints[key]

            # The document overrules the page it was found on, field by field —
            # and ONLY on the fields it actually answered. Pass 1's values came
            # off the registration page or the website fallback and were merged
            # with had_content=False deliberately: a shop page counts ticket
            # variants and sibling races as distances, so Rule 3 must not let its
            # longer list replace the scraper's, and its is_kids guess must not
            # correct a stored one. Re-merging those values at had_content=True
            # would hand page answers regulamin authority, so the second pass
            # builds its updates from reg_llm alone and layers them over pass 1's.
            # A second pass that extracted nothing (LLM down, no regex hits)
            # therefore changes nothing rather than degrading the row.
            #
            # URLs stay out of this merge: reg_llm's url fields are dropped by the
            # same filter, so _merge_urls has no candidate to write and pass 1's
            # picks survive the layering untouched.
            reg_only = {
                k: v for k, v in reg_llm.items()
                if k in _REGULAMIN_FIELDS and v not in (None, "", [])
            }
            second = build_updates(event, reg_only, url_statuses, {}, config, True)
            reg_claim = atest_claim_from(reg_llm.get("atest"), reg_texts)
            if reg_claim is not None and reg_claim != event.get("atest_claim"):
                second["atest_claim"] = reg_claim
            updates = {**updates, **second}
            result["steps"]["regulamin_pass"]["fields"] = sorted(second)

            # price_from and price_to describe ONE fee range. Taking one bound
            # from the regulamin and the other from pass 1's page can invert it,
            # and _merge_scalars' own sanity check only ever sees one pass. Drop
            # the page's bound, not the document's.
            pf = updates.get("price_from", event.get("price_from"))
            pt = updates.get("price_to", event.get("price_to"))
            if pf is not None and pt is not None and pf > pt:
                for field in ("price_from", "price_to"):
                    if field not in second:
                        updates.pop(field, None)

    result["updates"] = updates
    result["steps"]["merge"] = {
        "fields_updated": [k for k in updates if k not in ("registration_url", "regulamin_url")],
        "fields_replaced": [k for k in ("registration_url", "regulamin_url") if k in updates],
    }

    return result


def _is_incomplete(row: dict) -> bool:
    """Return True if an enriched event is still missing at least one enrichable field.

    price_to alone does NOT count as missing: many events have a single flat fee, so
    we only flag it when combined with a missing price_from (which is already covered
    by the price_from check below).
    """
    if not row.get("registration_url"):
        return True
    if not row.get("regulamin_url"):
        return True
    if not row.get("registration_deadline"):
        return True
    if row.get("price_from") is None:
        return True
    if not row.get("voivodeship"):
        return True
    if row.get("is_kids") is None:
        return True
    if not row.get("distances"):
        return True
    if not row.get("event_types"):
        return True
    return False


# The approval bar, copied from REQUIRED_FIELDS in
# packages/ui/src/lib/eventCompleteness.js. Python cannot import that file, so
# tests/test_recheck_published.py fails if the two lists drift apart.
REQUIRED_FIELDS = (
    "location",
    "voivodeship",
    "event_type",
    "distances",
    "registration_url",
    "regulamin_url",
    "registration_deadline",
    "price_from",
)

# How long a published, still-incomplete event waits before it is read again.
# On 2026-10-13, 58 future calendar_events rows failed the approval bar. At one
# pass per week that is about 8 rows a day, roughly 16 minutes of Ollama time.
RECHECK_AFTER_DAYS = 7


def _is_empty(value) -> bool:
    if value is None:
        return True
    if isinstance(value, (list, tuple)):
        return len(value) == 0
    if isinstance(value, str):
        return value.strip() == ""
    if isinstance(value, dict):
        return all(v in (None, "") for v in value.values())
    return False


def missing_required(ce_row: dict) -> list[str]:
    """Required fields a calendar_events row still lacks.

    A field locked by the "brak" button counts as decided, the same rule
    isFieldDecided applies in the admin list. A price_from of 0 is a free race,
    not a gap.
    """
    locked = set(ce_row.get("locked_fields") or [])
    return [f for f in REQUIRED_FIELDS if f not in locked and _is_empty(ce_row.get(f))]


def select_rechecks(sa_rows: list, ce_rows: list, now: datetime) -> list:
    """Already-enriched scraper_all rows whose published event is still incomplete.

    The default run only reads rows with enriched_at IS NULL, so a row enriched
    before the organizer published the rules, prices or deadline was never read
    again. 47. Półmaraton Wiązowski (datasport:12859) was enriched on 2026-10-13
    with no regulamin anywhere online yet. Publishing it did not make the gap
    anybody's job.

    The calendar row decides, because that is what the approval list shows: a
    pending or active event that fails the bar is re-read once its last
    enrichment is RECHECK_AFTER_DAYS old. A rejected event is never re-read.
    """
    incomplete_by_key = {}
    for ce in ce_rows:
        if ce.get("status") not in ("pending", "active") or not missing_required(ce):
            continue
        keys = [(ce.get("source"), ce.get("source_id"))]
        keys += [(l.get("source"), l.get("source_id")) for l in (ce.get("source_links") or [])]
        for key in keys:
            if key[0] and key[1]:
                incomplete_by_key[key] = ce

    cutoff = now - timedelta(days=RECHECK_AFTER_DAYS)
    picked = []
    for row in sa_rows:
        if (row.get("source"), row.get("source_id")) not in incomplete_by_key:
            continue
        stamp = row.get("enriched_at")
        if not stamp or datetime.fromisoformat(stamp.replace("Z", "+00:00")) > cutoff:
            continue
        picked.append(row)
    return picked


def _fetch_all(query_fn) -> list:
    """Page through a PostgREST query; responses are capped at 1000 rows."""
    rows, offset, page_size = [], 0, 1000
    while True:
        data = query_fn().range(offset, offset + page_size - 1).execute()
        if not data.data:
            break
        rows.extend(data.data)
        if len(data.data) < page_size:
            break
        offset += page_size
    return rows


def fetch_events(
    config: Config,
    limit: Optional[int],
    force: bool,
    incomplete: bool,
    skip_ids: set,
) -> list[dict]:
    """Fetch events from scraper_all that need enrichment."""
    sb = create_client(config.supabase_url, config.supabase_key)
    today = datetime.now(timezone.utc).strftime("%Y-%m-%d")

    all_rows = []
    page_size = 1000
    offset = 0
    while True:
        query = sb.from_("scraper_all").select(
            "id, source, source_id, name, date, location, distances, event_types, "
            "registration_url, regulamin_url, regulamin_urls, website, "
            "registration_deadline, price_from, price_to, voivodeship, is_kids, atest_claim, "
            "enriched_at, enriched_regulamin_at, enriched_search_at"
        )
        if incomplete or force:
            query = query.not_.is_("enriched_at", "null")
        else:
            query = query.is_("enriched_at", "null")
        query = query.gte("date", today)
        data = query.range(offset, offset + page_size - 1).execute()
        if not data.data:
            break
        all_rows.extend(data.data)
        if len(data.data) < page_size:
            break
        offset += page_size

    # Narrow to events that still have gaps (client-side filter; can't express
    # the full predicate cleanly in a single PostgREST query).
    if incomplete:
        all_rows = [r for r in all_rows if _is_incomplete(r)]

    # The default run also re-reads published events that still fail the
    # approval bar. --force and --incomplete already cover enriched rows.
    if not (incomplete or force):
        enriched = _fetch_all(lambda: sb.from_("scraper_all").select(
            "id, source, source_id, name, date, location, distances, event_types, "
            "registration_url, regulamin_url, regulamin_urls, website, "
            "registration_deadline, price_from, price_to, voivodeship, is_kids, atest_claim, "
            "enriched_at, enriched_regulamin_at, enriched_search_at"
        ).not_.is_("enriched_at", "null").gte("date", today))
        published = _fetch_all(lambda: sb.from_("calendar_events").select(
            "source, source_id, source_links, status, locked_fields, "
            + ", ".join(REQUIRED_FIELDS)
        ).in_("status", ["pending", "active"]).gte("date", today))
        rechecks = select_rechecks(enriched, published, datetime.now(timezone.utc))
        if rechecks:
            import click
            click.echo(f"Re-reading {len(rechecks)} published event(s) that are still incomplete")
        all_rows.extend(rechecks)

    # Filter out already-completed events (resume support)
    rows = [r for r in all_rows if r["id"] not in skip_ids]

    if limit:
        rows = rows[:limit]

    return rows


# Exit codes of `python -m enricher run`, for the automation that runs it:
#   0  every event processed
#   1  the run stopped (Ollama timed out, the browser or the LLM warm-up failed,
#      or no crawl succeeded); events after the stop were not processed
#   3  the run finished, but EVENTS_FAILED events failed (their enriched_at
#      stays NULL, so the next run picks them up); the rest were written
EXIT_EVENTS_FAILED = 3

# Seconds to wait before each retry of a Supabase write that timed out. One
# write timing out used to end the whole run (2026-12-14, event 9 of 46).
_WRITE_RETRY_DELAYS = (2, 5)


def _write_with_retry(fn, *args):
    """Run a Supabase write, retrying a timeout len(_WRITE_RETRY_DELAYS) times."""
    import httpx
    for delay in (*_WRITE_RETRY_DELAYS, None):
        try:
            return fn(*args)
        except httpx.TimeoutException as e:
            if delay is None:
                raise
            import click
            click.echo(f"    supabase write timed out ({e}); retrying in {delay}s")
            time.sleep(delay)


def write_updates(config: Config, event_id: str, updates: dict):
    """Write enrichment updates to scraper_all in Supabase."""
    sb = create_client(config.supabase_url, config.supabase_key)
    updates["enriched_at"] = datetime.now(timezone.utc).isoformat()
    sb.from_("scraper_all").update(updates).eq("id", event_id).execute()


def stamp_enriched(config: Config, event_id: str):
    """Mark event as enriched even if no changes were made."""
    sb = create_client(config.supabase_url, config.supabase_key)
    sb.from_("scraper_all").update({
        "enriched_at": datetime.now(timezone.utc).isoformat()
    }).eq("id", event_id).execute()


def _unload_llm(config: Config):
    """Drop the model from Ollama's memory, which every call pins with keep_alive=-1.

    A failure only prints a warning: the run's result is already decided.
    """
    import click
    import httpx
    try:
        with httpx.Client(timeout=30) as client:
            client.post(
                f"{config.ollama_url}/api/generate",
                json={"model": config.ollama_model, "keep_alive": 0},
            ).raise_for_status()
        click.echo("LLM unloaded.")
    except Exception as e:
        click.echo(f"LLM not unloaded ({e}). Free the memory with: ollama stop {config.ollama_model}")


async def run_pipeline(
    config: Config,
    limit: Optional[int],
    dry_run: bool,
    resume: bool,
    force: bool,
    incomplete: bool = False,
):
    """Main pipeline loop: fetch events, process each, write results."""
    import click

    # Resume support
    skip_ids = set()
    log_dir = "logs"
    if resume:
        skip_ids = RunLogger.load_completed_from_latest(log_dir)
        if skip_ids:
            click.echo(f"Resuming: skipping {len(skip_ids)} already-processed events")

    # Fetch events
    events = fetch_events(config, limit, force, incomplete, skip_ids)
    total = len(events)

    if total == 0:
        click.echo("No events need enrichment.")
        return

    click.echo(f"Processing {total} events" + (" (DRY RUN)" if dry_run else ""))

    # Preflight: the browser must actually launch. Without this check the run
    # still reports success while every crawl fails, the LLM sees only whatever
    # PDFs happened to be linked, and extracts nothing from HTML regulamins.
    click.echo("Checking browser (Crawl4AI/Playwright)...")
    browser_error = await check_browser()
    if browser_error:
        raise click.ClickException(
            f"Crawl4AI cannot launch a browser: {browser_error}\n"
            "  Every HTML crawl would fail silently. Fix with:\n"
            "    cd enricher && .venv/bin/playwright install chromium\n"
            "  (in the container: rebuild the enricher image)"
        )
    click.echo("Browser ready.")

    try:
        # Pre-warm the LLM: unload any other loaded models first so the swap is fast,
        # then load the enricher model with keep_alive=-1 so it stays resident
        # until _unload_llm at the end of the run.
        click.echo(f"Warming up LLM ({config.ollama_model})...")
        import httpx as _httpx
        try:
            with _httpx.Client(timeout=900) as _client:
                _client.post(
                    f"{config.ollama_url}/api/generate",
                    json={"model": config.ollama_model, "prompt": "hi", "stream": False, "think": False,
                          "keep_alive": -1, "options": {"num_predict": 1, "num_ctx": 8192}},
                ).raise_for_status()
            click.echo("LLM ready.")
        except Exception as _e:
            raise click.ClickException(f"LLM warm-up failed, aborting: {_e}")

        await _process_events(config, events, dry_run, log_dir)
    finally:
        _unload_llm(config)


async def _process_events(config: Config, events: list[dict], dry_run: bool, log_dir: str):
    """Process each event, write its results, and raise if the run failed."""
    import click

    total = len(events)
    logger = RunLogger(log_dir=log_dir)
    enriched_count = 0
    skipped_count = 0
    failed_count = 0
    crawl_attempts = 0
    crawl_successes = 0
    aborted = None  # (events reached, cause) when Ollama timed out

    for i, event in enumerate(events):
        click.echo(f"\n[{i + 1}/{total}] {event['name']} | {event.get('date', '?')} | {event.get('location', '?')}")

        try:
            result = await process_event(event, config)

            # Log each step
            for step_name, step_data in result["steps"].items():
                logger.log(event["id"], event["name"], step_name, step_data)
                _print_step(step_name, step_data)

            crawl_step = result["steps"].get("crawl") or {}
            crawl_successes += crawl_step.get("pages", 0)
            crawl_attempts += crawl_step.get("pages", 0) + len(crawl_step.get("failed", []))

            updates = result["updates"]

            if updates:
                # Print field changes
                for field, value in updates.items():
                    old = event.get(field)
                    old_str = _format_value(old)
                    new_str = _format_value(value)
                    prefix = "WOULD" if dry_run else "✓"
                    click.echo(f"    {prefix} {field}: {old_str} → {new_str}")

                if not dry_run:
                    _write_with_retry(write_updates, config, event["id"], updates)
                enriched_count += 1
            else:
                if not dry_run:
                    _write_with_retry(stamp_enriched, config, event["id"])
                click.echo("    — no changes")
                skipped_count += 1

            # Log merge step (marks as completed for resume)
            logger.log(event["id"], event["name"], "merge", {
                "fields_updated": list(updates.keys()),
                "dry_run": dry_run,
            })

        except LLMTimeout as e:
            # Only Ollama stops the run: a stuck model would hold every next
            # event for the full timeout too.
            click.echo(f"    {e} — aborting run")
            logger.log(event["id"], event["name"], "error", {"message": str(e)[:500]})
            aborted = (i + 1, str(e))
            break
        except Exception as e:
            # Any other failure, a timeout included (a Supabase write after its
            # retries, a crawl, a search), fails this event only.
            click.echo(f"    ERROR: {type(e).__name__}: {str(e)[:200]}")
            logger.log(event["id"], event["name"], "error", {"message": str(e)[:500]})
            failed_count += 1

    click.echo(f"\n{'=== DRY RUN ===' if dry_run else '=== DONE ==='}")
    click.echo(f"  enriched: {enriched_count}")
    click.echo(f"  skipped (no changes): {skipped_count}")
    click.echo(f"  failed: {failed_count}")
    click.echo(f"  crawled: {crawl_successes}/{crawl_attempts} pages")
    click.echo(f"  log: {logger.log_path}")

    # Exit codes: see EXIT_EVENTS_FAILED above. The run used to exit 0 after
    # stopping at event 9 of 46, so the automation went on as if it had finished.
    if aborted:
        reached, cause = aborted
        raise click.ClickException(
            f"Run stopped at event {reached} of {total}: {cause}. "
            f"{total - reached} event(s) not processed. Run log: {logger.log_path}"
        )
    # A run where nothing at all could be crawled is a broken crawler that the
    # preflight did not catch: the browser stopped mid-run, DNS stopped
    # resolving, egress got blocked. Individual sites fail all the time, so only a total shutout
    # over a meaningful sample counts.
    if crawl_attempts >= _CRAWL_SHUTOUT_MIN_ATTEMPTS and crawl_successes == 0:
        raise click.ClickException(
            f"0 of {crawl_attempts} page crawls succeeded across {total} events. "
            f"That is a broken crawler, not {total} unlucky sites. "
            f"Check the network and the browser install. Run log: {logger.log_path}"
        )

    if failed_count:
        err = click.ClickException(
            f"{failed_count} of {total} events failed (left un-enriched for the next run). "
            f"Run log: {logger.log_path}"
        )
        err.exit_code = EXIT_EVENTS_FAILED
        raise err


def _print_step(name, data):
    """Print a concise step summary."""
    import click
    if name == "validate":
        url_map = data.get("url_map", {})
        dead = set(data.get("dead", []))
        is_pdf = set(data.get("is_pdf", []))
        parts = []
        for field in ["registration_url", "regulamin_url"]:
            if field not in url_map:
                parts.append(f"{field}: (none)")
            elif field in dead:
                parts.append(f"{field}: dead")
            elif field in is_pdf:
                parts.append(f"{field}: PDF")
            else:
                parts.append(f"{field}: ok")
        click.echo(f"    validate: {' | '.join(parts)}")
    elif name == "search":
        found = data.get("found", {})
        if found:
            click.echo(f"    search: found {', '.join(found.keys())} via SearXNG")
        else:
            click.echo("    search: no results")
    elif name == "crawl":
        pages = data.get("pages", 0)
        chars = data.get("total_chars", 0)
        notes = []
        if data.get("skipped_pdf"):
            notes.append(f"PDF skipped: {', '.join(data['skipped_pdf'])}")
        if data.get("failed"):
            notes.append(f"failed: {', '.join(data['failed'])}")
        suffix = f" ({'; '.join(notes)})" if notes else ""
        click.echo(f"    crawl: {pages} pages, {chars} chars{suffix}")
    elif name == "navigate":
        successful = data.get("successful", 0)
        followed = data.get("followed", 0)
        pdf_candidates = data.get("pdf_candidates", 0)
        click.echo(
            f"    navigate: {successful}/{followed} followups crawled, "
            f"{pdf_candidates} pdf candidates"
        )
        for u in data.get("followup_urls", []):
            click.echo(f"      {u}")
        for u in data.get("pdf_candidate_urls", []):
            click.echo(f"      PDF: {u}")
    elif name == "pdf":
        src = data.get("source", "existing")
        url_note = f" ({data['url']})" if src == "discovered" and data.get("url") else ""
        click.echo(f"    pdf ({src}){url_note}: {data.get('extracted_chars', 0)} chars")
    elif name == "regulamin_pass":
        note = f" REJECTED ({data['rejected']})" if data.get("rejected") else ""
        click.echo(
            f"    regulamin pass: {data.get('extracted_chars', 0)} chars from "
            f"{data.get('url')}{note}"
        )
    elif name == "prepass":
        parts = []
        if data.get("price_from") is not None:
            parts.append(f"price {data['price_from']}-{data.get('price_to', data['price_from'])}")
        if data.get("registration_deadline"):
            parts.append(f"deadline {data['registration_deadline']}")
        if parts:
            click.echo(f"    prepass: {', '.join(parts)}")
    elif name == "llm":
        dur = data.get("duration_s")
        click.echo(f"    llm: {dur}s, {'success' if data.get('success') else 'failed'}")


def _format_value(v):
    if v is None:
        return "(none)"
    if isinstance(v, list):
        return ", ".join(str(x) for x in v)
    return str(v)
