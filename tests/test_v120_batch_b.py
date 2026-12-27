"""TDD tests for v1.2.0 Batch B: --cases/--rerun-failed, HTTP retry helper & deferred inspector reads."""

from __future__ import annotations

import json
import subprocess
import sys
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

import pytest

from agent_eval.adapters.base import AdapterConfig
from agent_eval.adapters.http_agent import HttpAgentAdapter
from agent_eval.adapters.openai_api import OpenAiApiAdapter


def test_parse_case_selector_and_filter_cases() -> None:
    from agent_eval.core.quick_eval import filter_cases_by_seqs, parse_case_selector

    assert parse_case_selector("1,3-4") == {1, 3, 4}
    assert parse_case_selector("Q2, q5") == {2, 5}
    with pytest.raises(ValueError, match="range|invalid"):
        parse_case_selector("5-2")
    with pytest.raises(ValueError, match="empty|invalid"):
        parse_case_selector("   ")

    cases = [{"seq": i, "content": f"q{i}"} for i in range(1, 6)]
    picked = filter_cases_by_seqs(cases, {1, 3, 4})
    assert [c["seq"] for c in picked] == [1, 3, 4]
    with pytest.raises(ValueError, match="99"):
        filter_cases_by_seqs(cases, {1, 99})


def test_eval_cli_cases_and_rerun_failed(tmp_path: Path) -> None:
    ds = tmp_path / "cases.jsonl"
    ds.write_text(
        "\n".join(json.dumps({"seq": i, "content": f"hello {i}"}) for i in range(1, 6)) + "\n",
        encoding="utf-8",
    )
    prev = tmp_path / "prev.json"
    prev.write_text(
        json.dumps(
            {
                "results": [
                    {"seq": 1, "verdict": "pass"},
                    {"seq": 2, "verdict": "fail"},
                    {"seq": 3, "verdict": "pass"},
                    {"seq": 4, "verdict": "unverified"},
                    {"seq": 5, "verdict": "pass"},
                ]
            }
        ),
        encoding="utf-8",
    )
    all_pass = tmp_path / "all_pass.json"
    all_pass.write_text(
        json.dumps({"results": [{"seq": i, "verdict": "pass"} for i in range(1, 6)]}),
        encoding="utf-8",
    )

    p1 = subprocess.run(
        [sys.executable, "-m", "agent_eval.cli", "eval", "--dataset", str(ds), "--adapter", "mock", "--cases", "1,3-4", "--no-fail", "--json"],
        capture_output=True,
        text=True,
        encoding="utf-8",
    )
    assert p1.returncode == 0, p1.stderr
    assert [r["seq"] for r in json.loads(p1.stdout)["results"]] == [1, 3, 4]

    p2 = subprocess.run(
        [sys.executable, "-m", "agent_eval.cli", "eval", "--dataset", str(ds), "--adapter", "mock", "--rerun-failed", str(prev), "--no-fail", "--json"],
        capture_output=True,
        text=True,
        encoding="utf-8",
    )
    assert p2.returncode == 0, p2.stderr
    p2_data = json.loads(p2.stdout)
    assert [r["seq"] for r in p2_data["results"]] == [1, 2, 3, 4, 5]
    assert p2_data["rerunInfo"]["merged"] is True
    assert p2_data["rerunInfo"]["rerunSeqs"] == [2, 4]

    p2_sub = subprocess.run(
        [sys.executable, "-m", "agent_eval.cli", "eval", "--dataset", str(ds), "--adapter", "mock", "--rerun-failed", str(prev), "--no-merge-rerun", "--no-fail", "--json"],
        capture_output=True,
        text=True,
        encoding="utf-8",
    )
    assert p2_sub.returncode == 0, p2_sub.stderr
    p2_sub_data = json.loads(p2_sub.stdout)
    assert [r["seq"] for r in p2_sub_data["results"]] == [2, 4]
    assert p2_sub_data["rerunInfo"]["rerunSubset"] is True

    p3 = subprocess.run(
        [sys.executable, "-m", "agent_eval.cli", "eval", "--dataset", str(ds), "--adapter", "mock", "--rerun-failed", str(all_pass), "--no-fail", "--json"],
        capture_output=True,
        text=True,
        encoding="utf-8",
    )
    assert p3.returncode == 0, p3.stderr
    assert json.loads(p3.stdout)["skippedReason"] == "no_failed_cases"

    p4 = subprocess.run(
        [sys.executable, "-m", "agent_eval.cli", "eval", "--dataset", str(ds), "--adapter", "mock", "--cases", "99", "--no-fail"],
        capture_output=True,
        text=True,
        encoding="utf-8",
    )
    assert p4.returncode == 2


def test_openai_api_retries_429_and_503_but_not_401() -> None:
    state = {"mode": "429_then_ok", "calls": 0}

    class _H(BaseHTTPRequestHandler):
        def log_message(self, _fmt: str, *_args: Any) -> None:
            return

        def do_POST(self) -> None:  # noqa: N802
            _ = self.rfile.read(int(self.headers.get("Content-Length") or 0))
            state["calls"] += 1
            if state["mode"] == "429_then_ok" and state["calls"] == 1:
                self.send_response(429)
                self.send_header("Retry-After", "0")
                self.end_headers()
                self.wfile.write(b"rate limited")
                return
            if state["mode"] == "401":
                self.send_response(401)
                self.end_headers()
                self.wfile.write(b"unauthorized")
                return
            if state["mode"] == "always_429":
                self.send_response(429)
                self.send_header("Retry-After", "0")
                self.end_headers()
                self.wfile.write(b"rate limited")
                return
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(
                json.dumps({"model": "m1", "choices": [{"message": {"content": "ok-after-retry"}}]}).encode("utf-8")
            )

    srv = ThreadingHTTPServer(("127.0.0.1", 0), _H)
    th = threading.Thread(target=srv.serve_forever, daemon=True)
    th.start()
    try:
        base = f"http://127.0.0.1:{srv.server_address[1]}/v1"
        ad = OpenAiApiAdapter(
            AdapterConfig(
                site_key="openai_api",
                base_url=base,
                extra={"model": "m1", "api_key": "placeholder", "stream": False, "max_retries": 2, "_sleep_fn": lambda _s: None},
            )
        )
        res = ad.invoke_chat_completions("ping")
        assert res["answer"] == "ok-after-retry"
        assert state["calls"] == 2

        state["mode"] = "401"
        state["calls"] = 0
        with pytest.raises(RuntimeError, match="401"):
            ad.invoke_chat_completions("ping")
        assert state["calls"] == 1

        state["mode"] = "always_429"
        state["calls"] = 0
        ad_no_retry = OpenAiApiAdapter(
            AdapterConfig(
                site_key="openai_api",
                base_url=base,
                extra={"model": "m1", "api_key": "placeholder", "stream": False, "max_retries": 0, "_sleep_fn": lambda _s: None},
            )
        )
        with pytest.raises(RuntimeError, match="429"):
            ad_no_retry.invoke_chat_completions("ping")
        assert state["calls"] == 1
    finally:
        srv.shutdown()


def test_http_agent_retries_503_respects_max_retries_and_blocks_redirects() -> None:
    state = {"mode": "503_then_ok", "calls": 0}

    class _H(BaseHTTPRequestHandler):
        def log_message(self, _fmt: str, *_args: Any) -> None:
            return

        def do_POST(self) -> None:  # noqa: N802
            _ = self.rfile.read(int(self.headers.get("Content-Length") or 0))
            state["calls"] += 1
            if state["mode"] == "503_then_ok" and state["calls"] == 1:
                self.send_response(503)
                self.send_header("Retry-After", "0")
                self.end_headers()
                self.wfile.write(b"busy")
                return
            if state["mode"] == "403":
                self.send_response(403)
                self.end_headers()
                self.wfile.write(b"forbidden")
                return
            if state["mode"] == "302":
                self.send_response(302)
                self.send_header("Location", "http://evil.invalid/steal")
                self.end_headers()
                return
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(json.dumps({"reply": "recovered"}).encode("utf-8"))

    srv = ThreadingHTTPServer(("127.0.0.1", 0), _H)
    th = threading.Thread(target=srv.serve_forever, daemon=True)
    th.start()
    try:
        url = f"http://127.0.0.1:{srv.server_address[1]}/chat"
        ad = HttpAgentAdapter(
            AdapterConfig(
                site_key="http_agent",
                base_url=url,
                extra={
                    "http": {
                        "url": url,
                        "allowed_hosts": ["127.0.0.1"],
                        "answer_path": "reply",
                        "max_retries": 2,
                    },
                    "_sleep_fn": lambda _s: None,
                },
            )
        )
        out = ad.invoke_turn("hi")
        assert out["answer"] == "recovered"
        assert state["calls"] == 2

        state["mode"] = "403"
        state["calls"] = 0
        with pytest.raises(RuntimeError, match="403"):
            ad.invoke_turn("hi")
        assert state["calls"] == 1

        state["mode"] = "302"
        state["calls"] = 0
        with pytest.raises(ValueError, match="redirect blocked"):
            ad.invoke_turn("hi")
        assert state["calls"] == 1
    finally:
        srv.shutdown()


def test_inspector_defers_response_text_reading_and_handles_errors() -> None:
    from agent_eval.core import inspector

    class _FakeResp:
        def __init__(self, url: str, status: int, ct: str, body: str | Exception) -> None:
            self.url = url
            self.status = status
            self.headers = {"content-type": ct}
            self._body = body

        def text(self) -> str:
            if isinstance(self._body, Exception):
                raise self._body
            return self._body

    pending = [
        _FakeResp("https://example.invalid/api/1", 200, "text/event-stream", "data: ok\n\n"),
        _FakeResp("https://example.invalid/api/2", 200, "application/json", RuntimeError("stream closed")),
        _FakeResp("https://example.invalid/api/3", 200, "application/json", "x" * 20),
    ]
    captures = inspector.collect_pending_responses(pending, max_bytes=15)
    assert len(captures) == 1
    assert captures[0]["url"] == "https://example.invalid/api/1"

    src = Path(inspector.__file__).read_text(encoding="utf-8")
    cb_start = src.index("def _on_response(")
    cb_end = src.index('page.on("websocket"', cb_start)
    cb_body = src[cb_start:cb_end]
    assert "resp.text()" not in cb_body
