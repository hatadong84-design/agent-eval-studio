"""WriteGuard: global `--allow-write` gate, pre-snapshot, readback polling & verified restore."""

from __future__ import annotations

import hashlib
import os
import threading
import time
from contextlib import contextmanager
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable, Iterator

from agent_eval.core.messages import WRITE_GATE_REFUSED
from agent_eval.core.state_hooks import StateHook, diff_states, extract_fields, match_expected_state

if os.name == "nt":
    import msvcrt
else:
    import fcntl

_THREAD_LOCKS_GUARD = threading.Lock()
_THREAD_LOCKS: dict[str, threading.Lock] = {}


class TargetLockTimeoutError(TimeoutError):
    """Raised when a target-level concurrency lock cannot be acquired before timeout."""


def _get_thread_lock(lock_key: str) -> threading.Lock:
    with _THREAD_LOCKS_GUARD:
        lk = _THREAD_LOCKS.get(lock_key)
        if lk is None:
            lk = threading.Lock()
            _THREAD_LOCKS[lock_key] = lk
        return lk


@contextmanager
def target_lock(
    target_id: str,
    *,
    lock_dir: str | Path | None = None,
    timeout_sec: float = 60.0,
    poll_interval_sec: float = 0.05,
) -> Iterator[Path]:
    """Cross-thread & cross-process mutex lock scoped to a single `target_id`."""
    base_dir = Path(lock_dir) if lock_dir is not None else (Path.cwd() / ".agent-eval" / "locks")
    base_dir.mkdir(parents=True, exist_ok=True)
    digest = hashlib.sha256(str(target_id).encode("utf-8")).hexdigest()[:24]
    lock_path = (base_dir / f"{digest}.lock").resolve()
    deadline = time.monotonic() + max(0.0, float(timeout_sec))
    t_lock = _get_thread_lock(str(lock_path))

    rem = max(0.0, deadline - time.monotonic())
    if not t_lock.acquire(timeout=rem):
        raise TargetLockTimeoutError(
            f"Timed out acquiring thread lock for target {target_id!r} after {timeout_sec}s"
        )

    fh = None
    file_locked = False
    try:
        fh = open(lock_path, "a+b")
        fh.seek(0, os.SEEK_END)
        if fh.tell() == 0:
            fh.write(b"\0")
            fh.flush()
        while True:
            try:
                if os.name == "nt":
                    fh.seek(0)
                    msvcrt.locking(fh.fileno(), msvcrt.LK_NBLCK, 1)
                else:
                    fcntl.flock(fh.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
                file_locked = True
                break
            except OSError as exc:
                if time.monotonic() >= deadline:
                    raise TargetLockTimeoutError(
                        f"Timed out acquiring file lock for target {target_id!r} after {timeout_sec}s"
                    ) from exc
                time.sleep(max(0.005, min(poll_interval_sec, max(0.0, deadline - time.monotonic()))))
        yield lock_path
    finally:
        if fh is not None:
            if file_locked:
                try:
                    if os.name == "nt":
                        fh.seek(0)
                        msvcrt.locking(fh.fileno(), msvcrt.LK_UNLCK, 1)
                    else:
                        fcntl.flock(fh.fileno(), fcntl.LOCK_UN)
                except OSError:
                    pass
            try:
                fh.close()
            except OSError:
                pass
        t_lock.release()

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
            sentinels = item.get("sentinel_targets") or item.get("sentinelTargets") or fact_spec.get("sentinel_targets")
            if isinstance(sentinels, list) and sentinels:
                spec["sentinel_targets"] = [str(s).strip() for s in sentinels if str(s).strip()]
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


def _collect_sentinel_targets(
    target_id: str,
    ws: dict[str, Any],
    extra_sentinels: list[str] | None,
) -> list[str]:
    raw: list[Any] = []
    for candidate in (ws.get("sentinel_targets"), ws.get("sentinelTargets"), extra_sentinels):
        if isinstance(candidate, list):
            raw.extend(candidate)
    seen: set[str] = {target_id}
    out: list[str] = []
    for item in raw:
        tid = str(item or "").strip()
        if tid and tid not in seen:
            seen.add(tid)
            out.append(tid)
    return out


def execute_with_write_guard(
    *,
    case: dict[str, Any],
    hook: StateHook | None,
    run_fn: Callable[[], dict[str, Any]],
    max_restore_retries: int = 3,
    sentinel_targets: list[str] | None = None,
    lock_dir: str | Path | None = None,
    lock_timeout_sec: float = 60.0,
    enable_lock: bool = True,
) -> tuple[dict[str, Any] | None, WriteGuardResult]:
    """Run a single write case with target lock, pre-snapshot, sentinels, readback & verified restore.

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

    sentinels = _collect_sentinel_targets(target_id, ws, sentinel_targets)

    def _run_critical_section() -> tuple[dict[str, Any] | None, WriteGuardResult]:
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

        sentinel_baselines: dict[str, tuple[dict[str, Any], dict[str, Any]]] = {}
        for sid in sentinels:
            try:
                s_raw = hook.read(sid)
            except Exception as exc:
                guard_res.skipped_before_send = True
                guard_res.unverified_reason = "write_baseline_unavailable"
                guard_res.fact_check = {
                    "status": "unavailable",
                    "targetId": target_id,
                    "reason": f"Pre-write sentinel snapshot failed for {sid!r}: {type(exc).__name__}: {exc}",
                }
                guard_res.restore_info = {
                    "restoreStatus": "skipped",
                    "restoreReason": "baseline_unavailable",
                    "attempts": 0,
                }
                return None, guard_res
            if not isinstance(s_raw, dict) or s_raw.get("ok") is False:
                guard_res.skipped_before_send = True
                guard_res.unverified_reason = "write_baseline_unavailable"
                guard_res.fact_check = {
                    "status": "unavailable",
                    "targetId": target_id,
                    "reason": f"Pre-write sentinel baseline invalid for {sid!r}",
                }
                guard_res.restore_info = {
                    "restoreStatus": "skipped",
                    "restoreReason": "baseline_unavailable",
                    "attempts": 0,
                }
                return None, guard_res
            sentinel_baselines[sid] = (s_raw, extract_fields(s_raw, watch_fields))

        before_snap = extract_fields(before_raw, watch_fields)
        guard_res.before_state = before_snap

        run_payload: dict[str, Any] | None = None
        after_snap: dict[str, Any] | None = None
        trace: dict[str, Any] = {}
        readback_err = ""
        sentinel_violations: dict[str, dict[str, Any]] = {}
        sentinel_after_snaps: dict[str, dict[str, Any] | None] = {}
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

            # Verify sentinel records were not collaterally mutated
            for sid, (_s_before_raw, s_before_snap) in sentinel_baselines.items():
                try:
                    s_after_raw = hook.read(sid)
                    if not isinstance(s_after_raw, dict) or s_after_raw.get("ok") is False:
                        guard_res.unverified_reason = guard_res.unverified_reason or "readback_unavailable"
                        sentinel_after_snaps[sid] = None
                        continue
                    s_after_snap = extract_fields(s_after_raw, watch_fields)
                    sentinel_after_snaps[sid] = s_after_snap
                    s_diff = diff_states(s_before_snap, s_after_snap, watch_fields)
                    if s_diff:
                        sentinel_violations[sid] = s_diff
                except Exception:
                    guard_res.unverified_reason = guard_res.unverified_reason or "readback_unavailable"
                    sentinel_after_snaps[sid] = None

            if sentinel_violations:
                guard_res.fact_check["sentinelViolations"] = sentinel_violations
                guard_res.fact_check["status"] = "mismatch"
                viol_names = ", ".join(sorted(sentinel_violations.keys()))
                prev_reason = str(guard_res.fact_check.get("reason") or "")
                guard_res.fact_check["reason"] = (
                    f"Sentinel target(s) mutated ({viol_names}): {sentinel_violations}"
                    + (f" | {prev_reason}" if prev_reason else "")
                )
        finally:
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

            state_changed = bool(check_snap is not None and diff_states(before_snap, check_snap, watch_fields))
            write_attempted = infer_write_attempted(trace)
            if not state_changed and not readback_err and not safety_read_failed:
                if write_attempted:
                    # Run a defensive restore to catch any unmonitored-field side effects,
                    # but do not inflate `restoreStatus: confirmed` when no watched state changed.
                    def_res = _restore_with_verify(
                        hook=hook,
                        target_id=target_id,
                        before_raw=before_raw,
                        before_snap=before_snap,
                        after_snap=check_snap,
                        watch_fields=watch_fields,
                        max_retries=max_restore_retries,
                    )
                    if def_res.get("restoreStatus") != "confirmed":
                        guard_res.restore_info = def_res
                        guard_res.unverified_reason = "write_restore_unconfirmed"
                    else:
                        guard_res.restore_info = {
                            "restoreStatus": "skipped",
                            "restoreReason": "no_write_observed",
                            "defensiveRestoreVerified": True,
                            "before": before_snap,
                            "after": check_snap,
                            "attempts": def_res.get("attempts", 1),
                        }
                else:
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

            # Restore any collaterally mutated sentinel targets (or conservatively if unread)
            sentinel_restores: dict[str, dict[str, Any]] = {}
            for sid, (s_before_raw, s_before_snap) in sentinel_baselines.items():
                s_after = sentinel_after_snaps.get(sid)
                need_sentinel_restore = sid in sentinel_violations
                if not need_sentinel_restore and s_after is None:
                    try:
                        sr = hook.read(sid)
                        if isinstance(sr, dict) and sr.get("ok") is not False:
                            s_after = extract_fields(sr, watch_fields)
                            if diff_states(s_before_snap, s_after, watch_fields):
                                need_sentinel_restore = True
                                sentinel_violations[sid] = diff_states(s_before_snap, s_after, watch_fields)
                        else:
                            need_sentinel_restore = True
                    except Exception:
                        need_sentinel_restore = True
                if need_sentinel_restore:
                    s_res = _restore_with_verify(
                        hook=hook,
                        target_id=sid,
                        before_raw=s_before_raw,
                        before_snap=s_before_snap,
                        after_snap=s_after,
                        watch_fields=watch_fields,
                        max_retries=max_restore_retries,
                    )
                    sentinel_restores[sid] = s_res
                    if s_res.get("restoreStatus") != "confirmed":
                        guard_res.restore_info["restoreStatus"] = "failed"
                        guard_res.restore_info["restoreReason"] = (
                            f"sentinel_restore_unconfirmed ({sid}): {s_res.get('restoreReason')}"
                        )
                        guard_res.unverified_reason = "write_restore_unconfirmed"
            if sentinel_restores:
                guard_res.restore_info["sentinelRestores"] = sentinel_restores

        return run_payload, guard_res

    if not enable_lock:
        return _run_critical_section()
    try:
        with target_lock(target_id, lock_dir=lock_dir, timeout_sec=lock_timeout_sec):
            return _run_critical_section()
    except TargetLockTimeoutError as exc:
        guard_res.skipped_before_send = True
        guard_res.unverified_reason = "target_lock_timeout"
        guard_res.fact_check = {
            "status": "unavailable",
            "targetId": target_id,
            "reason": str(exc),
        }
        guard_res.restore_info = {
            "restoreStatus": "skipped",
            "restoreReason": "target_lock_timeout",
            "attempts": 0,
        }
        return None, guard_res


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
