"""run_pipeline unloads the Ollama model when the run ends, however it ends.

Every call pins the model with keep_alive=-1, so a finished run left about
27 GB of memory taken until Ollama was restarted (2026-12-29).
"""
from contextlib import ExitStack
from unittest.mock import AsyncMock, MagicMock, patch

import click
import httpx
import pytest

from enricher import pipeline as pipeline_mod
from enricher.steps.llm import LLMTimeout

UNLOAD = {"model": "qwen3.6:27b", "keep_alive": 0}


async def _run(process=None, events=1, browser_error=None, warmup_error=None, unload_error=None):
    """Run the pipeline and return the JSON bodies posted to Ollama, plus the error raised."""
    posted = []

    def post(url, json):
        assert url == "http://ollama/api/generate"
        posted.append(json)
        error = unload_error if json["keep_alive"] == 0 else warmup_error
        if error:
            raise error
        return MagicMock()

    client = MagicMock()
    client.return_value.__enter__.return_value.post.side_effect = post
    client.return_value.__exit__.return_value = False
    result = {"updates": {}, "steps": {}}
    rows = [{"id": f"e{i}", "name": f"Bieg {i}"} for i in range(events)]
    raised = None
    with ExitStack() as stack:
        for name, value in {
            "fetch_events": MagicMock(return_value=rows),
            "check_browser": AsyncMock(return_value=browser_error),
            "RunLogger": MagicMock(),
            "process_event": AsyncMock(side_effect=process, return_value=result),
        }.items():
            stack.enter_context(patch.object(pipeline_mod, name, value))
        stack.enter_context(patch("httpx.Client", client))
        try:
            await pipeline_mod.run_pipeline(
                MagicMock(ollama_model="qwen3.6:27b", ollama_url="http://ollama"),
                limit=None, dry_run=True, resume=False, force=False,
            )
        except BaseException as e:
            raised = e
    return posted, raised


@pytest.mark.asyncio
async def test_a_clean_run_unloads_the_model_last():
    posted, raised = await _run()
    assert raised is None
    assert [p["keep_alive"] for p in posted] == [-1, 0]
    assert posted[-1] == UNLOAD


@pytest.mark.asyncio
@pytest.mark.parametrize("error, exit_code", [
    (LLMTimeout("stuck"), 1),
    (ValueError("bad event"), pipeline_mod.EXIT_EVENTS_FAILED),
])
async def test_a_failed_run_unloads_the_model_and_keeps_its_exit_code(error, exit_code):
    posted, raised = await _run(process=error)
    assert posted[-1] == UNLOAD
    assert raised.exit_code == exit_code


@pytest.mark.asyncio
async def test_an_interrupted_run_unloads_the_model():
    posted, raised = await _run(process=KeyboardInterrupt())
    assert posted[-1] == UNLOAD
    assert isinstance(raised, KeyboardInterrupt)


@pytest.mark.asyncio
async def test_a_failed_warm_up_unloads_the_model():
    """A warm-up that timed out can still finish loading the model in Ollama."""
    posted, raised = await _run(warmup_error=httpx.ReadTimeout("slow"))
    assert posted[-1] == UNLOAD
    assert "LLM warm-up failed" in str(raised)


@pytest.mark.asyncio
async def test_a_failed_unload_does_not_fail_the_run(capsys):
    posted, raised = await _run(unload_error=httpx.ConnectError("refused"))
    assert posted[-1] == UNLOAD
    assert raised is None
    assert "ollama stop qwen3.6:27b" in capsys.readouterr().out


@pytest.mark.asyncio
@pytest.mark.parametrize("kwargs", [{"events": 0}, {"browser_error": "no chromium"}])
async def test_a_run_that_never_loads_the_model_does_not_touch_ollama(kwargs):
    posted, _ = await _run(**kwargs)
    assert posted == []
