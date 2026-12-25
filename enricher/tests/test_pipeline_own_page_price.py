"""The price on the race's own dated page, when the regulamin names no amount.

Mini Melts Survival Race KIDS Toruń 2027 (2027-08-22, elektronicznezapisy:16443)
and its Wrocław, Poznań, Kraków and Łódź editions published with price_from
null. https://survivalrace.pl/regulamin/ only says that current prices are in
the price list, and it links no page of the race. The row's own website, on the
same host, says "bilety od 69,95 zł" and lists four ticket pools.
"""
import pytest
from unittest.mock import patch, AsyncMock, MagicMock

from enricher.config import Config
from enricher.pipeline import process_event
from enricher.steps.crawl import CrawlResult, _crawl_url
from enricher.steps.regex_prepass import extract_hints
from enricher.steps.validate_urls import UrlStatus

config = Config()

REGULAMIN_URL = "https://survivalrace.pl/regulamin/"
RACE_PAGE = "https://survivalrace.pl/kalendarz-biegow-dla-dzieci/torun/22-sierpnia-2027/"

REGULAMIN_TEXT = (
    "# Regulamin Mini Melts Survival Race Kids\n"
    "Bilety sprzedajemy w pulach cenowych. "
    "Aktualne ceny są w cenniku na survivalrace.pl i w Zapisach.\n"
)

# As Crawl4AI returned it on 2026-12-25, shortened.
RACE_PAGE_TEXT = (
    "#  Survival Race Kids Toruń Niedziela, 22 sierpnia 2027\n"
    "Mini Melts\n"
    "  * Dzieci 2–13 lat · bilety od 69,95 zł · rodziców zapraszamy bezpłatnie\n"
    "  * ### CENY\n"
    "NAJNIŻSZA CENA: 69,95 zł (I pula)\n"
    "Gdy wyprzeda się pula, cena przechodzi na kolejną:  \n"
    "II pula: 79,95 zł  \n"
    "III pula: 89,95 zł  \n"
    "IV pula: 99,95 zł  \n"
    "W bilecie: rozgrzewka, barwy bojowe, trasa z przeszkodami i medal.\n"
)


async def _run(sample_event, page_text=RACE_PAGE_TEXT, page_url=RACE_PAGE,
               regulamin_text=REGULAMIN_TEXT):
    event = {
        **sample_event,
        "name": "Mini Melts Survival Race KIDS Toruń 2027",
        "date": "2027-08-22",
        "location": "Toruń",
        "registration_url": page_url,
        "website": page_url,
        "regulamin_url": REGULAMIN_URL,
    }
    pages = {REGULAMIN_URL: regulamin_text, page_url: page_text}

    def result(url):
        text = pages.get(url)
        return CrawlResult(url=url, content=text, chars=len(text)) if text else None

    async def crawl_fields(urls, max_chars=None):
        return {f: result(u) for f, u in urls.items()}

    async def crawl_list(urls, max_chars=None):
        return {u: result(u) for u in urls}

    with (
        patch("enricher.pipeline.validate_urls", return_value={
            "registration_url": UrlStatus(url=page_url, status="alive", kind="html"),
            "regulamin_url": UrlStatus(url=REGULAMIN_URL, status="alive", kind="html"),
        }),
        patch("enricher.pipeline.search_missing_urls", return_value={}),
        patch("enricher.pipeline.crawl_pages", side_effect=crawl_fields),
        patch("enricher.pipeline.crawl_url_list", side_effect=crawl_list),
        patch("enricher.pipeline.call_ollama", return_value={}),
    ):
        return (await process_event(event, config))["updates"]


@pytest.mark.asyncio
async def test_price_comes_from_the_races_own_dated_page(sample_event):
    updates = await _run(sample_event)
    assert updates.get("price_from") == 70
    assert updates.get("price_to") == 100


@pytest.mark.asyncio
async def test_a_page_about_another_date_is_not_a_price_source(sample_event):
    updates = await _run(
        sample_event, page_text=RACE_PAGE_TEXT.replace("22 sierpnia 2027", "23 sierpnia 2026")
    )
    assert updates.get("price_from") is None


@pytest.mark.asyncio
async def test_a_calendar_of_several_races_is_not_a_price_source(sample_event):
    updates = await _run(
        sample_event,
        page_text=RACE_PAGE_TEXT + "Survival Race Kids Gdynia, 5 września 2027, bilety od 49 zł\n",
    )
    assert updates.get("price_from") is None


@pytest.mark.asyncio
async def test_the_site_root_is_not_a_price_source(sample_event):
    updates = await _run(sample_event, page_url="https://survivalrace.pl/")
    assert updates.get("price_from") is None


@pytest.mark.asyncio
async def test_a_page_on_another_host_is_not_a_price_source(sample_event):
    updates = await _run(sample_event, page_url="https://bilety.example.pl/torun-2027/")
    assert updates.get("price_from") is None


@pytest.mark.asyncio
async def test_the_regulamins_own_fee_wins(sample_event):
    updates = await _run(
        sample_event, regulamin_text=REGULAMIN_TEXT + "Opłata startowa wynosi 60 zł.\n"
    )
    assert updates.get("price_from") == 60
    assert updates.get("price_to") == 60


@pytest.mark.parametrize("line", ["bilety od 69,95 zł", "NAJNIŻSZA CENA: 69,95 zł (I pula)"])
def test_ticket_wording_is_an_entry_fee(line):
    assert extract_hints([line])["price_from"] == 70


@pytest.mark.asyncio
async def test_the_crawl_leaves_out_the_cookiebot_dialog():
    """On 2026-12-25 the dialog filled all 6000 characters kept of the Wrocław
    and Poznań pages, and the price was cut off."""
    crawler = MagicMock()
    crawler.arun = AsyncMock(return_value=MagicMock(success=False))
    with patch("crawl4ai.AsyncWebCrawler") as cls:
        cls.return_value.__aenter__ = AsyncMock(return_value=crawler)
        cls.return_value.__aexit__ = AsyncMock(return_value=False)
        await _crawl_url(RACE_PAGE, 6000)
    assert "#CybotCookiebotDialog" in (crawler.arun.call_args.kwargs["config"].excluded_selector or "")
