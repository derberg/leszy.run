"""enricher sync replaces distances run-publish copied from a previous edition.

The copy is marked with calendar_events.distances_copied_from. Distances from
the source make the field real, so the marker must go with the copied values,
or the next run-publish would treat the real distances as a copy again.
"""

from enricher.sync import clear_copy_marker

COPIED = {"distances": ["12 km"], "distances_copied_from": "tyg-26"}


def test_real_distances_clear_the_marker():
    assert clear_copy_marker(COPIED, {"distances": ["10 km"]}) == {"distances": ["10 km"], "distances_copied_from": None}


def test_other_updates_keep_it():
    assert clear_copy_marker(COPIED, {"website": "https://x.pl"}) == {"website": "https://x.pl"}


def test_a_row_without_a_copy_gets_no_marker_field():
    assert clear_copy_marker({"distances": []}, {"distances": ["10 km"]}) == {"distances": ["10 km"]}
