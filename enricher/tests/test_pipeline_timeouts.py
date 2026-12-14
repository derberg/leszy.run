"""Which timeouts stop an enricher run, and what the run's exit code says.

On 2026-12-14 a Supabase write timed out after event 9 of 46. The run loop read
every httpx timeout as an Ollama timeout, printed "LLM timed out", stopped, and
exited 0, so the automation ran the later stages over 37 events never enriched.
"""
from unittest.mock import AsyncMock, MagicMock, patch

import click
import httpx
import pytest

from enricher import pipeline as pipeline_mod
from enricher.steps import llm as llm_mod


def _result(i):
    return {"id": f"e{i}", "name": f"Bieg {i}", "updates": {"distances": "5 km"},
            "steps": {"crawl": {"pages": 1, "total_chars": 10, "skipped_pdf": [], "failed": []}}}


async def _run(process_side_effect, n=3, write=None, dry_run=False):
    events = [{"id": f"e{i}", "name": f"Bieg {i}", "date": "2027-05-10", "location": "Warszawa"}
              for i in range(n)]
    write = write or MagicMock()
    with patch.object(pipeline_mod, "fetch_events", return_value=events), \
         patch.object(pipeline_mod, "check_browser", new=AsyncMock(return_value=None)), \
         patch.object(pipeline_mod, "RunLogger", MagicMock()), \
         patch.object(pipeline_mod, "process_event", new=AsyncMock(side_effect=process_side_effect)), \
         patch.object(pipeline_mod, "write_updates", write), \
         patch.object(pipeline_mod, "stamp_enriched", MagicMock()), \
         patch.object(pipeline_mod, "_WRITE_RETRY_DELAYS", (0, 0)), \
         patch("httpx.Client"):
        await pipeline_mod.run_pipeline(
            MagicMock(ollama_model="qwen3.6:27b"), limit=None, dry_run=dry_run,
            resume=False, force=False, incomplete=False,
        )
    return write


def test_call_ollama_turns_a_timeout_into_llm_timeout():
    client = MagicMock()
    client.__enter__.return_value.post.side_effect = httpx.ReadTimeout("slow")
    with patch.object(llm_mod.httpx, "Client", return_value=client):
        with pytest.raises(llm_mod.LLMTimeout):
            llm_mod.call_ollama("p", MagicMock(ollama_url="http://localhost:11434"))


@pytest.mark.asyncio
async def test_llm_timeout_aborts_the_run_and_exits_1():
    calls = []

    async def side(event, config):
        calls.append(event["id"])
        if event["id"] == "e1":
            raise llm_mod.LLMTimeout("Ollama did not answer in 600 s")
        return _result(event["id"][1:])

    with pytest.raises(click.ClickException) as exc:
        await _run(side)
    assert exc.value.exit_code == 1
    assert "Ollama" in str(exc.value.message)
    assert calls == ["e0", "e1"]  # stopped: the next event would wait 600 s too


@pytest.mark.asyncio
async def test_a_write_timeout_is_retried_and_the_run_goes_on():
    write = MagicMock(side_effect=[httpx.ReadTimeout("db"), None, None, None])
    await _run(lambda e, c: _result(e["id"][1:]), write=write)
    assert write.call_count == 4  # e0 twice (retry), e1, e2


@pytest.mark.asyncio
async def test_a_write_that_keeps_timing_out_fails_that_event_only():
    def write(config, event_id, updates):
        if event_id == "e0":
            raise httpx.ReadTimeout("db")

    mock = MagicMock(side_effect=write)
    with pytest.raises(click.ClickException) as exc:
        await _run(lambda e, c: _result(e["id"][1:]), write=mock)
    assert exc.value.exit_code == pipeline_mod.EXIT_EVENTS_FAILED
    assert "1 of 3" in str(exc.value.message)
    # e0 tried 3 times, then e1 and e2 still written
    assert [c.args[1] for c in mock.call_args_list] == ["e0", "e0", "e0", "e1", "e2"]


@pytest.mark.asyncio
async def test_another_httpx_timeout_fails_the_event_not_the_run():
    calls = []

    async def side(event, config):
        calls.append(event["id"])
        if event["id"] == "e0":
            raise httpx.ConnectTimeout("search engine")
        return _result(event["id"][1:])

    with pytest.raises(click.ClickException) as exc:
        await _run(side)
    assert exc.value.exit_code == pipeline_mod.EXIT_EVENTS_FAILED
    assert calls == ["e0", "e1", "e2"]


@pytest.mark.asyncio
async def test_a_clean_run_exits_0():
    await _run(lambda e, c: _result(e["id"][1:]))
