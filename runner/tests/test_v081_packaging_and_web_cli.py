"""TDD tests for v0.8.1: unified browser quick_eval, declarative GenericWebAdapter setup_steps/baseline/trace,
builtin datasets/presets parity, executor EmptyCasesError & failed-batch cleanup, and capture thin wrapper."""

from __future__ import annotations

import json
import sqlite3
import subprocess
import sys
import types
from pathlib import Path

import pytest

RUNNER_DIR = Path(__file__).resolve().parent.parent
REPO_ROOT = RUNNER_DIR.parent
if str(RUNNER_DIR) not in sys.path:
    sys.path.insert(0, str(RUNNER_DIR))


# ---------------------------------------------------------------------------
# 1. Builtin datasets/presets resolution, byte parity, and question-key compat
# ---------------------------------------------------------------------------

def test_builtin_examples_byte_parity_with_datasets() -> None:
    """Bundled runner/examples/*.jsonl must stay byte-identical to datasets/*.jsonl."""
    pairs = [
        (REPO_ROOT / "datasets" / "demo-agent.jsonl", RUNNER_DIR / "examples" / "demo-agent.jsonl"),
        (
            REPO_ROOT / "datasets" / "web-third-party-smoke-10.jsonl",
            RUNNER_DIR / "examples" / "web-third-party-smoke-10.jsonl",
        ),
    ]
    for src, bundled in pairs:
        assert bundled.is_file(), f"missing bundled example: {bundled}"
        assert bundled.read_bytes() == src.read_bytes(), f"drift detected between {src} and {bundled}"


def test_quick_eval_resolves_builtin_datasets_presets_and_question_key(tmp_path: Path) -> None:
    from core.quick_eval import load_dataset, resolve_preset_path, run_quick_eval

    # builtin:demo and builtin:web-smoke load cleanly
    demo_cases = load_dataset("builtin:demo")
    assert len(demo_cases) == 8
    smoke_cases = load_dataset("builtin:web-smoke")
    assert len(smoke_cases) == 10

    # Unknown builtin: name or nonexistent path must fail-fast (no silent fallback)
    with pytest.raises(FileNotFoundError, match="builtin:demo"):
        load_dataset("builtin:does-not-exist")
    with pytest.raises(FileNotFoundError):
        load_dataset(str(tmp_path / "missing-dataset.jsonl"))

    # Presets map single-source to runner/adapters/presets/*.yaml
    for short_name, fname in (("nextchat", "nextchat.yaml"), ("dify", "dify.yaml"), ("open-webui", "open-webui.yaml")):
        p = resolve_preset_path(short_name)
        assert p.is_file() and p.name == fname
    with pytest.raises(FileNotFoundError, match="nextchat"):
        resolve_preset_path("unknown-preset-xyz")

    # Dataset using `question` key (like builtin:web-smoke) must NOT emit empty questions
    q_ds = tmp_path / "q_key.jsonl"
    q_ds.write_text(
        json.dumps(
            {
                "seq": 1,
                "question": "请查询当前演示集群在线率情况。",
                "assertions": [{"type": "contains", "value": "在线率"}],
            },
            ensure_ascii=False,
        )
        + "\n",
        encoding="utf-8",
    )
    summary = run_quick_eval(dataset_path=q_ds, adapter_key="mock")
    assert summary["total"] == 1
    assert summary["results"][0]["question"] == "请查询当前演示集群在线率情况。"
    assert summary["passed"] == 1

    # Regression: running with only RUNNER_DIR on sys.path (without REPO_ROOT / top-level `runner` package)
    # must still resolve presets and builtin datasets via relative fallback.
    sub_code = (
        "import sys; from pathlib import Path; "
        f"repo = Path({str(REPO_ROOT)!r}).resolve(); "
        f"runner_dir = str(Path({str(RUNNER_DIR)!r}).resolve()); "
        "sys.path[:] = [p for p in sys.path if p and Path(p).resolve() != repo]; "
        "sys.path.insert(0, runner_dir); "
        "from core.quick_eval import load_dataset, resolve_preset_path; "
        "assert resolve_preset_path('nextchat').name == 'nextchat.yaml'; "
        "assert len(load_dataset('builtin:demo')) == 8; "
        "assert len(load_dataset('builtin:web-smoke')) == 10; "
        "print('FALLBACK_OK')"
    )
    proc_fallback = subprocess.run(
        [sys.executable, "-c", sub_code],
        capture_output=True,
        text=True,
        encoding="utf-8",
        cwd=str(tmp_path),
    )
    assert proc_fallback.returncode == 0, f"fallback failed:\nSTDOUT: {proc_fallback.stdout}\nSTDERR: {proc_fallback.stderr}"
    assert "FALLBACK_OK" in proc_fallback.stdout

    # capture_nextchat_web.py standalone CLI smoke check (--help)
    proc_help = subprocess.run(
        [sys.executable, str(RUNNER_DIR / "scripts" / "capture_nextchat_web.py"), "--help"],
        capture_output=True,
        text=True,
        encoding="utf-8",
        cwd=str(tmp_path),
    )
    assert proc_help.returncode == 0, f"capture_nextchat_web.py --help failed:\n{proc_help.stderr}"


# ---------------------------------------------------------------------------
# 2. GenericWebAdapter: setup_steps (same-origin guard), baseline wait, timeout,
#    and get_last_trace() safe whitelist summary
# ---------------------------------------------------------------------------

def test_generic_web_setup_steps_same_origin_guard_and_execution() -> None:
    from adapters import AdapterConfig
    from adapters.generic_web import GenericWebAdapter

    actions: list[tuple] = []

    class _Loc:
        def __init__(self, sel: str, count: int = 1):
            self.sel = sel
            self._count = count

        def count(self) -> int:
            return self._count

        @property
        def first(self):
            return self

        def fill(self, val: str):
            actions.append(("fill", self.sel, val))

        def click(self):
            actions.append(("click", self.sel))

        def wait_for(self, state: str = "visible", timeout: int = 5000):  # noqa: ARG002
            actions.append(("wait_sel", self.sel, state))

    class _Page:
        def goto(self, url: str, wait_until: str = "domcontentloaded", timeout: int = 30000):  # noqa: ARG002
            actions.append(("goto", url))

        def locator(self, sel: str):
            return _Loc(sel, count=0 if "optional-missing" in sel else 1)

        def wait_for_timeout(self, ms: int):
            actions.append(("wait_ms", ms))

    gw = GenericWebAdapter(
        AdapterConfig(
            site_key="generic_web",
            base_url="http://127.0.0.1:3000",
            extra={
                "profile": {
                    "setup_steps": [
                        {"action": "goto", "url": "/#/settings"},
                        {"action": "fill", "selector": 'input[placeholder="m"]', "value": "-all,+{model}"},
                        {"action": "click", "selector": ".optional-missing", "optional": True},
                        {"action": "click", "selector": 'button:has-text("New Chat")'},
                        {"action": "wait", "selector": "#chat-input"},
                        {"action": "wait", "ms": 200},
                    ]
                }
            },
        )
    )
    gw.run_setup_steps(_Page(), model="deepseek-ai/DeepSeek-V4.1-Flash")
    assert ("goto", "http://127.0.0.1:3000/#/settings") in actions
    assert ("fill", 'input[placeholder="m"]', "-all,+deepseek-ai/DeepSeek-V4.1-Flash") in actions
    assert ("click", 'button:has-text("New Chat")') in actions
    assert ("wait_sel", "#chat-input", "visible") in actions
    assert ("wait_ms", 200) in actions

    # Cross-origin goto must fail-closed
    bad_gw = GenericWebAdapter(
        AdapterConfig(
            site_key="generic_web",
            base_url="http://127.0.0.1:3000",
            extra={"profile": {"setup_steps": [{"action": "goto", "url": "https://evil.example.com/phish"}]}},
        )
    )
    with pytest.raises(ValueError, match="same-origin"):
        bad_gw.run_setup_steps(_Page(), model="m")


def test_generic_web_baseline_saw_new_timeout_and_get_last_trace(monkeypatch) -> None:
    from adapters import AdapterConfig
    from adapters.generic_web import GenericWebAdapter

    now = {"t": 0.0}
    monkeypatch.setattr("adapters.generic_web.time.monotonic", lambda: now["t"])

    class _FakeReq:
        post_data = json.dumps({"model": "deepseek-ai/DeepSeek-V4.1-Flash", "messages": [{"role": "user", "content": "secret prompt"}]})
        headers = {"authorization": "Bearer sk-secret-do-not-leak"}

    class _FakeResp:
        url = "http://127.0.0.1:3000/api/openai/v1/chat/completions"
        request = _FakeReq()

        def text(self) -> str:
            return (
                'data: {"model":"deepseek-ai/DeepSeek-V4.1-Flash","choices":[{"delta":{"content":"hello "}}]}\n\n'
                'data: {"model":"deepseek-ai/DeepSeek-V4.1-Flash","choices":[{"delta":{"tool_calls":[{"id":"c1","index":0,"function":{"name":"lookup_device","arguments":"{\\"sn\\":\\"N1\\"}"}}]}}]}\n\n'
                'data: {"model":"deepseek-ai/DeepSeek-V4.1-Flash","choices":[{"delta":{"content":"world"}}]}\n\n'
                "data: [DONE]\n\n"
            )

    class _MsgLoc:
        def __init__(self, msgs: list[str]):
            self._msgs = msgs

        def count(self) -> int:
            return len(self._msgs)

        def nth(self, i: int):
            txt = self._msgs[i]

            class _Item:
                def inner_text(self_i, timeout: int = 1500):  # noqa: ARG002
                    return txt

            return _Item()

    class _InputLoc:
        def __init__(self):
            self.filled: list[str] = []

        def count(self) -> int:
            return 1

        @property
        def first(self):
            return self

        def wait_for(self, state: str = "visible", timeout: int = 10000):  # noqa: ARG002
            return None

        def fill(self, text: str):
            self.filled.append(text)

        def press(self, key: str):  # noqa: ARG002
            return None

        def click(self):
            return None

    class _Page:
        def __init__(self, msgs: list[str]):
            self.msgs = msgs
            self.handlers = []
            self.inp = _InputLoc()

        def on(self, _ev, fn):
            self.handlers.append(fn)

        def remove_listener(self, _ev, fn):
            if fn in self.handlers:
                self.handlers.remove(fn)

        def locator(self, sel: str):
            if sel == ".msg":
                return _MsgLoc(self.msgs)
            if sel == "#inp":
                return self.inp
            return _MsgLoc([])

        def wait_for_timeout(self, ms: int):
            now["t"] += ms / 1000.0

    gw = GenericWebAdapter(
        AdapterConfig(
            site_key="generic_web",
            base_url="http://127.0.0.1:3000",
            extra={
                "profile": {
                    "controls": {"new_chat_selector": ""},
                    "chat": {
                        "input_selector": "#inp",
                        "send_selector": "",
                        "assistant_message_selector": ".msg",
                        "idle_wait_ms": 600,
                        "poll_interval_ms": 200,
                    },
                    "sse": {"url_pattern": "/api/openai/v1/chat/completions"},
                }
            },
        )
    )

    # Case A: old welcome text never changes -> must raise TimeoutError (never pass with stale text)
    stale_page = _Page(["Hello! Welcome."])
    gw.attach_response_listener(stale_page)
    gw.send_prompt(stale_page, "q1")
    with pytest.raises(TimeoutError, match="timeout_waiting_for_stable_dom_answer"):
        gw.wait_for_response(stale_page, timeout_ms=1000)

    # Case B: new message appears + SSE captured -> wait succeeds & get_last_trace caches safe summary
    now["t"] = 0.0
    ok_page = _Page(["Hello! Welcome."])
    gw.attach_response_listener(ok_page)
    gw.send_prompt(ok_page, "q2")
    ok_page.msgs.append("hello world")
    for h in ok_page.handlers:
        h(_FakeResp())
    gw.wait_for_response(ok_page, timeout_ms=5000)
    tr1 = gw.get_last_trace()
    tr2 = gw.get_last_trace()  # repeated read must return cached trace, not empty
    assert tr1 == tr2
    assert tr1["sseDeltaCount"] == 2
    assert tr1["sseReadErrors"] == 0
    assert tr1["requestedModels"] == ["deepseek-ai/DeepSeek-V4.1-Flash"]
    assert tr1["sseModels"] == ["deepseek-ai/DeepSeek-V4.1-Flash"]
    assert any(tc["name"] == "lookup_device" for tc in tr1["toolCalls"])
    dumped = json.dumps(tr1, ensure_ascii=False)
    assert "sk-secret-do-not-leak" not in dumped
    assert "secret prompt" not in dumped


# ---------------------------------------------------------------------------
# 3. quick_eval browser integration & missing-playwright friendly error
# ---------------------------------------------------------------------------

def test_quick_eval_browser_adapter_single_session_and_timeout_blocked(monkeypatch, tmp_path: Path) -> None:
    from core.quick_eval import run_quick_eval

    lifecycle = {"launch": 0, "new_context": 0, "close_ctx": 0, "close_browser": 0}
    seen_pages: list[object] = []

    class _FakePage:
        def __init__(self):
            self.handlers = []
            self.msgs = ["Welcome"]
            self.turn = 0

        def on(self, _ev, fn):
            self.handlers.append(fn)

        def remove_listener(self, _ev, fn):
            if fn in self.handlers:
                self.handlers.remove(fn)

        def goto(self, _url, **_kw):
            return None

        def wait_for_timeout(self, _ms: int):
            return None

        def locator(self, sel: str):
            page_ref = self

            class _L:
                def count(self_l):
                    if sel == "#inp":
                        return 1
                    if sel == ".msg":
                        return len(page_ref.msgs)
                    return 0

                @property
                def first(self_l):
                    return self_l

                def nth(self_l, i: int):
                    txt = page_ref.msgs[i]

                    class _I:
                        def inner_text(self_i, timeout: int = 1500):  # noqa: ARG002
                            return txt

                    return _I()

                def is_visible(self_l):
                    return True

                def wait_for(self_l, **_kw):
                    return None

                def fill(self_l, prompt: str):
                    seen_pages.append(page_ref)
                    page_ref.turn += 1
                    if page_ref.turn == 1:
                        page_ref.msgs.append("TCP 第二次握手由服务端发送 SYN 和 ACK。")

                def press(self_l, _k: str):
                    return None

            return _L()

    class _FakeCtx:
        def new_page(self):
            return _FakePage()

        def close(self):
            lifecycle["close_ctx"] += 1

    class _FakeBrowser:
        def new_context(self, **kwargs):
            lifecycle["new_context"] += 1
            assert kwargs.get("storage_state") == str(state_file)
            return _FakeCtx()

        def close(self):
            lifecycle["close_browser"] += 1

    class _FakePw:
        class chromium:
            @staticmethod
            def launch(**_kw):
                lifecycle["launch"] += 1
                return _FakeBrowser()

        def __enter__(self):
            return self

        def __exit__(self, *_a):
            return False

    fake_sync = types.ModuleType("playwright.sync_api")
    fake_sync.sync_playwright = lambda: _FakePw()
    fake_pkg = types.ModuleType("playwright")
    fake_pkg.sync_api = fake_sync
    monkeypatch.setitem(sys.modules, "playwright", fake_pkg)
    monkeypatch.setitem(sys.modules, "playwright.sync_api", fake_sync)

    state_file = tmp_path / "state.json"
    state_file.write_text('{"cookies":[],"origins":[]}', encoding="utf-8")
    preset_file = tmp_path / "p.yaml"
    preset_file.write_text(
        json.dumps(
            {
                "login": {"ready_selector": "#inp"},
                "controls": {"new_chat_selector": ""},
                "chat": {
                    "input_selector": "#inp",
                    "send_selector": "",
                    "assistant_message_selector": ".msg",
                    "idle_wait_ms": 100,
                    "poll_interval_ms": 50,
                },
                "sse": {"url_pattern": "/api/chat"},
            }
        ),
        encoding="utf-8",
    )
    ds = tmp_path / "two.jsonl"
    ds.write_text(
        "\n".join(
            [
                json.dumps({"seq": 1, "question": "q1", "assertions": [{"type": "contains", "value": "SYN"}]}, ensure_ascii=False),
                json.dumps({"seq": 2, "question": "q2_will_timeout", "assertions": [{"type": "contains", "value": "anything"}]}, ensure_ascii=False),
            ]
        )
        + "\n",
        encoding="utf-8",
    )
    out_html = tmp_path / "web-report.html"
    summary = run_quick_eval(
        dataset_path=ds,
        adapter_key="generic_web",
        base_url="http://127.0.0.1:3000",
        preset=str(preset_file),
        storage_state_path=str(state_file),
        timeout_sec=1,
        out_html=out_html,
    )
    assert lifecycle == {"launch": 1, "new_context": 1, "close_ctx": 1, "close_browser": 1}
    assert len(seen_pages) == 2 and seen_pages[0] is seen_pages[1]
    assert summary["results"][0]["verdict"] == "pass"
    assert summary["results"][1]["verdict"] == "blocked_by_env"
    assert out_html.is_file() and out_html.stat().st_size > 1000


def test_quick_eval_missing_playwright_returns_actionable_hint(monkeypatch, tmp_path: Path) -> None:
    import builtins
    import runner.run as run_mod

    real_import = builtins.__import__

    def _block_pw(name, *args, **kwargs):
        if name == "playwright" or name.startswith("playwright."):
            raise ImportError("No module named 'playwright'")
        return real_import(name, *args, **kwargs)

    monkeypatch.setattr(builtins, "__import__", _block_pw)
    monkeypatch.setattr(
        sys,
        "argv",
        [
            "agent-eval",
            "eval",
            "--dataset",
            "builtin:web-smoke",
            "--adapter",
            "generic_web",
            "--preset",
            "nextchat",
            "--base-url",
            "http://127.0.0.1:3000",
            "--out-json",
            str(tmp_path / "x.json"),
        ],
    )
    rc = run_mod.main()
    assert rc == 2


# ---------------------------------------------------------------------------
# 4. executor.py EmptyCasesError (exit 2), resume-empty (exit 0), and
#    exception cleanup marking batches.status='failed' + re-raising
# ---------------------------------------------------------------------------

def test_executor_empty_cases_fail_fast_resume_empty_and_failed_status(monkeypatch, tmp_path: Path) -> None:
    from core.db import open_db
    import core.executor as ex_mod

    # 1. Empty cases DB -> EmptyCasesError, NO browser launch, NO batches row
    empty_db = tmp_path / "empty.db"
    conn = open_db(str(empty_db))
    conn.close()
    pw_called = {"n": 0}
    monkeypatch.setattr(ex_mod, "create_adapter", lambda cfg: types.SimpleNamespace(
        config=cfg, requires_browser=True, sse_url_pattern=lambda: "/api/chat"
    ))
    with pytest.raises(ex_mod.EmptyCasesError):
        ex_mod.execute_batch(batch_id="b-empty", db_path=str(empty_db), shots_dir=str(tmp_path / "s1"))
    conn = sqlite3.connect(str(empty_db))
    assert conn.execute("SELECT COUNT(*) FROM batches").fetchone()[0] == 0
    conn.close()
    assert pw_called["n"] == 0

    # CLI exit code for empty DB must be 2 with actionable guidance
    proc = subprocess.run(
        [sys.executable, str(RUNNER_DIR / "run.py"), "run", "--batch-id", "b-cli-empty", "--db", str(empty_db)],
        capture_output=True,
        text=True,
        encoding="utf-8",
        cwd=str(REPO_ROOT),
    )
    assert proc.returncode == 2
    assert "agent-eval eval" in proc.stderr

    # 2. Resume when all cases already completed -> exit 0 without launching browser
    done_db = tmp_path / "done.db"
    conn = open_db(str(done_db))
    conn.execute("INSERT INTO cases (seq, content, risk_level, evidence_mode, write_spec, status, active) VALUES (1, 'q', 'Q', 'none', '', 'pending', 1)")
    conn.execute("INSERT INTO batches (id, status, meta_json) VALUES ('b-done', 'running', '{}')")
    conn.execute("INSERT INTO runs (batch_id, seq, status, answer, answer_sec) VALUES ('b-done', 1, 'completed', 'ok', 0.5)")
    conn.commit()
    conn.close()
    res_resume = ex_mod.execute_batch(batch_id="b-done", db_path=str(done_db), shots_dir=str(tmp_path / "s2"), resume=True)
    assert res_resume["status"] == "completed"

    # 3. Unhandled exception during browser phase -> batches.status='failed', progress_file='failed', and re-raises
    fail_db = tmp_path / "fail.db"
    conn = open_db(str(fail_db))
    conn.execute("INSERT INTO cases (seq, content, risk_level, evidence_mode, write_spec, status, active) VALUES (1, 'q', 'Q', 'none', '', 'pending', 1)")
    conn.commit()
    conn.close()
    prog_file = tmp_path / "progress.json"

    class _BoomPw:
        class chromium:
            @staticmethod
            def launch(**_kw):
                raise RuntimeError("simulated chromium crash")

        def __enter__(self):
            return self

        def __exit__(self, *_a):
            return False

    fake_sync = types.ModuleType("playwright.sync_api")
    fake_sync.sync_playwright = lambda: _BoomPw()
    fake_pkg = types.ModuleType("playwright")
    fake_pkg.sync_api = fake_sync
    monkeypatch.setitem(sys.modules, "playwright", fake_pkg)
    monkeypatch.setitem(sys.modules, "playwright.sync_api", fake_sync)

    with pytest.raises(RuntimeError, match="simulated chromium crash"):
        ex_mod.execute_batch(
            batch_id="b-boom",
            db_path=str(fail_db),
            shots_dir=str(tmp_path / "s3"),
            progress_file=str(prog_file),
        )
    conn = sqlite3.connect(str(fail_db))
    row = conn.execute("SELECT status, finished_at FROM batches WHERE id='b-boom'").fetchone()
    conn.close()
    assert row[0] == "failed" and row[1] != ""
    assert json.loads(prog_file.read_text(encoding="utf-8"))["status"] == "failed"
