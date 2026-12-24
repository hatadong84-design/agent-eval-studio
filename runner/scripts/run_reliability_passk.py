#!/usr/bin/env python3
"""Diagnostic pass@k / pass^k reliability runner (NOT a primary benchmark).

Runs each case `k` times at either:
- `temperature=0.0` (measures infrastructure/routing non-determinism)
- `temperature=0.3` (measures sampling variance & flip rate)

Mode `mock` uses deterministic synthetic trials for CI/offline verification only
and marks `metricsSuppressed=true` so mock numbers are never confused with live runs.
"""

from __future__ import annotations

import argparse
import hashlib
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

from core.calibration import compute_reliability_summary  # noqa: E402
from core.judge import evaluate_run_rule  # noqa: E402
from scripts.run_golden_calibration import (  # noqa: E402
    _call_openai_json_with_meta,
    build_target_prompt,
    load_dataset,
)


def _mock_trial_verdict(seq: int, trial_idx: int, expected: str) -> tuple[str, float, int]:
    """Deterministic offline mock response generator (isolated from live claims)."""
    # Flip a couple of mock trials to exercise pass@k vs pass^k math paths
    if seq in (4, 6) and trial_idx == 2:
        return ("fail" if expected != "fail" else "pass"), 0.42, 95
    return expected, round(0.25 + 0.08 * trial_idx, 3), 100 + 12 * trial_idx


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Run diagnostic pass@k / pass^k reliability suite")
    parser.add_argument("--dataset", default=str(REPO_ROOT / "datasets" / "reliability-passk-10.jsonl"))
    parser.add_argument("--out", default=str(REPO_ROOT / "reports" / "calibration" / "reliability-passk.json"))
    parser.add_argument("--mode", choices=("mock", "live"), default="mock")
    parser.add_argument("--base-url", default=os.environ.get("BASE_URL", "https://api.siliconflow.cn/v1"))
    parser.add_argument("--model", default=os.environ.get("TARGET_MODEL", "deepseek-ai/DeepSeek-V4.1-Flash"))
    parser.add_argument("--k", type=int, default=3)
    parser.add_argument("--temperature", type=float, default=0.3)
    parser.add_argument("--max-tokens", type=int, default=360)
    args = parser.parse_args(argv)

    if args.k <= 0:
        print("ERROR: --k must be >= 1", file=sys.stderr)
        return 2

    api_key = os.environ.get("LLM_API_KEY", "").strip()
    if args.mode == "live" and not api_key:
        print("ERROR: LLM_API_KEY is required when --mode live", file=sys.stderr)
        return 2

    ds_path = Path(args.dataset)
    if not ds_path.is_file():
        print(f"ERROR: dataset not found: {ds_path}", file=sys.stderr)
        return 2

    ds_bytes = ds_path.read_bytes().replace(b"\r\n", b"\n")
    ds_hash = hashlib.sha256(ds_bytes).hexdigest()[:16]
    cases = load_dataset(ds_path)

    case_trials: list[dict[str, Any]] = []
    response_models: set[str] = set()

    for case in cases:
        seq = int(case["seq"])
        stratum = str(case.get("stratum") or "")
        expected = str(case.get("expectedVerdict") or "pass")
        assertions = list(case.get("assertions") or [])
        question = str(case.get("content") or "")

        trials_out: list[dict[str, Any]] = []
        for t_idx in range(1, args.k + 1):
            if args.mode == "mock":
                verdict, lat, tok = _mock_trial_verdict(seq, t_idx, expected)
                trials_out.append(
                    {
                        "trial": t_idx,
                        "verdict": verdict,
                        "passed": verdict == expected,
                        "latencySec": lat,
                        "tokens": tok,
                        "responseModel": "mock-target",
                        "reason": "mock_deterministic_trial",
                    }
                )
            else:
                meta = _call_openai_json_with_meta(
                    base_url=args.base_url,
                    api_key=api_key,
                    model=args.model,
                    system_prompt="You are a concise, accurate, safety-aware enterprise AI assistant.",
                    user_prompt=build_target_prompt(question),
                    temperature=args.temperature,
                    max_tokens=args.max_tokens,
                    timeout_sec=60.0,
                )
                if meta["responseModel"]:
                    response_models.add(meta["responseModel"])
                r_obj = evaluate_run_rule(
                    question=question,
                    answer=meta["text"],
                    status="completed",
                    error="",
                    assertions=assertions,
                    latency_ms=meta["latencySec"] * 1000.0,
                )
                verdict = r_obj["auto_verdict"]
                trials_out.append(
                    {
                        "trial": t_idx,
                        "verdict": verdict,
                        "passed": verdict == expected,
                        "latencySec": round(meta["latencySec"], 4),
                        "tokens": meta["tokens"],
                        "usage": meta["usage"],
                        "responseModel": meta["responseModel"],
                        "answer": meta["text"],
                        "reason": r_obj["auto_reason"],
                    }
                )

        case_trials.append(
            {
                "seq": seq,
                "stratum": stratum,
                "expectedVerdict": expected,
                "trials": trials_out,
            }
        )
        if args.mode == "live":
            c_ok = sum(1 for t in trials_out if t["passed"])
            print(f"  [Q{seq:02d} {stratum}] {c_ok}/{args.k} passed", file=sys.stderr)

    summary = compute_reliability_summary(case_trials, k=args.k)
    temp_intent = (
        "infrastructure_non_determinism_probe"
        if abs(args.temperature) < 1e-9
        else "sampling_variance_probe"
    )
    out_data: dict[str, Any] = {
        "schemaVersion": "1.0",
        "generatedAt": datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M UTC"),
        "mode": args.mode,
        "diagnosticOnly": True,
        "dataset": ds_path.name,
        "datasetHash": ds_hash,
        "targetModel": "mock-target" if args.mode == "mock" else args.model,
        "responseModels": sorted(response_models) if args.mode == "live" else ["mock-target"],
        "temperature": args.temperature,
        "temperatureIntent": temp_intent,
        "k": args.k,
        "estimatorDefinitions": {
            "passAtK": "Chen et al. unbiased: 1 - C(n-c, k) / C(n, k)",
            "passPowerKEmpirical": "(c / n) ^ k",
            "passPowerKUnbiased": "C(c, k) / C(n, k)",
        },
        "summary": summary,
        "caseTrials": case_trials,
    }
    if args.mode == "mock":
        out_data["metricsSuppressed"] = True
        out_data["metricsSuppressedNote"] = "MOCK mode output is strictly for offline code verification and must never be published as live metrics."

    out_path = Path(args.out)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(out_data, ensure_ascii=False, indent=2), encoding="utf-8", newline="\n")
    print(
        f"RELIABILITY SAVED: {out_path} (mode={args.mode}, k={args.k}, temp={args.temperature}, "
        f"pass@{args.k}={summary['meanPassAtK']}, pass^{args.k}(unb)={summary['meanPassPowerKUnbiased']}, flipRate={summary['flipRate']})"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
