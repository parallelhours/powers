# Copyright (c) 2026 Parallel Hours LLC — PolyForm Noncommercial 1.0.0
"""Shipped docs and skills must not claim tokens are logged automatically (#19)."""
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parent.parent
DOCS = ["README.md", "AGENTS.md", "CLAUDE.md",
        "skills/session-start/SKILL.md", ".opencode/skills/session-start/SKILL.md",
        "skills/session-end/SKILL.md", ".opencode/skills/session-end/SKILL.md"]
SESSION_START = DOCS[3:5]
SESSION_END = DOCS[5:7]
BANNED = ["log tokens on stop", "logs token usage from transcript", "stop_token_logger",
          "subagent_stop_token_logger", "SubagentStop hook", "All AI usage data is captured by hooks",
          "and token logging against"]
NO_AUTO_TOKENS = "This doesn't record tokens automatically"


def shipped_files() -> list[Path]:
    return [REPO / d for d in DOCS] + sorted(p for p in (REPO / "hooks").iterdir() if p.is_file())


UPGRADE_NOTE = "## Upgrading to v1.4.8"


def claim_text(f: Path) -> str:
    """The file's text, minus the README upgrade note, which names the old scripts on purpose."""
    text = f.read_text()
    if f.name == "README.md" and UPGRADE_NOTE in text:
        start = text.index(UPGRADE_NOTE)
        end = text.find("\n## ", start + len(UPGRADE_NOTE))
        text = text[:start] + (text[end:] if end != -1 else "")
    return text


def test_no_shipped_file_claims_automatic_tokens():
    hits = [(str(f.relative_to(REPO)), phrase) for f in shipped_files()
            for phrase in BANNED if phrase.lower() in claim_text(f).lower()]
    assert hits == []


def test_upgrade_note_exclusion_keeps_the_rest_of_the_readme():
    readme = claim_text(REPO / "README.md")
    assert UPGRADE_NOTE not in readme and "## Components" in readme


def test_opencode_session_end_reports_tokens_unavailable():
    assert "Tokens:     unavailable" in (REPO / ".opencode/skills/session-end/SKILL.md").read_text()


LINK_TOOL = "parallelhours_usage_link"
UNLINK_TOOL = "parallelhours_usage_unlink"


def test_claude_session_start_links_the_timer_after_starting_it():
    text = (REPO / "skills/session-start/SKILL.md").read_text()
    assert LINK_TOOL in text
    assert text.index("start_timer(") < text.index(LINK_TOOL)


def test_claude_session_end_unlinks_the_timer_after_stopping_it():
    text = (REPO / "skills/session-end/SKILL.md").read_text()
    assert UNLINK_TOOL in text
    assert text.index("stop_timer(") < text.index(UNLINK_TOOL)
    assert "Tokens:     unavailable" not in text


@pytest.mark.parametrize("doc", [".opencode/skills/session-start/SKILL.md", ".opencode/skills/session-end/SKILL.md"])
def test_opencode_skills_never_call_the_link_tools(doc):
    text = (REPO / doc).read_text()
    assert LINK_TOOL not in text and UNLINK_TOOL not in text


@pytest.mark.parametrize("doc", ["skills/session-start/SKILL.md", "skills/session-end/SKILL.md"])
def test_claude_skills_say_what_happens_without_the_tools(doc):
    assert "usage isn't being recorded" in (REPO / doc).read_text()


@pytest.mark.parametrize("doc", SESSION_START)
def test_session_start_says_subagent_timers_record_no_tokens(doc):
    assert NO_AUTO_TOKENS in (REPO / doc).read_text()


def test_readme_has_upgrade_note():
    readme = (REPO / "README.md").read_text()
    assert UPGRADE_NOTE in readme and "unavailable, not zero" in readme


UPGRADE_POINTS = {
    "check the installed version": "check that v1.4.8 is installed",
    "check hooks": "`/hooks`",
    "remove copied hooks": "copied",
    "website can still show zero": "can't change how Parallel Hours shows",
    "don't downgrade": "Don't go back to v1.4.7",
    "OpenCode status": "OpenCode",
}


@pytest.mark.parametrize("point", UPGRADE_POINTS)
def test_readme_upgrade_note_covers_spec_points(point):
    readme = (REPO / "README.md").read_text()
    start = readme.index(UPGRADE_NOTE)
    note = readme[start:readme.find("\n## ", start + len(UPGRADE_NOTE))]
    assert UPGRADE_POINTS[point].lower() in note.lower()


def test_readme_codex_install_says_to_approve_hooks():
    readme = (REPO / "README.md").read_text()
    start = readme.index("**Codex:**")
    section = readme[start:readme.find("**OpenCode:**", start)]
    assert "/hooks" in section and "approve" in section.lower()
