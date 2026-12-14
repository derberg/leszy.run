"""Google Docs regulamins and the order discovery reads pages in (2026-12-14).

- Bieg Tatara's regulamin is a Google Doc (docs.google.com/document/d/<id>/…).
  Its address returns the Docs editor's script shell, so nothing was read. The
  export endpoint returns the document itself.
- discover_from_pages put every external site an article links at the front of
  the queue; partner and footer sites ate the 12-page budget before the race's
  own page was reached.
"""
import pytest
from unittest.mock import AsyncMock, patch

from enricher.steps import docs
from enricher.steps.discover import discover_from_pages

GDOC = "https://docs.google.com/document/d/1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789/edit?usp=sharing"


def test_google_doc_is_classified_as_a_document():
    assert docs.classify_doc_url(GDOC, "text/html; charset=utf-8") == "drive_file"


def test_google_form_is_not_a_document():
    assert docs.classify_doc_url("https://docs.google.com/forms/d/e/1FAIpQ/viewform", "text/html") == "html"


@pytest.mark.asyncio
async def test_google_doc_is_read_through_its_pdf_export():
    fetched = []

    async def fake_fetch(url, timeout=30):
        fetched.append(url)
        return b"%PDF-1.4 fake" + b"x" * 300, "application/pdf"

    with (
        patch.object(docs, "_fetch_bytes", side_effect=fake_fetch),
        patch.object(docs, "extract_pdf_text_from_bytes", return_value="REGULAMIN Bieg Tatara"),
    ):
        text = await docs.extract_regulamin_doc(GDOC, "drive_file")

    assert fetched == [
        "https://docs.google.com/document/d/1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789/export?format=pdf"
    ]
    assert text == "REGULAMIN Bieg Tatara"


EV = {"name": "Zimowy Bieg Zbója", "date": "2027-01-10", "location": "Szczyrk"}
ARTICLE = "https://news.pl/zimowy-bieg-zboja"
OWN = "https://www.biegzboja.pl/"


def test_partner_sites_do_not_jump_ahead_of_the_race_site():
    partners = [f"https://partner{i}.pl" for i in range(15)]
    links = "".join(f'<a href="{p}">partner</a>' for p in partners)
    pages = {
        ARTICLE: (
            # The race's own site first: the old code pushed each later
            # external root in front of it, so the partners were read first.
            "<p>Zimowy Bieg Zbója w Szczyrku, 10 stycznia 2027.</p>"
            f'<a href="{OWN}">biegzboja.pl</a>' + links
        ),
        OWN: (
            "<p>Zimowy Bieg Zbója, Szczyrk 2027.</p>"
            '<a href="https://www.biegzboja.pl/files/regulamin-zimowy-bieg-zboja-2027.pdf">Regulamin</a>'
        ),
    }
    for p in partners:
        pages[p] = "<p>Sklep sportowy</p>"
    out = discover_from_pages(EV, [ARTICLE], fetch=lambda u: (u, pages[u]) if u in pages else None)
    assert OWN in out["visited"]
    assert out["regulamin_url"] == "https://www.biegzboja.pl/files/regulamin-zimowy-bieg-zboja-2027.pdf"


def test_unnamed_external_site_is_still_read_after_the_named_ones():
    pages = {
        ARTICLE: "<p>Zimowy Bieg Zbója w Szczyrku, 10 stycznia 2027.</p>"
                 '<a href="https://gok.szczyrk.pl">GOK</a>',
        "https://gok.szczyrk.pl": "<p>Gminny Ośrodek Kultury</p>",
    }
    out = discover_from_pages(EV, [ARTICLE], fetch=lambda u: (u, pages[u]) if u in pages else None)
    assert "https://gok.szczyrk.pl" in out["visited"]
