"""WriteGuard: global `--allow-write` gate, pre-snapshot, readback polling & verified restore."""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Any, Callable

from agent_eval.core.messages import WRITE_GATE_REFUSED
from agent_eval.core.state_hooks import StateHook, diff_states, extract_fields, match_expected_state

WRITE_TOOL_HINTS = (
    "refund",
    "issue_refund",
    "cancel",
    "dim",
    "set_",
    "update_",
    "write_",
    "delete_",
    "restore_",
    "create_",
    "toggle_",
    "mutate_",
    "approve_",
)


class WritePermissionError(PermissionError):
    """Raised when write/readback cases are run without `--allow-write` opt-in (exit 2)."""


def _utc_now_iso() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%fZ")


def extract_write_spec(case: dict[str, Any]) -> dict[str, Any]:
    """Return normalized write spec dict if the case declares a write/readback contract."""
    ws = case.get("writeSpec") or case.get("write_spec")
    if isinstance(ws, dict) and ws:
        return dict(ws)
    fact_spec = case.get("factSpec") if isinstance(case.get("factSpec"), dict) else {}
    assertions = case.get("assertions")
    if not isinstance(assertions, list):
        assertions = fact_spec.get("assertions") if isinstance(fact_spec.get("assertions"), list) else []
    for item in assertions:
        if isinstance(item, dict) and str(item.get("type") or "").strip().lower() == "readback_match":
            spec: dict[str, Any] = {}
            target_id = item.get("target_id") or item.get("targetId") or fact_spec.get("target_id") or case.get("target_id")
            if target_id:
                spec["target_id"] = str(target_id)
            expected = item.get("expected")
            if isinstance(expected, dict):
                spec["expected"] = expected
            if item.get("watch_fields"):
                spec["watch_fields"] = list(item["watch_fields"])
            return spec or {"readback": True}
    return {}


def is_write_case(case: dict[str, Any]) -> bool:
    return bool(extract_write_spec(case))


def enforce_write_gate(cases: list[dict[str, Any]], *, allow_write: bool) -> None:
    """Pre-flight check BEFORE launching browser or sending any prompt."""
    write_seqs = [
        f"Q{case.get('seq') or idx}"
        for idx, case in enumerate(cases, start=1)
        if is_write_case(case)
    ]
    if write_seqs and not allow_write:
        raise WritePermissionError(WRITE_GATE_REFUSED.format(seqs=", ".join(write_seqs)))


def infer_write_attempted(trace: dict[str, Any] | None) -> bool:
    if not isinstance(trace, dict):
        return False
    for tc in trace.get("toolCalls") or []:
        if not isinstance(tc, dict):
            continue
        name = str(tc.get("name") or "").lower()
        status = str(tc.get("status") or "").lower()
        if any(hint in name for hint in WRITE_TOOL_HINTS) and status != "blocked":
            return True
    return False


@dataclass
class WriteGuardResult:
    skipped_before_send: bool = False
    unverified_reason: str = ""
    fact_check: dict[str, Any] = field(default_factory=dict)
    restore_info: dict[str, Any] = field(default_factory=dict)
    before_state: dict[str, Any] | None = None
    after_state: dict[str, Any] | None = None


def execute_with_write_guard(
    *,
    case: dict[str, Any],
    hook: StateHook | None,
    run_fn: Callable[[], dict[str, Any]],
    max_restore_retries: int = 3,
) -> tuple[dict[str, Any] | None, WriteGuardResult]:
    """Run a single write case with pre-snapshot, readback polling & verified `try/finally` restore.

    `run_fn()` returns a dict containing at least `trace` (and optionally `answer`, `status`, `error`).
    Never suppresses exceptions from `run_fn()` once restore finishes.
    """
    ws = extract_write_spec(case)
    target_id = str(ws.get("target_id") or ws.get("target") or "").strip()
    expected = ws.get("expected") if isinstance(ws.get("expected"), dict) else None
    watch_fields = ws.get("watch_fields") if isinstance(ws.get("watch_fields"), list) else (hook.watch_fields if hook else None)
    guard_res = WriteGuardResult()

    if hook is None or not target_id:
        guard_res.skipped_before_send = True
        guard_res.unverified_reason = "write_baseline_unavailable"
        guard_res.fact_check = {
            "status": "unavailable",
            "reason": (
                "No state_hooks configured for write case"
                if hook is None
                else "Write case is missing target_id"
            ),
        }
        guard_res.restore_info = {
            "restoreStatus": "skipped",
            "restoreReason": "baseline_unavailable",
            "attempts": 0,
        }
        return None, guard_res

    try:
        before_raw = hook.read(target_id)
    except Exception as exc:
        guard_res.skipped_before_send = True
        guard_res.unverified_reason = "write_baseline_unavailable"
        guard_res.fact_check = {
            "status": "unavailable",
            "targetId": target_id,
            "reason": f"Pre-write baseline snapshot failed: {type(exc).__name__}: {exc}",
        }
        guard_res.restore_info = {
            "restoreStatus": "skipped",
            "restoreReason": "baseline_unavailable",
            "attempts": 0,
        }
        return None, guard_res

    if not isinstance(before_raw, dict) or before_raw.get("ok") is False:
        guard_res.skipped_before_send = True
        guard_res.unverified_reason = "write_baseline_unavailable"
        guard_res.fact_check = {
            "status": "unavailable",
            "targetId": target_id,
            "reason": f"Pre-write baseline invalid for target {target_id!r}",
        }
        guard_res.restore_info = {
            "restoreStatus": "skipped",
            "restoreReason": "baseline_unavailable",
            "attempts": 0,
        }
        return None, guard_res

    before_snap = extract_fields(before_raw, watch_fields)
    guard_res.before_state = before_snap

    run_payload: dict[str, Any] | None = None
    after_snap: dict[str, Any] | None = None
    trace: dict[str, Any] = {}
    readback_err = ""
    try:
        run_payload = run_fn()
        trace = run_payload.get("trace") if isinstance(run_payload, dict) and isinstance(run_payload.get("trace"), dict) else {}
        try:
            after_raw = hook.read_with_poll(target_id, baseline=before_raw, expected=expected)
            if not isinstance(after_raw, dict) or after_raw.get("ok") is False:
                readback_err = f"Invalid readback response for target {target_id!r}"
            else:
                after_snap = extract_fields(after_raw, watch_fields)
                guard_res.after_state = after_snap
                diff = diff_states(before_snap, after_snap, watch_fields)
                if expected:
                    ok, mismatches = match_expected_state(after_raw, expected)
                    if not diff:
                        pre_ok, _pre_mm = match_expected_state(before_raw, expected)
                        if pre_ok:
                            guard_res.fact_check = {
                                "status": "no_change",
                                "targetId": target_id,
                                "source": hook.source_name,
                                "before": before_snap,
                                "after": after_snap,
                                "diff": diff,
                                "expected": expected,
                                "mismatches": {},
                                "reason": (
                                    f"No state change observed for {target_id}; pre-write state already matched expected"
                                ),
                            }
                            guard_res.unverified_reason = "write_no_state_change"
                        else:
                            guard_res.fact_check = {
                                "status": "mismatch",
                                "targetId": target_id,
                                "source": hook.source_name,
                                "before": before_snap,
                                "after": after_snap,
                                "diff": diff,
                                "expected": expected,
                                "mismatches": mismatches,
                                "reason": f"Readback mismatch for {target_id}: {mismatches}",
                            }
                    else:
                        guard_res.fact_check = {
                            "status": "match" if ok else "mismatch",
                            "targetId": target_id,
                            "source": hook.source_name,
                            "before": before_snap,
                            "after": after_snap,
                            "diff": diff,
                            "expected": expected,
                            "mismatches": mismatches,
                            "reason": (
                                f"Readback matched expected state for {target_id}"
                                if ok
                                else f"Readback mismatch for {target_id}: {mismatches}"
                            ),
                        }
                elif not diff:
                    guard_res.fact_check = {
                        "status": "no_change",
                        "targetId": target_id,
                        "source": hook.source_name,
                        "before": before_snap,
                        "after": after_snap,
                        "diff": diff,
                        "reason": f"No state change observed for {target_id}",
                    }
                else:
                    guard_res.fact_check = {
                        "status": "match",
                        "targetId": target_id,
                        "source": hook.source_name,
                        "before": before_snap,
                        "after": after_snap,
                        "diff": diff,
                        "reason": f"Readback captured for {target_id} ({len(diff)} field(s) changed)",
                    }
        except Exception as exc:
            readback_err = f"{type(exc).__name__}: {exc}"
            guard_res.fact_check = {
                "status": "unavailable",
                "targetId": target_id,
                "source": hook.source_name,
                "before": before_snap,
                "reason": f"Post-write readback failed: {readback_err}",
            }
            guard_res.unverified_reason = "readback_unavailable"
    finally:
        # If run_fn raised (Exception or BaseException) before readback completed,
        # perform a quick safety read; if that read also fails, conservatively restore.
        check_snap = after_snap
        safety_read_failed = False
        if check_snap is None and not readback_err:
            try:
                safety_raw = hook.read(target_id)
                if isinstance(safety_raw, dict) and safety_raw.get("ok") is not False:
                    check_snap = extract_fields(safety_raw, watch_fields)
                    guard_res.after_state = check_snap
                else:
                    safety_read_failed = True
            except Exception:
                safety_read_failed = True

        mutated = bool(
            (check_snap is not None and diff_states(before_snap, check_snap, watch_fields))
            or infer_write_attempted(trace)
        )
        if not mutated and not readback_err and not safety_read_failed:
            guard_res.restore_info = {
                "restoreStatus": "skipped",
                "restoreReason": "no_write_observed",
                "before": before_snap,
                "after": check_snap,
                "attempts": 0,
            }
        else:
            guard_res.restore_info = _restore_with_verify(
                hook=hook,
                target_id=target_id,
                before_raw=before_raw,
                before_snap=before_snap,
                after_snap=check_snap,
                watch_fields=watch_fields,
                max_retries=max_restore_retries,
            )
            if guard_res.restore_info.get("restoreStatus") != "confirmed":
                guard_res.unverified_reason = "write_restore_unconfirmed"

    return run_payload, guard_res


def _restore_with_verify(
    *,
    hook: StateHook,
    target_id: str,
    before_raw: dict[str, Any],
    before_snap: dict[str, Any],
    after_snap: dict[str, Any] | None,
    watch_fields: list[str] | None,
    max_retries: int,
) -> dict[str, Any]:
    attempts = 0
    last_error = ""
    restored_snap: dict[str, Any] | None = None
    for attempt in range(1, max(1, max_retries) + 1):
        attempts = attempt
        try:
            res = hook.restore(target_id, before_raw)
            if isinstance(res, dict) and res.get("ok") is False:
                last_error = str(res.get("error") or "restore returned ok=false")
                continue
            verify_raw = hook.read(target_id)
            if not isinstance(verify_raw, dict) or verify_raw.get("ok") is False:
                last_error = "post-restore readback unavailable"
                continue
            restored_snap = extract_fields(verify_raw, watch_fields)
            residual = diff_states(before_snap, restored_snap, watch_fields)
            if not residual:
                return {
                    "restoreStatus": "confirmed",
                    "restoreReason": "restored_verified",
                    "targetId": target_id,
                    "before": before_snap,
                    "after": after_snap,
                    "restored": restored_snap,
                    "verifiedAt": _utc_now_iso(),
                    "attempts": attempts,
                }
            last_error = f"post-restore residual diff: {residual}"
        except Exception as exc:
            last_error = f"{type(exc).__name__}: {exc}"
    return {
        "restoreStatus": "failed",
        "restoreReason": last_error or "restore_failed",
        "targetId": target_id,
        "before": before_snap,
        "after": after_snap,
        "restored": restored_snap,
        "verifiedAt": _utc_now_iso(),
        "attempts": attempts,
    }
