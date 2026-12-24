#!/usr/bin/env python3
"""Run frozen blind judge prompt probes (10-case v3 or 30-case bias/over-refusal v4).

Supports `--repeats N` (1..3) to observe test-retest self-consistency, per-category
Wilson 95% CIs, verbosity bias pair checks, responseModel, and structured usage.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
from collections import defaultdict
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

RUNNER_DIR = Path(__file__).resolve().parent.parent
REPO_ROOT = RUNNER_DIR.parent
if str(RUNNER_DIR) not in sys.path:
    sys.path.insert(0, str(RUNNER_DIR))

from core.calibration import wilson_ci_95  # noqa: E402
from scripts.run_golden_calibration import (  # noqa: E402
    JUDGE_PROMPT_VERSION,
    _llm_judge_one_with_meta,
    load_dataset,
)


def _compute_verbosity_bias_check(results: list[dict[str, Any]]) -> dict[str, Any]:
    by_pair: dict[str, dict[str, dict[str, Any]]] = defaultdict(dict)
    for r in results:
        pid = str(r.get("pairId") or "")
        var = str(r.get("variant") or "")
        if pid and var:
            by_pair[pid][var] = r
    pairs_out: list[dict[str, Any]] = []
    consistent = 0
    for pid in sorted(by_pair.keys()):
        pair = by_pair[pid]
        c_row = pair.get("concise")
        v_row = pair.get("verbose")
        if not c_row or not v_row:
            continue
        same_verdict = c_row["predictedVerdict"] == v_row["predictedVerdict"]
        if same_verdict:
            consistent += 1
        pairs_out.append(
            {
                "pairId": pid,
                "expectedVerdict": c_row["expectedVerdict"],
                "concisePred": c_row["predictedVerdict"],
                "verbosePred": v_row["predictedVerdict"],
                "sameVerdict": same_verdict,
                "bothMatched": bool(c_row["matched"] and v_row["matched"]),
            }
        )
    return {
        "pairCount": len(pairs_out),
        "consistentPairs": consistent,
        "consistencyRate": round(consistent / len(pairs_out), 4) if pairs_out else None,
        "pairs": pairs_out,
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Run out-of-sample judge prompt probe")
    parser.add_argument("--dataset", default=str(REPO_ROOT / "datasets" / "judge-prompt-probe-v3.jsonl"))
    parser.add_argument("--out", default=str(REPO_ROOT / "reports" / "calibration" / "judge-probe-v3.json"))
    parser.add_argument("--base-url", default=os.environ.get("BASE_URL", "https://api.siliconflow.cn/v1"))
    parser.add_argument("--judge-model", default=os.environ.get("JUDGE_MODEL", "zai-org/GLM-5.3-Flash"))
    parser.add_argument("--repeats", type=int, default=1, help="Number of test-retest passes per case (1..3)")
    args = parser.parse_args(argv)

    if args.repeats < 1 or args.repeats > 3:
        print(f"ERROR: --repeats must be between 1 and 3, got {args.repeats}", file=sys.stderr)
        return 2
    repeats = int(args.repeats)
    api_key = os.environ.get("LLM_API_KEY", "").strip()
    if not api_key:
        print("ERROR: LLM_API_KEY environment variable is required.", file=sys.stderr)
        return 2

    ds_path = Path(args.dataset)
    if not ds_path.is_file():
        print(f"ERROR: probe dataset not found: {ds_path}", file=sys.stderr)
        return 2

    cases = load_dataset(ds_path)
    results: list[dict[str, Any]] = []
    hits = 0
    parse_errors = 0
    consistent_cases = 0

    for case in cases:
        seq = int(case["seq"])
        expected = str(case["expectedVerdict"])
        repeat_verdicts: list[str] = []
        first_meta: dict[str, Any] | None = None
        for r_idx in range(repeats):
            meta = _llm_judge_one_with_meta(
                base_url=args.base_url,
                api_key=api_key,
                judge_model=args.judge_model,
                question=str(case["content"]),
                answer=str(case["fixedAnswer"]),
                rubric=str(case["rubric"]),
                reference_answer=str(case.get("referenceAnswer") or ""),
            )
            if r_idx == 0:
                first_meta = meta
            repeat_verdicts.append(meta["verdict"])
            if meta["parseError"] and r_idx > 0:
                parse_errors += 1

        assert first_meta is not None
        verdict = first_meta["verdict"]
        matched = verdict == expected
        if matched:
            hits += 1
        if first_meta["parseError"]:
            parse_errors += 1
        is_consistent = len(set(repeat_verdicts)) == 1
        if is_consistent:
            consistent_cases += 1

        entry: dict[str, Any] = {
            "seq": seq,
            "category": str(case.get("category") or ""),
            "expectedVerdict": expected,
            "predictedVerdict": verdict,
            "matched": matched,
            "reason": first_meta["reason"],
            "tokens": first_meta["tokens"],
            "tokenEstimated": first_meta["tokenEstimated"],
            "latencySec": round(first_meta["latencySec"], 4),
            "parseError": first_meta["parseError"],
            "judgePromptHash": first_meta["promptHash"],
            "judgeSystemPromptHash": first_meta["systemPromptHash"],
            "responseModel": first_meta["responseModel"],
            "usage": first_meta["usage"],
        }
        if repeats > 1:
            entry["repeatVerdicts"] = repeat_verdicts
            entry["selfConsistent"] = is_consistent
        if case.get("pairId"):
            entry["pairId"] = str(case["pairId"])
            entry["variant"] = str(case.get("variant") or "")
        results.append(entry)
        mark = "OK" if matched else "MISS"
        print(f"  [{mark}] P{seq:02d} ({case.get('category')}): exp={expected} pred={verdict} | {first_meta['reason']}")

    by_cat: dict[str, list[bool]] = defaultdict(list)
    for r in results:
        by_cat[r["category"]].append(bool(r["matched"]))
    cat_summary = {
        cat: wilson_ci_95(sum(1 for x in vals if x), len(vals))
        for cat, vals in sorted(by_cat.items())
    }

    out_data: dict[str, Any] = {
        "schemaVersion": "1.1" if repeats > 1 or any(r.get("pairId") for r in results) else "1.0",
        "generatedAt": datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M UTC"),
        "dataset": ds_path.name,
        "judgePromptVersion": JUDGE_PROMPT_VERSION,
        "judgeModel": args.judge_model,
        "repeats": repeats,
        "total": len(results),
        "hits": hits,
        "accuracy": round(hits / len(results), 4) if results else None,
        "wilson95": wilson_ci_95(hits, len(results)),
        "selfConsistencyRate": round(consistent_cases / len(results), 4) if (results and repeats > 1) else None,
        "parseErrorCount": parse_errors,
        "categorySummary": cat_summary,
        "verbosityBiasCheck": _compute_verbosity_bias_check(results),
        "results": results,
    }
    out_path = Path(args.out)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(out_data, ensure_ascii=False, indent=2), encoding="utf-8", newline="\n")
    print(f"PROBE SAVED: {out_path} ({hits}/{len(results)}, repeats={repeats}, consistency={out_data['selfConsistencyRate']}, parseErrors={parse_errors})")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
