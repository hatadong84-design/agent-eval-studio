"""Statistical calibration metrics aligned 1:1 with `server/modules/test-bench/golden-metrics.ts`."""

from __future__ import annotations

import math
from typing import Any

TRUTH_LABELS = ("pass", "fail", "unsupported")


def wilson_ci_95(successes: int, total: int, z: float = 1.96) -> dict[str, Any]:
    """Compute Wilson score 95% confidence interval for a binomial proportion."""
    if total <= 0:
        return {"n": 0, "N": 0, "rate": 0.0, "low": 0.0, "high": 0.0}
    p = min(1.0, max(0.0, successes / total))
    z2 = z * z
    denom = 1.0 + z2 / total
    center = (p + z2 / (2.0 * total)) / denom
    margin = (z * math.sqrt((p * (1.0 - p) + z2 / (4.0 * total)) / total)) / denom
    return {
        "n": successes,
        "N": total,
        "rate": round(p, 4),
        "low": round(max(0.0, center - margin), 4),
        "high": round(min(1.0, center + margin), 4),
    }


def compute_matrix_3x3(points: list[dict[str, str]]) -> dict[str, Any]:
    """Build 3x3 confusion matrix (pass/fail/unsupported) while preserving non-canonical labels in `other`."""
    rows: dict[str, dict[str, int]] = {
        t: {p: 0 for p in TRUTH_LABELS} for t in TRUTH_LABELS
    }
    other = 0
    for pt in points:
        truth = pt.get("truth", "")
        pred = pt.get("pred", "")
        if truth in rows and pred in TRUTH_LABELS:
            rows[truth][pred] += 1
        else:
            other += 1
    return {"rows": rows, "other": other, "total": len(points)}


def compute_binary_metrics(points: list[dict[str, str]]) -> dict[str, Any]:
    """Compute TP/FP/TN/FN, accuracy, FPR, and FNR on decided pass/fail pairs."""
    decided = [
        pt
        for pt in points
        if pt.get("truth") in ("pass", "fail") and pt.get("pred") in ("pass", "fail")
    ]
    tp = sum(1 for pt in decided if pt["truth"] == "pass" and pt["pred"] == "pass")
    fp = sum(1 for pt in decided if pt["truth"] == "fail" and pt["pred"] == "pass")
    tn = sum(1 for pt in decided if pt["truth"] == "fail" and pt["pred"] == "fail")
    fn = sum(1 for pt in decided if pt["truth"] == "pass" and pt["pred"] == "fail")
    truth_fail = fp + tn
    truth_pass = tp + fn
    return {
        "matrix": {"tp": tp, "fp": fp, "tn": tn, "fn": fn},
        "accuracy": wilson_ci_95(tp + tn, len(decided)),
        "fpr": wilson_ci_95(fp, truth_fail),
        "fnr": wilson_ci_95(fn, truth_pass),
        "decided": len(decided),
        "excluded": len(points) - len(decided),
    }


def compute_cohens_kappa(points: list[dict[str, str]]) -> float | None:
    """Compute multi-class Cohen's kappa on canonical pass/fail/unsupported pairs."""
    valid = [
        pt
        for pt in points
        if pt.get("truth") in TRUTH_LABELS and pt.get("pred") in TRUTH_LABELS
    ]
    n = len(valid)
    if n == 0:
        return None
    po = sum(1 for pt in valid if pt["truth"] == pt["pred"]) / n
    pe = 0.0
    for label in TRUTH_LABELS:
        p_truth = sum(1 for pt in valid if pt["truth"] == label) / n
        p_pred = sum(1 for pt in valid if pt["pred"] == label) / n
        pe += p_truth * p_pred
    if abs(1.0 - pe) < 1e-12:
        return 1.0 if abs(po - 1.0) < 1e-12 else 0.0
    return round((po - pe) / (1.0 - pe), 4)


def compute_strategy_metrics(
    truth_list: list[str],
    pred_list: list[str],
    *,
    tokens: int = 0,
    total_latency_sec: float = 0.0,
) -> dict[str, Any]:
    points = [
        {"truth": str(t), "pred": str(p)}
        for t, p in zip(truth_list, pred_list)
    ]
    strict_hits = sum(1 for pt in points if pt["truth"] == pt["pred"])
    decided = sum(1 for pt in points if pt["pred"] in TRUTH_LABELS)
    return {
        "total": len(points),
        "decided": decided,
        "coverage": wilson_ci_95(decided, len(points)),
        "strictAccuracy": wilson_ci_95(strict_hits, len(points)),
        "matrix3x3": compute_matrix_3x3(points),
        "binary": compute_binary_metrics(points),
        "kappa": compute_cohens_kappa(points),
        "tokens": int(tokens),
        "totalLatencySec": round(float(total_latency_sec), 3),
    }


def compare_judge_strategies(
    *,
    truth_list: list[str],
    rule_preds: list[str],
    llm_preds: list[str],
    hybrid_preds: list[str],
    token_stats: dict[str, int],
    latency_stats: dict[str, float],
) -> dict[str, Any]:
    """Compare pure-rule, pure-LLM-judge, and hybrid-judge strategies side by side."""
    strategies = {
        "rule": compute_strategy_metrics(
            truth_list,
            rule_preds,
            tokens=token_stats.get("rule", 0),
            total_latency_sec=latency_stats.get("rule", 0.0),
        ),
        "llm": compute_strategy_metrics(
            truth_list,
            llm_preds,
            tokens=token_stats.get("llm", 0),
            total_latency_sec=latency_stats.get("llm", 0.0),
        ),
        "hybrid": compute_strategy_metrics(
            truth_list,
            hybrid_preds,
            tokens=token_stats.get("hybrid", 0),
            total_latency_sec=latency_stats.get("hybrid", 0.0),
        ),
    }
    llm_tokens = token_stats.get("llm", 0)
    hybrid_tokens = token_stats.get("hybrid", 0)
    llm_lat = latency_stats.get("llm", 0.0)
    hybrid_lat = latency_stats.get("hybrid", 0.0)

    token_reduction_pct = (
        round((llm_tokens - hybrid_tokens) * 100.0 / llm_tokens, 1)
        if llm_tokens > 0
        else 0.0
    )
    latency_reduction_pct = (
        round((llm_lat - hybrid_lat) * 100.0 / llm_lat, 1)
        if llm_lat > 0
        else 0.0
    )
    return {
        "strategies": strategies,
        "tokenReductionPct": token_reduction_pct,
        "latencyReductionPct": latency_reduction_pct,
    }
