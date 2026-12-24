"""Prompts for the website audit.

Fast prompt: tiny, based on FastPage (title, meta, h1, 2KB body).
Full prompt: longer, based on crawled markdown content from Crawl4AI.

Both ask the LLM to return identical JSON shape so the caller parses one way.
"""
from typing import Optional

from enricher.steps.audit_fetch import FastPage


JSON_INSTRUCTIONS = """Return ONLY valid JSON, no prose, no code fences. Shape:
{
  "verdict": "match" | "mismatch" | "uncertain",
  "confidence": 0.0 to 1.0,
  "reasoning": "one to three short sentences in English explaining the decision, citing concrete evidence (event name on page, year in title, city in body, distances, etc.)"
}

Use "match" when the page is clearly about this specific event (same name or close variant, same year, same city).
Use "mismatch" when the page is clearly about a different event, a past edition of the same name, a news article, an aggregator listing, or is unrelated.
Use "uncertain" only if you genuinely cannot tell from the provided content."""


# What the page must BE for the field, on top of belonging to the event. Without
# these the model only asked "is this page about the race", and on 2026-12-14 a
# miastosuwalki.pl news article became Suwałki's registration_url, a town-hall
# announcement Nałęczów's, and IX Półmaraton Świebody i Sulecha (2027) took the
# VIII edition's page at 0.95 while the model wrote it could not see 2027.
_FIELD_RULES = {
    "registration_url": (
        "For registration_url the page must let a runner sign up for THIS edition: a "
        "registration form, a sign-up button or embedded form, or the race's entry on a "
        "registration platform. A news article, announcement or description of the race "
        "that does not itself offer sign-up is a \"mismatch\", even when it is about "
        "this race."
    ),
    "regulamin_url": (
        "For regulamin_url the page must BE the rules document of this race. A page that "
        "lists several regulamins (of different races or editions) without being one of "
        "them is a \"mismatch\"."
    ),
}


# Survival Race KIDS (2026-12-24): one rules page for every town, which the model
# refused at 0.95 as "the general regulations for the entire brand".
_SITE_RULES = (
    "This address is the rules page of the race's own website. An organizer may keep "
    "one rules document for every race of its series: when the page is that document, "
    "it is a \"match\" even though it does not name this race's city, date or distances. "
    "Rules of a shop, a voucher or the website itself are a \"mismatch\"."
)


def _field_rules(event: dict, field: str, url: str) -> str:
    from enricher.steps.discover import is_own_site_rules
    year = str(event.get("date") or "")[:4]
    lines = []
    if _FIELD_RULES.get(field):
        lines.append(_FIELD_RULES[field])
    if field == "regulamin_url" and is_own_site_rules(event, url):
        lines.append(_SITE_RULES)
    if year:
        lines.append(
            f"The event is in {year}. A page that shows another year or another edition "
            f"number and not {year} is a \"mismatch\". If the page states no year at all, "
            "judge by the other evidence (\"uncertain\" if unclear)."
        )
    return ("\n".join(lines) + "\n\n") if lines else ""


def _fmt_distances(d) -> str:
    if not d:
        return "unknown"
    if isinstance(d, list):
        return ", ".join(str(x) for x in d)
    return str(d)


def _fmt_val(v, default: str = "unknown") -> str:
    if v is None or v == "":
        return default
    return str(v)


def build_fast_prompt(event: dict, field: str, url: str, page: FastPage) -> str:
    """Build the lean fast-path prompt from extracted HTML fragments."""
    h1_joined = " | ".join(page.h1) if page.h1 else "(none)"
    return f"""You are auditing whether a webpage actually belongs to a specific Polish running/walking event.

EVENT:
  name: {_fmt_val(event.get("name"))}
  date: {_fmt_val(event.get("date"))}
  city: {_fmt_val(event.get("location"))}
  voivodeship: {_fmt_val(event.get("voivodeship"))}
  known distances: {_fmt_distances(event.get("distances"))}

FIELD UNDER AUDIT: {field}
URL: {url}

PAGE (extracted from HTML):
  <title>: {_fmt_val(page.title, "(empty)")}
  <meta description>: {_fmt_val(page.meta_description, "(empty)")}
  <h1>: {h1_joined}
  body sample: {_fmt_val(page.body_sample, "(empty)")}

{JSON_INSTRUCTIONS}"""


def build_full_prompt(
    event: dict,
    field: str,
    url: str,
    crawled_content: str,
    max_content_chars: int,
) -> str:
    """Build the full-path prompt using Crawl4AI markdown content."""
    content = (crawled_content or "")[:max_content_chars]
    if not content.strip():
        content = "(page appeared empty after rendering)"
    return f"""You are auditing whether a webpage actually belongs to a specific Polish running/walking event.

EVENT:
  name: {_fmt_val(event.get("name"))}
  date: {_fmt_val(event.get("date"))}
  city: {_fmt_val(event.get("location"))}
  voivodeship: {_fmt_val(event.get("voivodeship"))}
  known distances: {_fmt_distances(event.get("distances"))}

FIELD UNDER AUDIT: {field}
URL: {url}

PAGE CONTENT (rendered with JavaScript, up to {max_content_chars} chars):
{content}

{_field_rules(event, field, url)}{JSON_INSTRUCTIONS}"""
