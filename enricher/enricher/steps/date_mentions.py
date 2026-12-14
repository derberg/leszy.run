"""Every date a page or document states, in the ways Polish race pages write them.

Twin of backend/scripts/lib/dateMentions.js; keep the two equal. Used by the
verify gate's year rule (page_misses_event_year in verify.py).

The first parser read only "10.01.2027", "10 stycznia 2027" and ISO dates. On
2026-12-14 a reviewer showed that a race day written as "10-go stycznia 2027",
"10 I 2027", "10 styczeń 2027", "2027.01.10" or "10th January 2027" was not
read, so a correct page looked like another edition.
"""
import re

_GENITIVE = ["stycznia", "lutego", "marca", "kwietnia", "maja", "czerwca", "lipca",
             "sierpnia", "wrzesnia", "pazdziernika", "listopada", "grudnia"]
_NOMINATIVE = ["styczen", "luty", "marzec", "kwiecien", "maj", "czerwiec", "lipiec",
               "sierpien", "wrzesien", "pazdziernik", "listopad", "grudzien"]
_ENGLISH = ["january", "february", "march", "april", "may", "june", "july",
            "august", "september", "october", "november", "december"]
_ROMAN = ["i", "ii", "iii", "iv", "v", "vi", "vii", "viii", "ix", "x", "xi", "xii"]

_MONTH_OF = {}
for _list in (_GENITIVE, _NOMINATIVE, _ENGLISH):
    for _i, _w in enumerate(_list):
        _MONTH_OF[_w] = _i + 1
# Longest first, so "maja" is not read as "maj" + "a".
_MONTH_ALT = "|".join(sorted(_MONTH_OF, key=len, reverse=True))

_FOLD = str.maketrans("ąćęłńóśźż", "acelnoszz")

# "10-go", "10-tego", "10go", "10th", "1st", "10." before a month name.
_DAY_SUFFIX = r"(?:\s*-?\s*(?:go|tego)(?![a-z])|st|nd|rd|th)?\.?"
_RANGE = r"(?:\s*[-–]\s*(\d{1,2}))?"

_NUMERIC = re.compile(
    r"(?<![0-9.,])(\d{1,2})(?:\s*[-–]\s*(\d{1,2}))?[./]\s?(\d{1,2}|[ivx]{1,4})(?![a-z])(?:[./]\s?(\d{4}))?(?![0-9])"
)
_DASHED = re.compile(r"(?<![0-9.,-])(\d{1,2})-(\d{1,2})-(\d{4})(?![0-9])")
_ROMAN_SPACED = re.compile(r"(?<![0-9])(\d{1,2})\s+([ivx]{1,4})\s+(\d{4})(?![0-9])")
_YEAR_FIRST = re.compile(r"(?<![0-9])(\d{4})[.\-/](\d{1,2})[.\-/](\d{1,2})(?![0-9])")
_NAMED = re.compile(
    rf"(?<![0-9])(\d{{1,2}}){_RANGE}{_DAY_SUFFIX}\s*({_MONTH_ALT})(?![a-z])(?:,?\s*(\d{{4}}))?"
)
_MONTH_FIRST = re.compile(
    rf"(?<![a-z])({'|'.join(_ENGLISH)})\s+(\d{{1,2}})(?:st|nd|rd|th)?(?![0-9])(?:,?\s*(\d{{4}}))?"
)


def fold_pl(s: str) -> str:
    return re.sub(r"\s+", " ", (s or "").lower().translate(_FOLD))


def _month_of(s: str) -> int:
    if s.isdigit():
        return int(s)
    return _ROMAN.index(s) + 1 if s in _ROMAN else 0


def date_mentions(text: str) -> list:
    """[{"from", "to", "month", "year" (None when not stated)}] for every date found."""
    t = fold_pl(text)
    out = []

    def push(d1, d2, month, year):
        a = int(d1)
        b = int(d2) if d2 else a
        if not (1 <= (month or 0) <= 12) or a < 1 or b > 31 or b < a:
            return
        out.append({"from": a, "to": b, "month": month, "year": int(year) if year else None})

    for m in _NUMERIC.finditer(t):
        push(m.group(1), m.group(2), _month_of(m.group(3)), m.group(4))
    for m in _DASHED.finditer(t):
        push(m.group(1), None, int(m.group(2)), m.group(3))
    for m in _ROMAN_SPACED.finditer(t):
        push(m.group(1), None, _month_of(m.group(2)), m.group(3))
    for m in _YEAR_FIRST.finditer(t):
        push(m.group(3), None, int(m.group(2)), m.group(1))
    for m in _NAMED.finditer(t):
        push(m.group(1), m.group(2), _MONTH_OF.get(m.group(3)), m.group(4))
    for m in _MONTH_FIRST.finditer(t):
        push(m.group(2), None, _MONTH_OF.get(m.group(1)), m.group(3))
    return out
