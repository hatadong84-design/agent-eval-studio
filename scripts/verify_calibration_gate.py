#!/usr/bin/env python3
"""Release gate for calibration & diagnostic artifacts (Python port of verify-calibration-gate.mjs).

Fails closed (non-zero exit, leaves `docs/` untouched) if ANY integrity invariant fails.
Zero external dependencies (stdlib only).
"""

from __future__ import annotations

import hashlib
import json
import math
import os
import re
import sys
from pathlib import Path
from typing import Any, Callable

SECRET_PATTERNS = [
    re.compile(r"\bsk-(?:proj-|live-|test-)?[A-Za-z0-9_-]{20,}\b"),
    re.compile(r"\bBearer\s+[A-Za-z0-9._-]{24,}\b"),
    re.compile(r"\bghp_[A-Za-z0-9]{36}\b"),
]

FAMILY_ALIASES = {
    "zai-org": "zhipu",
    "glm": "zhipu",
    "chatglm": "zhipu",
}

KNOWN_FAMILIES = {
    "deepseek": ["deepseek"],
    "qwen": ["qwen"],
    "openai": ["gpt-", "o1-", "o3-", "o4-"],
    "anthropic": ["claude"],
    "google": ["gemini"],
    "meta": ["llama"],
    "zhipu": ["glm-", "chatglm", "zai-org"],
    "moonshot": ["kimi", "moonshot"],
    "minimax": ["minimax", "abab"],
    "mistral": ["mistral", "mixtral"],
    "baichuan": ["baichuan"],
    "yi": ["yi-"],
}

HEX16_RE = re.compile(r"^[0-9a-f]{16}$", re.IGNORECASE)
HEX64_RE = re.compile(r"^[0-9a-f]{64}$")


def normalize_family(family: Any) -> str:
    low = str(family or "").strip().lower()
    return FAMILY_ALIASES.get(low, low)


def infer_family_from_model(model_name: Any) -> str | None:
    low = str(model_name or "").strip().lower()
    if not low:
        return None
    tail = low.split("/")[-1] or low
    for family, tokens in KNOWN_FAMILIES.items():
        if any(tok in low or tok in tail for tok in tokens):
            return normalize_family(family)
    return None


def compute_answer_set_hash(results: list[dict[str, Any]]) -> str:
    sorted_rows = sorted(results, key=lambda r: float(r.get("seq", 0)))
    pairs = [[int(r.get("seq", 0)), str("" if r.get("answer") is None else r.get("answer"))] for r in sorted_rows]
    serialized = json.dumps(pairs, ensure_ascii=False)
    return hashlib.sha256(serialized.encode("utf-8")).hexdigest()[:16]


def compute_lf_sha256_short(data: bytes | str) -> str:
    text = data.decode("utf-8") if isinstance(data, (bytes, bytearray)) else str(data or "")
    normalized = text.replace("\r\n", "\n")
    return hashlib.sha256(normalized.encode("utf-8")).hexdigest()[:16]


def _comb(n: int, k: int) -> int:
    if k < 0 or k > n:
        return 0
    return math.comb(n, k)


def _approx_eq(a: Any, b: Any, tol: float = 1e-4) -> bool:
    try:
        fa = float(a)
        fb = float(b)
    except (TypeError, ValueError):
        return False
    return math.isfinite(fa) and math.isfinite(fb) and abs(fa - fb) <= tol


def _check_secrets(raw_text: str, errors: list[str], label: str) -> None:
    for pat in SECRET_PATTERNS:
        if pat.search(raw_text):
            errors.append(f"secret pattern matched in {label} JSON ({pat.pattern})")
            break


def _validate_redaction_metadata(data: dict[str, Any], errors: list[str], label: str) -> None:
    sha = data.get("sourceSha256")
    if sha is not None and not HEX64_RE.match(str(sha)):
        errors.append(f"{label} sourceSha256 must be 64-char lowercase hex, got {json.dumps(sha)}")
    if data.get("redacted") is True:
        if not (float(data.get("redactedMatches") or 0) > 0):
            errors.append(f"{label} redacted=true requires redactedMatches > 0")
        paths = data.get("redactedPaths")
        if not isinstance(paths, list) or len(paths) == 0:
            errors.append(f"{label} redacted=true requires non-empty redactedPaths")
    elif data.get("redacted") is False:
        if float(data.get("redactedMatches") or 0) != 0:
            errors.append(f"{label} redacted=false requires redactedMatches === 0")
        paths = data.get("redactedPaths")
        if isinstance(paths, list) and len(paths) != 0:
            errors.append(f"{label} redacted=false requires empty redactedPaths")


def _verify_reliability_summary_block(
    declared: Any,
    case_trials: list[dict[str, Any]],
    k: int,
    passed_getter: Callable[[dict[str, Any]], bool],
    label: str,
    errors: list[str],
) -> None:
    if not isinstance(declared, dict):
        errors.append(f"{label} missing summary object")
        return
    n_cases = len(case_trials)
    if declared.get("caseCount") != n_cases:
        errors.append(f"{label}.caseCount mismatch: declared={declared.get('caseCount')}, derived={n_cases}")
    if declared.get("k") != k:
        errors.append(f"{label}.k mismatch: declared={declared.get('k')}, expected={k}")
    declared_cases = {
        int(c["seq"]): c for c in (declared.get("cases") if isinstance(declared.get("cases"), list) else [])
    }
    sum_at1 = sum_atk = sum_pow_emp = sum_pow_unb = 0.0
    flipped_cases = 0

    for ct in case_trials:
        trials = ct.get("trials") if isinstance(ct.get("trials"), list) else []
        n = len(trials)
        c = sum(1 for t in trials if passed_getter(t))
        p1 = c / n if n > 0 else 0.0
        pk = (1.0 - _comb(n - c, k) / _comb(n, k)) if (n >= k and k > 0) else 0.0
        p_pow_emp = (c / n) ** k if n > 0 else 0.0
        p_pow_unb = (_comb(c, k) / _comb(n, k)) if (n >= k and k > 0) else 0.0
        if 0 < c < n:
            flipped_cases += 1
        sum_at1 += p1
        sum_atk += pk
        sum_pow_emp += p_pow_emp
        sum_pow_unb += p_pow_unb

        dc = declared_cases.get(int(ct.get("seq", 0)))
        if dc:
            if dc.get("n") != n or dc.get("c") != c:
                errors.append(f"{label}.cases[Q{ct.get('seq')}] n/c mismatch: declared={dc.get('n')}/{dc.get('c')}, derived={n}/{c}")
            if not _approx_eq(dc.get("passAt1"), p1):
                errors.append(f"{label}.cases[Q{ct.get('seq')}].passAt1 mismatch")
            if not _approx_eq(dc.get("passAtK"), pk):
                errors.append(f"{label}.cases[Q{ct.get('seq')}].passAtK mismatch")
            ppk = dc.get("passPowerK") if isinstance(dc.get("passPowerK"), dict) else {}
            if not _approx_eq(ppk.get("empirical"), p_pow_emp):
                errors.append(f"{label}.cases[Q{ct.get('seq')}].passPowerK.empirical mismatch")
            if not _approx_eq(ppk.get("unbiased"), p_pow_unb):
                errors.append(f"{label}.cases[Q{ct.get('seq')}].passPowerK.unbiased mismatch")

    mean_at1 = sum_at1 / n_cases if n_cases > 0 else 0.0
    mean_atk = sum_atk / n_cases if n_cases > 0 else 0.0
    mean_pow_emp = sum_pow_emp / n_cases if n_cases > 0 else 0.0
    mean_pow_unb = sum_pow_unb / n_cases if n_cases > 0 else 0.0
    flip_rate = flipped_cases / n_cases if n_cases > 0 else 0.0

    if not _approx_eq(declared.get("meanPassAt1"), mean_at1):
        errors.append(f"{label}.meanPassAt1 mismatch: declared={declared.get('meanPassAt1')}, derived={mean_at1:.4f}")
    if not _approx_eq(declared.get("meanPassAtK"), mean_atk):
        errors.append(f"{label}.meanPassAtK mismatch: declared={declared.get('meanPassAtK')}, derived={mean_atk:.4f}")
    if not _approx_eq(declared.get("meanPassPowerKEmpirical"), mean_pow_emp):
        errors.append(f"{label}.meanPassPowerKEmpirical mismatch: declared={declared.get('meanPassPowerKEmpirical')}, derived={mean_pow_emp:.4f}")
    if not _approx_eq(declared.get("meanPassPowerKUnbiased"), mean_pow_unb):
        errors.append(f"{label}.meanPassPowerKUnbiased mismatch: declared={declared.get('meanPassPowerKUnbiased')}, derived={mean_pow_unb:.4f}")
    if declared.get("flippedCases") != flipped_cases:
        errors.append(f"{label}.flippedCases mismatch: declared={declared.get('flippedCases')}, derived={flipped_cases}")
    if not _approx_eq(declared.get("flipRate"), flip_rate):
        errors.append(f"{label}.flipRate mismatch: declared={declared.get('flipRate')}, derived={flip_rate:.4f}")


def validate_calibration_candidate(
    data: Any,
    *,
    raw_text: str = "",
    expected_dataset_hash: str | None = None,
    max_parse_errors: int = 0,
    allow_multi_model: bool = False,
) -> list[str]:
    errors: list[str] = []
    if not isinstance(data, dict):
        return ["candidate JSON is not an object"]
    if data.get("mode") != "live":
        errors.append(f'mode must be "live", got {json.dumps(data.get("mode"))}')
    if data.get("metricsSuppressed") is True:
        errors.append("metricsSuppressed must not be true")
    if data.get("blind") is not True:
        errors.append(f'blind must be true, got {json.dumps(data.get("blind"))}')
    if data.get("selfJudge") is not False:
        errors.append(f'selfJudge must be false, got {json.dumps(data.get("selfJudge"))}')
    if data.get("familySource") != "explicit":
        errors.append(f'familySource must be "explicit", got {json.dumps(data.get("familySource"))}')
    jpv = data.get("judgePromptVersion")
    if not isinstance(jpv, str) or not jpv.strip():
        errors.append(f"judgePromptVersion must be a non-empty string, got {json.dumps(jpv)}")

    norm_target = normalize_family(data.get("targetFamily"))
    norm_judge = normalize_family(data.get("judgeFamily"))
    inferred_judge = infer_family_from_model(data.get("judgeModel")) if data.get("judgeModel") else None
    if inferred_judge and norm_judge and inferred_judge != norm_judge:
        errors.append(f"judgeModel family mismatch: model={data.get('judgeModel')} inferred={inferred_judge}, declared={norm_judge}")
    if norm_target and norm_judge and norm_target == norm_judge:
        errors.append(f"same canonical family rejected: target={norm_target}, judge={norm_judge}")
    derived_cross = bool(norm_target and norm_judge and norm_target != norm_judge)
    if data.get("crossFamily") is not True or not derived_cross:
        errors.append(f"crossFamily must be true (target={norm_target or data.get('targetFamily')}, judge={norm_judge or data.get('judgeFamily')})")

    if expected_dataset_hash and data.get("datasetHash") != expected_dataset_hash:
        errors.append(f"datasetHash mismatch: candidate={data.get('datasetHash')}, expected={expected_dataset_hash}")

    models = data.get("models") if isinstance(data.get("models"), list) else []
    if len(models) < 1:
        errors.append("models array must contain at least 1 model")
    if not allow_multi_model and len(models) > 1:
        errors.append(f"expected single primary model (found {len(models)}); pass --allow-multi-model to override")

    judge_model_str = str(data.get("judgeModel") or "").strip()
    if judge_model_str and any(str((m or {}).get("model") or "").strip() == judge_model_str for m in models):
        errors.append(f"selfJudge detected: judgeModel ({data.get('judgeModel')}) matches a target model")

    unique_cases = int(data.get("uniqueCases") or 0)
    if unique_cases < 36:
        errors.append(f"uniqueCases must be >= 36, got {unique_cases}")

    tc = data.get("truthCounts") if isinstance(data.get("truthCounts"), dict) else {}
    if int(tc.get("pass") or 0) < 18:
        errors.append(f"truth.pass must be >= 18, got {tc.get('pass')}")
    if int(tc.get("unsupported") or 0) < 6:
        errors.append(f"truth.unsupported must be >= 6, got {tc.get('unsupported')}")
    if int(tc.get("fail") or 0) < 12:
        errors.append(f"truth.fail must be >= 12, got {tc.get('fail')}")
    holdout_count = int(data.get("holdoutCount") or 0)
    if holdout_count < 4:
        errors.append(f"holdoutCount must be >= 4, got {holdout_count}")

    parse_error_count = int(data.get("parseErrorCount") or 0)
    if parse_error_count > max_parse_errors:
        errors.append(f"parseErrorCount ({parse_error_count}) exceeds threshold ({max_parse_errors})")

    total_derived_parse_errors = 0
    for m in models:
        model_name = m.get("model")
        inferred_target = infer_family_from_model(model_name) if model_name else None
        if inferred_target and norm_target and inferred_target not in norm_target.split(","):
            errors.append(f"targetModel family mismatch: model={model_name} inferred={inferred_target}, declared={norm_target}")
        results = m.get("results") if isinstance(m.get("results"), list) else []
        seen_seq: set[Any] = set()
        live_total = live_empty = holdout_derived = parse_err_derived = 0
        truth_derived = {"pass": 0, "fail": 0, "unsupported": 0}
        sys_prompt_hashes: set[str] = set()
        any_sys = missing_sys = False

        for r in results:
            seq = r.get("seq")
            if seq in seen_seq:
                errors.append(f"duplicate seq {seq} in model {model_name}")
            seen_seq.add(seq)
            if r.get("source") == "live_generation":
                live_total += 1
                if not str(r.get("answer") or "").strip():
                    live_empty += 1
            if r.get("split") == "holdout":
                holdout_derived += 1
            ev = r.get("expectedVerdict")
            if ev in truth_derived:
                truth_derived[ev] += 1
            if r.get("parseError") is True:
                parse_err_derived += 1
            jph = r.get("judgePromptHash")
            if not jph or jph == "mock" or not HEX16_RE.match(str(jph)):
                errors.append(f"invalid judgePromptHash on {model_name} Q{seq}")
            if r.get("judgeSystemPromptHash"):
                any_sys = True
                sys_prompt_hashes.add(str(r["judgeSystemPromptHash"]))
            else:
                missing_sys = True
            if not r.get("routeReason"):
                errors.append(f"missing routeReason on {model_name} Q{seq}")

        total_derived_parse_errors += parse_err_derived
        if live_total < 24:
            errors.append(f"model {model_name} has only {live_total} live_generation cases (<24)")
        if live_empty > 0:
            errors.append(f"model {model_name} has {live_empty} empty live answers")
        if len(seen_seq) != unique_cases:
            errors.append(f"uniqueCases mismatch on {model_name}: declared={unique_cases}, derived={len(seen_seq)}")
        if holdout_derived != holdout_count:
            errors.append(f"holdoutCount mismatch on {model_name}: declared={holdout_count}, derived={holdout_derived}")
        for key in ("pass", "fail", "unsupported"):
            if truth_derived[key] != int(tc.get(key) or 0):
                errors.append(f"truthCounts.{key} mismatch on {model_name}: declared={tc.get(key)}, derived={truth_derived[key]}")
        if any_sys:
            if missing_sys:
                errors.append(f"judgeSystemPromptHash partially missing on {model_name}")
            if len(sys_prompt_hashes) > 1:
                errors.append(f"judgeSystemPromptHash inconsistent on {model_name}: found {len(sys_prompt_hashes)} distinct values")
        if m.get("answerSetHash"):
            recomputed = compute_answer_set_hash(results)
            if m["answerSetHash"] != recomputed:
                errors.append(f"answerSetHash mismatch on {model_name}: stored={m['answerSetHash']}, recomputed={recomputed}")

    if total_derived_parse_errors != parse_error_count:
        errors.append(f"parseErrorCount mismatch: declared={parse_error_count}, derivedFromResults={total_derived_parse_errors}")
    if isinstance(data.get("parseErrors"), list) and len(data["parseErrors"]) != parse_error_count:
        errors.append(f"parseErrors array length mismatch: len={len(data['parseErrors'])}, parseErrorCount={parse_error_count}")
    if data.get("answerSetHash") and len(models) == 1 and isinstance(models[0].get("results"), list):
        recomputed_top = compute_answer_set_hash(models[0]["results"])
        if data["answerSetHash"] != recomputed_top:
            errors.append(f"top-level answerSetHash mismatch: stored={data['answerSetHash']}, recomputed={recomputed_top}")

    _check_secrets(raw_text, errors, "candidate")
    return errors


def validate_probe_artifact(data: Any, *, raw_text: str = "", max_parse_errors: int = 0) -> list[str]:
    errors: list[str] = []
    if not isinstance(data, dict):
        return ["probe JSON is not an object"]
    if not data.get("judgePromptVersion") or not isinstance(data.get("judgePromptVersion"), str):
        errors.append("probe missing judgePromptVersion")
    if not data.get("judgeModel") or not isinstance(data.get("judgeModel"), str):
        errors.append("probe missing judgeModel")
    results = data.get("results") if isinstance(data.get("results"), list) else []
    if len(results) < 1:
        errors.append("probe results must be non-empty")
    if data.get("total") != len(results):
        errors.append(f"probe total mismatch: declared={data.get('total')}, derived={len(results)}")
    hits = parse_errs = 0
    seen_seq: set[Any] = set()
    for r in results:
        seq = r.get("seq")
        if seq in seen_seq:
            errors.append(f"probe duplicate seq {seq}")
        seen_seq.add(seq)
        if r.get("predictedVerdict") == r.get("expectedVerdict"):
            hits += 1
        if r.get("parseError") is True:
            parse_errs += 1
        jph = r.get("judgePromptHash")
        if not jph or not HEX16_RE.match(str(jph)):
            errors.append(f"probe invalid judgePromptHash on Q{seq}")
    if data.get("hits") != hits:
        errors.append(f"probe hits mismatch: declared={data.get('hits')}, derived={hits}")
    if int(data.get("parseErrorCount") or 0) != parse_errs:
        errors.append(f"probe parseErrorCount mismatch: declared={data.get('parseErrorCount')}, derived={parse_errs}")
    if parse_errs > max_parse_errors:
        errors.append(f"probe parseErrorCount ({parse_errs}) exceeds threshold ({max_parse_errors})")
    _check_secrets(raw_text, errors, "probe")
    return errors


def validate_ablation_artifact(data: Any, *, raw_text: str = "") -> list[str]:
    errors: list[str] = []
    if not isinstance(data, dict):
        return ["ablation JSON is not an object"]
    if not data.get("baselinePromptVersion"):
        errors.append("ablation missing baselinePromptVersion")
    if not data.get("newPromptVersion"):
        errors.append("ablation missing newPromptVersion")
    matrix = data.get("ablation3x2") or data.get("ablation2x2")
    if not isinstance(matrix, dict) or len(matrix) < 4:
        errors.append("ablation matrix (ablation2x2 / ablation3x2) must contain at least 4 entries")
    else:
        for k, row in matrix.items():
            if not isinstance(row, dict) or not row.get("hybridStrict3Class") or not row.get("llmStrict3Class"):
                errors.append(f'ablation entry "{k}" missing required strict 3-class fields')
    for hash_field in ("baselineAnswerSetHash", "liveAnswerSetHash"):
        val = data.get(hash_field)
        if val and not HEX16_RE.match(str(val)):
            errors.append(f"ablation invalid {hash_field}: {val}")
    if isinstance(data.get("answerDiffSeqs"), list) and data.get("answerDiffCount") is not None:
        if data["answerDiffCount"] != len(data["answerDiffSeqs"]):
            errors.append(f"ablation answerDiffCount mismatch: declared={data['answerDiffCount']}, len={len(data['answerDiffSeqs'])}")
    _check_secrets(raw_text, errors, "ablation")
    return errors


def validate_reliability_artifact(
    data: Any,
    *,
    raw_text: str = "",
    expected_dataset_hash: str | None = None,
    max_parse_errors: int = 0,
) -> list[str]:
    errors: list[str] = []
    if not isinstance(data, dict):
        return ["reliability JSON is not an object"]
    if data.get("mode") != "live":
        errors.append(f'reliability mode must be "live", got {json.dumps(data.get("mode"))}')
    if data.get("diagnosticOnly") is not True:
        errors.append("reliability diagnosticOnly must be true")
    if data.get("metricsSuppressed") is True:
        errors.append("reliability metricsSuppressed must not be true")
    if expected_dataset_hash and data.get("datasetHash") != expected_dataset_hash:
        errors.append(f"reliability datasetHash mismatch: got {data.get('datasetHash')}, expected {expected_dataset_hash}")

    case_trials = data.get("caseTrials") if isinstance(data.get("caseTrials"), list) else []
    if len(case_trials) < 1:
        errors.append("reliability caseTrials must be non-empty")
    k = int(data.get("k") or 0)
    if k < 1:
        errors.append(f"reliability k must be >= 1, got {json.dumps(data.get('k'))}")

    _verify_reliability_summary_block(data.get("summary"), case_trials, k, lambda t: bool(t.get("passed")), "reliability.summary", errors)
    all_trials = [t for ct in case_trials for t in (ct.get("trials") if isinstance(ct.get("trials"), list) else [])]
    if data.get("judgeMode") == "hybrid":
        _verify_reliability_summary_block(
            data.get("ruleSummary"),
            case_trials,
            k,
            lambda t: bool(t["rulePassed"]) if t.get("rulePassed") is not None else bool(t.get("passed")),
            "reliability.ruleSummary",
            errors,
        )
        derived_escalated = sum(1 for t in all_trials if bool(t.get("escalatedReason")))
        if data.get("escalatedCalls") != derived_escalated:
            errors.append(f"reliability escalatedCalls mismatch: declared={data.get('escalatedCalls')}, derived={derived_escalated}")
        jp = data.get("judgeParseErrorCount")
        if not isinstance(jp, (int, float)) or isinstance(jp, bool) or not math.isfinite(jp):
            errors.append("reliability hybrid artifact missing numeric judgeParseErrorCount")
        else:
            derived_parse_errs = sum(1 for t in all_trials if t.get("judgeParseError") is True)
            if jp != derived_parse_errs:
                errors.append(f"reliability judgeParseErrorCount mismatch: declared={jp}, derived={derived_parse_errs}")
            if derived_parse_errs > max_parse_errors:
                errors.append(f"reliability judgeParseErrorCount ({derived_parse_errs}) exceeds threshold ({max_parse_errors})")

    _validate_redaction_metadata(data, errors, "reliability")
    _check_secrets(raw_text, errors, "reliability")
    return errors


def validate_multiturn_artifact(
    data: Any,
    *,
    raw_text: str = "",
    expected_dataset_hash: str | None = None,
) -> list[str]:
    errors: list[str] = []
    if not isinstance(data, dict):
        return ["multiturn JSON is not an object"]
    if data.get("mode") not in ("live", "offline_replay"):
        errors.append(f'multiturn mode must be "live" or "offline_replay", got {json.dumps(data.get("mode"))}')
    if data.get("metricsSuppressed") is True:
        errors.append("multiturn metricsSuppressed must not be true")
    if data.get("mode") == "offline_replay":
        if data.get("modelCallsMade") != 0:
            errors.append(f'multiturn offline_replay requires modelCallsMade === 0, got {json.dumps(data.get("modelCallsMade"))}')
        if not isinstance(data.get("replayedFrom"), str) or not data.get("replayedFrom"):
            errors.append("multiturn offline_replay requires non-empty replayedFrom")
    if expected_dataset_hash and data.get("datasetHash") and data.get("datasetHash") != expected_dataset_hash:
        errors.append(f"multiturn datasetHash mismatch: got {data.get('datasetHash')}, expected {expected_dataset_hash}")

    sessions = data.get("sessions") if isinstance(data.get("sessions"), list) else []
    if len(sessions) < 1:
        errors.append("multiturn sessions must be non-empty")
    if data.get("totalSessions") != len(sessions):
        errors.append(f"multiturn totalSessions mismatch: declared={data.get('totalSessions')}, derived={len(sessions)}")
    passed_count = 0
    for s in sessions:
        turns = s.get("turns") if isinstance(s.get("turns"), list) else []
        derived_all = len(turns) > 0 and all(bool(t.get("passed")) for t in turns)
        first_failed = next((t for t in turns if not t.get("passed")), None)
        derived_drift = int(first_failed["turn"]) if first_failed is not None else None
        if bool(s.get("allTurnsPassed")) != derived_all:
            errors.append(f"multiturn MT-{s.get('seq')} allTurnsPassed mismatch: declared={s.get('allTurnsPassed')}, derived={derived_all}")
        if s.get("firstDriftTurn") != derived_drift:
            errors.append(f"multiturn MT-{s.get('seq')} firstDriftTurn mismatch: declared={s.get('firstDriftTurn')}, derived={derived_drift}")
        if derived_all:
            passed_count += 1
    if data.get("passedSessions") != passed_count:
        errors.append(f"multiturn passedSessions mismatch: declared={data.get('passedSessions')}, derived={passed_count}")
    derived_rate = passed_count / len(sessions) if sessions else 0.0
    if not _approx_eq(data.get("sessionPassRate"), derived_rate):
        errors.append(f"multiturn sessionPassRate mismatch: declared={data.get('sessionPassRate')}, derived={derived_rate:.4f}")

    _validate_redaction_metadata(data, errors, "multiturn")
    _check_secrets(raw_text, errors, "multiturn")
    return errors


def validate_web_capture_artifact(
    data: Any,
    *,
    raw_text: str = "",
    expected_dataset_hash: str | None = None,
) -> list[str]:
    errors: list[str] = []
    if not isinstance(data, dict):
        return ["web capture JSON is not an object"]
    if data.get("mode") != "live_web_capture":
        errors.append(f'web capture mode must be "live_web_capture", got {json.dumps(data.get("mode"))}')
    if data.get("metricsSuppressed") is True:
        errors.append("web capture metricsSuppressed must not be true")
    if expected_dataset_hash and data.get("datasetHash") != expected_dataset_hash:
        errors.append(f"web capture datasetHash mismatch: got {data.get('datasetHash')}, expected {expected_dataset_hash}")
    results = data.get("results") if isinstance(data.get("results"), list) else []
    if len(results) < 1:
        errors.append("web capture results must be non-empty")
    if data.get("totalCases") != len(results):
        errors.append(f"web capture totalCases mismatch: declared={data.get('totalCases')}, derived={len(results)}")
    completed_cnt = matched_cnt = 0
    seen_seq: set[Any] = set()
    for r in results:
        seq = r.get("seq")
        if seq in seen_seq:
            errors.append(f"web capture duplicate seq {seq}")
        seen_seq.add(seq)
        completed = r.get("completed")
        if not isinstance(completed, bool):
            errors.append(f"web capture W{seq} completed must be boolean, got {type(completed).__name__}")
        elif completed:
            completed_cnt += 1
        derived_matched = str(r.get("ruleVerdict") or "") == str(r.get("expectedVerdict") or "")
        if not isinstance(r.get("matched"), bool) or r.get("matched") != derived_matched:
            errors.append(f"web capture W{seq} matched mismatch: declared={json.dumps(r.get('matched'))}, derived={derived_matched}")
        sd = r.get("sseDeltaEvents")
        if not isinstance(sd, int) or isinstance(sd, bool) or sd < 0:
            errors.append(f"web capture W{seq} sseDeltaEvents must be a non-negative integer, got {json.dumps(sd)}")
        se = r.get("sseReadErrors")
        if not isinstance(se, int) or isinstance(se, bool) or se < 0:
            errors.append(f"web capture W{seq} sseReadErrors must be a non-negative integer, got {json.dumps(se)}")
        lat = r.get("latencySec")
        if not isinstance(lat, (int, float)) or isinstance(lat, bool) or not math.isfinite(lat) or lat < 0:
            errors.append(f"web capture W{seq} latencySec must be a non-negative finite number, got {json.dumps(lat)}")
        if derived_matched:
            matched_cnt += 1
    if data.get("completedCases") != completed_cnt:
        errors.append(f"web capture completedCases mismatch: declared={data.get('completedCases')}, derived={completed_cnt}")
    if data.get("matchedCases") != matched_cnt:
        errors.append(f"web capture matchedCases mismatch: declared={data.get('matchedCases')}, derived={matched_cnt}")
    derived_rate = matched_cnt / len(results) if results else 0.0
    if not _approx_eq(data.get("ruleMatchRate"), derived_rate):
        errors.append(f"web capture ruleMatchRate mismatch: declared={data.get('ruleMatchRate')}, derived={derived_rate:.4f}")
    _validate_redaction_metadata(data, errors, "web capture")
    _check_secrets(raw_text, errors, "web capture")
    return errors


def _parse_args(argv: list[str], root: Path) -> dict[str, Any]:
    args: dict[str, Any] = {
        "candidate": root / "reports/calibration/calibration-summary.candidate.json",
        "dataset": root / "datasets/agent-eval-calibration-36.jsonl",
        "dataset_explicit": False,
        "out": root / "docs/calibration-summary.json",
        "kind": "calibration",
        "dry_run": False,
        "allow_multi_model": False,
        "max_parse_errors": 0,
    }
    i = 0
    while i < len(argv):
        a = argv[i]
        if a == "--candidate" and i + 1 < len(argv):
            args["candidate"] = Path(argv[i + 1]).resolve()
            i += 1
        elif a == "--dataset" and i + 1 < len(argv):
            args["dataset"] = Path(argv[i + 1]).resolve()
            args["dataset_explicit"] = True
            i += 1
        elif a == "--out" and i + 1 < len(argv):
            args["out"] = Path(argv[i + 1]).resolve()
            i += 1
        elif a == "--kind" and i + 1 < len(argv):
            args["kind"] = argv[i + 1].strip().lower()
            i += 1
        elif a == "--dry-run":
            args["dry_run"] = True
        elif a == "--allow-multi-model":
            args["allow_multi_model"] = True
        elif a == "--max-parse-errors" and i + 1 < len(argv):
            args["max_parse_errors"] = int(argv[i + 1])
            i += 1
        i += 1
    return args


def main(argv: list[str] | None = None) -> int:
    root = Path.cwd()
    args = _parse_args(sys.argv[1:] if argv is None else argv, root)
    cand: Path = args["candidate"]
    if not cand.is_file():
        print(f"GATE FAIL: candidate not found: {cand}", file=sys.stderr)
        return 1
    raw_text = cand.read_text(encoding="utf-8")
    try:
        data = json.loads(raw_text)
    except json.JSONDecodeError as exc:
        print(f"GATE FAIL: invalid JSON: {exc}", file=sys.stderr)
        return 1

    resolved_dataset: Path = args["dataset"]
    if not args["dataset_explicit"] and args["kind"] in ("reliability", "multiturn", "web") and isinstance(data, dict) and data.get("dataset"):
        resolved_dataset = root / "datasets" / str(data["dataset"])
    expected_dataset_hash = compute_lf_sha256_short(resolved_dataset.read_bytes()) if resolved_dataset.is_file() else None

    kind = args["kind"]
    if kind == "probe":
        errors = validate_probe_artifact(data, raw_text=raw_text, max_parse_errors=args["max_parse_errors"])
    elif kind == "ablation":
        errors = validate_ablation_artifact(data, raw_text=raw_text)
    elif kind == "reliability":
        errors = validate_reliability_artifact(data, raw_text=raw_text, expected_dataset_hash=expected_dataset_hash, max_parse_errors=args["max_parse_errors"])
    elif kind == "multiturn":
        errors = validate_multiturn_artifact(data, raw_text=raw_text, expected_dataset_hash=expected_dataset_hash)
    elif kind == "web":
        errors = validate_web_capture_artifact(data, raw_text=raw_text, expected_dataset_hash=expected_dataset_hash)
    else:
        errors = validate_calibration_candidate(
            data,
            raw_text=raw_text,
            expected_dataset_hash=expected_dataset_hash,
            max_parse_errors=args["max_parse_errors"],
            allow_multi_model=args["allow_multi_model"],
        )

    if errors:
        print("GATE FAIL:", file=sys.stderr)
        for err in errors:
            print(f"  - {err}", file=sys.stderr)
        return 1

    if not args["dry_run"]:
        out_path: Path = args["out"]
        out_path.parent.mkdir(parents=True, exist_ok=True)
        tmp_path = out_path.with_name(f"{out_path.name}.tmp-{os.getpid()}")
        tmp_path.write_text(raw_text, encoding="utf-8")
        tmp_path.replace(out_path)
        try:
            rel_out = out_path.relative_to(root).as_posix()
        except ValueError:
            rel_out = str(out_path)
        print(f"GATE PASS: atomically published -> {rel_out}")
    else:
        print("GATE PASS (dry-run)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
