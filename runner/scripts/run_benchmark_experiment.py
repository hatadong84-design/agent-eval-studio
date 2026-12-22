#!/usr/bin/env python3
"""Helper script for running a multi-model benchmark experiment against real LLM APIs.

Usage:
  export LLM_API_KEY="your_api_key"
  export BASE_URL="https://api.openai.com/v1"
  export EVAL_MODELS="gpt-4o-mini,deepseek-chat,qwen-plus"
  python runner/scripts/run_benchmark_experiment.py
"""

from __future__ import annotations

import json
import os
import sys
from pathlib import Path

RUNNER_DIR = Path(__file__).resolve().parent.parent
REPO_ROOT = RUNNER_DIR.parent
for candidate in (str(REPO_ROOT), str(RUNNER_DIR)):
    if candidate not in sys.path:
        sys.path.insert(0, candidate)

from core.quick_eval import run_quick_eval  # noqa: E402


def main() -> int:
    dataset = os.environ.get("EVAL_DATASET", str(REPO_ROOT / "datasets" / "demo-agent.jsonl"))
    base_url = os.environ.get("BASE_URL", "https://api.openai.com/v1")
    api_key = os.environ.get("LLM_API_KEY", "").strip()
    models = [m.strip() for m in os.environ.get("EVAL_MODELS", "gpt-4o-mini").split(",") if m.strip()]
    out_dir = Path(os.environ.get("EVAL_OUT_DIR", str(REPO_ROOT / "reports" / "benchmark")))
    out_dir.mkdir(parents=True, exist_ok=True)

    if not api_key:
        print(
            "INFO: LLM_API_KEY is not set. Running in zero-key mock mode to verify the pipeline.",
            file=sys.stderr,
        )
        summary = run_quick_eval(
            dataset_path=dataset,
            adapter_key="mock",
            out_html=out_dir / "mock-eval.html",
            out_json=out_dir / "mock-eval.json",
            title="Agent Eval Studio · Mock Pipeline Check",
        )
        print(json.dumps({"mode": "mock", "passed": summary["passed"], "total": summary["total"]}))
        return 0

    comparison: list[dict] = []
    for model in models:
        slug = model.replace("/", "_").replace(":", "_")
        summary = run_quick_eval(
            dataset_path=dataset,
            adapter_key="openai_api",
            base_url=base_url,
            model=model,
            out_html=out_dir / f"{slug}.html",
            out_json=out_dir / f"{slug}.json",
            title=f"Agent Eval Studio · {model}",
        )
        comparison.append(
            {
                "model": model,
                "total": summary["total"],
                "passed": summary["passed"],
                "failed": summary["failed"],
                "wilson95": summary["wilson95"],
                "medianSec": summary["medianSec"],
                "p90Sec": summary["p90Sec"],
            }
        )

    agg_path = out_dir / "benchmark-summary.json"
    agg_path.write_text(json.dumps(comparison, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"Benchmark complete. Summary written to {agg_path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
