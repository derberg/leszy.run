"""Poznań Maraton, 2026-12-09: the April half marathon's sign-up confirmed as the
October marathon's, and the Złota Seria series portal taken as its website."""
from enricher.steps.verify import race_kind_conflict
from enricher.steps.discover import discover_from_pages

MARATON = {"name": "Poznań Maraton", "date": "2027-10-24", "location": "Poznań"}


def test_a_half_marathon_address_is_not_a_marathons():
    assert race_kind_conflict(MARATON, "https://halfmarathon.poznan.pl/strefa-zawodnika/zgloszenia/")
    assert race_kind_conflict(MARATON, "https://example.pl/polmaraton/zapisy")
    assert not race_kind_conflict(MARATON, "https://marathon.poznan.pl/strefa-zawodnika/zgloszenia/")


def test_a_marathon_address_is_not_a_half_marathons():
    half = {"name": "Poznań Półmaraton", "date": "2027-04-11", "location": "Poznań"}
    assert race_kind_conflict(half, "https://marathon.poznan.pl/strefa-zawodnika/zgloszenia/")
    assert not race_kind_conflict(half, "https://halfmarathon.poznan.pl/strefa-zawodnika/zgloszenia/")
    assert not race_kind_conflict(half, "https://polmaratonopole.pl/zapisy")


def test_a_name_over_both_kinds_is_not_judged():
    ev = {"name": "Silesia Ultramarathon, Silesia Marathon, Silesia Half Marathon", "location": "Katowice"}
    assert not race_kind_conflict(ev, "https://silesiamarathon.pl/start-zapisow-silesia-marathon-2026/")
    assert not race_kind_conflict(ev, "https://halfmarathon.silesia.pl/")


def test_other_races_are_not_judged():
    ev = {"name": "Bieg Niepodległości", "date": "2027-11-11", "location": "Poznań"}
    assert not race_kind_conflict(ev, "https://halfmarathon.poznan.pl/x")


SERIES = "https://zlotaseria.pl/"
PAGES = {
    SERIES: (
        "<p>Złota Seria 2027: Poznań Maraton, 24 października 2027, Poznań; "
        "Maraton Warszawski; Wrocław Maraton.</p>"
        '<a href="https://zlotaseria.pl/regulamin-zlotej-serii.pdf">Regulamin</a>'
    ),
}


def test_a_series_portal_is_not_the_races_website():
    out = discover_from_pages(MARATON, [SERIES], fetch=lambda u: (u, PAGES[u]) if u in PAGES else None)
    assert out["website"] is None
