#!/usr/bin/env python3
"""Standard CLI entrypoint for the Agent Eval Studio Playwright runner."""

from __future__ import annotations

import argparse
import importlib.util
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
from core.executor import EmptyCasesError, execute_batch  # noqa: E402
from core.judge import judge_batch_db  # noqa: E402
from core.quick_eval import PlaywrightMissingError, run_quick_eval  # noqa: E402


_SCRIPT_SUBCOMMANDS: dict[str, tuple[str, str]] = {
    "calibrate": ("run_golden_calibration.py", "Run cross-family blind golden calibration"),
    "ablation": ("run_ablation_2x2.py", "Run frozen-answer 2x2 / 3x2 calibration ablation"),
    "probe": ("run_judge_probe.py", "Run out-of-sample blind judge prompt probe"),
    "reliability": ("run_reliability_passk.py", "Run pass@k / pass^k reliability diagnostics"),
    "multiturn": ("run_multiturn_eval.py", "Run multi-turn conversation & tool trajectory suite"),
    "export-analytics": ("export_parquet_duckdb.py", "Export evaluation summary to Parquet / DuckDB JSONL"),
}


def _dispatch_script_subcommand(subcmd: str, rest: list[str]) -> int:
    filename, _desc = _SCRIPT_SUBCOMMANDS[subcmd]
    script_path = RUNNER_DIR / "scripts" / filename
    if not script_path.is_file():
        print(f"ERROR: script not found for subcommand '{subcmd}': {script_path}", file=sys.stderr)
        return 2
    mod_name = f"_aes_cli_{subcmd.replace('-', '_')}"
    spec = importlib.util.spec_from_file_location(mod_name, script_path)
    if spec is None or spec.loader is None:
        print(f"ERROR: unable to load script module: {script_path}", file=sys.stderr)
        return 2
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return int(mod.main(rest) or 0)


def _parse_seqs(raw: str) -> list[int]:
    if not raw:
        return []
    return [int(x.strip()) for x in raw.split(",") if x.strip().isdigit()]


def main() -> int:
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    if hasattr(sys.stderr, "reconfigure"):
        sys.stderr.reconfigure(encoding="utf-8")

    parser = argparse.ArgumentParser(prog="runner", allow_abbrev=False)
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
    p_eval.add_argument("--dataset", required=True, help="JSONL/YAML path or built-in name (builtin:demo, builtin:web-smoke)")
    p_eval.add_argument("--adapter", default="mock")
    p_eval.add_argument("--base-url", default="")
    p_eval.add_argument("--model", default="")
    p_eval.add_argument("--preset", "--config", dest="preset", default="", help="Web adapter preset name (nextchat/dify/open-webui) or YAML/JSON path")
    p_eval.add_argument("--storage-state", dest="storage_state", default="", help="Optional Playwright storage_state JSON path")
    p_eval.add_argument("--headed", action="store_true", help="Show Chromium window for browser adapters")
    p_eval.add_argument("--timeout", type=int, default=60, help="Per-case timeout in seconds (default: 60)")
    p_eval.add_argument("--title", default="Agent Eval Studio · Offline Evaluation Report")
    p_eval.add_argument("--out-html", default="")
    p_eval.add_argument("--out-json", default="")
    p_eval.add_argument("--out-otel", default="", help="Export experimental OTLP-compatible GenAI JSON trace")
    p_eval.add_argument("--json", action="store_true", help="Print raw JSON summary instead of human-readable output")
    p_eval.add_argument("--open", dest="open_browser", action="store_true", help="Open generated HTML report in browser")
    p_eval.add_argument("--fail-on-error", action="store_true")

    for cmd in ("telemetry", "write-preflight", "write-restore"):
        p = sub.add_parser(cmd)
        p.add_argument("--target", default="")
        p.add_argument("--group", default="")
        p.add_argument("--bright", type=int, default=0)
        p.add_argument("--json", action="store_true")

    for subcmd, (_filename, desc) in _SCRIPT_SUBCOMMANDS.items():
        sub.add_parser(subcmd, add_help=False, allow_abbrev=False, help=desc)

    args, rest = parser.parse_known_args()
    if args.command in _SCRIPT_SUBCOMMANDS:
        return _dispatch_script_subcommand(args.command, rest)
    if rest:
        parser.error(f"unrecognized arguments: {' '.join(rest)}")

    if args.command in ("run", "resume"):
        try:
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
        except EmptyCasesError as exc:
            print(f"ERROR: {exc}", file=sys.stderr)
            return 2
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
        try:
            summary = run_quick_eval(
                dataset_path=args.dataset,
                adapter_key=args.adapter,
                base_url=args.base_url,
                model=args.model,
                preset=args.preset,
                storage_state_path=args.storage_state,
                headless=not args.headed,
                timeout_sec=args.timeout,
                title=args.title,
                out_html=args.out_html or None,
                out_json=args.out_json or None,
            )
        except (PlaywrightMissingError, FileNotFoundError, ValueError) as exc:
            print(f"ERROR: {exc}", file=sys.stderr)
            return 2
        if args.json:
            print(json.dumps(summary, ensure_ascii=False))
        else:
            w = summary.get("wilson95") or {}
            rate = round(float(w.get("rate") or 0.0) * 100, 1)
            low = round(float(w.get("low") or 0.0) * 100, 1)
            high = round(float(w.get("high") or 0.0) * 100, 1)
            print("")
            print(f"评测完成：{summary.get('model') or summary.get('adapter')}（共 {summary['total']} 题）")
            print(
                f"  结果：通过 {summary['passed']} · 失败 {summary['failed']} · 客观拒答 {summary['unsupported']}"
            )
            print(f"  有效通过率：{rate}%  (Wilson 95% CI: [{low}%, {high}%])")
            print(f"  响应耗时：中位 {summary['medianSec']}s / P90 {summary['p90Sec']}s")
            if args.out_html:
                print(f"  HTML 报告：{Path(args.out_html).resolve()}")
            if args.out_json:
                print(f"  JSON 汇总：{Path(args.out_json).resolve()}")
            print("  提示：如需在脚本中读取原始 JSON，请追加 --json 参数。")
            print("")
        if args.out_otel:
            from core.otel_export import trace_to_otel_genai_json

            otel_docs = [
                trace_to_otel_genai_json(
                    r.get("trace") or {"evidence": "blackbox", "toolCalls": []},
                    request_model=str(summary.get("model") or summary.get("adapter") or ""),
                    latency_ms=(
                        float(r["latencyMs"])
                        if r.get("latencyMs") is not None
                        else float(r.get("latencySec") or 0.0) * 1000.0
                    ),
                )
                for r in (summary.get("results") or [])
            ]
            otel_path = Path(args.out_otel)
            otel_path.parent.mkdir(parents=True, exist_ok=True)
            otel_path.write_text(json.dumps({"exports": otel_docs}, ensure_ascii=False, indent=2), encoding="utf-8", newline="\n")
            if not args.json:
                print(f"  OTel GenAI（experimental）：{otel_path.resolve()}")
        if args.open_browser and args.out_html:
            import webbrowser

            webbrowser.open(Path(args.out_html).resolve().as_uri())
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
