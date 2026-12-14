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

# Second review, 2026-12-14: still unread were "10 / 01 / 2027" and "10 .01
# .2027" (spaces around the separators), "10 sty 2027" (abbreviated months),
# "10 I 27" (a two-digit year), "10-11 I 2027" (a range before a Roman month)
# and "10 stycz-\nnia 2027" (a PDF line break inside the month).
# Abbreviated months count only with a year: "sie" is also "się" folded.
_ABBREV = ["sty", "lut", "mar", "kwi", "maj", "cze", "lip", "sie", "wrz", "paz", "lis", "gru"]
# A two-digit year only where nothing follows that makes it a count: "10 I 27"
# or "10 I 27 r." is a date, "10 maja 25 km" is not. Character classes are
# spelled out so JS and Python read them alike.
_SHORT_YEAR = r"\d{2}(?![0-9])(?=\s*r(?![a-z0-9])|\s*$|[^a-z0-9_\s.,%]|[.,](?![0-9])|\s+[^a-z0-9_\s])"
_YEAR_OR_SHORT = rf"(\d{{4}}(?![0-9])|{_SHORT_YEAR})"

_NUMERIC = re.compile(
    r"(?<![0-9.,])(\d{1,2})(?:\s*[-–]\s*(\d{1,2}))?[./]\s?(\d{1,2}|[ivx]{1,4})(?![a-z])(?:[./]\s?(\d{4}))?(?![0-9])"
)
_DASHED = re.compile(r"(?<![0-9.,-])(\d{1,2})-(\d{1,2})-(\d{4})(?![0-9])")
_NUMERIC_SPACED = re.compile(
    r"(?<![0-9.,])(\d{1,2})(?:\s*[-–]\s*(\d{1,2}))?\s*[./]\s*(\d{1,2}|[ivx]{1,4})\s*[./]\s*(\d{4})(?![0-9])"
)
_ROMAN_SPACED = re.compile(rf"(?<![0-9])(\d{{1,2}}){_RANGE}\s+([ivx]{{1,4}})\s+{_YEAR_OR_SHORT}")
_YEAR_FIRST = re.compile(r"(?<![0-9])(\d{4})[.\-/](\d{1,2})[.\-/](\d{1,2})(?![0-9])")
_NAMED = re.compile(
    rf"(?<![0-9])(\d{{1,2}}){_RANGE}{_DAY_SUFFIX}\s*({_MONTH_ALT})(?![a-z])(?:,?\s*{_YEAR_OR_SHORT})?"
)
_NAMED_ABBREV = re.compile(
    rf"(?<![0-9])(\d{{1,2}}){_RANGE}{_DAY_SUFFIX}\s*({'|'.join(a for a in _ABBREV if a not in _MONTH_OF)})(?![a-z])\.?,?\s*{_YEAR_OR_SHORT}"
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
    # A word a PDF broke across lines: "stycz-\nnia" is "stycznia".
    t = fold_pl(re.sub(r"([^\W\d_])-[ \t]*\r?\n[ \t]*([^\W\d_])", r"\1\2", text or ""))
    out = []

    def push(d1, d2, month, year):
        a = int(d1)
        b = int(d2) if d2 else a
        if not (1 <= (month or 0) <= 12) or a < 1 or b > 31 or b < a:
            return
        y = int(year) if year else None
        if y is not None and len(year) == 2:
            y += 2000
        out.append({"from": a, "to": b, "month": month, "year": y})

    for m in _NUMERIC.finditer(t):
        push(m.group(1), m.group(2), _month_of(m.group(3)), m.group(4))
    for m in _DASHED.finditer(t):
        push(m.group(1), None, int(m.group(2)), m.group(3))
    for m in _NUMERIC_SPACED.finditer(t):
        if re.search(r"\s", m.group(0)):
            push(m.group(1), m.group(2), _month_of(m.group(3)), m.group(4))
    for m in _ROMAN_SPACED.finditer(t):
        push(m.group(1), m.group(2), _month_of(m.group(3)), m.group(4))
    for m in _YEAR_FIRST.finditer(t):
        push(m.group(3), None, int(m.group(2)), m.group(1))
    for m in _NAMED.finditer(t):
        push(m.group(1), m.group(2), _MONTH_OF.get(m.group(3)), m.group(4))
    for m in _NAMED_ABBREV.finditer(t):
        push(m.group(1), m.group(2), _ABBREV.index(m.group(3)) + 1, m.group(4))
    for m in _MONTH_FIRST.finditer(t):
        push(m.group(2), None, _MONTH_OF.get(m.group(1)), m.group(3))
    return out
