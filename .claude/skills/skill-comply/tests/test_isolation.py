"""LeszyRun port: claude -p calls are isolated, and the skill under test is
installed in the scenario sandbox (upstream ran the scenario without it)."""

import subprocess
import tempfile
from pathlib import Path
from typing import Any
from unittest.mock import patch

import pytest

from scripts import classifier, runner, scenario_generator, spec_generator
from scripts.parser import ComplianceSpec, Detector, Step
from scripts.scenario_generator import Scenario

SPEC_YAML = """id: s
name: S
source_rule: x
version: "1"
steps:
  - id: a
    description: do a
    required: true
    detector:
      description: a tool call doing a
scoring:
  threshold_promote_to_hook: 0.6
"""
SCENARIOS_YAML = """scenarios:
  - id: one
    level: 1
    level_name: supportive
    description: d
    prompt: p
    setup_commands: []
"""


def _capture(stdout: str, calls: list[dict[str, Any]]):
    def execute(command: list[str], **kwargs: Any) -> subprocess.CompletedProcess[str]:
        calls.append({"command": command, **kwargs})
        return subprocess.CompletedProcess(command, 0, stdout=stdout, stderr="")
    return execute


def _assert_isolated(call: dict[str, Any]) -> None:
    command = call["command"]
    i = command.index("--setting-sources")
    assert command[i + 1] == ""
    assert "--strict-mcp-config" in command
    assert call["cwd"] == tempfile.gettempdir()


def test_spec_generation_is_isolated(tmp_path: Path) -> None:
    skill = tmp_path / "SKILL.md"
    skill.write_text("# skill", encoding="utf-8")
    calls: list[dict[str, Any]] = []
    with patch("scripts.spec_generator.subprocess.run", side_effect=_capture(SPEC_YAML, calls)):
        spec_generator.generate_spec(skill)
    _assert_isolated(calls[0])


def test_scenario_generation_is_isolated(tmp_path: Path) -> None:
    skill = tmp_path / "SKILL.md"
    skill.write_text("# skill", encoding="utf-8")
    calls: list[dict[str, Any]] = []
    with patch("scripts.scenario_generator.subprocess.run", side_effect=_capture(SCENARIOS_YAML, calls)):
        scenario_generator.generate_scenarios(skill, "steps: []")
    _assert_isolated(calls[0])


def test_classifier_is_isolated() -> None:
    spec = ComplianceSpec(id="s", name="S", source_rule="x", version="1",
                          steps=(Step(id="a", description="do a", required=True,
                                      detector=Detector(description="a call")),),
                          threshold_promote_to_hook=0.6)
    from scripts.parser import ObservationEvent
    event = ObservationEvent(timestamp="t", event="tool_complete", tool="Read",
                             session="s", input="x", output="y")
    calls: list[dict[str, Any]] = []
    with patch("scripts.classifier.subprocess.run", side_effect=_capture('{"a": [0]}', calls)):
        classifier.classify_events(spec, [event])
    _assert_isolated(calls[0])


def test_scenario_runs_with_project_settings_and_the_skill_installed(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr("scripts.runner.SANDBOX_BASE", tmp_path / "base")
    skill_dir = tmp_path / "dev-workflow"
    (skill_dir / "references").mkdir(parents=True)
    (skill_dir / "SKILL.md").write_text("---\nname: dev-workflow\n---\nbody", encoding="utf-8")
    (skill_dir / "references" / "more.md").write_text("ref", encoding="utf-8")
    (skill_dir / "results").mkdir()
    (skill_dir / "results" / "old.md").write_text("old report", encoding="utf-8")
    calls: list[dict[str, Any]] = []
    real_run = subprocess.run

    def execute(command: list[str], **kwargs: Any):
        if command[0] == "claude":
            calls.append({"command": command, **kwargs})
            return subprocess.CompletedProcess(command, 0, stdout="", stderr="")
        return real_run(command, **kwargs)

    scenario = Scenario(id="one", level=1, level_name="supportive", description="d",
                        prompt="p", setup_commands=())
    with patch("scripts.runner.subprocess.run", side_effect=execute):
        run = runner.run_scenario(scenario, skill_path=skill_dir / "SKILL.md")
    command = calls[0]["command"]
    i = command.index("--setting-sources")
    assert command[i + 1] == "project"
    assert "--strict-mcp-config" in command
    installed = run.sandbox_dir / ".claude" / "skills" / "dev-workflow"
    assert (installed / "SKILL.md").read_text(encoding="utf-8").endswith("body")
    assert (installed / "references" / "more.md").exists()
    assert not (installed / "results").exists()


def test_a_rule_file_is_installed_as_a_one_file_skill(tmp_path: Path) -> None:
    rule = tmp_path / "testing.md"
    rule.write_text("# rule", encoding="utf-8")
    box = tmp_path / "box"
    box.mkdir()
    runner._install_skill_under_test(rule, box)
    assert (box / ".claude" / "skills" / "testing" / "SKILL.md").read_text(encoding="utf-8") == "# rule"


def test_fixture_copy_of_the_skill_and_its_settings_are_replaced(tmp_path: Path) -> None:
    skill_dir = tmp_path / "dev-workflow"
    skill_dir.mkdir()
    (skill_dir / "SKILL.md").write_text("under test", encoding="utf-8")
    box = tmp_path / "box"
    stale = box / ".claude" / "skills" / "dev-workflow"
    stale.mkdir(parents=True)
    (stale / "SKILL.md").write_text("fixture copy", encoding="utf-8")
    (stale / "extra.md").write_text("stale", encoding="utf-8")
    (box / ".claude" / "settings.json").write_text('{"hooks": {}}', encoding="utf-8")
    (box / ".claude" / "settings.local.json").write_text("{}", encoding="utf-8")
    runner._install_skill_under_test(skill_dir / "SKILL.md", box)
    assert (stale / "SKILL.md").read_text(encoding="utf-8") == "under test"
    assert not (stale / "extra.md").exists()
    assert not (box / ".claude" / "settings.json").exists()
    assert not (box / ".claude" / "settings.local.json").exists()
