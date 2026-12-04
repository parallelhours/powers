# Copyright (c) 2026 Parallel Hours LLC — PolyForm Noncommercial 1.0.0
"""The usage mod ships off by default, beside the unchanged command hooks (#19)."""
import json
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
HOWTO = REPO / "agent-docs/03-howto/token-usage.md"


def test_hooks_json_keeps_three_command_hooks_and_adds_one_module():
    hooks = json.loads((REPO / "hooks/hooks.json").read_text())
    assert sorted(hooks["hooks"]) == ["PreToolUse", "SessionStart", "UserPromptSubmit"]
    assert hooks["modules"] == ["./usage/register.ts"]


def test_user_config_is_off_by_default_with_a_sensitive_token():
    cfg = json.loads((REPO / ".claude-plugin/plugin.json").read_text())["userConfig"]
    assert cfg["enabled"]["type"] == "boolean" and cfg["enabled"]["default"] is False
    assert cfg["token"]["sensitive"] is True
    assert "default" not in cfg["token"]
    assert cfg["base_url"]["default"] == "https://parallelhours.io"


def test_howto_says_what_is_not_counted_and_unavailable_not_zero():
    text = HOWTO.read_text()
    assert text.startswith("---\n")
    for phrase in ["isn't counted", "unavailable, not zero", "TKPI_PAT", "/parallelhours-usage", "no prompts"]:
        assert phrase in text, phrase


def test_howto_is_listed_in_the_index():
    assert "token-usage.md" in (REPO / "agent-docs/03-howto/index.md").read_text()


def test_readme_points_to_the_howto():
    assert "agent-docs/03-howto/token-usage.md" in (REPO / "README.md").read_text()


def test_tests_are_not_inside_the_shipped_module_folder():
    assert not list((REPO / "hooks/usage").glob("*.test.ts"))
