# Copyright (c) 2026 Parallel Hours LLC — PolyForm Noncommercial 1.0.0
"""Runs every registered hook against a fake local server, with made-up input only (#19)."""
import http.server
import json
import os
import subprocess
import threading

import pytest
from test_hook_registration import MANIFESTS, REPO, registered_commands

TIMER = {"timer_id": "T", "session_id": "S", "start_time": "2026-01-01T00:00:00Z"}
PROMPT_POST = ("POST", "/mcp/v1/timers/T/prompt/")


def run_manifest(name: str, pat: str, tmp) -> tuple[list, list]:
    requests: list[tuple[str, str]] = []

    class Fake(http.server.BaseHTTPRequestHandler):
        def reply(self, obj):
            body = json.dumps(obj).encode()
            self.send_response(200)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def do_GET(self):
            requests.append(("GET", self.path.split("?")[0]))
            self.reply({"timers": [TIMER]} if self.path.startswith("/mcp/v1/timers/active/") else {})

        def do_POST(self):
            self.rfile.read(int(self.headers.get("Content-Length") or 0))
            requests.append(("POST", self.path))
            self.reply({})

        def log_message(self, *args):
            pass

    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Fake)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    transcript = tmp / "made-up.jsonl"
    transcript.write_text(json.dumps({
        "uuid": "u1", "timestamp": "2026-01-01T01:00:00Z",
        "message": {"id": "m1", "usage": {"input_tokens": 1, "output_tokens": 100}},
    }) + "\n")
    root_var = MANIFESTS[name][1].strip("${}")
    env = {
        "PATH": os.environ["PATH"], "HOME": str(tmp), "TKPI_PAT": pat,
        "TKPI_BASE_URL": f"http://127.0.0.1:{server.server_port}", "NO_PROXY": "*",
        root_var: str(REPO), "CLAUDE_PROJECT_DIR": str(tmp),
    }
    results = []
    try:
        for event, cmds in registered_commands(name).items():
            payload = json.dumps({
                "session_id": "S", "hook_event_name": event, "transcript_path": str(transcript),
                "agent_transcript_path": str(transcript), "tool_input": {"command": "ls"},
            })
            for command in cmds:
                done = subprocess.run(["bash", "-c", command], input=payload, text=True,
                                      env=env, cwd=tmp, capture_output=True, timeout=60, check=False)
                results.append((event, command, done.returncode, done.stderr))
    finally:
        server.shutdown()
    return requests, results


@pytest.fixture(scope="module", params=list(MANIFESTS))
def with_pat(request, tmp_path_factory):
    return run_manifest(request.param, "made-up", tmp_path_factory.mktemp(request.param))


@pytest.fixture(scope="module", params=list(MANIFESTS))
def without_pat(request, tmp_path_factory):
    return run_manifest(request.param, "", tmp_path_factory.mktemp(request.param + "-nopat"))


def test_no_registered_hook_sends_ai_event(with_pat):
    requests, _ = with_pat
    assert not [p for _, p in requests if "/ai-event/" in p]


def test_prompt_counter_still_counts(with_pat):
    requests, _ = with_pat
    assert [r for r in requests if r == PROMPT_POST] == [PROMPT_POST]


def test_hooks_exit_zero(with_pat):
    _, results = with_pat
    assert [r for r in results if r[2] != 0] == []


def test_without_pat_hooks_exit_zero_and_stay_silent(without_pat):
    requests, results = without_pat
    assert [r for r in results if r[2] != 0] == []
    assert requests == []
