"""date_mentions() and backend/scripts/lib/dateMentions.js must read the same
dates from the same text; both suites read one sample file (reviewer, 2026-12-14)."""
import json
from pathlib import Path

from enricher.steps.date_mentions import date_mentions

SAMPLES = json.loads((Path(__file__).parent / "fixtures" / "date_mentions_samples.json").read_text("utf-8"))


def _has(text, day, month, year):
    return any(d["month"] == month and d["from"] <= day <= d["to"] and d["year"] == year
               for d in date_mentions(text))


def test_date_formats_the_reviewer_found_unread_are_read():
    for text in SAMPLES["reads"]:
        assert _has(text, 10, 1, 2027), text
    assert _has("10-11 I 2027", 11, 1, 2027)


def test_prices_distances_and_yearless_spaced_pairs_are_not_dated():
    assert date_mentions("10 / 01") == []
    assert not any(d["year"] is not None for d in date_mentions("10 maja 25 km"))
    assert not date_mentions("10 sie zakończą")


def test_exact_outputs_equal_the_js_twins():
    for sample in SAMPLES["exact"]:
        assert date_mentions(sample["text"]) == sample["mentions"], sample["text"]
