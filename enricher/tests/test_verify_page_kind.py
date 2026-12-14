"""The verify gate's checks of WHAT a page is, before the model is asked.

Cases from the 2026-12-14 audit of 15 calendar events published without full
details:
  - Suwałki got a miastosuwalki.pl news article (/artykul/…) as its
    registration_url, Nałęczów a town-hall announcement: both pages belong to
    the race, neither lets a runner sign up.
  - IX Półmaraton Świebody i Sulecha (2027-03-21) got the VIII edition's page
    ("VIII … 29.03.2026"); the model said match at 0.95 while writing that it
    could not see 2027 on the page.
  - turbacztrail.pl/regulaminy/ lists the regulamins of several races and is
    none of them.
"""
from dataclasses import dataclass

from enricher.steps import verify
from enricher.steps.audit_prompt import build_full_prompt
from enricher.steps.audit_verdict import AuditVerdict


@dataclass
class FakeConfig:
    max_page_chars: int = 6000
    ollama_url: str = "http://localhost:11434"
    ollama_model: str = "qwen3.6:27b"
    ollama_temperature: float = 0.1
    ollama_max_tokens: int = 800


def _stub_llm(monkeypatch, verdict="match"):
    calls = []

    def fake(prompt, config):
        calls.append(prompt)
        return AuditVerdict(verdict=verdict, confidence=0.95, reasoning="stub")

    monkeypatch.setattr(verify, "call_audit_llm", fake)
    return calls


SUWALKI = {"name": "Suwalska Dycha", "date": "2027-02-14", "location": "Suwałki"}
ARTICLE = (
    "# Suwalska Dycha już w lutym 2027\n"
    "Suwalska Dycha odbędzie się 14 lutego 2027 w Suwałkach. Bieg na 10 km "
    "wystartuje spod ratusza. Organizatorem jest MOSiR.\n"
    "[Sport](https://miastosuwalki.pl/sport) [Kultura](https://miastosuwalki.pl/kultura)\n"
    # A news article is long: a page with almost no text is left to the model.
    "Na starcie stanie kilkuset biegaczy z całego regionu. Trasa prowadzi ulicami miasta, "
    "obok ratusza i wzdłuż rzeki, a meta znajduje się na stadionie miejskim. Organizatorzy "
    "przypominają o utrudnieniach w ruchu w dniu zawodów i zachęcają kibiców do dopingowania.\n"
)


def test_news_article_is_not_a_registration_page(monkeypatch):
    calls = _stub_llm(monkeypatch)
    res = verify.verify_search_candidate(
        SUWALKI, "registration_url", "https://miastosuwalki.pl/artykul/12345", ARTICLE, FakeConfig(),
    )
    assert res.ok is False
    assert res.verdict == "mismatch"
    assert calls == []


def test_page_with_a_signup_link_still_reaches_the_model(monkeypatch):
    calls = _stub_llm(monkeypatch)
    content = ARTICLE + "[Zapisz się](https://dostartu.pl/suwalska-dycha-2027-v123)\n"
    res = verify.verify_search_candidate(
        SUWALKI, "registration_url", "https://miastosuwalki.pl/artykul/12345", content, FakeConfig(),
    )
    assert res.ok is True
    assert len(calls) == 1


def test_signup_link_given_as_crawled_link_counts(monkeypatch):
    calls = _stub_llm(monkeypatch)
    res = verify.verify_search_candidate(
        SUWALKI, "registration_url", "https://mosir.suwalki.pl/suwalska-dycha", ARTICLE, FakeConfig(),
        links=[{"href": "https://mosir.suwalki.pl/formularz", "text": "Formularz"}],
    )
    assert res.ok is True
    assert len(calls) == 1


def test_registration_platform_url_is_not_pre_rejected(monkeypatch):
    calls = _stub_llm(monkeypatch)
    res = verify.verify_search_candidate(
        SUWALKI, "registration_url", "https://b4sportonline.pl/suwalska_dycha_2027/", ARTICLE, FakeConfig(),
    )
    assert res.ok is True
    assert len(calls) == 1


def test_regulamin_field_does_not_need_a_signup_link(monkeypatch):
    calls = _stub_llm(monkeypatch)
    res = verify.verify_search_candidate(
        SUWALKI, "regulamin_url", "https://miastosuwalki.pl/artykul/12345", ARTICLE, FakeConfig(),
    )
    assert len(calls) == 1
    assert res.ok is True


SWIEBODA = {"name": "IX Półmaraton Świebody i Sulecha", "date": "2027-03-21", "location": "Sulechów"}
VIII_PAGE = (
    "[Start](https://x.pl/) [Zapisy](https://x.pl/zapisy)\n"
    "# VIII Półmaraton Świebody i Sulecha\n"
    "Start 29.03.2026 r. w Sulechowie. Zapisy online. Dystans 21,1 km.\n"
)


def test_other_edition_numeral_is_rejected_before_the_model(monkeypatch):
    calls = _stub_llm(monkeypatch)
    res = verify.verify_search_candidate(
        SWIEBODA, "registration_url", "https://x.pl/zapisy", VIII_PAGE, FakeConfig(),
    )
    assert res.ok is False
    assert res.verdict == "mismatch"
    assert calls == []


def test_own_edition_numeral_keeps_the_page(monkeypatch):
    calls = _stub_llm(monkeypatch)
    page = VIII_PAGE.replace("# VIII", "# IX").replace("29.03.2026", "21.03.2027") + (
        "Wyniki VIII Półmaratonu Świebody i Sulecha 2026 znajdziesz w archiwum.\n"
    )
    res = verify.verify_search_candidate(
        SWIEBODA, "registration_url", "https://x.pl/zapisy", page, FakeConfig(),
    )
    assert res.ok is True
    assert len(calls) == 1


def test_page_without_the_event_year_is_rejected(monkeypatch):
    calls = _stub_llm(monkeypatch)
    ev = {"name": "Półmaraton Świebody i Sulecha", "date": "2027-03-21", "location": "Sulechów"}
    page = "# Półmaraton Świebody i Sulecha\nStart 29.03.2026 r. w Sulechowie. Zapisy online.\n"
    res = verify.verify_search_candidate(ev, "registration_url", "https://x.pl/zapisy", page, FakeConfig())
    assert res.ok is False
    assert calls == []


def test_season_range_holds_the_event_year(monkeypatch):
    calls = _stub_llm(monkeypatch)
    ev = {"name": "Zimowy Bieg Zbója", "date": "2027-01-10", "location": "Szczyrk"}
    page = "# Zimowy Bieg Zbója, sezon 2026/27\nSzczyrk. Zapisy online.\n"
    res = verify.verify_search_candidate(ev, "registration_url", "https://x.pl/zapisy", page, FakeConfig())
    assert res.ok is True
    assert len(calls) == 1


def test_law_and_copyright_years_do_not_count(monkeypatch):
    calls = _stub_llm(monkeypatch)
    ev = {"name": "Zimowy Bieg Zbója", "date": "2027-01-10", "location": "Szczyrk"}
    page = (
        "# Regulamin Zimowy Bieg Zbója\nSzczyrk, 10 stycznia.\n"
        "Dane przetwarzane zgodnie z ustawą z dnia 10 maja 2026 r.\n© 2026 biegzboja.pl\n"
    )
    res = verify.verify_search_candidate(ev, "regulamin_url", "https://x.pl/regulamin", page, FakeConfig())
    assert res.ok is True
    assert len(calls) == 1


def test_page_with_no_year_is_left_to_the_model(monkeypatch):
    calls = _stub_llm(monkeypatch)
    page = "# Suwalska Dycha\nSuwałki. Formularz zgłoszeniowy poniżej.\n"
    res = verify.verify_search_candidate(SUWALKI, "registration_url", "https://x.pl/zapisy", page, FakeConfig())
    assert res.ok is True
    assert len(calls) == 1


TURBACZ = {"name": "Turbacz Winter Trail", "date": "2027-02-13", "location": "Nowy Targ"}
TURBACZ_LIST = (
    "# Regulaminy\n"
    "[Regulamin Turbacz Summer Trail - 3 lipca 2027](https://turbacztrail.pl/r/summer.pdf)\n"
    "[Regulamin Turbacz Winter Trail - 13-14 lutego 2027](https://turbacztrail.pl/r/winter.pdf)\n"
    "Nowy Targ, Gorce.\n"
)


def test_list_of_regulamins_is_not_a_regulamin(monkeypatch):
    calls = _stub_llm(monkeypatch)
    res = verify.verify_search_candidate(
        TURBACZ, "regulamin_url", "https://turbacztrail.pl/regulaminy/", TURBACZ_LIST, FakeConfig(),
    )
    assert res.ok is False
    assert res.verdict == "mismatch"
    assert calls == []


def test_regulamin_naming_its_own_parts_is_kept(monkeypatch):
    calls = _stub_llm(monkeypatch)
    doc = (
        "REGULAMIN Turbacz Winter Trail 2027\n§1 Organizator\nNowy Targ.\n§2 Termin 13 lutego 2027\n"
        "§3 Zgłoszenia\nRegulamin Turbacz Winter Trail obowiązuje wszystkich.\n"
        "Regulamin Turbacz Winter Trail Kids dotyczy dzieci.\n§4 Opłaty\n"
    )
    res = verify.verify_search_candidate(
        TURBACZ, "regulamin_url", "https://turbacztrail.pl/regulamin.pdf", doc, FakeConfig(),
    )
    assert res.ok is True
    assert len(calls) == 1


def test_prompt_states_the_registration_test():
    p = build_full_prompt(SUWALKI, "registration_url", "https://x.pl/a", "tekst", 6000)
    assert "sign up" in p
    assert "news article" in p


def test_prompt_states_the_regulamin_list_test():
    p = build_full_prompt(TURBACZ, "regulamin_url", "https://x.pl/a", "tekst", 6000)
    assert "lists" in p and "several" in p


def test_prompt_states_the_year_rule():
    p = build_full_prompt(SWIEBODA, "registration_url", "https://x.pl/a", "tekst", 6000)
    assert "2027" in p
    assert "another edition number" in p


def test_model_sees_the_body_not_the_menu(monkeypatch):
    calls = _stub_llm(monkeypatch)
    menu = "".join(f"* [Pozycja {i}](https://x.pl/menu/{i})\n" for i in range(400))
    body = "# Suwalska Dycha 2027\nSuwałki, 14 lutego 2027. Opłata startowa 60 zł. Zapisz się poniżej.\n"
    verify.verify_search_candidate(
        SUWALKI, "registration_url", "https://x.pl/zapisy", menu + body, FakeConfig(),
    )
    assert "Opłata startowa 60 zł" in calls[0]


# Reviewer, 2026-12-14: a January race's page in December states last year's
# registration dates and results, and the race's day without its year. Same
# cases as backend/test/verifyUrlLocalRead.test.js.
ZBOJ = {"name": "Zimowy Bieg Zbója", "date": "2027-01-10", "location": "Szczyrk"}


def test_january_race_page_from_december_is_left_to_the_model():
    m = verify.page_misses_event_year
    assert m(ZBOJ, "Zimowy Bieg 10 stycznia. Zapisy od 1.12.2026") is False
    assert m(ZBOJ, "Zimowy Bieg Zbója, wyniki 2026, zapisy na 10 stycznia") is False
    assert m(ZBOJ, "Zimowy Bieg Zbója. Wyniki 2026") is False
    assert m(ZBOJ, "Zimowy Bieg Zbója. Zapisy od 1 grudnia 2026") is False


def test_full_date_of_another_edition_still_rejects():
    m = verify.page_misses_event_year
    assert m(SWIEBODA, "VIII Półmaraton Świebody i Sulecha … 29.03.2026") is True
    assert m(ZBOJ, "Zimowy Bieg Zbója odbył się 11.01.2026") is True
    assert m(ZBOJ, "Zimowy Bieg Zbója 10 stycznia 2026") is True
    assert m({"name": "Bieg", "date": "2027-07-03"}, "Wyniki 2025 i 2026") is True


def test_date_formats_are_read():
    from enricher.steps.date_mentions import date_mentions
    def has(text, day, month, year):
        return any(d["month"] == month and d["from"] <= day <= d["to"] and d["year"] == year
                   for d in date_mentions(text))
    for text in [
        "10-go stycznia 2027 r.", "10-tego stycznia 2027", "Termin 10 I 2027 r.", "10.I.2027",
        "10 styczeń 2027", "Data: 2027.01.10", "2027-01-10", "10th January 2027", "January 10, 2027",
        "9-10.01.2027", "10/01/2027", "10-01-2027",
    ]:
        assert has(text, 10, 1, 2027), text
    assert not has("10 i 11 stycznia", 10, 1, 2027)
    assert has("13 maja 2027", 13, 5, 2027) and has("13 maj 2027", 13, 5, 2027)


def test_app_shell_or_short_page_is_not_refused_before_the_model():
    shell = '<div id="app"></div><script src="/app.js"></script>'
    assert verify.offers_registration("https://bieg.pl/", shell) is True
    assert verify.offers_registration("https://bieg.pl/", "# Bieg\nKrótko.") is True


def test_prompt_leaves_an_undated_page_to_the_other_evidence():
    p = build_full_prompt(SWIEBODA, "registration_url", "https://x.pl/a", "tekst", 6000)
    assert "states no year at all, judge by the other evidence" in p
    assert 'never answer "match"' not in p


def test_other_edition_linked_from_this_editions_page_keeps_it():
    m = verify.page_names_other_edition
    komandos = {"name": "XXIV Maraton Komandosa", "date": "2027-04-10", "location": "Lubliniec"}
    assert m(komandos, "24. Maraton Komandosa 10 kwietnia. Wyniki: XXIII Maraton Komandosa") is False
    assert m(komandos, "24 Maraton Komandosa. Wyniki: XXIII Maraton Komandosa") is False
    assert m(komandos, "Maraton Komandosa 2027. Wyniki: XXIII Maraton Komandosa") is False
    assert m(komandos, "XXIII Maraton Komandosa 11.04.2026") is True
    assert m(komandos, "23. Maraton Komandosa. Wyniki: XXIII Maraton Komandosa 2026") is True
    assert m(SWIEBODA, "VIII Półmaraton Świebody i Sulecha … 29.03.2026") is True


def test_signup_hosts_match_the_js_list():
    # Reviewer, 2026-12-14: raceresult.com was only in the JS list and any
    # docs.google.com page counted as a form here. backend/test/
    # signupHostsParity.test.js checks the two lists are equal.
    text = "Opis trasy biegu. " * 40
    assert verify.offers_registration("https://docs.google.com/document/d/abc/edit", text) is False
    assert verify.offers_registration("https://docs.google.com/forms/d/e/abc/viewform", text) is True
    assert verify.offers_registration("https://my.raceresult.com/123/", text) is True
