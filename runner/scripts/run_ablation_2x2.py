#!/usr/bin/env python3
"""Offline 2x2 ablation comparing judge prompt (v2 vs v3) x hybrid route (old vs new).

Uses the frozen 36 target answers from a prior baseline summary (default:
`git show v0.5.1:docs/calibration-summary.json`) so target-model variance is zero:
- v2 x old route: read directly from baseline (0 API calls)
- v2 x new route: replay new `decide_hybrid_route` locally on baseline (0 API calls)
- v3 x old route: re-run only the 36 blind-v3.0 judge calls on frozen answers (36 API calls)
- v3 x new route: replay new `decide_hybrid_route` locally on v3 judge outputs (0 API calls)

Also computes `answerSetHash` and `answerDiffCount` against `--live-candidate` when provided.
"""

from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

RUNNER_DIR = Path(__file__).resolve().parent.parent
REPO_ROOT = RUNNER_DIR.parent
if str(RUNNER_DIR) not in sys.path:
    sys.path.insert(0, str(RUNNER_DIR))

from core.calibration import compare_judge_strategies, decide_hybrid_route  # noqa: E402
from scripts.run_golden_calibration import (  # noqa: E402
    JUDGE_PROMPT_VERSION,
    _llm_judge_one,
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
) -> dict[str, Any]:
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
    l = cmp["strategies"]["llm"]
    return {
        "llmCalls": hybrid_calls,
        "llmStrict3Class": f"{l['strictAccuracy']['n']}/{l['strictAccuracy']['N']} ({round(l['strictAccuracy']['rate']*100, 1)}%)",
        "hybridStrict3Class": f"{h['strictAccuracy']['n']}/{h['strictAccuracy']['N']} ({round(h['strictAccuracy']['rate']*100, 1)}%)",
        "hybridKappa": h["kappa"],
        "hybridKappaCI": h["kappaCI"],
        "hybridMacroF1": h["multiclass"]["macroF1"],
        "hybridUnsupportedRecall": h["multiclass"]["risk"]["unsupportedRecall"],
        "hybridFailFalsePass": h["multiclass"]["risk"]["failFalsePassRate"],
        "hybridTokens": h["tokens"],
        "tokenReductionPct": cmp["tokenReductionPct"],
        "latencyReductionPct": cmp["latencyReductionPct"],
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
    parser = argparse.ArgumentParser(description="Run 2x2 ablation on frozen v0.5.1 target answers")
    parser.add_argument("--baseline", default="", help="Path to baseline calibration-summary.json (default: git show v0.5.1:...)")
    parser.add_argument("--dataset", default=str(REPO_ROOT / "datasets" / "agent-eval-calibration-36.jsonl"))
    parser.add_argument("--live-candidate", default=str(REPO_ROOT / "docs" / "calibration-summary.json"))
    parser.add_argument("--out", default=str(REPO_ROOT / "reports" / "calibration" / "ablation-2x2-v060.json"))
    parser.add_argument("--base-url", default=os.environ.get("BASE_URL", "https://api.siliconflow.cn/v1"))
    parser.add_argument("--judge-model", default=os.environ.get("JUDGE_MODEL", "zai-org/GLM-5.3-Flash"))
    args = parser.parse_args(argv)

    api_key = os.environ.get("LLM_API_KEY", "").strip()
    if not api_key:
        print("ERROR: LLM_API_KEY environment variable is required.", file=sys.stderr)
        return 2

    baseline = _load_baseline(args.baseline)
    base_rows = sorted(baseline["models"][0]["results"], key=lambda r: int(r["seq"]))
    ds_by_seq = {int(c["seq"]): c for c in load_dataset(Path(args.dataset))}

    v2_verdicts = [str(r["llmVerdict"]) for r in base_rows]
    v2_tokens = [int(r.get("llmTokens", 0)) for r in base_rows]
    v2_lats = [float(r.get("llmLatencySec", 0.0)) for r in base_rows]

    v3_verdicts: list[str] = []
    v3_tokens: list[int] = []
    v3_lats: list[float] = []
    v3_parse_errors = 0

    for idx, row in enumerate(base_rows, start=1):
        seq = int(row["seq"])
        ds_case = ds_by_seq.get(seq, {})
        verdict, _reason, tokens, _est, lat, parse_err, _ph = _llm_judge_one(
            base_url=args.base_url,
            api_key=api_key,
            judge_model=args.judge_model,
            question=str(row["question"]),
            answer=str(row["answer"]),
            rubric=str(ds_case.get("rubric") or ""),
            reference_answer=str(ds_case.get("referenceAnswer") or ""),
        )
        v3_verdicts.append(verdict)
        v3_tokens.append(tokens)
        v3_lats.append(lat)
        if parse_err:
            v3_parse_errors += 1
        if idx % 12 == 0:
            print(f"  ablation v3 judge progress: {idx}/{len(base_rows)}", file=sys.stderr)

    combos = {
        "v2_old_route": _eval_combo(base_rows, llm_verdicts=v2_verdicts, llm_tokens=v2_tokens, llm_lats=v2_lats, use_new_route=False),
        "v2_new_route": _eval_combo(base_rows, llm_verdicts=v2_verdicts, llm_tokens=v2_tokens, llm_lats=v2_lats, use_new_route=True),
        "v3_old_route": _eval_combo(base_rows, llm_verdicts=v3_verdicts, llm_tokens=v3_tokens, llm_lats=v3_lats, use_new_route=False),
        "v3_new_route": _eval_combo(base_rows, llm_verdicts=v3_verdicts, llm_tokens=v3_tokens, llm_lats=v3_lats, use_new_route=True),
    }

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
        "schemaVersion": "1.0",
        "generatedAt": datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M UTC"),
        "baselinePromptVersion": baseline.get("judgePromptVersion"),
        "newPromptVersion": JUDGE_PROMPT_VERSION,
        "judgeModel": args.judge_model,
        "v3ParseErrorCount": v3_parse_errors,
        "baselineAnswerSetHash": baseline_hash,
        "liveAnswerSetHash": live_hash,
        "answerDiffCount": answer_diff_count,
        "answerDiffSeqs": diff_seqs,
        "ablation2x2": combos,
    }
    out_path = Path(args.out)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(out_data, ensure_ascii=False, indent=2), encoding="utf-8")

    print("\n=== 2x2 Ablation Summary (frozen v0.5.1 target answers) ===")
    for name, c in combos.items():
        print(
            f"  {name:14s} | Hybrid={c['hybridStrict3Class']} | LLM={c['llmStrict3Class']} "
            f"| κ={c['hybridKappa']} | calls={c['llmCalls']}/36 | tok-{c['tokenReductionPct']}%"
        )
    if answer_diff_count is not None:
        print(f"Target answer drift (v0.5.1 vs live): {answer_diff_count}/36 seqs={diff_seqs}")
    print(f"ABLATION SAVED: {out_path} (v3ParseErrors={v3_parse_errors})")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
