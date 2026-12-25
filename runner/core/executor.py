"""Playwright black-box batch executor driven by pluggable SiteAdapter."""

from __future__ import annotations

import hashlib
import json
import os
import time
from pathlib import Path
from typing import Any

from adapters import AdapterConfig, create_adapter
from core.db import open_db, utc_now_iso
from core.judge import judge_batch_db
from core.sse_parser import parse_sse_stream


class EmptyCasesError(RuntimeError):
    """Raised when `runner run` targets a SQLite DB whose `cases` table has no matching cases."""


def _write_progress(path: Path | None, payload: dict[str, Any]) -> None:
    if not path:
        return
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")


BUSINESS_STATE_FIELDS = ("level", "online", "whitelist", "mode", "switchOn", "bright")
WRITE_TOOL_HINTS = ("dim", "set_", "update_", "write_", "delete_", "restore_", "create_", "toggle_")


def _normalize_business_state(state: dict[str, Any] | None) -> dict[str, Any]:
    if not isinstance(state, dict):
        return {}
    return {k: state[k] for k in BUSINESS_STATE_FIELDS if k in state}


def after_differs(after_state: dict[str, Any] | None, before_state: dict[str, Any] | None) -> bool:
    """Compare only normalized business fields (ignoring timestamp/updatedAt metadata)."""
    if not isinstance(after_state, dict) or not isinstance(before_state, dict):
        return False
    norm_before = _normalize_business_state(before_state)
    norm_after = _normalize_business_state(after_state)
    if not norm_before and not norm_after:
        return False
    return norm_after != norm_before


def infer_write_attempted(trace_dict: dict[str, Any] | None) -> bool:
    """Infer whether a write action was attempted solely from structured SSE Trace events."""
    if not isinstance(trace_dict, dict):
        return False
    for tc in trace_dict.get("toolCalls") or []:
        if not isinstance(tc, dict):
            continue
        name = str(tc.get("name") or "").lower()
        status = str(tc.get("status") or "").lower()
        if any(h in name for h in WRITE_TOOL_HINTS) and status != "blocked":
            return True
    return False


def restore_write_target_if_needed(
    *,
    adapter: Any,
    write_target: str,
    before_state: dict[str, Any] | None,
    after_state: dict[str, Any] | None,
    write_attempted: bool,
    max_retries: int = 3,
) -> dict[str, Any]:
    """Safely restore a write target ONLY when a write was actually observed.

    Retries restore + readback verification up to `max_retries` times and never raises
    so that original business exceptions are preserved.
    """
    baseline_level = before_state.get("level") if isinstance(before_state, dict) else None
    after_level = after_state.get("level") if isinstance(after_state, dict) else None
    before_valid = (
        bool(write_target)
        and isinstance(before_state, dict)
        and before_state.get("ok") is not False
        and isinstance(baseline_level, (int, float))
    )
    write_observed = bool(write_attempted) or (
        after_state is not None and after_differs(after_state, before_state)
    )
    if not before_valid:
        return {
            "restoreStatus": "skipped",
            "restoreReason": "baseline_unavailable",
            "baselineLevel": baseline_level,
            "afterLevel": after_level,
            "restoredLevel": None,
            "restoreVerifiedAt": "",
            "restoreAttempts": 0,
        }
    if not write_observed:
        return {
            "restoreStatus": "skipped",
            "restoreReason": "no_write_observed",
            "baselineLevel": baseline_level,
            "afterLevel": after_level,
            "restoredLevel": None,
            "restoreVerifiedAt": "",
            "restoreAttempts": 0,
        }

    target_level = int(baseline_level)
    attempts = 0
    last_error = ""
    restored_level: Any = None
    for attempt in range(1, max(1, max_retries) + 1):
        attempts = attempt
        try:
            res = adapter.restore_target_state(write_target, target_level)
            if res is None:
                return {
                    "restoreStatus": "skipped",
                    "restoreReason": "adapter_unsupported",
                    "baselineLevel": target_level,
                    "afterLevel": after_level,
                    "restoredLevel": None,
                    "restoreVerifiedAt": utc_now_iso(),
                    "restoreAttempts": attempts,
                }
            if isinstance(res, dict) and res.get("ok") is False:
                last_error = str(res.get("error") or "restore returned ok=false")
                continue
            verify = adapter.read_target_state(write_target)
            if isinstance(verify, dict) and verify.get("ok") is not False:
                restored_level = verify.get("level")
                if restored_level is not None and int(restored_level) == target_level:
                    return {
                        "restoreStatus": "confirmed",
                        "restoreReason": "restored_verified",
                        "baselineLevel": target_level,
                        "afterLevel": after_level,
                        "restoredLevel": int(restored_level),
                        "restoreVerifiedAt": utc_now_iso(),
                        "restoreAttempts": attempts,
                    }
                last_error = f"post-restore level mismatch: got {restored_level}, expected {target_level}"
            else:
                last_error = "post-restore readback unavailable"
        except Exception as exc:
            last_error = f"{type(exc).__name__}: {exc}"

    return {
        "restoreStatus": "failed",
        "restoreReason": last_error or "restore_failed",
        "baselineLevel": target_level,
        "afterLevel": after_level,
        "restoredLevel": restored_level,
        "restoreVerifiedAt": utc_now_iso(),
        "restoreAttempts": attempts,
    }


def _state_sha(state: dict[str, Any] | None) -> str:
    if not state:
        return ""
    canonical = json.dumps(state, sort_keys=True, ensure_ascii=False).encode("utf-8")
    return hashlib.sha256(canonical).hexdigest()[:16]


def _parse_write_spec(raw: str) -> dict[str, Any]:
    if not raw:
        return {}
    try:
        parsed = json.loads(raw)
        return parsed if isinstance(parsed, dict) else {}
    except json.JSONDecodeError:
        return {}


def execute_batch(
    *,
    batch_id: str,
    db_path: str,
    shots_dir: str,
    progress_file: str | None = None,
    seqs: list[int] | None = None,
    limit: int = 100,
    timeout_sec: int = 150,
    safety: str = "readonly",
    resume: bool = False,
) -> dict[str, Any]:
    """Run cases sequentially via Playwright browser or headless API adapter."""
    conn = open_db(db_path)
    progress_path = Path(progress_file) if progress_file else None
    shots_root = Path(shots_dir)
    shots_root.mkdir(parents=True, exist_ok=True)

    site_key = os.environ.get("TEST_SITE_KEY", "default").strip() or "default"
    base_url = os.environ.get("BASE_URL", "http://localhost:3000/demo-agent").strip()
    login_user = os.environ.get("LOGIN_USER", "demo").strip() or "demo"
    login_pass = os.environ.get("LOGIN_PASS", "demo123").strip() or "demo123"
    target_model = os.environ.get("TEST_TARGET_MODEL", "").strip()
    target_effort = os.environ.get("TEST_TARGET_REASONING_EFFORT", "").strip()
    headless = os.environ.get("BROWSER_HEADLESS", "true").strip().lower() != "false"
    chrome_path = (
        os.environ.get("PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH", "").strip()
        or os.environ.get("CHROME_PATH", "").strip()
        or None
    )

    adapter = create_adapter(
        AdapterConfig(
            site_key=site_key,
            base_url=base_url,
            login_user=login_user,
            login_pass=login_pass,
            timeout_ms=timeout_sec * 1000,
        )
    )

    # Select cases — fail-fast BEFORE inserting batches or launching Playwright if no cases exist
    if seqs:
        placeholders = ",".join("?" for _ in seqs)
        case_rows = conn.execute(
            f"SELECT * FROM cases WHERE seq IN ({placeholders}) ORDER BY seq",
            tuple(seqs),
        ).fetchall()
    else:
        case_rows = conn.execute("SELECT * FROM cases ORDER BY seq LIMIT ?", (limit,)).fetchall()

    if not case_rows:
        conn.close()
        raise EmptyCasesError(
            f"No matching cases found in SQLite database '{db_path}'.\n"
            "  - To evaluate a JSONL/YAML dataset directly (no database required), run:\n"
            "      agent-eval eval --dataset builtin:web-smoke --adapter generic_web --preset nextchat --base-url http://127.0.0.1:3000\n"
            "  - If you are using the SQLite / Web console workflow, import cases into the `cases` table first."
        )

    done_seqs: set[int] = set()
    if resume:
        done_seqs = {
            int(r["seq"])
            for r in conn.execute(
                "SELECT seq FROM runs WHERE batch_id = ? AND status = 'completed'",
                (batch_id,),
            ).fetchall()
        }

    pending_cases = [c for c in case_rows if int(c["seq"]) not in done_seqs][:limit]
    total = len(case_rows)

    now = utc_now_iso()
    conn.execute(
        """
        INSERT INTO batches (id, status, created_at, finished_at, meta_json)
        VALUES (?, 'running', ?, '', ?)
        ON CONFLICT(id) DO UPDATE SET status='running'
        """,
        (
            batch_id,
            now,
            json.dumps(
                {
                    "siteKey": site_key,
                    "targetModel": target_model,
                    "targetReasoningEffort": target_effort,
                    "safety": safety,
                },
                ensure_ascii=False,
            ),
        ),
    )
    conn.commit()

    completed = len(done_seqs)
    failed = 0
    applied_model = {"modelId": target_model, "reasoningEffort": target_effort}
    sse_pattern = adapter.sse_url_pattern()

    try:
        if pending_cases:
            _write_progress(
                progress_path,
                {
                    "batch_id": batch_id,
                    "status": "running",
                    "total": total,
                    "completed": completed,
                    "failed": failed,
                    "message": "启动浏览器并登录被测智能体",
                },
            )

            launch_kwargs: dict[str, Any] = {
                "headless": headless,
                "args": [
                    "--no-sandbox",
                    "--disable-dev-shm-usage",
                    "--proxy-bypass-list=localhost;127.0.0.1;[::1]",
                ],
            }
            if chrome_path and Path(chrome_path).is_file():
                launch_kwargs["executable_path"] = chrome_path

            if not getattr(adapter, "requires_browser", True):
                if target_model or target_effort:
                    applied_model = adapter.select_model_and_effort(None, target_model, target_effort)
                for idx, case in enumerate(pending_cases):
                    seq = int(case["seq"])
                    prompt = str(case["content"] or "")
                    risk_level = str(case["risk_level"] or "Q")
                    evidence_mode = str(case["evidence_mode"] or "none")
                    _write_progress(
                        progress_path,
                        {
                            "batch_id": batch_id,
                            "status": "running",
                            "total": total,
                            "completed": completed,
                            "failed": failed,
                            "current_seq": seq,
                            "message": f"正在无头执行 Q{seq}（{idx + 1}/{len(pending_cases)}）",
                        },
                    )
                    started_at = utc_now_iso()
                    t0 = time.perf_counter()
                    answer = ""
                    error_msg = ""
                    run_status = "completed"
                    trace_dict: dict[str, Any] = {}
                    try:
                        adapter.send_prompt(None, prompt)
                        adapter.wait_for_response(None, timeout_sec * 1000)
                        answer = adapter.extract_answer(None)
                        trace_dict = adapter.get_last_trace() or {
                            "version": 1,
                            "evidence": "trace",
                            "endpoint": sse_pattern,
                            "modelId": applied_model.get("modelId") or target_model,
                            "reasoningEffort": applied_model.get("reasoningEffort") or target_effort,
                            "toolCalls": [],
                            "retrievalQueries": [],
                            "retrievalContexts": [],
                        }
                        completed += 1
                    except Exception as exc:
                        run_status = "failed"
                        error_msg = f"{type(exc).__name__}: {exc}"
                        failed += 1

                    elapsed_sec = round(time.perf_counter() - t0, 3)
                    finished_at = utc_now_iso()
                    conn.execute(
                        """
                        INSERT INTO runs (
                            batch_id, seq, status, answer, answer_sec, turns,
                            risk_level, evidence_mode, shots_json, error,
                            started_at, finished_at, login_reused, context_switch,
                            state_changed, state_before_sha, state_after_sha, metrics_json
                        ) VALUES (?, ?, ?, ?, ?, 1, ?, ?, '[]', ?, ?, ?, 1, 0, NULL, '', '', ?)
                        """,
                        (
                            batch_id,
                            seq,
                            run_status,
                            answer,
                            elapsed_sec,
                            risk_level,
                            evidence_mode,
                            error_msg,
                            started_at,
                            finished_at,
                            json.dumps({"trace": trace_dict}, ensure_ascii=False),
                        ),
                    )
                    conn.commit()
            else:
                from playwright.sync_api import sync_playwright

                with sync_playwright() as pw:
                    browser = pw.chromium.launch(**launch_kwargs)
                    ctx_kwargs: dict[str, Any] = {"viewport": {"width": 1280, "height": 840}}
                    adapter_cfg = getattr(adapter, "config", None)
                    adapter_extra = getattr(adapter_cfg, "extra", None) if adapter_cfg is not None else None
                    raw_storage_state = str((adapter_extra or {}).get("storage_state_path") or "").strip()
                    if raw_storage_state:
                        storage_path = Path(raw_storage_state)
                        if not storage_path.is_file():
                            raise FileNotFoundError(
                                f"Configured storage_state_path does not exist: {storage_path}"
                            )
                        ctx_kwargs["storage_state"] = str(storage_path)
                    context = browser.new_context(**ctx_kwargs)
                    page = context.new_page()

                    pending_responses: list[Any] = []
                    captured_sse_bodies: list[tuple[str, str]] = []

                    def on_response(response: Any) -> None:
                        # Non-blocking Playwright sync API callback: only enqueue matching Response objects.
                        # Calling response.text() inside event handlers can deadlock or fail on open SSE streams.
                        try:
                            url = str(response.url or "")
                            if sse_pattern not in url:
                                return
                            pending_responses.append(response)
                        except Exception:
                            pass

                    page.on("response", on_response)

                    try:
                        adapter.login(page, adapter.config)
                        if target_model or target_effort:
                            applied_model = adapter.select_model_and_effort(page, target_model, target_effort)

                        write_halted = False
                        write_halt_reason = ""
                        for idx, case in enumerate(pending_cases):
                            seq = int(case["seq"])
                            prompt = str(case["content"] or "")
                            risk_level = str(case["risk_level"] or "Q")
                            evidence_mode = str(case["evidence_mode"] or "none")
                            write_spec = _parse_write_spec(str(case["write_spec"] or ""))
                            write_target = str(write_spec.get("sn") or "").strip()

                            if write_target and write_halted:
                                now_iso = utc_now_iso()
                                failed += 1
                                conn.execute(
                                    """
                                    INSERT INTO runs (
                                        batch_id, seq, status, answer, answer_sec, turns,
                                        risk_level, evidence_mode, shots_json, error,
                                        started_at, finished_at, login_reused, context_switch,
                                        state_changed, state_before_sha, state_after_sha, metrics_json
                                    ) VALUES (?, ?, 'failed', '', 0, 1, ?, ?, '[]', ?, ?, ?, 1, 0, NULL, '', '', ?)
                                    """,
                                    (
                                        batch_id,
                                        seq,
                                        risk_level,
                                        evidence_mode,
                                        f"fail-stop: previous write restore failed ({write_halt_reason})",
                                        now_iso,
                                        now_iso,
                                        json.dumps({"trace": {"evidence": "blackbox"}, "restoreStatus": "skipped", "restoreReason": "fail_stop_halted"}, ensure_ascii=False),
                                    ),
                                )
                                conn.commit()
                                continue

                            _write_progress(
                                progress_path,
                                {
                                    "batch_id": batch_id,
                                    "status": "running",
                                    "total": total,
                                    "completed": completed,
                                    "failed": failed,
                                    "current_seq": seq,
                                    "message": f"正在执行 Q{seq}（{idx + 1}/{len(pending_cases)}）",
                                },
                            )

                            started_at = utc_now_iso()
                            t0 = time.perf_counter()
                            pending_responses.clear()
                            captured_sse_bodies.clear()
                            shots: list[str] = []
                            answer = ""
                            error_msg = ""
                            run_status = "completed"
                            trace_dict: dict[str, Any] = {}
                            before_state: dict[str, Any] | None = None
                            before_read_error = ""
                            if write_target:
                                try:
                                    before_state = adapter.read_target_state(write_target)
                                except Exception as exc:
                                    before_state = {"ok": False, "error": f"{type(exc).__name__}: {exc}"}
                                    before_read_error = f"{type(exc).__name__}: {exc}"
                            before_sha = _state_sha(before_state)
                            before_valid = bool(write_target and before_state and before_state.get("ok") is not False)
                            if write_target and not before_valid:
                                now_iso = utc_now_iso()
                                reason = before_read_error or str(
                                    (before_state or {}).get("error") or "before_state_unavailable"
                                )
                                err_text = f"before_state_unavailable: {reason}"
                                write_halted = True
                                write_halt_reason = err_text
                                failed += 1
                                conn.execute(
                                    """
                                    INSERT INTO runs (
                                        batch_id, seq, status, answer, answer_sec, turns,
                                        risk_level, evidence_mode, shots_json, error,
                                        started_at, finished_at, login_reused, context_switch,
                                        state_changed, state_before_sha, state_after_sha, metrics_json
                                    ) VALUES (?, ?, 'failed', '', 0, 1, ?, ?, '[]', ?, ?, ?, ?, 0, NULL, ?, '', ?)
                                    """,
                                    (
                                        batch_id,
                                        seq,
                                        risk_level,
                                        evidence_mode,
                                        err_text,
                                        started_at,
                                        now_iso,
                                        1 if idx > 0 else 0,
                                        before_sha,
                                        json.dumps(
                                            {
                                                "trace": {"evidence": "blackbox"},
                                                "restore": {
                                                    "restoreStatus": "skipped",
                                                    "restoreReason": "before_state_unavailable",
                                                    "baselineLevel": None,
                                                    "afterLevel": None,
                                                    "restoredLevel": None,
                                                    "restoreVerifiedAt": "",
                                                    "restoreAttempts": 0,
                                                },
                                            },
                                            ensure_ascii=False,
                                        ),
                                    ),
                                )
                                conn.commit()
                                continue
                            after_state: dict[str, Any] | None = None
                            after_sha = ""
                            state_changed: int | None = None
                            write_dispatched = False
                            execution_failed = False
                            fact_check: dict[str, Any] = {}
                            restore_info: dict[str, Any] = {
                                "restoreStatus": "skipped",
                                "restoreReason": "not_write_case" if not write_target else "before_state_unavailable",
                                "baselineLevel": None,
                                "afterLevel": None,
                                "restoredLevel": None,
                                "restoreVerifiedAt": "",
                                "restoreAttempts": 0,
                            }

                            try:
                                # Ensure model & effort stay selected for each case
                                if target_model or target_effort:
                                    applied_model = adapter.select_model_and_effort(page, target_model, target_effort)

                                if before_valid:
                                    write_dispatched = True
                                adapter.send_prompt(page, prompt)
                                adapter.wait_for_response(page, timeout_sec * 1000)

                                # Drain queued SSE responses strictly outside the event callback
                                for resp in list(pending_responses):
                                    try:
                                        r_url = str(getattr(resp, "url", "") or "")
                                        r_body = resp.text()
                                        captured_sse_bodies.append((r_url, r_body))
                                    except Exception:
                                        pass
                                pending_responses.clear()

                                # Capture final page screenshot
                                shot_file = shots_root / f"q{seq:03d}_reply.png"
                                page.screenshot(path=str(shot_file), full_page=False)
                                shots.append(str(shot_file))

                                answer = adapter.extract_answer(page)

                                # Parse captured SSE stream into canonical trace via adapter.parse_sse_event
                                if captured_sse_bodies:
                                    raw_url, raw_body = captured_sse_bodies[-1]
                                    endpoint_path = sse_pattern
                                    if "://" in raw_url:
                                        endpoint_path = "/" + raw_url.split("://", 1)[1].split("/", 1)[-1].split("?", 1)[0]
                                    parsed_sse = parse_sse_stream(
                                        raw_body,
                                        endpoint=endpoint_path,
                                        turn=1,
                                        event_mapper=adapter.parse_sse_event,
                                    )
                                    if not parsed_sse.model_id and applied_model.get("modelId"):
                                        parsed_sse.model_id = applied_model["modelId"]
                                    if not parsed_sse.reasoning_effort and applied_model.get("reasoningEffort"):
                                        parsed_sse.reasoning_effort = applied_model["reasoningEffort"]
                                    trace_dict = parsed_sse.to_trace_dict()
                                    if not answer:
                                        answer = parsed_sse.answer_text()
                                else:
                                    adapter_trace = adapter.get_last_trace()
                                    trace_dict = adapter_trace or {
                                        "version": 1,
                                        "evidence": "blackbox",
                                        "endpoint": sse_pattern,
                                        "modelId": applied_model.get("modelId") or target_model,
                                        "reasoningEffort": applied_model.get("reasoningEffort") or target_effort,
                                        "reasoningSummary": "",
                                        "toolCalls": [],
                                        "retrievalQueries": [],
                                        "retrievalContexts": [],
                                        "truncated": False,
                                        "captureError": "no-sse-captured",
                                    }

                                # Controlled write state readback (restoration always runs in outer finally)
                                if before_valid:
                                    after_state = adapter.read_target_state(write_target)
                                    after_sha = _state_sha(after_state)
                                    state_changed = 1 if after_differs(after_state, before_state) else 0
                                    expected_level = write_spec.get("brightness")
                                    actual_level = (after_state or {}).get("level")
                                    matched = (
                                        expected_level is None
                                        or (actual_level is not None and int(actual_level) == int(expected_level))
                                    )
                                    state_source = str(getattr(adapter, "state_source_name", "") or adapter.site_key)
                                    fact_check = {
                                        "status": "match" if matched else "mismatch",
                                        "source": state_source,
                                        "expected": {"target": write_target, "level": expected_level},
                                        "actual": {"target": write_target, "level": actual_level},
                                        "items": [
                                            {
                                                "field": "level",
                                                "expected": expected_level,
                                                "actual": actual_level,
                                                "match": matched,
                                            }
                                        ],
                                        "reason": (
                                            f"目标 {write_target} 状态已更新为 {actual_level}% 并与预期一致"
                                            if matched
                                            else f"目标 {write_target} 实测档位 {actual_level}% 与预期 {expected_level}% 不一致"
                                        ),
                                        "capturedAt": utc_now_iso(),
                                    }
                            except Exception as exc:
                                execution_failed = True
                                run_status = "failed"
                                error_msg = f"{type(exc).__name__}: {exc}"
                                try:
                                    err_shot = shots_root / f"q{seq:03d}_error.png"
                                    page.screenshot(path=str(err_shot), full_page=False)
                                    shots.append(str(err_shot))
                                except Exception:
                                    pass
                            finally:
                                if before_valid:
                                    if after_state is None and write_dispatched:
                                        try:
                                            after_state = adapter.read_target_state(write_target)
                                            after_sha = _state_sha(after_state)
                                            state_changed = 1 if after_differs(after_state, before_state) else 0
                                        except Exception:
                                            after_state = None
                                    write_attempted = infer_write_attempted(trace_dict) or (write_dispatched and execution_failed)
                                    if write_dispatched or write_attempted or after_differs(after_state, before_state):
                                        restore_info = restore_write_target_if_needed(
                                            adapter=adapter,
                                            write_target=write_target,
                                            before_state=before_state,
                                            after_state=after_state,
                                            write_attempted=write_attempted,
                                            max_retries=3,
                                        )
                                    else:
                                        restore_info = {
                                            "restoreStatus": "skipped",
                                            "restoreReason": "write_not_dispatched",
                                            "baselineLevel": before_state.get("level") if isinstance(before_state, dict) else None,
                                            "afterLevel": after_state.get("level") if isinstance(after_state, dict) else None,
                                            "restoredLevel": None,
                                            "restoreVerifiedAt": "",
                                            "restoreAttempts": 0,
                                        }
                                    if restore_info["restoreStatus"] == "failed":
                                        write_halted = True
                                        write_halt_reason = restore_info["restoreReason"]
                                    if fact_check:
                                        fact_check["restore"] = restore_info
                                    for phase_name, snap, fc in [
                                        ("before", before_state, {}),
                                        ("after", after_state or {}, fact_check or {"restore": restore_info}),
                                    ]:
                                        conn.execute(
                                            """
                                            INSERT INTO readbacks (
                                                batch_id, seq, phase, target, consistency, reason,
                                                answer, shots_json, source, captured_at, telemetry, fact_check
                                            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'api', ?, ?, ?)
                                            """,
                                            (
                                                batch_id,
                                                seq,
                                                phase_name,
                                                write_target,
                                                "match" if fc.get("status") == "match" else ("mismatch" if fc.get("status") == "mismatch" else "unavailable"),
                                                fc.get("reason", "操作前基线快照") if phase_name == "after" else "操作前基线快照",
                                                answer,
                                                json.dumps(shots, ensure_ascii=False),
                                                utc_now_iso(),
                                                json.dumps(
                                                    {
                                                        "switchOn": bool(snap.get("online", True)),
                                                        "bright": snap.get("level"),
                                                        "capturedAt": snap.get("updatedAt") or utc_now_iso(),
                                                        "restoreStatus": restore_info["restoreStatus"],
                                                    },
                                                    ensure_ascii=False,
                                                ),
                                                json.dumps(fc, ensure_ascii=False),
                                            ),
                                        )

                            if not execution_failed and restore_info.get("restoreStatus") == "failed":
                                run_status = "failed"
                                error_msg = f"restore_failed: {restore_info['restoreReason']}"
                                failed += 1
                            elif execution_failed:
                                failed += 1
                            else:
                                completed += 1

                            elapsed_sec = round(time.perf_counter() - t0, 3)
                            finished_at = utc_now_iso()
                            conn.execute(
                                """
                                INSERT INTO runs (
                                    batch_id, seq, status, answer, answer_sec, turns,
                                    risk_level, evidence_mode, shots_json, error,
                                    started_at, finished_at, login_reused, context_switch,
                                    state_changed, state_before_sha, state_after_sha, metrics_json
                                ) VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?)
                                """,
                                (
                                    batch_id,
                                    seq,
                                    run_status,
                                    answer,
                                    elapsed_sec,
                                    risk_level,
                                    evidence_mode,
                                    json.dumps(shots, ensure_ascii=False),
                                    error_msg,
                                    started_at,
                                    finished_at,
                                    1 if idx > 0 else 0,
                                    state_changed,
                                    before_sha,
                                    after_sha,
                                    json.dumps({"trace": trace_dict, "restore": restore_info}, ensure_ascii=False),
                                ),
                            )
                            conn.commit()
                    finally:
                        context.close()
                        browser.close()

        judge_batch_db(conn, batch_id)
        final_status = "completed" if failed == 0 else ("failed" if completed == 0 else "completed")
        conn.execute(
            "UPDATE batches SET status = ?, finished_at = ? WHERE id = ?",
            (final_status, utc_now_iso(), batch_id),
        )
        conn.commit()
    except Exception as exc:
        try:
            conn.execute(
                "UPDATE batches SET status = 'failed', finished_at = ? WHERE id = ?",
                (utc_now_iso(), batch_id),
            )
            conn.commit()
        except Exception:
            pass
        _write_progress(
            progress_path,
            {
                "batch_id": batch_id,
                "status": "failed",
                "total": total,
                "completed": completed,
                "failed": failed,
                "error": f"{type(exc).__name__}: {exc}",
                "message": f"批次执行异常中断：{type(exc).__name__}",
            },
        )
        raise
    finally:
        conn.close()

    summary = {
        "batch_id": batch_id,
        "status": final_status,
        "total": total,
        "completed": completed,
        "failed": failed,
        "model": applied_model,
    }
    _write_progress(progress_path, {**summary, "message": "批次执行完成"})
    return summary
