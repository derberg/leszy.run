"""A regulamin that states the race date and inflects the race name is its own.

"Legendarna Dycha Legendarna 5-tka" (2027-03-07) is run under the rules of
"Trylogia Toruńskich Legend". Its registration page links
Regulamin 5 km_2027.pdf, which says "Legend" and never "dycha", so the name test
scored 0 of 3 tokens and the 2027-01-02 run logged the PDF as pdf_rejected.
"""
from enricher.steps.merge import _merge_distances
from enricher.steps.navigate import page_matches_event, pdf_belongs_to_event

EVENT = {"name": "Legendarna Dycha Legendarna 5-tka", "date": "2027-03-07"}

LEGEND_PDF = (
    "TRYLOGIA TORUŃSKICH LEGEND, to cykl imprez biegowych organizowanych przez Stowarzyszenie\n"
    "\"Run To Run\" na obszarze miasta Torunia w okresie od wiosny do jesieni 2027r.\n"
    "REGULAMIN CYKLU BIEGÓW NA DYSTANSIE 5 KM\n"
    "TRYLOGIA TORUŃSKICH LEGEND 2027\n"
    "1. Biegi na dystansie 5 km organizowane w ramach cyklu TRYLOGIA TORUŃSKICH LEGEND\n"
    "I edycja: 7 marca 2027r.;\n"
    "II edycja: 30 maja 2027r.;\n"
)


def test_same_date_and_name_stem_is_accepted():
    assert pdf_belongs_to_event(EVENT, LEGEND_PDF) is True


def test_platform_regulamin_without_the_race_date_is_rejected():
    doc = "REGULAMIN PORTALU\nLegenda: U - Użytkownik, S - Serwis.\nObowiązuje od 28.02.2026 r.\n"
    assert pdf_belongs_to_event(EVENT, doc) is False


def test_same_date_without_a_name_stem_is_rejected():
    doc = "REGULAMIN Biegu Kobiet w Gdyni\nBieg odbędzie się 7 marca 2027 r. na dystansie 5 km.\n"
    assert pdf_belongs_to_event(EVENT, doc) is False


def test_name_stem_with_another_race_date_is_rejected():
    # The Nocny Toruń Półmaraton rules of the same series: 29 maja 2027 only.
    doc = "REGULAMIN NOCNY TORUŃ PÓŁMARATON\nTRYLOGIA TORUŃSKICH LEGEND 2027\nBieg odbędzie się w dniu 29 maja 2027.\n"
    assert pdf_belongs_to_event(EVENT, doc) is False


def test_stem_inside_another_word_is_rejected():
    doc = "REGULAMIN Biegu Nielegendarnego\nBieg odbędzie się 7 marca 2027 r.\n"
    assert pdf_belongs_to_event({**EVENT, "name": "Legendy Dycha Piernika"}, doc) is False


def test_search_gate_is_not_loosened():
    assert page_matches_event(EVENT, LEGEND_PDF) is False
    assert page_matches_event(EVENT, LEGEND_PDF, fuzzy=True) is False


def test_the_5_km_regulamin_keeps_both_stored_distances():
    # The page links one regulamin per distance and only the 5 km one is read.
    updates = {}
    _merge_distances({**EVENT, "distances": "10 km, 5 km"}, {"distances": ["5 km"]}, updates, had_content=True)
    assert "distances" not in updates
