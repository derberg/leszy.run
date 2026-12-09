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


def test_review_probes_of_578():
    # dated WordPress paths are not "1/2"
    assert not race_kind_conflict(MARATON, "https://poznanmaraton.pl/2026/11/24/zapisy-ruszyly/")
    assert not race_kind_conflict(MARATON, "https://example.pl/news/2021/2/maraton")
    # "half" inside another word
    assert not race_kind_conflict({"name": "Maraton Warszawski"}, "https://maratonwarszawski.com/on-behalf-of/")
    # a half marathon on a domain that merely contains "maraton"
    half = {"name": "Półmaraton Warszawski"}
    assert not race_kind_conflict(half, "https://maratonczykpomiarczasu.pl/zapisy/123")
    assert not race_kind_conflict(half, "https://zapisy.maratonwarszawski.com/")
    assert not race_kind_conflict({"name": "1/2 Maratonu Ślężańskiego"}, "https://maratonslezanski.pl/zapisy")
    # "Pół Maraton" with a space is a half marathon
    assert not race_kind_conflict({"name": "Pół Maraton Sobótka"}, "https://polmaratonsobotka.pl/")
    assert race_kind_conflict({"name": "Pół Maraton Sobótka"}, "https://marathon.sobotka.pl/zapisy")


def test_discovery_refuses_the_other_races_sign_up():
    from enricher.steps.discover import is_registration_link
    href = "https://dostartu.pl/poznan-polmaraton-2027-v123"
    assert not is_registration_link(href, "Zapisy Poznań", MARATON)


def test_second_review_probes_of_578():
    assert race_kind_conflict(MARATON, "https://poznanhalfmarathon.pl/zapisy")
    assert not race_kind_conflict({"name": "Tarnopol Maraton"}, "https://marathon.tarnopol.pl/")
