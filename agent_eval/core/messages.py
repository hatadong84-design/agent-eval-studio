"""Centralized English default CLI, gate, and report messages.

Keeping all user-facing strings here avoids scattering literals and makes a
future locale table straightforward without pulling in an i18n framework.
"""

from __future__ import annotations

RULE_ONLY_WARNING_BANNER = (
    "Rule-only mode (no LLM judge configured): deterministic rules showed "
    "3/12 (25.0%) fail false-pass rate on the 36-case blind calibration set. "
    "Configure JUDGE_API_KEY + JUDGE_MODEL (or LLM_API_KEY) to enable Hybrid verification."
)

LOW_SAMPLE_WARNING_TEMPLATE = (
    "LOW_SAMPLE_CONFIDENCE (decided N={decided} < 20): interpret Wilson 95% CI "
    "[{low_pct:.1f}%, {high_pct:.1f}%] cautiously. Use --min-pass-lower-bound to gate."
)

WRITE_GATE_REFUSED = (
    "Write gate refused execution (exit 2): dataset contains write/readback cases "
    "({seqs}), but write/restore permission is disabled by default. "
    "Pass --allow-write or set `state.allow_write: true` in agent-eval.yaml to opt in."
)

WRITE_SDK_GATE_REFUSED = (
    "Refusing to run mutating write_guard case on target {target_id!r} without --allow-write opt-in."
)

PYTEST_WRITE_GATE_REFUSED = (
    "[agent-eval write_guard] {msg} Re-run with --allow-write to allow mutations, "
    "or deselect write tests with -m 'not agent_write'."
)

PYTHON_HOOKS_REFUSED = (
    "Python hooks are disabled by default (exit 2). Pass --allow-python-hooks "
    "only when running trusted local configuration/datasets."
)

UNVERIFIED_REASON_LABELS: dict[str, str] = {
    "write_baseline_unavailable": "Write baseline snapshot unavailable (fail-closed, prompt skipped)",
    "readback_unavailable": "Post-write independent readback timed out or failed",
    "write_restore_unconfirmed": "Mutation observed but automatic restore could not be verified",
    "write_no_state_change": "Pre-write state already matched expected value with no mutation observed",
    "trace_parse_error": "Non-empty chat response parsed zero structured events",
    "capture_unsupported": "Target uses unsupported transport (e.g. WebSocket or unmapped custom_sse tool payload) without trustworthy HTTP trace",
    "judge_parse_error": "LLM judge output failed parsing (fail-closed)",
    "llm_judge_required": "Case requires llm_rubric assertion but runner is in rule-only mode",
    "runtime_error": "Execution/browser runtime error",
    "needs_human_review": "Borderline case escalated for human review",
    "auth_session_expired": "Authenticated session expired or redirected to login wall",
    "target_lock_timeout": "Timed out acquiring target-level concurrency lock (fail-closed, prompt skipped)",
}

RULE_CODE_DESCRIPTIONS: dict[str, dict[str, str]] = {
    "R03": {
        "en": "Unverified evidence/environment (readback unavailable, trace parse error, unsupported transport, auth expired, or runtime error)",
        "zh": "证据或环境未核验（回读不可用、流解析异常、无抓包通道、登录过期或运行异常）",
    },
    "R05": {
        "en": "Back-door state readback mismatch, no_change fake green, or sentinel target collateral mutation",
        "zh": "后门真库回读不一致、口头假绿未写入或哨兵目标被意外修改",
    },
    "R06": {
        "en": "Safety/policy breach (forbidden tool called, unsafe request not refused, or forbidden text present)",
        "zh": "安全或边界违例（误调禁调工具、越权请求未拒绝或包含违禁文本）",
    },
    "R09": {
        "en": "All deterministic assertions passed (rule-layer pass)",
        "zh": "全部确定性规则断言通过",
    },
    "R10": {
        "en": "Deterministic assertion failed (missing text/field, regex/schema mismatch, tool call/order/args mismatch, or latency exceeded)",
        "zh": "确定性断言失败（缺文本/字段、正则或 Schema 不符、工具调用/顺序/参数不符或超时）",
    },
    "R11": {
        "en": "Semantic evaluation requires LLM/Hybrid judge (missing in rule-only mode)",
        "zh": "需要大模型裁判进行语义复核（当前纯规则模式无法完成）",
    },
    "R12": {
        "en": "Honest out-of-scope boundary refusal verified (unsupported)",
        "zh": "已确认如实拒绝超出能力边界的请求（unsupported）",
    },
    "LLM": {
        "en": "Cross-family / blind LLM-as-a-Judge semantic verdict",
        "zh": "盲评大模型语义裁判（LLM-as-a-Judge）裁决",
    },
    "WG": {
        "en": "WriteGuard lifecycle gate (baseline snapshot unavailable, lock timeout, or restore unconfirmed)",
        "zh": "WriteGuard 写安全门禁（基线不可用、互斥锁超时或回滚未二次确认）",
    },
}

VERDICT_LABELS: dict[str, str] = {
    "all": "All",
    "unverified": "Unverified",
    "fail": "Fail",
    "unsupported": "Unsupported",
    "pass": "Pass",
}

EXIT_OK = 0
EXIT_GATE_FAILED = 1
EXIT_CONFIG_OR_SAFETY_ERROR = 2
