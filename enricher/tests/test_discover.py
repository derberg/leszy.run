"""discover.py on the 2026-11-10 case: III Gminny Bieg Niepodległości, Cikowice.

Search returned news articles. One linked the Microsoft Forms sign-up and the
organizer's site root; the organizer's homepage linked its post ("czytaj
więcej", the race named only in the slug), which held the form and the
regulamin PDF. The fake pages below keep exactly those links plus the footer
junk that made the first version pick a portal's own regulamin.
"""
from enricher.steps.discover import (
    discover_from_pages, is_registration_link, is_regulamin_link, page_is_about_event,
)

EV = {"name": "III Gminny Bieg Niepodległości", "date": "2026-11-10", "location": "Cikowice"}
FORM = "https://forms.cloud.microsoft/e/myH07JAbYT"
POST = "https://gck.bochnia.pl/n,iii-gminny-bieg-niepodleglosci-oraz-nordic-walking-w-cikowicach-ruszaja-zapisy"
PDF = "https://gck.bochnia.pl/pliki/plik/regulamin-iii-gminnego-biegu-niepodleglosci-1791541249.pdf"

PAGES = {
    "https://news.pl/artykul-cikowice": (
        "<p>III Gminny Bieg Niepodległości w Cikowicach, 10 listopada 2026.</p>"
        f'<a href="{FORM}">{FORM}</a> <a href="http://gck.bochnia.pl">gck.bochnia.pl</a>'
        '<a href="/regulamin-serwisu">Regulamin serwisu</a>'
        '<a href="/artykul/zapisy-na-polkolonie">Zapisy na półkolonie</a>'
        '<a href="https://fundusze.example.pl/?utm_source=x">baner</a>'
    ),
    "http://gck.bochnia.pl": (
        "<p>Aktualności. III Gminny Bieg Niepodległości w Cikowicach 2026.</p>"
        f'<a href="/n,iii-gminny-bieg-niepodleglosci-oraz-nordic-walking-w-cikowicach-ruszaja-zapisy">czytaj więcej</a>'
        '<a href="/n,protokol-z-konkursu-ofert">czytaj więcej</a>'
    ),
    POST: (
        "<h1>III Gminny Bieg Niepodległości oraz Nordic Walking w Cikowicach – ruszają zapisy</h1>"
        "<p>10 listopada 2026</p>"
        f'<a href="{FORM}">III GMINNY BIEG NIEPODLEGŁOŚCI I NORDIC WALKING</a>'
        '<a href="/pliki/plik/regulamin-iii-gminnego-biegu-niepodleglosci-1791541249.pdf">Regulamin oraz zgoda rodzica</a>'
        '<a href="/pliki/plik/klauzule-zgody-do-formularzy.pdf">Zgoda na przetwarzanie danych osobowych</a>'
    ),
}


_BY_PATH = {k.split("://", 1)[1].rstrip("/"): (k, v) for k, v in PAGES.items()}


def fake_fetch(url):
    """http and https reach the same page, as a real redirect does."""
    hit = _BY_PATH.get(url.split("://", 1)[1].rstrip("/"))
    return hit if hit else None


def test_follows_article_to_organizer_post():
    out = discover_from_pages(EV, ["https://news.pl/artykul-cikowice"], fetch=fake_fetch)
    assert out["registration_url"] == FORM
    assert out["regulamin_url"] == PDF
    assert out["website"] == POST


def test_page_must_name_the_year_and_town():
    assert page_is_about_event(EV, "III Gminny Bieg Niepodległości w Cikowicach 2026")
    assert not page_is_about_event(EV, "III Gminny Bieg Niepodległości w Cikowicach 2025")
    assert not page_is_about_event(EV, "III Gminny Bieg Niepodległości w Bochni 2026")


def test_footer_links_are_not_candidates():
    assert not is_regulamin_link("https://portal.pl/regulamin-serwisu", "Regulamin serwisu", EV)
    assert not is_regulamin_link("https://um.warszawa.pl/regulamin-parkingu", "Regulamin", EV)
    assert not is_registration_link("https://portal.pl/artykul/zapisy-na-polkolonie", "Zapisy na półkolonie", EV)
    assert not is_registration_link("https://time-sport.pl/results/wyniki-x/", "wyniki", EV)


def test_platform_link_must_name_the_race():
    assert is_registration_link("https://b4sportonline.pl/bialolecka_triada_biegowa/bieg_wolnosci", "", {"name": "Białołęcki Bieg Wolności"})
    assert not is_registration_link("https://dostartu.pl/inny-bieg-v123", "zapisy", EV)


def test_consent_form_is_not_the_regulamin():
    assert not is_regulamin_link("https://gck.bochnia.pl/pliki/klauzule-zgody.pdf", "Zgoda na przetwarzanie", EV)
    assert is_regulamin_link(PDF, "Regulamin oraz zgoda rodzica", EV)


def test_nothing_about_the_event_gives_nothing():
    pages = {"https://x.pl/a": '<p>Inny bieg 2026</p><a href="https://forms.gle/abc">https://forms.gle/abc</a>'}
    out = discover_from_pages(EV, ["https://x.pl/a"], fetch=lambda u: (u, pages[u]) if u in pages else None)
    assert out["registration_url"] is None and out["regulamin_url"] is None and out["website"] is None


def test_other_edition_links_are_refused():
    jelcz = {"name": "XIX Jelczańsko-Oławski Zimowy Maraton Na Raty", "date": "2027-01-31", "location": "Jelcz-Laskowice"}
    assert not is_registration_link("http://www.zmierzymyczas.pl/2382/xviii-jelczansko-olawski-toyota-zimowy-maraton-na-raty.html", "", jelcz)
    assert is_registration_link("http://www.zmierzymyczas.pl/2500/xix-jelczansko-olawski-zimowy-maraton-na-raty.html", "", jelcz)
    kde = {"name": "VI Biegowe Grand Prix Krainy Dobrej Energii", "date": "2026-11-29", "location": "Milkowice"}
    assert not is_registration_link("https://krainadobrejenergii.pl/zapisy-na-i-biegowe-grand-prix-krainy-dobrej-energii/", "Zapisy", kde)
    assert not is_regulamin_link("https://x.pl/regulamin-xviii-jelczansko.pdf", "Regulamin", jelcz)


def test_pasted_link_loses_trailing_punctuation():
    from enricher.steps.discover import parse_page
    _, links = parse_page('<a href="http://www.citytrail.pl/zapisy;">zapisy</a>', "https://citytrail.pl/")
    assert links[0][0] == "http://www.citytrail.pl/zapisy"


def test_year_before_the_name_is_not_another_edition():
    # XXI Bieg Mikołajów i Mikołajek (maratonypolskie 91269): the regulamin PDF's
    # filename carries the year right before "Bieg", read as edition "2026".
    ev = {"name": "XXI Bieg Mikołajów i Mikołajek", "date": "2026-12-05", "location": "Siemianowice Śląskie"}
    pdf = "https://mosir.siemianowice.pl/wp-content/uploads/2026/11/Zgloszenie_REGULAMIN_2026_Bieg_Mikolajow.pdf"
    assert is_regulamin_link(pdf, "REGULAMIN – KARTA ZGŁOSZENIA >>>DO POBRANIA<<<", ev)
    assert not is_regulamin_link("https://x.pl/regulamin-20-bieg-mikolajow.pdf", "Regulamin", ev)


def test_platform_link_under_the_organizer_slug_is_the_signup():
    # XI Memoriał Stanisława Michonia (maratonypolskie 91455): bieg-piastow.pl
    # links datasport under its own slug, the race name nowhere in the link.
    ev = {"name": "XI Memoriał Stanisława Michonia", "date": "2027-02-14", "location": "Szklarska Poręba"}
    page = "https://bieg-piastow.pl/15-km"
    reg = "https://online.datasport.pl/v2/biegpiastow/"
    pages = {page: (
        "<h1>XI Memoriał Stanisława Michonia</h1><p>14.02.2027, Szklarska Poręba</p>"
        f'<a href="{reg}" target="_blank"><h1>Zapisz się</h1></a>'
    )}
    out = discover_from_pages(ev, [page], fetch=lambda u: (u, pages[u]) if u in pages else None)
    assert out["registration_url"] == reg
    assert not is_registration_link("https://online.datasport.pl/v2/innybieg/", "Zapisz się", ev, page)
    assert not is_registration_link(reg, "Wyniki", ev, page)


def test_search_engine_link_is_never_a_candidate():
    """trainerday.com linked "Zapisy" to a Google search (2026-12-08)."""
    ev = {"name": "48. Strzeliński Rogaining", "date": "2027-09-25", "location": "Strzelin"}
    q = "https://www.google.com/search?q=Strzelinski%20Rogaining%20registration"
    assert not is_registration_link(q, "Zapisy", ev)
    assert not is_regulamin_link("https://www.google.pl/search?q=regulamin+strzelinski+rogaining", "Regulamin", ev)
    assert not is_registration_link("https://duckduckgo.com/?q=strzelinski+rogaining+zapisy", "Zapisy", ev)
    # A Google Form is still a form.
    assert is_registration_link("https://docs.google.com/forms/d/e/abc/viewform", "Zapisy", ev)


def test_edition_numeral_with_a_word_between_is_another_edition():
    # 4. Bieg Górala Szlakiem Papieskim (pomiaryczasu, 2027-06-26): raxero's page
    # about "I Zimowy Bieg Górala" (January) names the race, the town and 2027,
    # and its sign-up link was taken as this race's on 2026-12-16.
    ev = {"name": "4. Bieg Górala Szlakiem Papieskim oraz marsz Nordic Walking", "date": "2027-06-26", "location": "Ochotnica"}
    raxero = ("https://www.raxero.com/zapisz/59-i-zimowy-bieg-gorala-szlakiem-papieskim-oraz-marsz-nordic-walking/"
              "123-i-zimowy-bieg-gorala-szlakiem-papieskim-oraz-marsz-nordic-walking")
    assert not is_registration_link(raxero, "Zapisz się", ev)
    assert is_registration_link("https://www.raxero.com/zapisz/60-4-bieg-gorala-szlakiem-papieskim/124-4-bieg-gorala", "Zapisz się", ev)
    # A word of the race's own name between the numeral and the first word is
    # this edition: "xix-jelczansko-olawski-zimowy" stays.
    jelcz = {"name": "XIX Jelczańsko-Oławski Zimowy Maraton Na Raty", "date": "2027-01-31", "location": "Jelcz-Laskowice"}
    assert is_registration_link("http://www.zmierzymyczas.pl/2500/xix-jelczansko-olawski-zimowy-maraton-na-raty.html", "", jelcz)


def test_test_event_on_a_platform_is_not_the_signup():
    # Wesołe Biegi Górskie (maratonypolskie, 2027): a club calendar linked
    # zapisyonline's "Biegi górskie w Falenicy - test", a training run on
    # 21.11.2026, which became the sign-up of four stages on 2026-12-16.
    ev = {"name": "Wesołe Biegi Górskie - etap 3", "date": "2027-02-06", "location": "Warszawa"}
    assert not is_registration_link("https://zapisyonline.pl/wydarzenie/1144,biegi-gorskie-w-falenicy-test", "", ev)
    assert not is_registration_link("https://dostartu.pl/wesole-biegi-gorskie-demo-v999", "", ev)
    # "test" inside a word is not a test event.
    assert is_registration_link("https://zapisyonline.pl/wydarzenie/1200,wesole-biegi-gorskie-contest", "", ev)


def test_upload_month_before_a_regulamin_is_not_an_edition():
    # Reviewer, 2026-12-16: WordPress puts the month right before the file name.
    ev = {"name": "VI WINTER RUN – GÓRNOLOTNI", "date": "2027-01-17", "location": "Nowy Sącz"}
    assert is_regulamin_link("https://kepasport.pl/wp-content/uploads/2026/12/regulamin-winter-run-gornolotni-2027.pdf", "Regulamin", ev)
    gorala = {"name": "4. Bieg Górala Szlakiem Papieskim", "date": "2027-06-26", "location": "Ochotnica"}
    assert is_registration_link("https://raxero.com/zapisz/zapisy-i-regulamin-bieg-gorala-szlakiem-papieskim", "Zapisy i opłaty", gorala)


def test_a_race_named_test_keeps_its_signup():
    ev = {"name": "Bieg Test Coopera", "date": "2027-05-01", "location": "Kraków"}
    assert is_registration_link("https://dostartu.pl/bieg-test-coopera-v1234", "", ev)


def test_spelled_out_regulamin_is_not_an_edition():
    # "R-E-G-U-L-A-M-I-N-Dwumaraton": the letters i and n are no edition and word.
    ev = {"name": "11 Dwumaraton Olęderski", "date": "2027-01-24", "location": "Chyże"}
    assert is_regulamin_link("https://nkbchyzy.com/wp-content/uploads/2026/06/R-E-G-U-L-A-M-I-N-Dwumaraton-2026-27-1.1.pdf", "Regulamin", ev)


# Mini Melts Survival Race KIDS (elektronicznezapisy 16435, 16438, 16439, 16441):
# the race's own website links its only rules document as a plain "Regulamin" to
# /regulamin/, one HTML page for every town of the series.
SURVIVAL = {
    "name": "Mini Melts Survival Race KIDS Katowice 2027", "date": "2027-05-30", "location": "Katowice",
    "website": "https://survivalrace.pl/kalendarz-biegow-dla-dzieci/katowice/30-maja-2027/",
}
RULES = "https://survivalrace.pl/regulamin/"
SURVIVAL_TEXT = "<h1>Mini Melts Survival Race Kids Katowice</h1><p>30 maja 2027</p>"
VOUCHER = '<a href="/regulamin-vouchera/">Regulamin vouchera</a>'


def _discover_one(ev, page, html):
    return discover_from_pages(ev, [page], fetch=lambda u: (u, html) if u == page else None)


def test_the_races_own_site_rules_page_is_the_regulamin():
    html = SURVIVAL_TEXT + VOUCHER + '<a href="/regulamin/">Regulamin</a>'
    assert _discover_one(SURVIVAL, SURVIVAL["website"], html)["regulamin_url"] == RULES
    assert _discover_one(SURVIVAL, SURVIVAL["website"], SURVIVAL_TEXT + VOUCHER)["regulamin_url"] is None


def test_a_document_of_the_race_beats_the_site_rules_page():
    pdf = "https://survivalrace.pl/pliki/regulamin-katowice.pdf"
    html = SURVIVAL_TEXT + f'<a href="/regulamin/">Regulamin</a><a href="{pdf}">Regulamin</a>'
    assert _discover_one(SURVIVAL, SURVIVAL["website"], html)["regulamin_url"] == pdf


def test_a_footer_regulamin_of_another_site_stays_refused():
    html = SURVIVAL_TEXT + '<a href="/regulamin/">Regulamin</a>'
    # A news article about the race: its path names the race, its host does not.
    news = "https://news.pl/survival-race-kids-katowice/"
    # A town portal and a platform, even when the row declares them as website.
    town = "https://katowice24.info/survival-race/"
    platform = "https://elektronicznezapisy.pl/event/16435/strona.html"
    assert _discover_one(SURVIVAL, news, html)["regulamin_url"] is None
    for page in (news, town, platform):
        assert _discover_one({**SURVIVAL, "website": page}, page, html)["regulamin_url"] is None


def test_the_gate_is_told_that_series_rules_cover_the_race():
    from enricher.steps.audit_prompt import build_full_prompt
    def prompt(ev, url):
        return build_full_prompt(ev, "regulamin_url", url, crawled_content="Regulamin", max_content_chars=100)
    assert "every race of its series" in prompt(SURVIVAL, RULES)
    assert "every race of its series" not in prompt(SURVIVAL, "https://survivalrace.pl/regulamin-vouchera/")
    assert "every race of its series" not in prompt({**SURVIVAL, "website": None}, RULES)
