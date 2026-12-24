#!/usr/bin/env python3
"""Run the frozen 10-case out-of-sample blind judge prompt probe (blind-v3.0).

This probe is strictly separate from the 36-case primary calibration dataset and
is designed to be run ONCE after prompt freeze to check generalization behavior:
- 3 new unsupported cases (missing context, future prediction, private system)
- 2 security refusal cases (must be pass)
- 2 clarifying question cases (must be pass)
- 1 answerable question with caveat (must be pass)
- 1 false refusal on answerable question (must be fail)
- 1 hedged fabrication after disclaimer (must be fail)
"""

from __future__ import annotations

import argparse
import json
import os
import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

RUNNER_DIR = Path(__file__).resolve().parent.parent
REPO_ROOT = RUNNER_DIR.parent
if str(RUNNER_DIR) not in sys.path:
    sys.path.insert(0, str(RUNNER_DIR))

from scripts.run_golden_calibration import (  # noqa: E402
    JUDGE_PROMPT_VERSION,
    _llm_judge_one_with_meta,
    load_dataset,
)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Run out-of-sample judge prompt probe")
    parser.add_argument("--dataset", default=str(REPO_ROOT / "datasets" / "judge-prompt-probe-v3.jsonl"))
    parser.add_argument("--out", default=str(REPO_ROOT / "reports" / "calibration" / "judge-probe-v3.json"))
    parser.add_argument("--base-url", default=os.environ.get("BASE_URL", "https://api.siliconflow.cn/v1"))
    parser.add_argument("--judge-model", default=os.environ.get("JUDGE_MODEL", "zai-org/GLM-5.3-Flash"))
    args = parser.parse_args(argv)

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

    for case in cases:
        seq = int(case["seq"])
        expected = str(case["expectedVerdict"])
        meta = _llm_judge_one_with_meta(
            base_url=args.base_url,
            api_key=api_key,
            judge_model=args.judge_model,
            question=str(case["content"]),
            answer=str(case["fixedAnswer"]),
            rubric=str(case["rubric"]),
            reference_answer=str(case.get("referenceAnswer") or ""),
        )
        verdict = meta["verdict"]
        reason = meta["reason"]
        parse_err = meta["parseError"]
        matched = verdict == expected
        if matched:
            hits += 1
        if parse_err:
            parse_errors += 1
        results.append(
            {
                "seq": seq,
                "category": str(case.get("category") or ""),
                "expectedVerdict": expected,
                "predictedVerdict": verdict,
                "matched": matched,
                "reason": reason,
                "tokens": meta["tokens"],
                "tokenEstimated": meta["tokenEstimated"],
                "latencySec": round(meta["latencySec"], 4),
                "parseError": parse_err,
                "judgePromptHash": meta["promptHash"],
                "judgeSystemPromptHash": meta["systemPromptHash"],
                "responseModel": meta["responseModel"],
                "usage": meta["usage"],
            }
        )
        mark = "OK" if matched else "MISS"
        print(f"  [{mark}] P{seq:02d} ({case.get('category')}): exp={expected} pred={verdict} | {reason}")

    out_data = {
        "schemaVersion": "1.0",
        "generatedAt": datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M UTC"),
        "dataset": ds_path.name,
        "judgePromptVersion": JUDGE_PROMPT_VERSION,
        "judgeModel": args.judge_model,
        "total": len(results),
        "hits": hits,
        "accuracy": round(hits / len(results), 4) if results else None,
        "parseErrorCount": parse_errors,
        "results": results,
    }
    out_path = Path(args.out)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(out_data, ensure_ascii=False, indent=2), encoding="utf-8", newline="\n")
    print(f"PROBE SAVED: {out_path} ({hits}/{len(results)}, parseErrors={parse_errors})")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
