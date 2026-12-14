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


def test_prompt_refuses_a_match_without_the_year():
    p = build_full_prompt(SWIEBODA, "registration_url", "https://x.pl/a", "tekst", 6000)
    assert "2027" in p
    assert "never" in p.lower()


def test_model_sees_the_body_not_the_menu(monkeypatch):
    calls = _stub_llm(monkeypatch)
    menu = "".join(f"* [Pozycja {i}](https://x.pl/menu/{i})\n" for i in range(400))
    body = "# Suwalska Dycha 2027\nSuwałki, 14 lutego 2027. Opłata startowa 60 zł. Zapisz się poniżej.\n"
    verify.verify_search_candidate(
        SUWALKI, "registration_url", "https://x.pl/zapisy", menu + body, FakeConfig(),
    )
    assert "Opłata startowa 60 zł" in calls[0]
