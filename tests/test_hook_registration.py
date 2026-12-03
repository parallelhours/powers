# Copyright (c) 2026 Parallel Hours LLC — PolyForm Noncommercial 1.0.0
"""Checks the hooks each plugin file registers (#19: no transcript token hooks)."""
import json
import os
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parent.parent

MANIFESTS: dict[str, tuple[Path, str]] = {
    "claude_hooks_json": (REPO / "hooks" / "hooks.json", "${CLAUDE_PLUGIN_ROOT}"),
    "claude_plugin_json": (REPO / ".claude-plugin" / "plugin.json", "${CLAUDE_PLUGIN_ROOT}"),
    "codex_plugin_json": (REPO / ".codex-plugin" / "plugin.json", "${PLUGIN_ROOT}"),
}
CLAUDE = ["claude_hooks_json", "claude_plugin_json"]

# v1.4.7 entries that must stay the same.
EXPECTED = {
    "SessionStart": [{"hooks": [{"type": "command", "command": '"{root}/hooks/session_start_timer_check.py"', "async": False}]}],
    "PreToolUse": [{"matcher": "Bash", "hooks": [{"type": "command", "command": '"{root}/hooks/pre-commit-lint.sh"', "async": False}]}],
    "UserPromptSubmit": [{"hooks": [{"type": "command", "command": '"{root}/hooks/prompt_counter.py"', "async": False}]}],
}


def load(name: str) -> dict:
    path, _ = MANIFESTS[name]
    return json.loads(path.read_text())["hooks"]


def registered_commands(name: str) -> dict[str, list[str]]:
    return {
        event: [h["command"] for group in groups for h in group["hooks"]]
        for event, groups in load(name).items()
    }


def combined() -> dict[str, list[str]]:
    merged: dict[str, list[str]] = {}
    for name in CLAUDE:
        for event, cmds in registered_commands(name).items():
            merged.setdefault(event, []).extend(cmds)
    return merged


def fill(value, root: str):
    return json.loads(json.dumps(value).replace("{root}", root))


def script_path(command: str, root: str) -> Path:
    return Path(command.strip('"').replace(root, str(REPO)))


@pytest.mark.parametrize("name", MANIFESTS)
def test_no_token_events_in_each_manifest(name):
    assert not {"Stop", "SubagentStop"} & set(load(name))


def test_no_token_scripts_in_combined_claude_hooks():
    assert all("token_logger" not in c for cmds in combined().values() for c in cmds)


@pytest.mark.parametrize("name", MANIFESTS)
def test_remaining_hooks_unchanged(name):
    root = MANIFESTS[name][1]
    assert load(name) == {e: fill(v, root) for e, v in EXPECTED.items()}


@pytest.mark.parametrize("name", MANIFESTS)
def test_registered_scripts_exist_and_are_executable(name):
    root = MANIFESTS[name][1]
    for cmds in registered_commands(name).values():
        for command in cmds:
            path = script_path(command, root)
            assert path.is_file(), path
            assert os.access(path, os.X_OK), path
