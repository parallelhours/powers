# Copyright (c) 2026 Parallel Hours LLC — PolyForm Noncommercial 1.0.0
"""Every version field and install link names the same release."""
import json
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parent.parent
VERSION = "1.5.0"
MANIFESTS = [".claude-plugin/plugin.json", ".codex-plugin/plugin.json", "package.json", ".opencode/package.json"]
INSTALL_DOCS = ["README.md", "AGENTS.md", "CLAUDE.md"]


def test_all_versions_match():
    versions = {m: json.loads((REPO / m).read_text())["version"] for m in MANIFESTS}
    assert set(versions.values()) == {VERSION}, versions


@pytest.mark.parametrize("doc", INSTALL_DOCS)
def test_install_links_use_version(doc):
    text = (REPO / doc).read_text()
    assert f"/releases/download/v{VERSION}/" in text
    assert "/releases/download/v1.4.8/" not in text


def test_readme_skills_heading():
    assert f"#### Skills (v{VERSION})" in (REPO / "README.md").read_text()


def test_usage_mod_client_version():
    assert f"const CLIENT_VERSION = '{VERSION}'" in (REPO / "hooks/usage/register.ts").read_text()
