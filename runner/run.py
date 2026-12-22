#!/usr/bin/env python3
"""Standard CLI entrypoint for the Agent Eval Studio Playwright runner."""

from __future__ import annotations

import argparse
import json
import os
import sys
from pathlib import Path

# Ensure repository root is importable so `runner.*` imports resolve cleanly
RUNNER_DIR = Path(__file__).resolve().parent
REPO_ROOT = RUNNER_DIR.parent
for candidate in (str(REPO_ROOT), str(RUNNER_DIR)):
    if candidate not in sys.path:
        sys.path.insert(0, candidate)

from adapters import AdapterConfig, create_adapter  # noqa: E402
from core.db import open_db  # noqa: E402
from core.executor import execute_batch  # noqa: E402
from core.judge import judge_batch_db  # noqa: E402
from core.quick_eval import run_quick_eval  # noqa: E402


def _parse_seqs(raw: str) -> list[int]:
    if not raw:
        return []
    return [int(x.strip()) for x in raw.split(",") if x.strip().isdigit()]


def main() -> int:
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    if hasattr(sys.stderr, "reconfigure"):
        sys.stderr.reconfigure(encoding="utf-8")

    parser = argparse.ArgumentParser(prog="runner")
    sub = parser.add_subparsers(dest="command", required=True)

    for cmd in ("run", "resume"):
        p = sub.add_parser(cmd)
        p.add_argument("--batch-id", "--batch", dest="batch_id", required=True)
        p.add_argument("--db", required=True)
        p.add_argument("--out", default="./shots")
        p.add_argument("--report-out", default="./reports")
        p.add_argument("--progress-file", default="")
        p.add_argument("--seqs", default="")
        p.add_argument("--limit", type=int, default=100)
        p.add_argument("--timeout", type=int, default=150)
        p.add_argument("--scope", default="pending")
        p.add_argument("--safety", default="readonly")
        p.add_argument("--attachments", default="")
        p.add_argument("--yes", action="store_true")
        p.add_argument("--json", action="store_true")

    p_judge = sub.add_parser("judge")
    p_judge.add_argument("--batch", required=True)
    p_judge.add_argument("--db", required=True)
    p_judge.add_argument("--json", action="store_true")

    p_eval = sub.add_parser("eval", help="Zero-database CLI evaluation (mock / openai_api / generic_web)")
    p_eval.add_argument("--dataset", required=True)
    p_eval.add_argument("--adapter", default="mock")
    p_eval.add_argument("--base-url", default="")
    p_eval.add_argument("--model", default="")
    p_eval.add_argument("--title", default="Agent Eval Studio · Offline Evaluation Report")
    p_eval.add_argument("--out-html", default="")
    p_eval.add_argument("--out-json", default="")
    p_eval.add_argument("--fail-on-error", action="store_true")

    for cmd in ("telemetry", "write-preflight", "write-restore"):
        p = sub.add_parser(cmd)
        p.add_argument("--target", default="")
        p.add_argument("--group", default="")
        p.add_argument("--bright", type=int, default=0)
        p.add_argument("--json", action="store_true")

    args = parser.parse_args()

    if args.command in ("run", "resume"):
        result = execute_batch(
            batch_id=args.batch_id,
            db_path=args.db,
            shots_dir=args.out,
            progress_file=args.progress_file or None,
            seqs=_parse_seqs(args.seqs),
            limit=args.limit,
            timeout_sec=args.timeout,
            safety=args.safety,
            resume=(args.command == "resume"),
        )
        print(json.dumps(result, ensure_ascii=False))
        return 0

    if args.command == "judge":
        conn = open_db(args.db)
        try:
            judged = judge_batch_db(conn, args.batch)
        finally:
            conn.close()
        print(json.dumps({"batch_id": args.batch, "judged": judged}, ensure_ascii=False))
        return 0

    if args.command == "eval":
        summary = run_quick_eval(
            dataset_path=args.dataset,
            adapter_key=args.adapter,
            base_url=args.base_url,
            model=args.model,
            title=args.title,
            out_html=args.out_html or None,
            out_json=args.out_json or None,
        )
        print(json.dumps(summary, ensure_ascii=False))
        if args.fail_on_error and summary["failed"] > 0:
            return 1
        return 0

    # State readback / preflight / restore commands routed via SiteAdapter
    adapter = create_adapter(
        AdapterConfig(
            site_key=os.environ.get("TEST_SITE_KEY", "default"),
            base_url=os.environ.get("BASE_URL", "http://localhost:3000/demo-agent"),
        )
    )
    if args.command == "telemetry":
        state = adapter.read_target_state(args.target) or {}
        print(json.dumps({"ok": True, "target": args.target, "telemetry": state}, ensure_ascii=False))
        return 0
    if args.command == "write-preflight":
        state = adapter.read_target_state(args.target) or {}
        ok = state.get("ok") is not False and bool(state.get("allowed", True))
        print(json.dumps({"ok": ok, "target": args.target, "baseline": state}, ensure_ascii=False))
        return 0
    if args.command == "write-restore":
        state = adapter.restore_target_state(args.target, args.bright) or {}
        print(json.dumps({"ok": True, "target": args.target, "restored": state}, ensure_ascii=False))
        return 0

    return 1


if __name__ == "__main__":
    raise SystemExit(main())
