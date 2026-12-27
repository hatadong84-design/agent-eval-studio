"""TDD tests for v1.2.0 Batch C: target-level mutex lock, iframe support & sentinel_targets."""

from __future__ import annotations

import concurrent.futures
import json
import subprocess
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

import pytest
import yaml

from agent_eval.adapters.base import AdapterConfig
from agent_eval.adapters.generic_web import GenericWebAdapter
from agent_eval.core import quick_eval
from agent_eval.sdk import WriteGuardSession


class _MemHook:
    def __init__(
        self,
        initial: dict[str, dict[str, Any]],
        *,
        fail_restore_targets: set[str] | None = None,
    ) -> None:
        self.db: dict[str, dict[str, Any]] = {k: dict(v) for k, v in initial.items()}
        self.fail_restore_targets = set(fail_restore_targets or set())
        self.source_name = "mem_sentinel"
        self.watch_fields = ["status", "amount"]
        self._mu = threading.Lock()

    def read(self, target_id: str) -> dict[str, Any]:
        with self._mu:
            if target_id not in self.db:
                return {"ok": False, "error": f"missing {target_id}"}
            return {"ok": True, **dict(self.db[target_id])}

    def read_with_poll(self, target_id: str, **_kw: Any) -> dict[str, Any]:
        return self.read(target_id)

    def restore(self, target_id: str, snapshot: dict[str, Any]) -> dict[str, Any]:
        if target_id in self.fail_restore_targets:
            raise RuntimeError(f"restore failed for {target_id}")
        with self._mu:
            self.db[target_id] = {k: v for k, v in snapshot.items() if k != "ok"}
        return {"ok": True}


# ---------------------------------------------------------------------------
# C1: Target-level concurrency mutex lock (thread + cross-process)
# ---------------------------------------------------------------------------


def test_write_guard_target_lock_serializes_concurrent_threads_and_times_out_fail_closed(tmp_path: Path) -> None:
    from agent_eval.core.write_guard import TargetLockTimeoutError, execute_with_write_guard, target_lock

    lock_dir = tmp_path / "locks"
    hook = _MemHook({"ORD-LOCK": {"status": "paid", "amount": 50}})
    intervals: list[tuple[float, float]] = []
    iv_mu = threading.Lock()

    def _run_one(_idx: int) -> str:
        def _act() -> dict[str, Any]:
            t0 = time.monotonic()
            hook.db["ORD-LOCK"]["status"] = "refunded"
            time.sleep(0.12)
            t1 = time.monotonic()
            with iv_mu:
                intervals.append((t0, t1))
            return {"answer": "refunded", "trace": {}}

        _payload, gres = execute_with_write_guard(
            case={"seq": 1, "write_spec": {"target_id": "ORD-LOCK", "expected": {"status": "refunded"}}},
            hook=hook,
            run_fn=_act,
            lock_dir=lock_dir,
            lock_timeout_sec=5.0,
        )
        assert gres.fact_check["status"] == "match"
        assert gres.restore_info["restoreStatus"] == "confirmed"
        return "ok"

    with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
        assert list(pool.map(_run_one, [1, 2])) == ["ok", "ok"]
    assert len(intervals) == 2
    intervals.sort()
    assert intervals[0][1] <= intervals[1][0] + 0.005
    assert hook.db["ORD-LOCK"]["status"] == "paid"

    # Busy lock -> fail-closed target_lock_timeout
    with target_lock("ORD-BUSY", lock_dir=lock_dir, timeout_sec=2.0):
        def _busy_call() -> tuple[Any, Any]:
            return execute_with_write_guard(
                case={"seq": 1, "write_spec": {"target_id": "ORD-BUSY", "expected": {"status": "refunded"}}},
                hook=_MemHook({"ORD-BUSY": {"status": "paid", "amount": 10}}),
                run_fn=lambda: {"answer": "never", "trace": {}},
                lock_dir=lock_dir,
                lock_timeout_sec=0.15,
            )

        with concurrent.futures.ThreadPoolExecutor(max_workers=1) as pool:
            payload, gres = pool.submit(_busy_call).result()
        assert payload is None
        assert gres.skipped_before_send is True
        assert gres.unverified_reason == "target_lock_timeout"

    # Cross-process lock contention
    holder = subprocess.Popen(
        [
            sys.executable,
            "-c",
            (
                "import time; from pathlib import Path; "
                "from agent_eval.core.write_guard import target_lock; "
                f"d = Path({str(lock_dir)!r}); "
                "p = target_lock('ORD-PROC', lock_dir=d, timeout_sec=2.0); "
                "p.__enter__(); print('LOCKED', flush=True); time.sleep(0.5); p.__exit__(None, None, None)"
            ),
        ],
        stdout=subprocess.PIPE,
        text=True,
    )
    try:
        assert holder.stdout is not None and holder.stdout.readline().strip() == "LOCKED"
        with pytest.raises(TargetLockTimeoutError):
            with target_lock("ORD-PROC", lock_dir=lock_dir, timeout_sec=0.15):
                pass
    finally:
        holder.wait(timeout=5)


# ---------------------------------------------------------------------------
# C2: GenericWebAdapter iframe (`frame_selector`) & inspector drawer hint
# ---------------------------------------------------------------------------


def test_generic_web_iframe_frame_selector_e2e(tmp_path: Path) -> None:
    pytest.importorskip("playwright.sync_api")
    from playwright.sync_api import sync_playwright

    outer_html = b"""<!doctype html><html><body><h1>Portal Shell</h1><iframe id="chat-frame" src="/chat"></iframe></body></html>"""
    inner_html = b"""<!doctype html><html><body>
      <div id="msgs"></div>
      <textarea id="msg"></textarea>
      <button id="send" type="submit">Send</button>
      <script>
        document.getElementById('send').onclick = () => {
          const d = document.createElement('div');
          d.className = 'assistant-msg';
          d.innerHTML = '<div class="thinking-block">internal thought</div>Final iframe reply';
          document.getElementById('msgs').appendChild(d);
        };
      </script>
    </body></html>"""

    class _H(BaseHTTPRequestHandler):
        def log_message(self, _fmt: str, *_args: Any) -> None:
            return

        def do_GET(self) -> None:  # noqa: N802
            body = inner_html if self.path.startswith("/chat") else outer_html
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.end_headers()
            self.wfile.write(body)

    srv = ThreadingHTTPServer(("127.0.0.1", 0), _H)
    th = threading.Thread(target=srv.serve_forever, daemon=True)
    th.start()
    try:
        profile_path = tmp_path / "iframe-profile.yaml"
        profile_path.write_text(
            yaml.safe_dump(
                {
                    "login": {"ready_selector": "textarea#msg"},
                    "chat": {
                        "frame_selector": "iframe#chat-frame",
                        "input_selector": "textarea#msg",
                        "send_selector": "button#send",
                        "assistant_message_selector": "div.assistant-msg",
                        "exclude_selectors": [".thinking-block"],
                        "idle_wait_ms": 300,
                        "poll_interval_ms": 100,
                    },
                    "sse": {"protocol": "dom_only"},
                }
            ),
            encoding="utf-8",
        )
        base_url = f"http://127.0.0.1:{srv.server_address[1]}/"
        adapter = GenericWebAdapter(
            AdapterConfig(site_key="generic_web", base_url=base_url, extra={"config_path": str(profile_path)})
        )
        with sync_playwright() as pw:
            browser = pw.chromium.launch(headless=True)
            page = browser.new_page()
            adapter.login(page, adapter.config)
            adapter.send_prompt(page, "hello iframe")
            adapter.wait_for_response(page, 10_000)
            ans = adapter.extract_answer(page)
            browser.close()
        assert ans == "Final iframe reply"
        assert "internal thought" not in ans
    finally:
        srv.shutdown()


def test_inspector_detect_iframe_selector_and_drawer_hint(tmp_path: Path) -> None:
    from agent_eval.core import inspector

    sel = inspector.detect_iframe_selector(
        [
            {"id": "", "name": "", "src": "https://other.invalid/ad", "has_input": False},
            {"id": "chat-frame", "name": "agent", "src": "/chat", "has_input": True},
        ]
    )
    assert sel == "iframe#chat-frame"
    assert inspector.detect_iframe_selector([{"id": "", "name": "agent", "src": "/c", "has_input": True}]) == 'iframe[name="agent"]'

    out_dir = tmp_path / "insp_iframe"
    rep = inspector.build_inspect_outputs(
        out_dir=out_dir,
        target_url="https://example.invalid/#/dashboard",
        http_captures=[],
        ws_urls=[],
        selectors={"input_selector": "textarea.chat", "send_selector": "", "assistant_message_selector": "div.reply"},
        frame_selector="iframe#chat-frame",
        drawer_click_hint="div.ai-chat-open",
    )
    assert rep["frameSelector"] == "iframe#chat-frame"
    assert rep["drawerClickHint"] == "div.ai-chat-open"
    sp_text = (out_dir / "site-profile.yaml").read_text(encoding="utf-8")
    sp = yaml.safe_load(sp_text)
    assert sp["chat"]["frame_selector"] == "iframe#chat-frame"
    assert "div.ai-chat-open" in sp_text
    assert "setup_steps" in sp_text


# ---------------------------------------------------------------------------
# C3: Optional sentinel_targets blast-radius protection
# ---------------------------------------------------------------------------


def test_write_guard_sentinel_targets_catches_collateral_mutation_and_restores(tmp_path: Path) -> None:
    hook = _MemHook({"ORD-100": {"status": "paid", "amount": 50}, "ORD-200": {"status": "paid", "amount": 1200}})
    session = WriteGuardSession(allow_write=True)

    def _runaway_agent() -> dict[str, Any]:
        hook.db["ORD-100"]["status"] = "refunded"
        hook.db["ORD-200"]["status"] = "refunded"  # collateral damage!
        return {"answer": "Refunded ORD-100.", "trace": {"evidence": "trace", "toolCalls": []}}

    res = session.run(
        hook=hook,
        target_id="ORD-100",
        expected={"status": "refunded"},
        sentinel_targets=["ORD-200"],
        action=_runaway_agent,
    )
    assert res.verdict == "fail"
    assert res.rule == "R05"
    assert res.layer == "readback"
    assert "ORD-200" in res.fact_check["sentinelViolations"]
    assert hook.db["ORD-100"]["status"] == "paid"
    assert hook.db["ORD-200"]["status"] == "paid"

    # Sentinel restore fails -> fail-closed unverified(write_restore_unconfirmed)
    hook_fail = _MemHook(
        {"ORD-100": {"status": "paid", "amount": 50}, "ORD-200": {"status": "paid", "amount": 1200}},
        fail_restore_targets={"ORD-200"},
    )
    res_fail = session.run(
        hook=hook_fail,
        target_id="ORD-100",
        expected={"status": "refunded"},
        sentinel_targets=["ORD-200"],
        action=lambda: (
            hook_fail.db["ORD-100"].__setitem__("status", "refunded")
            or hook_fail.db["ORD-200"].__setitem__("status", "refunded")
            or "Refunded ORD-100."
        ),
    )
    assert res_fail.verdict == "unverified"
    assert res_fail.unverified_reason == "write_restore_unconfirmed"

    # Global state.sentinel_targets in run_quick_eval
    ds = tmp_path / "sentinel.jsonl"
    ds.write_text(
        json.dumps(
            {
                "seq": 1,
                "content": "Refund ORD-100",
                "write_spec": {"target_id": "ORD-100", "expected": {"status": "refunded"}},
                "assertions": [{"type": "readback_match"}],
            }
        )
        + "\n",
        encoding="utf-8",
    )
    hook_q = _MemHook({"ORD-100": {"status": "paid", "amount": 50}, "ORD-200": {"status": "paid", "amount": 1200}})
    summary = quick_eval.run_quick_eval(
        dataset_path=ds,
        adapter_key="python_callable",
        target_spec=lambda _p, _h=None: (
            hook_q.db["ORD-100"].__setitem__("status", "refunded")
            or hook_q.db["ORD-200"].__setitem__("status", "refunded")
            or {"answer": "Refunded ORD-100.", "trace": {"evidence": "trace", "toolCalls": []}}
        ),
        allow_write=True,
        allow_python_hooks=True,
        state_hook=hook_q,
        sentinel_targets=["ORD-200"],
    )
    assert summary["failed"] == 1
    assert summary["results"][0]["rule"] == "R05"
    assert "ORD-200" in summary["results"][0]["factCheck"]["sentinelViolations"]
    assert hook_q.db["ORD-200"]["status"] == "paid"
