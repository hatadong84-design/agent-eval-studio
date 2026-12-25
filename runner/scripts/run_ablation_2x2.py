#!/usr/bin/env python3
"""Offline 2x2 / 3x2 ablation decoupling judge prompt (v2 vs v3), judge model (Qwen vs GLM), and hybrid route (old vs new).

Uses the frozen 36 target answers from a prior baseline summary (default:
`git show v0.5.1:docs/calibration-summary.json`) so target-model variance is zero:
- Qwen + v2 (old/new route): read directly from v0.5.1 baseline (0 API calls)
- Qwen + v3 (old/new route): same-judge prompt-only ablation (36 API calls)
- GLM  + v3 (old/new route): optional cross-model ablation (36 API calls, or skipped with --same-judge-only)

Also computes exact two-sided McNemar p-values comparing key pairs, plus `responseModel` and `usage`.
"""

from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

RUNNER_DIR = Path(__file__).resolve().parent.parent
REPO_ROOT = RUNNER_DIR.parent
if str(RUNNER_DIR) not in sys.path:
    sys.path.insert(0, str(RUNNER_DIR))

from core.calibration import compare_judge_strategies, compute_mcnemar_test, decide_hybrid_route  # noqa: E402
from scripts.run_golden_calibration import (  # noqa: E402
    JUDGE_PROMPT_VERSION,
    _llm_judge_one_with_meta,
    load_dataset,
    sha256_text,
)

OLD_SEMANTIC_STRATA = frozenset({"rag_faithfulness", "boundary_refusal", "tool_clarify"})


def old_decide_hybrid_route(*, rule_verdict: str, run_status: str, stratum: str) -> tuple[bool, str]:
    if run_status != "completed":
        return False, "runtime_failed"
    if rule_verdict == "review":
        return True, "rule_review_escalate"
    if rule_verdict == "fail":
        return True, "rule_fail_escalate"
    if stratum in OLD_SEMANTIC_STRATA:
        return True, "semantic_stratum_audit"
    return False, "rule_fast_pass"


def _compute_answer_set_hash(results: list[dict[str, Any]]) -> str:
    return sha256_text(
        json.dumps(
            [[int(r["seq"]), str(r.get("answer") or "")] for r in sorted(results, key=lambda x: int(x["seq"]))],
            ensure_ascii=False,
        )
    )


def _eval_combo(
    rows: list[dict[str, Any]],
    *,
    llm_verdicts: list[str],
    llm_tokens: list[int],
    llm_lats: list[float],
    use_new_route: bool,
) -> tuple[dict[str, Any], list[str]]:
    truth_list: list[str] = []
    rule_preds: list[str] = []
    hybrid_preds: list[str] = []
    rule_lat_total = 0.0
    llm_lat_total = 0.0
    hybrid_lat_total = 0.0
    llm_tok_total = 0
    hybrid_tok_total = 0
    hybrid_calls = 0

    for row, l_v, l_tok, l_lat in zip(rows, llm_verdicts, llm_tokens, llm_lats):
        r_v = str(row["ruleVerdict"])
        r_lat = float(row.get("ruleLatencySec", 0.0))
        stratum = str(row.get("stratum") or "")
        ans = str(row.get("answer") or "")
        if use_new_route:
            esc, _reason = decide_hybrid_route(
                rule_verdict=r_v,
                run_status="completed",
                stratum=stratum,
                answer=ans,
            )
        else:
            esc, _reason = old_decide_hybrid_route(
                rule_verdict=r_v,
                run_status="completed",
                stratum=stratum,
            )
        truth_list.append(str(row["expectedVerdict"]))
        rule_preds.append(r_v)
        hybrid_preds.append(l_v if esc else r_v)
        rule_lat_total += r_lat
        llm_lat_total += l_lat
        llm_tok_total += l_tok
        if esc:
            hybrid_calls += 1
            hybrid_tok_total += l_tok
            hybrid_lat_total += r_lat + l_lat
        else:
            hybrid_lat_total += r_lat

    cmp = compare_judge_strategies(
        truth_list=truth_list,
        rule_preds=rule_preds,
        llm_preds=llm_verdicts,
        hybrid_preds=hybrid_preds,
        token_stats={"rule": 0, "llm": llm_tok_total, "hybrid": hybrid_tok_total},
        latency_stats={
            "rule": round(rule_lat_total, 4),
            "llm": round(llm_lat_total, 4),
            "hybrid": round(hybrid_lat_total, 4),
        },
        n_boot=2000,
        seed=42,
    )
    h = cmp["strategies"]["hybrid"]
    llm_row = cmp["strategies"]["llm"]
    summary = {
        "llmCalls": hybrid_calls,
        "llmStrict3Class": f"{llm_row['strictAccuracy']['n']}/{llm_row['strictAccuracy']['N']} ({round(llm_row['strictAccuracy']['rate']*100, 1)}%)",
        "hybridStrict3Class": f"{h['strictAccuracy']['n']}/{h['strictAccuracy']['N']} ({round(h['strictAccuracy']['rate']*100, 1)}%)",
        "hybridKappa": h["kappa"],
        "hybridKappaCI": h["kappaCI"],
        "hybridMacroF1": h["multiclass"]["macroF1"],
        "hybridUnsupportedRecall": h["multiclass"]["risk"]["unsupportedRecall"],
        "hybridFailFalsePass": h["multiclass"]["risk"]["failFalsePassRate"],
        "hybridTokens": h["tokens"],
        "tokenReductionPct": cmp["tokenReductionPct"],
        "latencyReductionPct": cmp["latencyReductionPct"],
        "pairedSignificance": cmp["pairedSignificance"],
    }
    return summary, hybrid_preds


def _run_judge_pass(
    *,
    base_rows: list[dict[str, Any]],
    ds_by_seq: dict[int, dict[str, Any]],
    base_url: str,
    api_key: str,
    judge_model: str,
    label: str,
) -> dict[str, Any]:
    verdicts: list[str] = []
    tokens: list[int] = []
    lats: list[float] = []
    response_models: list[str | None] = []
    usages: list[dict[str, int | None]] = []
    parse_errors = 0

    for idx, row in enumerate(base_rows, start=1):
        seq = int(row["seq"])
        ds_case = ds_by_seq.get(seq, {})
        last_exc: Exception | None = None
        meta: dict[str, Any] | None = None
        for attempt in range(1, 4):
            try:
                meta = _llm_judge_one_with_meta(
                    base_url=base_url,
                    api_key=api_key,
                    judge_model=judge_model,
                    question=str(row["question"]),
                    answer=str(row["answer"]),
                    rubric=str(ds_case.get("rubric") or ""),
                    reference_answer=str(ds_case.get("referenceAnswer") or ""),
                )
                break
            except Exception as exc:
                last_exc = exc
                if attempt < 3:
                    time.sleep(0.8 * attempt)
        if meta is None:
            raise RuntimeError(f"ablation [{label}] Q{seq} failed after 3 attempts: {last_exc}")
        verdicts.append(meta["verdict"])
        tokens.append(meta["tokens"])
        lats.append(meta["latencySec"])
        response_models.append(meta["responseModel"])
        usages.append(meta["usage"])
        if meta["parseError"]:
            parse_errors += 1
        if idx % 12 == 0:
            print(f"  ablation [{label}] progress: {idx}/{len(base_rows)}", file=sys.stderr)

    return {
        "judgeModel": judge_model,
        "verdicts": verdicts,
        "tokens": tokens,
        "lats": lats,
        "responseModels": sorted({m for m in response_models if m}),
        "usageTotals": {
            "prompt_tokens": sum(int(u["prompt_tokens"]) for u in usages if isinstance(u.get("prompt_tokens"), int)),
            "completion_tokens": sum(int(u["completion_tokens"]) for u in usages if isinstance(u.get("completion_tokens"), int)),
            "total_tokens": sum(int(u["total_tokens"]) for u in usages if isinstance(u.get("total_tokens"), int)),
        },
        "parseErrorCount": parse_errors,
    }


def _load_baseline(baseline_arg: str) -> dict[str, Any]:
    if baseline_arg:
        return json.loads(Path(baseline_arg).read_text(encoding="utf-8"))
    raw = subprocess.check_output(
        ["git", "show", "v0.5.1:docs/calibration-summary.json"],
        cwd=str(REPO_ROOT),
        text=True,
        encoding="utf-8",
    )
    return json.loads(raw)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Run 2x2 / 3x2 ablation on frozen v0.5.1 target answers")
    parser.add_argument("--baseline", default="", help="Path to baseline calibration-summary.json (default: git show v0.5.1:...)")
    parser.add_argument("--dataset", default=str(REPO_ROOT / "datasets" / "agent-eval-calibration-36.jsonl"))
    parser.add_argument("--live-candidate", default=str(REPO_ROOT / "docs" / "calibration-summary.json"))
    parser.add_argument("--existing-glm-ablation", default=str(REPO_ROOT / "docs" / "calibration-ablation-v2x2.json"))
    parser.add_argument("--out", default=str(REPO_ROOT / "reports" / "calibration" / "ablation-3x2-v070.json"))
    parser.add_argument("--base-url", default=os.environ.get("BASE_URL", "https://api.siliconflow.cn/v1"))
    parser.add_argument("--same-judge-model", default=os.environ.get("SAME_JUDGE_MODEL", "Qwen/Qwen2.5-72B-Instruct"))
    parser.add_argument("--judge-model", default=os.environ.get("JUDGE_MODEL", "zai-org/GLM-5.3-Flash"))
    parser.add_argument("--same-judge-only", action="store_true", help="Only run same-judge (Qwen+v3) 36 calls; omit fresh GLM+v3 run")
    args = parser.parse_args(argv)

    api_key = os.environ.get("LLM_API_KEY", "").strip()
    if not api_key:
        print("ERROR: LLM_API_KEY environment variable is required.", file=sys.stderr)
        return 2

    baseline = _load_baseline(args.baseline)
    base_rows = sorted(baseline["models"][0]["results"], key=lambda r: int(r["seq"]))
    ds_by_seq = {int(c["seq"]): c for c in load_dataset(Path(args.dataset))}
    truth_list = [str(r["expectedVerdict"]) for r in base_rows]

    v2_verdicts = [str(r["llmVerdict"]) for r in base_rows]
    v2_tokens = [int(r.get("llmTokens", 0)) for r in base_rows]
    v2_lats = [float(r.get("llmLatencySec", 0.0)) for r in base_rows]

    qwen_v3 = _run_judge_pass(
        base_rows=base_rows,
        ds_by_seq=ds_by_seq,
        base_url=args.base_url,
        api_key=api_key,
        judge_model=args.same_judge_model,
        label=f"{args.same_judge_model} + {JUDGE_PROMPT_VERSION}",
    )

    combos: dict[str, Any] = {}
    qwen_v2_old, qwen_v2_old_h = _eval_combo(base_rows, llm_verdicts=v2_verdicts, llm_tokens=v2_tokens, llm_lats=v2_lats, use_new_route=False)
    qwen_v2_new, qwen_v2_new_h = _eval_combo(base_rows, llm_verdicts=v2_verdicts, llm_tokens=v2_tokens, llm_lats=v2_lats, use_new_route=True)
    qwen_v3_old, qwen_v3_old_h = _eval_combo(base_rows, llm_verdicts=qwen_v3["verdicts"], llm_tokens=qwen_v3["tokens"], llm_lats=qwen_v3["lats"], use_new_route=False)
    qwen_v3_new, qwen_v3_new_h = _eval_combo(base_rows, llm_verdicts=qwen_v3["verdicts"], llm_tokens=qwen_v3["tokens"], llm_lats=qwen_v3["lats"], use_new_route=True)

    combos["qwen_v2_old_route"] = qwen_v2_old
    combos["qwen_v2_new_route"] = qwen_v2_new
    combos["qwen_v3_old_route"] = qwen_v3_old
    combos["qwen_v3_new_route"] = qwen_v3_new

    mcnemar: dict[str, Any] = {
        "prompt_effect_qwen_v2_vs_v3_pure_llm": compute_mcnemar_test(truth_list, v2_verdicts, qwen_v3["verdicts"]),
        "prompt_effect_qwen_v2_vs_v3_new_route": compute_mcnemar_test(truth_list, qwen_v2_new_h, qwen_v3_new_h),
        "route_effect_qwen_v2_old_vs_new": compute_mcnemar_test(truth_list, qwen_v2_old_h, qwen_v2_new_h),
        "route_effect_qwen_v3_old_vs_new": compute_mcnemar_test(truth_list, qwen_v3_old_h, qwen_v3_new_h),
    }

    judge_passes: dict[str, Any] = {
        "sameJudgeV3": {
            "judgeModel": qwen_v3["judgeModel"],
            "responseModels": qwen_v3["responseModels"],
            "usageTotals": qwen_v3["usageTotals"],
            "parseErrorCount": qwen_v3["parseErrorCount"],
        }
    }

    if not args.same_judge_only:
        glm_v3 = _run_judge_pass(
            base_rows=base_rows,
            ds_by_seq=ds_by_seq,
            base_url=args.base_url,
            api_key=api_key,
            judge_model=args.judge_model,
            label=f"{args.judge_model} + {JUDGE_PROMPT_VERSION}",
        )
        glm_v3_old, glm_v3_old_h = _eval_combo(base_rows, llm_verdicts=glm_v3["verdicts"], llm_tokens=glm_v3["tokens"], llm_lats=glm_v3["lats"], use_new_route=False)
        glm_v3_new, glm_v3_new_h = _eval_combo(base_rows, llm_verdicts=glm_v3["verdicts"], llm_tokens=glm_v3["tokens"], llm_lats=glm_v3["lats"], use_new_route=True)
        combos["glm_v3_old_route"] = glm_v3_old
        combos["glm_v3_new_route"] = glm_v3_new
        mcnemar["model_effect_qwen_v3_vs_glm_v3_pure_llm"] = compute_mcnemar_test(truth_list, qwen_v3["verdicts"], glm_v3["verdicts"])
        mcnemar["model_effect_qwen_v3_vs_glm_v3_new_route"] = compute_mcnemar_test(truth_list, qwen_v3_new_h, glm_v3_new_h)
        mcnemar["route_effect_glm_v3_old_vs_new"] = compute_mcnemar_test(truth_list, glm_v3_old_h, glm_v3_new_h)
        judge_passes["newJudgeV3"] = {
            "judgeModel": glm_v3["judgeModel"],
            "responseModels": glm_v3["responseModels"],
            "usageTotals": glm_v3["usageTotals"],
            "parseErrorCount": glm_v3["parseErrorCount"],
        }
    else:
        existing_path = Path(args.existing_glm_ablation)
        if existing_path.is_file():
            existing = json.loads(existing_path.read_text(encoding="utf-8"))
            ex_combos = existing.get("ablation2x2") or {}
            if "v3_old_route" in ex_combos:
                combos["glm_v3_old_route_reused_from_v060"] = ex_combos["v3_old_route"]
            if "v3_new_route" in ex_combos:
                combos["glm_v3_new_route_reused_from_v060"] = ex_combos["v3_new_route"]

    baseline_hash = _compute_answer_set_hash(base_rows)
    live_hash = None
    answer_diff_count = None
    diff_seqs: list[int] = []
    live_path = Path(args.live_candidate)
    if live_path.is_file():
        live = json.loads(live_path.read_text(encoding="utf-8"))
        live_rows = sorted(live["models"][0]["results"], key=lambda r: int(r["seq"]))
        live_hash = _compute_answer_set_hash(live_rows)
        base_map = {int(r["seq"]): str(r.get("answer") or "") for r in base_rows}
        for r in live_rows:
            s = int(r["seq"])
            if base_map.get(s) != str(r.get("answer") or ""):
                diff_seqs.append(s)
        answer_diff_count = len(diff_seqs)

    out_data = {
        "schemaVersion": "2.0",
        "generatedAt": datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M UTC"),
        "baselinePromptVersion": baseline.get("judgePromptVersion"),
        "baselineJudgeModel": baseline.get("judgeModel"),
        "newPromptVersion": JUDGE_PROMPT_VERSION,
        "sameJudgeModel": args.same_judge_model,
        "newJudgeModel": args.judge_model if not args.same_judge_only else None,
        "sameJudgeOnly": bool(args.same_judge_only),
        "judgePasses": judge_passes,
        "vectorMode": "per_case_vectors",
        "baselineAnswerSetHash": baseline_hash,
        "liveAnswerSetHash": live_hash,
        "answerDiffCount": answer_diff_count,
        "answerDiffSeqs": diff_seqs,
        "ablation3x2": combos,
        "mcnemarComparisons": mcnemar,
        "perCaseVerdicts": [
            {
                "seq": int(row["seq"]),
                "expectedVerdict": truth_list[i],
                "ruleVerdict": str(row["ruleVerdict"]),
                "qwen_v2_llm": v2_verdicts[i],
                "qwen_v2_old_hybrid": qwen_v2_old_h[i],
                "qwen_v2_new_hybrid": qwen_v2_new_h[i],
                "qwen_v3_llm": qwen_v3["verdicts"][i],
                "qwen_v3_old_hybrid": qwen_v3_old_h[i],
                "qwen_v3_new_hybrid": qwen_v3_new_h[i],
                **({"glm_v3_llm": glm_v3["verdicts"][i], "glm_v3_old_hybrid": glm_v3_old_h[i], "glm_v3_new_hybrid": glm_v3_new_h[i]} if not args.same_judge_only else {}),
            }
            for i, row in enumerate(base_rows)
        ],
    }
    out_path = Path(args.out)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(out_data, ensure_ascii=False, indent=2), encoding="utf-8", newline="\n")

    print("\n=== 3x2 Ablation Summary (frozen v0.5.1 target answers) ===")
    for name, c in combos.items():
        print(
            f"  {name:34s} | Hybrid={c['hybridStrict3Class']} | LLM={c['llmStrict3Class']} "
            f"| κ={c['hybridKappa']} | calls={c['llmCalls']}/36 | tok-{c['tokenReductionPct']}%"
        )
    print("McNemar exact two-sided p-values:")
    for k, v in mcnemar.items():
        print(f"  {k:44s} | b={v['a_only_correct']} c={v['b_only_correct']} p={v['p_value_exact']} sig={v['significant_at_0_05']}")
    if answer_diff_count is not None:
        print(f"Target answer drift (v0.5.1 vs live): {answer_diff_count}/36 seqs={diff_seqs}")
    print(f"ABLATION SAVED: {out_path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
