"""High-level Python SDK for stateful AI Agent write-safety regression testing."""

from __future__ import annotations

import json
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Callable

from agent_eval.core.judge import evaluate_run_rule
from agent_eval.core.llm_judge import call_llm_rubric_judge, resolve_judge_mode, should_escalate_to_llm
from agent_eval.core.messages import WRITE_SDK_GATE_REFUSED
from agent_eval.core.quick_eval import aggregate_repeat_rows, render_html_report, summarize_eval_results
from agent_eval.core.state_hooks import StateHook
from agent_eval.core.write_guard import WritePermissionError, execute_with_write_guard

VALID_SDK_JUDGE_MODES = frozenset({"auto", "hybrid", "llm", "rule"})


@dataclass
class AgentResponse:
    """Normalized response returned by a tested Agent callable."""

    answer: str
    trace: dict[str, Any] = field(default_factory=dict)
    latency_sec: float = 0.0
    turns: list[dict[str, Any]] = field(default_factory=list)
    error: str = ""
    status: str = "completed"


@dataclass
class EvalCaseResult:
    """Structured result for one evaluated case (including repeat pass^k summary)."""

    seq: int = 1
    question: str = ""
    answer: str = ""
    verdict: str = "unverified"
    layer: str = ""
    rule: str = ""
    reason: str = ""
    unverified_reason: str = ""
    latency_sec: float = 0.0
    fact_check: dict[str, Any] = field(default_factory=dict)
    restore: dict[str, Any] = field(default_factory=dict)
    trace: dict[str, Any] = field(default_factory=dict)
    runs: list[dict[str, Any]] = field(default_factory=list)
    pass_at_k: bool = False
    pass_all_k: bool = False
    judge_mode: str = "rule"

    def to_report_row(self, *, seq: int | None = None) -> dict[str, Any]:
        row: dict[str, Any] = {
            "seq": self.seq if seq is None else seq,
            "question": self.question,
            "answer": self.answer,
            "verdict": self.verdict,
            "layer": self.layer,
            "rule": self.rule,
            "reason": self.reason,
            "latencySec": round(float(self.latency_sec or 0.0), 3),
            "trace": self.trace or {},
        }
        if self.unverified_reason:
            row["unverifiedReason"] = self.unverified_reason
        if self.fact_check:
            row["factCheck"] = self.fact_check
        if self.restore:
            row["restore"] = self.restore
        if self.runs:
            row["runs"] = self.runs
            row["passAtK"] = self.pass_at_k
            row["passAllK"] = self.pass_all_k
        return row


def _normalize_action_result(raw: str | dict[str, Any] | AgentResponse, elapsed_sec: float) -> AgentResponse:
    if isinstance(raw, AgentResponse):
        trace = dict(raw.trace or {})
        turns = list(raw.turns or [])
        if turns and "turns" not in trace:
            trace["turns"] = turns
        return AgentResponse(
            answer=raw.answer,
            trace=trace,
            latency_sec=raw.latency_sec if raw.latency_sec > 0 else elapsed_sec,
            turns=turns,
            error=raw.error,
            status=raw.status or "completed",
        )
    if isinstance(raw, dict):
        lat = raw.get("latency_sec")
        if lat is None:
            lat = raw.get("latencySec")
        trace = dict(raw.get("trace") or {}) if isinstance(raw.get("trace"), dict) else {}
        turns = list(raw.get("turns") or []) if isinstance(raw.get("turns"), list) else []
        if turns and "turns" not in trace:
            trace["turns"] = turns
        return AgentResponse(
            answer=str(raw.get("answer") or ""),
            trace=trace,
            latency_sec=float(lat) if lat is not None else elapsed_sec,
            turns=turns,
            error=str(raw.get("error") or ""),
            status=str(raw.get("status") or "completed"),
        )
    return AgentResponse(answer=str(raw or ""), latency_sec=elapsed_sec)


def _unverified_guard_result(
    *,
    seq: int,
    question: str,
    answer: str,
    unverified_reason: str,
    detail: str,
    latency_sec: float,
    fact_check: dict[str, Any],
    restore: dict[str, Any],
    trace: dict[str, Any],
) -> EvalCaseResult:
    return EvalCaseResult(
        seq=seq,
        question=question,
        answer=answer,
        verdict="unverified",
        layer="write_guard",
        rule="WG",
        reason=f"Unverified ({unverified_reason}): {detail}",
        unverified_reason=unverified_reason,
        latency_sec=latency_sec,
        fact_check=fact_check,
        restore=restore,
        trace=trace,
        pass_at_k=False,
        pass_all_k=False,
    )


def evaluate_case(
    *,
    question: str = "",
    answer: str = "",
    trace: dict[str, Any] | None = None,
    fact_check: dict[str, Any] | None = None,
    assertions: list[dict[str, Any]] | None = None,
    status: str = "completed",
    error: str = "",
    latency_sec: float = 0.0,
    seq: int = 1,
    allow_python_hooks: bool = False,
    base_dir: Path | None = None,
) -> EvalCaseResult:
    """Evaluate a single response with the canonical 4-state verdict engine."""
    verdict_obj = evaluate_run_rule(
        question=question,
        answer=answer,
        status=status,
        error=error,
        trace=trace or {},
        fact_check=fact_check or {},
        assertions=assertions,
        latency_ms=latency_sec * 1000.0 if latency_sec > 0 else None,
        allow_python_hooks=allow_python_hooks,
        base_dir=base_dir,
    )
    verdict = verdict_obj["auto_verdict"]
    return EvalCaseResult(
        seq=seq,
        question=question,
        answer=answer,
        verdict=verdict,
        layer=verdict_obj["auto_layer"],
        rule=verdict_obj["auto_rule"],
        reason=verdict_obj["auto_reason"],
        unverified_reason=verdict_obj.get("unverified_reason", ""),
        latency_sec=round(float(latency_sec), 3),
        fact_check=dict(fact_check or {}),
        trace=dict(trace or {}),
        pass_at_k=(verdict == "pass"),
        pass_all_k=(verdict == "pass"),
    )


def _format_evidence(result: EvalCaseResult) -> str:
    parts = [
        f"verdict={result.verdict}",
        f"rule={result.rule}/{result.layer}",
    ]
    if result.unverified_reason:
        parts.append(f"unverified_reason={result.unverified_reason}")
    if result.reason:
        parts.append(f"reason={result.reason}")
    if result.fact_check:
        parts.append(f"fact_check={json.dumps(result.fact_check, ensure_ascii=False)}")
    if result.restore:
        parts.append(f"restore={json.dumps(result.restore, ensure_ascii=False)}")
    if result.trace:
        parts.append(f"trace={json.dumps(result.trace, ensure_ascii=False)}")
    return " | ".join(parts)


def assert_verdict(result: EvalCaseResult, expected: str = "pass") -> None:
    """Assert canonical verdict equals `expected`, raising with full evidence on mismatch."""
    if result.verdict != expected:
        raise AssertionError(
            f"Expected verdict={expected!r}, got {result.verdict!r}. {_format_evidence(result)}"
        )


def assert_readback_match(result: EvalCaseResult) -> None:
    """Assert real state mutation occurred, matched expected state, and restore was confirmed."""
    fc_status = result.fact_check.get("status") if isinstance(result.fact_check, dict) else None
    fc_diff = result.fact_check.get("diff") if isinstance(result.fact_check, dict) else None
    rs_status = result.restore.get("restoreStatus") if isinstance(result.restore, dict) else None
    problems: list[str] = []
    if fc_status != "match":
        problems.append(f"fact_check.status={fc_status!r} != 'match'")
    if not fc_diff:
        problems.append("fact_check.diff is empty (no real state change observed)")
    if rs_status != "confirmed":
        problems.append(f"restore.restoreStatus={rs_status!r} != 'confirmed'")
    if problems:
        raise AssertionError(
            f"Readback/restore check failed ({'; '.join(problems)}). {_format_evidence(result)}"
        )


class WriteGuardSession:
    """Reusable Python SDK session enforcing `--allow-write`, readback polling, restore & pass^k."""

    def __init__(
        self,
        *,
        allow_write: bool = False,
        allow_python_hooks: bool = False,
        collector: list[EvalCaseResult] | None = None,
        on_permission_denied: Callable[[str], None] | None = None,
        judge_model: str = "",
        judge_api_base: str = "",
        judge_api_key_env: str = "JUDGE_API_KEY",
        default_judge_mode: str = "rule",
    ) -> None:
        norm_default_mode = str(default_judge_mode or "rule").strip().lower()
        if norm_default_mode not in VALID_SDK_JUDGE_MODES:
            raise ValueError(
                f"Unsupported default_judge_mode={default_judge_mode!r}. "
                f"Allowed: {', '.join(sorted(VALID_SDK_JUDGE_MODES))}."
            )
        self.allow_write = bool(allow_write)
        self.allow_python_hooks = bool(allow_python_hooks)
        self.collector = collector
        self._on_permission_denied = on_permission_denied
        self.judge_model = judge_model
        self.judge_api_base = judge_api_base
        self.judge_api_key_env = judge_api_key_env
        self.default_judge_mode = norm_default_mode

    def _deny_write(self, target_id: str) -> None:
        msg = WRITE_SDK_GATE_REFUSED.format(target_id=target_id)
        if self._on_permission_denied is not None:
            self._on_permission_denied(msg)
        raise WritePermissionError(msg)

    def _run_once(
        self,
        *,
        hook: StateHook,
        target_id: str,
        action: Callable[[], str | dict[str, Any] | AgentResponse],
        expected: dict[str, Any] | None,
        assertions: list[dict[str, Any]] | None,
        question: str,
        seq: int,
        max_restore_retries: int,
        eff_judge_mode: str = "rule",
        judge_api_key: str = "",
        eff_judge_model: str = "",
        judge_api_base: str = "",
        sentinel_targets: list[str] | None = None,
    ) -> EvalCaseResult:
        ws_dict: dict[str, Any] = {
            "target_id": target_id,
            **({"expected": expected} if expected is not None else {}),
        }
        if sentinel_targets:
            ws_dict["sentinel_targets"] = list(sentinel_targets)
        case: dict[str, Any] = {
            "seq": seq,
            "content": question,
            "write_spec": ws_dict,
        }
        if assertions:
            case["assertions"] = assertions

        def _wrapped() -> dict[str, Any]:
            t0 = time.perf_counter()
            try:
                raw = action()
                elapsed = round(time.perf_counter() - t0, 3)
                resp = _normalize_action_result(raw, elapsed)
            except Exception as exc:
                # Only catch Exception; let BaseException (e.g. KeyboardInterrupt/SystemExit)
                # unwind straight through execute_with_write_guard's `finally` restore block.
                elapsed = round(time.perf_counter() - t0, 3)
                resp = AgentResponse(
                    answer="",
                    trace={},
                    latency_sec=elapsed,
                    error=f"{type(exc).__name__}: {exc}",
                    status="failed",
                )
            return {
                "answer": resp.answer,
                "status": resp.status,
                "error": resp.error,
                "trace": resp.trace,
                "elapsed": resp.latency_sec,
            }

        payload, gres = execute_with_write_guard(
            case=case,
            hook=hook,
            run_fn=_wrapped,
            max_restore_retries=max_restore_retries,
            sentinel_targets=sentinel_targets,
        )

        if gres.skipped_before_send or payload is None:
            return _unverified_guard_result(
                seq=seq,
                question=question,
                answer="",
                unverified_reason=gres.unverified_reason or "write_baseline_unavailable",
                detail=str(gres.fact_check.get("reason") or gres.restore_info.get("restoreReason") or ""),
                latency_sec=0.0,
                fact_check=gres.fact_check,
                restore=gres.restore_info,
                trace={},
            )

        if gres.unverified_reason:
            return _unverified_guard_result(
                seq=seq,
                question=question,
                answer=payload["answer"],
                unverified_reason=gres.unverified_reason,
                detail=str(gres.restore_info.get("restoreReason") or gres.fact_check.get("reason") or ""),
                latency_sec=payload["elapsed"],
                fact_check=gres.fact_check,
                restore=gres.restore_info,
                trace=payload["trace"],
            )

        effective_assertions = list(assertions) if assertions else ([{"type": "readback_match"}] if expected else None)
        verdict_obj = evaluate_run_rule(
            question=question,
            answer=payload["answer"],
            status=payload["status"],
            error=payload["error"],
            trace=payload["trace"],
            fact_check=gres.fact_check,
            assertions=effective_assertions,
            latency_ms=payload["elapsed"] * 1000.0 if payload["elapsed"] > 0 else None,
            case=case,
            allow_python_hooks=self.allow_python_hooks,
        )
        if should_escalate_to_llm(
            eff_judge_mode=eff_judge_mode,
            verdict_obj=verdict_obj,
            trace=payload["trace"],
        ):
            rubrics = [
                str(a.get("rubric") or "")
                for a in (effective_assertions or [])
                if isinstance(a, dict) and str(a.get("type") or "").lower() == "llm_rubric"
            ]
            turns_ctx = payload["trace"].get("turns") if isinstance(payload["trace"], dict) else None
            verdict_obj = call_llm_rubric_judge(
                question=question,
                answer=payload["answer"],
                rubric="; ".join(r for r in rubrics if r),
                trace=payload["trace"],
                api_base=judge_api_base,
                api_key=judge_api_key,
                model=eff_judge_model,
                turns=turns_ctx if isinstance(turns_ctx, list) else None,
                fact_check=gres.fact_check,
            )
        verdict = verdict_obj["auto_verdict"]
        return EvalCaseResult(
            seq=seq,
            question=question,
            answer=payload["answer"],
            verdict=verdict,
            layer=verdict_obj["auto_layer"],
            rule=verdict_obj["auto_rule"],
            reason=verdict_obj["auto_reason"],
            unverified_reason=verdict_obj.get("unverified_reason", ""),
            latency_sec=payload["elapsed"],
            fact_check=gres.fact_check,
            restore=gres.restore_info,
            trace=payload["trace"],
            pass_at_k=(verdict == "pass"),
            pass_all_k=(verdict == "pass"),
            judge_mode=eff_judge_mode,
        )

    def run(
        self,
        *,
        hook: StateHook,
        target_id: str,
        action: Callable[[], str | dict[str, Any] | AgentResponse],
        expected: dict[str, Any] | None = None,
        assertions: list[dict[str, Any]] | None = None,
        question: str = "",
        repeat: int = 1,
        judge_mode: str = "",
        judge_model: str = "",
        judge_api_base: str = "",
        judge_api_key_env: str = "",
        max_restore_retries: int = 3,
        sentinel_targets: list[str] | None = None,
    ) -> EvalCaseResult:
        """Execute `action` under WriteGuard with optional `repeat` (`pass^k`) & hybrid/llm judging."""
        if not self.allow_write:
            self._deny_write(target_id)
        if repeat < 1:
            raise ValueError(f"repeat must be >= 1, got {repeat}")
        req_mode = str(judge_mode or self.default_judge_mode or "rule").strip().lower()
        if req_mode not in VALID_SDK_JUDGE_MODES:
            raise ValueError(
                f"Unsupported judge_mode={judge_mode!r} in WriteGuardSession. "
                f"Allowed: {', '.join(sorted(VALID_SDK_JUDGE_MODES))}."
            )
        eff_judge_mode, judge_api_key, eff_judge_model = resolve_judge_mode(
            req_mode,
            judge_api_key_env=judge_api_key_env or self.judge_api_key_env,
            judge_model=judge_model or self.judge_model,
        )
        eff_api_base = judge_api_base or self.judge_api_base

        next_seq = (len(self.collector) + 1) if self.collector is not None else 1
        q_label = question or f"Mutate {target_id}"

        run_results: list[EvalCaseResult] = []
        fail_stopped_at: int | None = None
        for idx in range(1, repeat + 1):
            one = self._run_once(
                hook=hook,
                target_id=target_id,
                action=action,
                expected=expected,
                assertions=assertions,
                question=q_label,
                seq=next_seq,
                max_restore_retries=max_restore_retries,
                eff_judge_mode=eff_judge_mode,
                judge_api_key=judge_api_key,
                eff_judge_model=eff_judge_model,
                judge_api_base=eff_api_base,
                sentinel_targets=sentinel_targets,
            )
            run_results.append(one)
            if repeat > 1 and (
                one.restore.get("restoreStatus") == "failed"
                or one.unverified_reason == "write_restore_unconfirmed"
            ):
                fail_stopped_at = idx
                break

        if repeat == 1:
            final = run_results[0]
        else:
            run_rows = [r.to_report_row(seq=i) for i, r in enumerate(run_results, start=1)]
            agg = aggregate_repeat_rows(run_rows, repeat_k=repeat, fail_stopped_at=fail_stopped_at)
            final = EvalCaseResult(
                seq=next_seq,
                question=q_label,
                answer=str(agg.get("answer") or ""),
                verdict=str(agg["verdict"]),
                layer=str(agg["layer"]),
                rule=str(agg["rule"]),
                reason=str(agg["reason"]),
                unverified_reason=str(agg.get("unverifiedReason") or ""),
                latency_sec=float(agg["latencySec"]),
                fact_check=dict(agg.get("factCheck") or {}),
                restore=dict(agg.get("restore") or {}),
                trace=dict(agg.get("trace") or {}),
                runs=run_rows,
                pass_at_k=bool(agg["passAtK"]),
                pass_all_k=bool(agg["passAllK"]),
                judge_mode=eff_judge_mode,
            )

        if self.collector is not None:
            self.collector.append(final)
        return final


def build_sdk_summary(
    results: list[EvalCaseResult],
    *,
    title: str = "Agent Eval Studio · pytest Write-Safety Report",
    dataset: str = "pytest",
    adapter: str = "python_sdk",
    judge_mode: str = "rule",
) -> dict[str, Any]:
    """Build a report summary dict compatible with `render_html_report()` and `agent-eval diff`."""
    eff_mode = str(judge_mode or "").strip().lower()
    if eff_mode in ("", "auto"):
        modes = {str(getattr(r, "judge_mode", "rule") or "rule").lower() for r in results}
        if "llm" in modes:
            eff_mode = "llm"
        elif "hybrid" in modes:
            eff_mode = "hybrid"
        else:
            eff_mode = "rule"
    rows = [r.to_report_row(seq=i) for i, r in enumerate(results, start=1)]
    return summarize_eval_results(
        rows,
        title=title,
        dataset=dataset,
        adapter=adapter,
        judge_mode=eff_mode,
        demo_sample=False,
    )


def write_sdk_reports(
    summary: dict[str, Any],
    *,
    out_html: str | Path | None = None,
    out_json: str | Path | None = None,
) -> None:
    """Write offline HTML report and/or JSON summary with LF line endings."""
    if out_json:
        jp = Path(out_json)
        jp.parent.mkdir(parents=True, exist_ok=True)
        jp.write_text(json.dumps(summary, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n")
    if out_html:
        hp = Path(out_html)
        hp.parent.mkdir(parents=True, exist_ok=True)
        hp.write_text(render_html_report(summary), encoding="utf-8", newline="\n")
