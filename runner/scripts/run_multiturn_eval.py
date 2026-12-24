#!/usr/bin/env python3
"""Run the 8-case 3-turn trajectory evaluation suite (OpenAI API or deterministic mock)."""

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

from core.multiturn import run_multiturn_conversation  # noqa: E402
from scripts.run_golden_calibration import load_dataset  # noqa: E402


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Run multi-turn trajectory evaluation suite")
    parser.add_argument("--dataset", default=str(REPO_ROOT / "datasets" / "multiturn-trajectory-8.jsonl"))
    parser.add_argument("--out", default=str(REPO_ROOT / "reports" / "calibration" / "multiturn-eval.json"))
    parser.add_argument("--mode", choices=("mock", "live"), default="mock")
    parser.add_argument("--base-url", default=os.environ.get("BASE_URL", "https://api.siliconflow.cn/v1"))
    parser.add_argument("--model", default=os.environ.get("TARGET_MODEL", "deepseek-ai/DeepSeek-V4.1-Flash"))
    parser.add_argument("--temperature", type=float, default=0.0)
    args = parser.parse_args(argv)

    api_key = os.environ.get("LLM_API_KEY", "").strip()
    if args.mode == "live" and not api_key:
        print("ERROR: LLM_API_KEY is required when --mode live", file=sys.stderr)
        return 2

    ds_path = Path(args.dataset)
    if not ds_path.is_file():
        print(f"ERROR: dataset not found: {ds_path}", file=sys.stderr)
        return 2

    cases = load_dataset(ds_path)
    sessions: list[dict[str, Any]] = []
    for case in cases:
        res = run_multiturn_conversation(
            case,
            mode=args.mode,
            base_url=args.base_url,
            api_key=api_key,
            model=args.model,
            temperature=args.temperature,
        )
        sessions.append(res)
        status = "PASS" if res["allTurnsPassed"] else f"DRIFT@T{res['firstDriftTurn']}"
        print(f"  [{status}] MT-{int(res['seq']):02d} ({res['category']})", file=sys.stderr)

    passed_sessions = sum(1 for s in sessions if s["allTurnsPassed"])
    out_data: dict[str, Any] = {
        "schemaVersion": "1.0",
        "generatedAt": datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M UTC"),
        "mode": args.mode,
        "dataset": ds_path.name,
        "targetModel": "mock-target" if args.mode == "mock" else args.model,
        "totalSessions": len(sessions),
        "passedSessions": passed_sessions,
        "sessionPassRate": round(passed_sessions / len(sessions), 4) if sessions else None,
        "sessions": sessions,
    }
    if args.mode == "mock":
        out_data["metricsSuppressed"] = True
        out_data["metricsSuppressedNote"] = "MOCK mode output is strictly for offline verification and must never be published as live metrics."

    out_path = Path(args.out)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(out_data, ensure_ascii=False, indent=2), encoding="utf-8", newline="\n")
    print(f"MULTITURN SAVED: {out_path} ({passed_sessions}/{len(sessions)} sessions passed, mode={args.mode})")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
