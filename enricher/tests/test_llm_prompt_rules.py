"""Prompt rules found wrong on 2026-12-14 (event data quality audit)."""
import re

from enricher.config import Config
from enricher.steps.llm import build_prompt

config = Config()

EVENT = {"name": "24 Maraton Komandosa", "date": "2026-12-05", "location": "Lubliniec",
         "distances": None, "event_types": None, "registration_deadline": None,
         "price_from": None, "price_to": None, "voivodeship": None}


def _prompt():
    return build_prompt(EVENT, {}, "Regulamin: trasa drogami leśnymi", config)


def test_no_uliczny_default():
    """Maraton Komandosa (forest roads), Tropem Wilczym Zabrze (forest), Bieg
    Tygrysa (military OCR) and XI Jeżobieg (park path) all got ["uliczny"]:
    the prompt called it the default and showed it as the example answer."""
    p = _prompt()
    assert '"event_types": ["uliczny"]' not in p
    assert "DEFAULT for most events" not in p
    assert re.search(r"empty list \[\]", p)


def test_uliczny_needs_a_stated_road_surface():
    p = _prompt()
    line = next(l for l in p.splitlines() if l.startswith('- "uliczny"'))
    assert "park" in line and "forest road" in line


def test_przelaj_trail_only_for_adults():
    """35. Żukowski Przełaj - Kids Cup (kids' laps at a sports centre) became trail."""
    p = _prompt()
    assert "ALWAYS trail" not in p
    assert "kids-only" in p.lower() or "children-only" in p.lower()


def test_prices_ignore_team_family_package_merch_fees():
    """3 x Śnieżka: a 120 zł T-shirt and a 1350 zł relay fee became the price range."""
    p = _prompt()
    prices = p[p.index("PRICES"):p.index("REGISTRATION DEADLINE")]
    for word in ("sztafet", "rodzin", "drużyn", "koszulk"):
        assert word in prices


def test_is_kids_not_from_family_category():
    """3 x Śnieżka's "RODZINA 1 dorosły + 2 dzieci" made is_kids true."""
    p = _prompt()
    kids = next(l for l in p.splitlines() if l.startswith("is_kids"))
    assert "family" in kids.lower()


def test_cycle_regulamin_distances_only_for_this_race():
    """Mistrzostwa Gminy Kąty Wrocławskie w Biegach Przełajowych 2027
    (ultimasport 526, race 1, 2027-03-06, Krobielowice) got all four races of
    the cycle, 6.1/6.5/4.5/5 km, from a regulamin that covers the whole cycle."""
    p = _prompt()
    dist = p[p.index("DISTANCES:"):p.index("EVENT TYPES")]
    assert "cycle" in dist.lower() or "series" in dist.lower()
    assert "date" in dist and "town" in dist


def test_prices_ignore_whole_cycle_pass():
    """The same regulamin's 135 zł "cały cykl" pass became price_to."""
    p = _prompt()
    prices = p[p.index("PRICES"):p.index("REGISTRATION DEADLINE")]
    assert "cały cykl" in prices
