"""Shared utilities for skill-comply scripts."""

from __future__ import annotations

import tempfile

# Helper calls (spec, scenarios, classifier) must not inherit the interactive
# setup: user/project hooks replace the final message (the repo's Stop hook
# did exactly that to the scraper pipeline on 2026-07-24), and plugins add
# ~180k tokens of context per call. No setting sources, no MCP, and a working
# directory outside any repository so no CLAUDE.md is discovered.
ISOLATED_FLAGS = ("--setting-sources", "", "--strict-mcp-config")


def isolated_claude(model: str) -> list[str]:
    """argv for a one-shot, isolated `claude -p` text call."""
    return ["claude", "-p", "--model", model, "--output-format", "text", *ISOLATED_FLAGS]


def isolated_cwd() -> str:
    return tempfile.gettempdir()


def extract_yaml(text: str) -> str:
    """Extract YAML from LLM output, stripping markdown fences if present."""
    lines = text.strip().splitlines()
    if lines and lines[0].startswith("```"):
        lines = lines[1:]
    if lines and lines[-1].startswith("```"):
        lines = lines[:-1]
    return "\n".join(lines)
