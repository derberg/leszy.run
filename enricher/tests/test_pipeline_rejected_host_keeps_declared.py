"""A rejected search candidate must not take the race's own pages with it.

Zimowy Bieg Zbója (2027-01-10, 2026-12-14): search offered a regulamin .docx on
biegzboja.pl, the gate rejected it, and the pipeline then dropped EVERYTHING
crawled from biegzboja.pl, including the scraper-declared registration page and
the /oplaty-startowe page reached from it, which state 169-219 zł.
"""
import pytest
from unittest.mock import AsyncMock, patch

from enricher.config import Config
from enricher.pipeline import process_event
from enricher.steps.crawl import CrawlResult
from enricher.steps.validate_urls import UrlStatus
from enricher.steps.verify import VerifyResult

config = Config()

OWN_REG = "https://www.biegzboja.pl/zapisy"
FEES = "https://www.biegzboja.pl/oplaty-startowe"
DOCX = "https://www.biegzboja.pl/files/REGULAMIN%20ZIMOWY%20BIEG%20ZB%C3%93JA%2010.01.27%20(3).docx"
REG_PAGE = "# Zimowy Bieg Zbója 2027\nZapisy online. Szczyrk, 10 stycznia 2027.\n[Opłaty startowe](https://www.biegzboja.pl/oplaty-startowe)\n"
FEES_PAGE = "Opłaty startowe Zimowy Bieg Zbója 2027: 169 zł, 199 zł, 219 zł\n"


@pytest.mark.asyncio
async def test_declared_pages_survive_a_rejected_search_hit_on_their_host(sample_event):
    event = sample_event
    event.update({
        "name": "Zimowy Bieg Zbója", "date": "2027-01-10", "location": "Szczyrk",
        "registration_url": OWN_REG, "regulamin_url": None, "website": None,
    })

    async def fake_crawl(urls, max_chars=None):
        return {
            f: CrawlResult(
                url=u, content=REG_PAGE, chars=len(REG_PAGE),
                internal_links=[{"href": FEES, "text": "Opłaty startowe"}],
            )
            for f, u in urls.items() if u == OWN_REG
        }

    with (
        patch("enricher.pipeline.validate_urls", side_effect=[
            {"registration_url": UrlStatus(url=OWN_REG, status="alive", kind="html")},
            {"regulamin_url": UrlStatus(url=DOCX, status="alive", kind="docx")},
        ]),
        patch("enricher.pipeline.search_seed_urls", return_value=[]),
        patch("enricher.pipeline.discover_from_pages", return_value={}),
        patch("enricher.pipeline.search_missing_urls", return_value={"regulamin_url": DOCX}),
        patch("enricher.pipeline.crawl_pages", side_effect=fake_crawl),
        patch("enricher.pipeline.crawl_url_list", new_callable=AsyncMock, return_value={
            FEES: CrawlResult(url=FEES, content=FEES_PAGE, chars=len(FEES_PAGE)),
        }),
        patch("enricher.pipeline.extract_regulamin_doc", new_callable=AsyncMock, return_value="Regulamin innego biegu"),
        patch("enricher.pipeline.verify_search_candidate", return_value=VerifyResult(
            ok=False, verdict="uncertain", confidence=0.4, reasoning="stub",
        )),
        patch("enricher.pipeline.call_ollama", return_value={}),
        patch("enricher.pipeline.build_prompt", return_value="p") as mock_prompt,
    ):
        result = await process_event(event, config)

    dropped = result["steps"]["clean"]["dropped_irrelevant_search_pages"]
    assert dropped == [DOCX]
    extraction_content = mock_prompt.call_args[0][1]
    assert extraction_content.get("registration_url") == REG_PAGE
