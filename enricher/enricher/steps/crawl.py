import re
from dataclasses import dataclass, field
from typing import Optional


_MD_IMAGE = re.compile(r"!\[[^\]]*\]\([^)]*\)")
_MD_LINK = re.compile(r"\[([^\]]*)\]\([^)]*\)")
_KEEP_LINK_LABEL = re.compile(
    r"zapis|rejestr|zgłosz|zglos|formularz|regulamin|registration|register|sign.?up", re.I,
)


def drop_menu_lines(markdown: str) -> str:
    """Remove lines that are only links: a site's menu, sidebar and footer.

    The crawl keeps the first max_page_chars (6000) of a page's markdown, and on
    a news portal the menu comes first. miastosuwalki.pl's article about the
    Suwałki race (2026-12-14) had its fee and deadline past character 6000, so
    neither the verify gate nor extraction ever saw them. A line whose text
    is nothing but links carries no field a race needs, except a link that
    says zapisy or regulamin, which is kept because it is what tells a sign-up
    page from an article.
    """
    out = []
    for line in (markdown or "").splitlines():
        labels = _MD_LINK.findall(_MD_IMAGE.sub("", line))
        if labels or _MD_IMAGE.search(line):
            rest = _MD_LINK.sub("", _MD_IMAGE.sub("", line))
            if len(re.findall(r"[^\W\d_]", rest)) < 3 and not any(
                _KEEP_LINK_LABEL.search(lbl) for lbl in labels
            ):
                continue
        out.append(line)
    return "\n".join(out)


@dataclass
class CrawlResult:
    url: str
    content: str
    chars: int
    internal_links: list = field(default_factory=list)  # [{href, text}]
    external_links: list = field(default_factory=list)  # [{href, text}]


async def crawl_pages(urls: dict, max_chars: int = 10_000) -> dict[str, Optional[CrawlResult]]:
    """Crawl all valid URLs. Returns {field_name: CrawlResult or None}.

    Deduplicates: if multiple fields point to the same URL, crawl once and reuse.
    """
    import click

    # Build url → [field_names] mapping to deduplicate
    url_to_fields = {}
    for field_name, url in urls.items():
        if url and isinstance(url, str):
            url_to_fields.setdefault(url, []).append(field_name)

    # Crawl each unique URL
    url_results = {}
    for url, fields in url_to_fields.items():
        label = ", ".join(fields)
        click.echo(f"      crawling {label}: {url}")
        result = await _crawl_url(url, max_chars)
        if result is None:
            click.echo(f"      → failed")
        url_results[url] = result

    # Map back to field names
    results = {}
    for url, fields in url_to_fields.items():
        for field_name in fields:
            results[field_name] = url_results.get(url)

    return results


async def crawl_url_list(urls: list, max_chars: int = 10_000) -> dict:
    """Crawl a plain list of URLs. Returns {url: CrawlResult or None}. Deduplicates."""
    import click

    seen = set()
    results = {}
    for url in urls:
        if not url or url in seen:
            continue
        seen.add(url)
        click.echo(f"      crawling: {url}")
        result = await _crawl_url(url, max_chars)
        if result is None:
            click.echo(f"      → failed")
        results[url] = result
    return results


async def _crawl_url(url: str, max_chars: int) -> Optional[CrawlResult]:
    """Crawl a single URL using Crawl4AI. Returns None on failure."""
    try:
        from crawl4ai import AsyncWebCrawler, CrawlerRunConfig

        # wait_until="domcontentloaded" (not "networkidle"): many WordPress event
        # sites keep connections open (embedded maps, trackers, oEmbed) and never
        # reach network-idle, so "networkidle" times out at 60s and returns nothing
        # even though the HTML is fully delivered in ~1.5s. domcontentloaded fires
        # once the document is parsed — enough for our text/link extraction.
        # The Cookiebot dialog is left out: on survivalrace.pl (2026-12-25) it came
        # before the page and filled all of max_chars, so the price was cut off.
        config = CrawlerRunConfig(
            wait_until="domcontentloaded", page_timeout=45000,
            excluded_selector="#CybotCookiebotDialog",
        )
        async with AsyncWebCrawler() as crawler:
            result = await crawler.arun(url=url, config=config)

        if not result.success:
            return None

        # Prefer markdown_v2 if available, fall back to markdown
        content = ""
        if hasattr(result, "markdown_v2") and result.markdown_v2:
            content = result.markdown_v2.raw_markdown or ""
        elif hasattr(result, "markdown"):
            content = result.markdown or ""

        if len(content) > max_chars:
            content = drop_menu_lines(content)
        content = content[:max_chars]
        if not content.strip():
            return None

        internal = _normalize_links(getattr(result, "links", {}).get("internal", []))
        external = _normalize_links(getattr(result, "links", {}).get("external", []))

        return CrawlResult(
            url=url,
            content=content,
            chars=len(content),
            internal_links=internal,
            external_links=external,
        )

    except Exception:
        return None


def _normalize_links(raw: list) -> list:
    """Normalize Crawl4AI link dicts to {href, text}."""
    out = []
    if not isinstance(raw, list):
        return out
    for item in raw:
        if not isinstance(item, dict):
            continue
        href = (item.get("href") or "").strip()
        text = (item.get("text") or "").strip()
        if href:
            out.append({"href": href, "text": text})
    return out


# Preflight payload: a tiny raw document, so the check exercises browser launch
# without depending on any site being up.
_PREFLIGHT_HTML = "raw://<html><body><p>enricher browser preflight</p></body></html>"


async def check_browser() -> Optional[str]:
    """Verify Crawl4AI can actually drive a browser. Returns None if OK, else why not.

    Playwright pins an exact Chromium build (chromium-<rev>), and upgrading
    Playwright leaves the previously downloaded revision behind. The browser then
    never launches, `_crawl_url` swallows the exception, and every crawl is logged
    as a plain `failed`, which looks exactly like a site being down. That is how
    roughly 360 events were enriched from PDFs alone between 2026-08-05 and
    2026-09-11 and no run ever failed.

    `AsyncWebCrawler.__aenter__` starts the browser, so a missing binary raises
    here rather than at the first page.
    """
    try:
        from crawl4ai import AsyncWebCrawler, CrawlerRunConfig

        config = CrawlerRunConfig(wait_until="domcontentloaded", page_timeout=30000)
        async with AsyncWebCrawler() as crawler:
            result = await crawler.arun(url=_PREFLIGHT_HTML, config=config)
        if not result.success:
            return f"browser started but the preflight scrape failed: {getattr(result, 'error_message', 'unknown error')}"
        return None
    except Exception as e:
        return f"{type(e).__name__}: {str(e)[:400]}"
