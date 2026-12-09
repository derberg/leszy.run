"""race_site_root: a rejected older-edition page still gives the race's own site.

On 2026-12-08 the verify gate dropped cracoviapolmaraton.pl/faq (12th edition)
for the 13. Cracovia Półmaraton Królewski and zadyszka.org.pl/event/x-zimowe-...
(10th edition) for the XI Zimowe Grand Prix Zadyszki, and both rows published
with no website at all. The refusals below are real dropped candidates from the
enricher's run logs that only the domain test would have let through.
"""
from enricher.config import Config
from enricher.steps.merge import race_site_root

config = Config()

CRACOVIA = {"name": "13. Cracovia Półmaraton Królewski", "location": "Kraków"}
CRACOVIA_FAQ = (
    "# FAQ\n12. PKO Cracovia Półmaraton Królewski odbędzie się 18 października 2026 "
    "w Krakowie. Start i meta przy Tauron Arenie Kraków."
)

ZADYSZKA = {"name": "XI Zimowe Grand Prix Zadyszki", "location": "Oświęcim"}
ZADYSZKA_PAGE = (
    "# X Zimowe Grand Prix Zadyszki 2025 / 2026\nOświęcimski Klub Biegacza Zadyszka "
    "zaprasza na cykl biegów w Oświęcimiu."
)


def test_older_edition_page_gives_the_site_root():
    assert race_site_root(CRACOVIA, "https://cracoviapolmaraton.pl/faq?hl=pl", CRACOVIA_FAQ, config) == "https://cracoviapolmaraton.pl/"
    assert race_site_root(
        ZADYSZKA, "https://zadyszka.org.pl/event/x-zimowe-grand-prix-zadyszki-2025-2026-3/", ZADYSZKA_PAGE, config,
    ) == "https://zadyszka.org.pl/"


def test_a_company_named_like_the_race_is_not_its_site():
    # warta.pl: an insurance company. The page never says "Challenge".
    ev = {"name": "Warta Challenge", "location": "Poznań"}
    page = "Warta ubezpieczenia samochodu OC AC Poznań oddział"
    assert race_site_root(ev, "https://www.warta.pl/", page, config) is None


def test_another_towns_race_of_the_same_name_is_not_its_site():
    ev = {"name": "V Żuławski Bieg Niepodległości", "location": "Nowy Dwór Gdański"}
    page = "36. Bieg Niepodległości, Warszawa, 11 listopada. Fundacja Maraton Warszawski."
    assert race_site_root(ev, "https://biegniepodleglosci.waw.pl/pl/info/", page, config) is None
    ev = {"name": "Bieg Mikołaja", "location": "Gdynia"}
    page = "Bieg Mikołajka w Toruniu, regulamin 2026"
    assert race_site_root(ev, "https://biegmikolajow.pl/regulamin-biegu-mikolajka-2026/", page, config) is None


def test_a_town_portal_is_not_the_races_site():
    ev = {"name": "Kamieński Bieg Niepodległości", "location": "Kamień Pomorski"}
    page = "Kamieński Bieg Niepodległości w Kamieniu Pomorskim, 11 listopada"
    assert race_site_root(ev, "https://kamienskie.info/kamien-pomorski-rozblysnie", page, config) is None
    ev = {"name": "Gdańsk Maraton", "location": "Gdańsk"}
    assert race_site_root(ev, "https://www.gdansk.pl/", "Gdańsk Maraton 2027 w Gdańsku", config) is None


def test_no_page_text_no_site():
    assert race_site_root(CRACOVIA, "https://cracoviapolmaraton.pl/faq", None, config) is None
    assert race_site_root(CRACOVIA, "https://cracoviapolmaraton.pl/faq", "", config) is None


def test_platforms_and_social_sites_are_never_the_races_site():
    page = "13. Cracovia Półmaraton Królewski Kraków"
    assert race_site_root(CRACOVIA, "https://dostartu.pl/cracovia-polmaraton-v1", page, config) is None
    assert race_site_root(CRACOVIA, "https://www.facebook.com/cracoviapolmaraton", page, config) is None


def test_news_portals_and_city_halls_are_not_the_races_site():
    # Probes from the review of #576: each page names the race and its town.
    ev = {"name": "Kaszuby Biegają", "location": "Kartuzy"}
    page = "Kaszuby Biegają 2027: kolejny bieg cyklu w Kartuzach"
    assert race_site_root(ev, "https://kaszuby24.pl/wiadomosci/kaszuby-biegaja-2025", page, config) is None
    assert race_site_root(ev, "https://kaszuby.pl/kaszuby-biegaja", page, config) is None
    ev = {"name": "Łódzki Bieg Niepodległości", "location": "Łódź"}
    page = "Łódzki Bieg Niepodległości w Łodzi, 11 listopada"
    assert race_site_root(ev, "https://uml.lodz.pl/aktualnosci/bieg", page, config) is None
    ev = {"name": "Bieg Mazury", "location": "Ełk"}
    assert race_site_root(ev, "https://mazury24.eu/x", "Bieg Mazury w Ełku", config) is None


def test_the_town_must_be_named_as_words():
    ev = {"name": "Bieg Gorczański", "location": "Nowy Targ"}
    url = "https://biegorczanski.pl/regulamin"
    assert race_site_root(ev, url, "Bieg Gorczański, nowy termin zapisów", config) is None
    assert race_site_root(ev, url, "Bieg Gorczański w Nowym Targu", config) == "https://biegorczanski.pl/"
    ev = {"name": "Bieg Pojezierza Ełckiego", "location": "Ełk"}
    assert race_site_root(ev, "https://biegpojezierza.pl/", "Bieg Pojezierza, wielki finał", config) is None


def test_a_subdomain_gives_the_registrable_domain():
    page = "13. Cracovia Półmaraton Królewski, Kraków"
    assert race_site_root(CRACOVIA, "https://zapisy.cracoviapolmaraton.pl/x", page, config) == "https://cracoviapolmaraton.pl/"


def test_a_sponsor_or_namesake_club_is_not_the_races_site():
    # Probes from the second review of #576.
    ev = {"name": "ORLEN Warsaw Marathon", "location": "Warszawa"}
    page = "# Komunikat prasowy\nORLEN Warsaw Marathon w Warszawie, zapisy ruszają"
    assert race_site_root(ev, "https://orlen.pl/pl/o-firmie/media/komunikaty-prasowe/x", page, config) is None
    ev = {"name": "Tauron Bieg Hutnika", "location": "Katowice"}
    assert race_site_root(ev, "https://tauron.pl/media/bieg", "# Tauron Bieg Hutnika\nKatowice", config) is None
    page = "# Aktualności\n13. Cracovia Półmaraton Królewski w Krakowie"
    assert race_site_root(CRACOVIA, "https://cracovia.pl/aktualnosci/x", page, config) is None


def test_a_one_word_site_needs_a_heading_naming_the_race():
    page = "# Aktualności klubu\nXI Zimowe Grand Prix Zadyszki w Oświęcimiu"
    assert race_site_root(ZADYSZKA, "https://zadyszka.org.pl/news/x", page, config) is None


def test_hyphenated_town_and_www_are_kept():
    ev = {"name": "Bieg Szyndzielni", "location": "Bielsko-Biała"}
    page = "# Bieg Szyndzielni 2026\nStart w Bielsku-Białej"
    assert race_site_root(ev, "https://www.biegszyndzielni.pl/regulamin", page, config) == "https://www.biegszyndzielni.pl/"


def test_the_heading_is_the_first_markdown_heading_not_the_skip_link():
    page = "[Przejdź do treści](#main)\nMenu\n# X Zimowe Grand Prix Zadyszki 2025 / 2026\nBiegi w Oświęcimiu."
    assert race_site_root(ZADYSZKA, "https://zadyszka.org.pl/event/x/", page, config) == "https://zadyszka.org.pl/"
