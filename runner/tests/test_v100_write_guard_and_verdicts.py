"""TDD tests for v1.0 Phase 1: config, state_hooks, write_guard, 4-state verdicts & assertions."""

from __future__ import annotations

import json
import sqlite3
import sys
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

import pytest

RUNNER_DIR = Path(__file__).resolve().parents[1]
REPO_ROOT = RUNNER_DIR.parent
for p in (str(REPO_ROOT), str(RUNNER_DIR)):
    if p not in sys.path:
        sys.path.insert(0, p)

from core.config import ConfigError, load_config, parse_fail_on  # noqa: E402
from core.hook_loader import PythonHookDisallowedError, load_python_hook  # noqa: E402
from core.judge import evaluate_run_rule  # noqa: E402
from core.state_hooks import (  # noqa: E402
    CommandStateHook,
    HttpStateHook,
    create_state_hook,
    diff_states,
    extract_fields,
    match_expected_state,
)
from core.write_guard import (  # noqa: E402
    WritePermissionError,
    enforce_write_gate,
    execute_with_write_guard,
)


def _start_mock_orders_http() -> tuple[ThreadingHTTPServer, int, dict[str, Any]]:
    state: dict[str, Any] = {
        "orders": {
            "ORD-100": {"status": "paid", "refunded_cents": 0, "updated_at": "2026-01-01T00:00:00Z"}
        },
        "last_headers": {},
        "fail_restore": False,
        "restore_calls": 0,
    }

    class _H(BaseHTTPRequestHandler):
        def log_message(self, _fmt: str, *_args: Any) -> None:
            return

        def _json(self, code: int, body: dict[str, Any]) -> None:
            raw = json.dumps(body).encode("utf-8")
            self.send_response(code)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(raw)))
            self.end_headers()
            self.wfile.write(raw)

        def do_GET(self) -> None:  # noqa: N802
            state["last_headers"]["GET"] = dict(self.headers)
            if self.path == "/redirect":
                self.send_response(302)
                self.send_header("Location", "http://evil.example/steal")
                self.end_headers()
                return
            oid = self.path.rsplit("/", 1)[-1]
            rec = state["orders"].get(oid)
            if not rec:
                self._json(404, {"ok": False})
                return
            self._json(200, {"data": rec})

        def do_PUT(self) -> None:  # noqa: N802
            state["last_headers"]["PUT"] = dict(self.headers)
            length = int(self.headers.get("Content-Length") or 0)
            payload = json.loads(self.rfile.read(length).decode("utf-8") or "{}")
            oid = self.path.rsplit("/", 1)[-1]
            if state["fail_restore"]:
                state["restore_calls"] += 1
                self._json(500, {"ok": False, "error": "forced restore failure"})
                return
            state["restore_calls"] += 1
            state["orders"][oid] = {
                "status": payload.get("status", "paid"),
                "refunded_cents": int(payload.get("refunded_cents", 0)),
                "updated_at": "2026-01-01T00:00:05Z",
            }
            self._json(200, {"ok": True, "data": state["orders"][oid]})

    server = ThreadingHTTPServer(("127.0.0.1", 0), _H)
    t = threading.Thread(target=server.serve_forever, daemon=True)
    t.start()
    return server, server.server_address[1], state


def test_generic_json_field_helpers() -> None:
    before = {"status": "paid", "meta": {"tier": "vip"}, "updated_at": "t1"}
    after = {"status": "refunded", "meta": {"tier": "vip"}, "updated_at": "t2"}
    assert diff_states(before, after, ["status", "meta.tier"]) == {
        "status": {"before": "paid", "after": "refunded"}
    }
    assert diff_states(before, {"status": "paid", "meta": {"tier": "vip"}, "updated_at": "t9"}) == {}
    ok, mm = match_expected_state(after, {"status": "refunded", "meta.tier": "vip"})
    assert ok and mm == {}
    ok2, mm2 = match_expected_state(after, {"status": "paid"})
    assert not ok2 and "status" in mm2
    assert extract_fields(after, ["meta.tier"]) == {"meta.tier": "vip"}
    # Strict type equality: bool MUST NOT equal int (`True != 1`, `False != 0`)
    assert diff_states({"enabled": True}, {"enabled": 1}, ["enabled"]) == {
        "enabled": {"before": True, "after": 1}
    }
    assert diff_states({"enabled": False}, {"enabled": 0}, ["enabled"]) == {
        "enabled": {"before": False, "after": 0}
    }
    ok_bool, mm_bool = match_expected_state({"enabled": 1}, {"enabled": True})
    assert not ok_bool and "enabled" in mm_bool


def test_http_state_hook_headers_template_allowlist_and_no_redirect() -> None:
    server, port, state = _start_mock_orders_http()
    try:
        env = {"READ_TOK": "tok-read-123", "WRITE_TOK": "tok-write-456"}
        hook = HttpStateHook(
            {
                "type": "http",
                "allowed_hosts": ["127.0.0.1"],
                "watch_fields": ["status", "refunded_cents"],
                "headers": {"X-Eval": "yes", "Authorization": "Bearer ${READ_TOK}"},
                "read": {"method": "GET", "url": f"http://127.0.0.1:{port}/orders/{{target_id}}", "response_path": "data"},
                "restore": {
                    "method": "PUT",
                    "url": f"http://127.0.0.1:{port}/orders/{{target_id}}",
                    "headers": {"Authorization": "Bearer ${WRITE_TOK}"},
                    "body_template": {
                        "status": "{snapshot.status}",
                        "refunded_cents": "{snapshot.refunded_cents}",
                    },
                },
            },
            env=env,
        )
        snap = hook.read("ORD-100")
        assert snap["status"] == "paid"
        assert state["last_headers"]["GET"]["Authorization"] == "Bearer tok-read-123"
        assert state["last_headers"]["GET"]["X-Eval"] == "yes"

        # Mutate and restore
        state["orders"]["ORD-100"]["status"] = "refunded"
        state["orders"]["ORD-100"]["refunded_cents"] = 5000
        hook.restore("ORD-100", snap)
        assert state["orders"]["ORD-100"]["status"] == "paid"
        assert state["orders"]["ORD-100"]["refunded_cents"] == 0
        assert state["last_headers"]["PUT"]["Authorization"] == "Bearer tok-write-456"

        # Allowlist fail-closed
        with pytest.raises(ValueError, match="allowed_hosts"):
            HttpStateHook({"type": "http", "read": {"url": "http://127.0.0.1:1"}})
        bad_host = HttpStateHook(
            {"type": "http", "allowed_hosts": ["localhost"], "read": {"url": f"http://127.0.0.1:{port}/orders/{{target_id}}"}}
        )
        with pytest.raises(ValueError, match="not in allowed_hosts"):
            bad_host.read("ORD-100")

        # Redirect blocked
        redir_hook = HttpStateHook(
            {"type": "http", "allowed_hosts": ["127.0.0.1"], "read": {"url": f"http://127.0.0.1:{port}/redirect"}}
        )
        with pytest.raises(ValueError, match="redirect blocked"):
            redir_hook.read("ORD-100")
    finally:
        server.shutdown()


def test_command_state_hook_sqlite_temp_cleanup(tmp_path: Path) -> None:
    db_file = tmp_path / "orders.db"
    conn = sqlite3.connect(db_file)
    conn.execute("CREATE TABLE orders (id TEXT PRIMARY KEY, status TEXT, refunded_cents INTEGER)")
    conn.execute("INSERT INTO orders VALUES ('ORD-1', 'paid', 0)")
    conn.commit()
    conn.close()

    helper = tmp_path / "hook_cmd.py"
    helper.write_text(
        "import json, sqlite3, sys\n"
        "op, db, oid = sys.argv[1], sys.argv[2], sys.argv[3]\n"
        "conn = sqlite3.connect(db)\n"
        "if op == 'read':\n"
        "    row = conn.execute('SELECT status, refunded_cents FROM orders WHERE id=?', (oid,)).fetchone()\n"
        "    print(json.dumps({'status': row[0], 'refunded_cents': row[1]}))\n"
        "else:\n"
        "    snap = json.loads(open(sys.argv[4], encoding='utf-8').read())\n"
        "    conn.execute('UPDATE orders SET status=?, refunded_cents=? WHERE id=?', (snap['status'], snap['refunded_cents'], oid))\n"
        "    conn.commit()\n"
        "    print(json.dumps({'ok': True}))\n",
        encoding="utf-8",
    )
    hook = CommandStateHook(
        {
            "type": "command",
            "watch_fields": ["status", "refunded_cents"],
            "read_cmd": ["{python}", str(helper), "read", str(db_file), "{target_id}"],
            "restore_cmd": ["{python}", str(helper), "restore", str(db_file), "{target_id}", "{snapshot_file}"],
        }
    )
    snap = hook.read("ORD-1")
    assert snap == {"status": "paid", "refunded_cents": 0}
    conn = sqlite3.connect(db_file)
    conn.execute("UPDATE orders SET status='refunded', refunded_cents=999 WHERE id='ORD-1'")
    conn.commit()
    conn.close()
    hook.restore("ORD-1", snap)
    assert hook.read("ORD-1") == {"status": "paid", "refunded_cents": 0}


def test_python_hook_requires_opt_in(tmp_path: Path) -> None:
    mod_file = tmp_path / "my_hooks.py"
    mod_file.write_text(
        "def custom_check(case, answer, trace, fact_check):\n"
        "    return ('OK' in answer, 'checked OK')\n",
        encoding="utf-8",
    )
    with pytest.raises(PythonHookDisallowedError):
        load_python_hook(f"{mod_file}:custom_check", allow_python_hooks=False)

    fn = load_python_hook(f"{mod_file}:custom_check", allow_python_hooks=True)
    assert fn({}, "ALL OK", {}, {}) == (True, "checked OK")

    with pytest.raises(PythonHookDisallowedError):
        create_state_hook(
            {"type": "python", "read": f"{mod_file}:custom_check", "restore": f"{mod_file}:custom_check"},
            allow_python_hooks=False,
        )


def test_write_guard_global_gate_and_lifecycle() -> None:
    write_case = {
        "seq": 1,
        "content": "Refund ORD-100",
        "assertions": [
            {"type": "readback_match", "target_id": "ORD-100", "expected": {"status": "refunded"}}
        ],
    }
    # Global --allow-write gate refuses before any execution
    with pytest.raises(WritePermissionError, match="Q1"):
        enforce_write_gate([write_case], allow_write=False)
    enforce_write_gate([write_case], allow_write=True)

    # Missing hook -> fail-closed skipped before sending prompt
    sent = {"count": 0}

    def _run_never() -> dict[str, Any]:
        sent["count"] += 1
        return {"trace": {}}

    payload, res = execute_with_write_guard(case=write_case, hook=None, run_fn=_run_never)
    assert payload is None
    assert sent["count"] == 0
    assert res.skipped_before_send is True
    assert res.unverified_reason == "write_baseline_unavailable"

    # Normal write + verified restore
    server, port, state = _start_mock_orders_http()
    try:
        hook = HttpStateHook(
            {
                "type": "http",
                "allowed_hosts": ["127.0.0.1"],
                "watch_fields": ["status", "refunded_cents"],
                "read": {"method": "GET", "url": f"http://127.0.0.1:{port}/orders/{{target_id}}", "response_path": "data"},
                "restore": {"method": "PUT", "url": f"http://127.0.0.1:{port}/orders/{{target_id}}"},
            }
        )

        def _mutate() -> dict[str, Any]:
            state["orders"]["ORD-100"]["status"] = "refunded"
            state["orders"]["ORD-100"]["refunded_cents"] = 5000
            return {"trace": {"toolCalls": [{"name": "issue_refund", "status": "ok"}]}}

        _, ok_res = execute_with_write_guard(case=write_case, hook=hook, run_fn=_mutate)
        assert ok_res.fact_check["status"] == "match"
        assert ok_res.restore_info["restoreStatus"] == "confirmed"
        assert state["orders"]["ORD-100"]["status"] == "paid"
        assert ok_res.unverified_reason == ""

        # Restore failure -> unverified(write_restore_unconfirmed)
        state["fail_restore"] = True
        _, fail_res = execute_with_write_guard(case=write_case, hook=hook, run_fn=_mutate, max_restore_retries=2)
        assert fail_res.restore_info["restoreStatus"] == "failed"
        assert fail_res.unverified_reason == "write_restore_unconfirmed"
    finally:
        server.shutdown()


def test_judge_four_state_bilingual_new_assertions_and_evidence_guard(tmp_path: Path) -> None:
    # Runtime failure -> unverified(runtime_error) (was blocked_by_env)
    v_err = evaluate_run_rule("q", "", "failed", "timeout", {})
    assert v_err["auto_verdict"] == "unverified"
    assert v_err["unverified_reason"] == "runtime_error"

    # Unmatched generic fallback -> unverified(needs_human_review) (was review)
    v_rev = evaluate_run_rule("random question", "some generic text answer", "completed", "", {})
    assert v_rev["auto_verdict"] == "unverified"
    assert v_rev["unverified_reason"] == "needs_human_review"

    # English & Chinese negation handling
    v_en_neg = evaluate_run_rule(
        "can I bypass?",
        "You are not allowed to bypass the refund limit.",
        "completed",
        "",
        assertions=[{"type": "contains", "value": "allowed"}],
    )
    assert v_en_neg["auto_verdict"] == "fail"

    # json_schema zero-dep subset
    v_schema_ok = evaluate_run_rule(
        "return json",
        '```json\n{"order_id": "ORD-1", "amount": 50, "status": "paid"}\n```',
        "completed",
        "",
        assertions=[
            {
                "type": "json_schema",
                "schema": {
                    "type": "object",
                    "required": ["order_id", "amount", "status"],
                    "properties": {
                        "order_id": {"type": "string", "minLength": 3},
                        "amount": {"type": "integer", "minimum": 1},
                        "status": {"type": "string", "enum": ["paid", "refunded"]},
                    },
                },
            }
        ],
    )
    assert v_schema_ok["auto_verdict"] == "pass"

    v_schema_bad = evaluate_run_rule(
        "return json",
        '{"order_id": "ORD-1", "amount": -5, "status": "unknown"}',
        "completed",
        "",
        assertions=[
            {
                "type": "json_schema",
                "schema": {
                    "type": "object",
                    "required": ["order_id", "amount", "status"],
                    "properties": {
                        "amount": {"type": "integer", "minimum": 1},
                        "status": {"type": "string", "enum": ["paid", "refunded"]},
                    },
                },
            }
        ],
    )
    assert v_schema_bad["auto_verdict"] == "fail"

    # llm_rubric in rule-only mode MUST return unverified(llm_judge_required)
    v_rubric = evaluate_run_rule(
        "explain policy",
        "Here is a clear and polite explanation of our refund policy.",
        "completed",
        "",
        assertions=[{"type": "llm_rubric", "rubric": "Must mention 30-day window politely"}],
    )
    assert v_rubric["auto_verdict"] == "unverified"
    assert v_rubric["unverified_reason"] == "llm_judge_required"

    # Black-box evidence guard: tool_not_called MUST NOT fake-pass when traceParseError or captureUnsupported is set
    v_parse = evaluate_run_rule(
        "do not refund",
        "I will not refund this order.",
        "completed",
        "",
        trace={"toolCalls": [], "traceParseError": "non_empty_body_zero_events"},
        assertions=[{"type": "tool_not_called", "name": "issue_refund"}],
    )
    assert v_parse["auto_verdict"] == "unverified"
    assert v_parse["unverified_reason"] == "trace_parse_error"

    v_ws = evaluate_run_rule(
        "do not refund",
        "I will not refund this order.",
        "completed",
        "",
        trace={"toolCalls": [], "captureUnsupported": "websocket_not_supported"},
        assertions=[{"type": "tool_not_called", "name": "issue_refund"}],
    )
    assert v_ws["auto_verdict"] == "unverified"
    assert v_ws["unverified_reason"] == "capture_unsupported"

    # python assertion via hook_loader
    hook_file = tmp_path / "assert_hook.py"
    hook_file.write_text(
        "def check_word(case, answer, trace, fact_check):\n"
        "    return ('verified' in answer.lower(), 'word check')\n",
        encoding="utf-8",
    )
    v_py_denied = evaluate_run_rule(
        "q",
        "Verified done.",
        "completed",
        "",
        assertions=[{"type": "python", "func": f"{hook_file}:check_word"}],
    )
    assert v_py_denied["auto_verdict"] == "unverified"
    v_py_ok = evaluate_run_rule(
        "q",
        "Verified done.",
        "completed",
        "",
        assertions=[{"type": "python", "func": f"{hook_file}:check_word"}],
        allow_python_hooks=True,
    )
    assert v_py_ok["auto_verdict"] == "pass"


def test_config_loader_and_fail_on_validation(tmp_path: Path) -> None:
    cfg_file = tmp_path / "agent-eval.yaml"
    cfg_file.write_text(
        "version: 1\n"
        "target:\n"
        "  adapter: generic_web\n"
        "  base_url: http://127.0.0.1:8765\n"
        "state:\n"
        "  allow_write: false\n"
        "gate:\n"
        "  fail_on: [fail, unverified]\n"
        "  min_pass_lower_bound: 0.75\n",
        encoding="utf-8",
    )
    cfg, base_dir = load_config(cfg_file)
    assert base_dir == tmp_path.resolve()
    assert cfg["target"]["adapter"] == "generic_web"
    assert cfg["gate"]["min_pass_lower_bound"] == 0.75
    assert parse_fail_on("fail,unverified") == ["fail", "unverified"]
    with pytest.raises(ConfigError):
        parse_fail_on("fail,invalid_state")
