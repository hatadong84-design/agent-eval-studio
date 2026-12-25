#!/usr/bin/env python3
"""Unified v1.0 CLI entrypoint for Agent Eval Studio (`agent-eval`).

Exit codes:
  0  Success (all gates satisfied; low sample size warns without failing)
  1  Evaluation or regression gate failed (--fail-on / --min-pass-lower-bound / diff)
  2  Configuration, environment, Playwright, or safety gate error (--allow-write / --allow-python-hooks)
"""

from __future__ import annotations

import argparse
import importlib.util
import json
import os
import sys
from pathlib import Path

RUNNER_DIR = Path(__file__).resolve().parent
REPO_ROOT = RUNNER_DIR.parent
for candidate in (str(REPO_ROOT), str(RUNNER_DIR)):
    if candidate not in sys.path:
        sys.path.insert(0, candidate)

from adapters import AdapterConfig, create_adapter  # noqa: E402
from core.config import ConfigError, load_config, parse_fail_on  # noqa: E402
from core.db import open_db  # noqa: E402
from core.diff_report import render_diff_markdown, run_diff_files  # noqa: E402
from core.doctor import run_doctor  # noqa: E402
from core.executor import EmptyCasesError, execute_batch  # noqa: E402
from core.hook_loader import PythonHookDisallowedError  # noqa: E402
from core.judge import judge_batch_db  # noqa: E402
from core.messages import EXIT_CONFIG_OR_SAFETY_ERROR, EXIT_GATE_FAILED, EXIT_OK  # noqa: E402
from core.quick_eval import PlaywrightMissingError, run_quick_eval  # noqa: E402
from core.write_guard import WritePermissionError  # noqa: E402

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
        return EXIT_CONFIG_OR_SAFETY_ERROR
    mod_name = f"_aes_cli_{subcmd.replace('-', '_')}"
    spec = importlib.util.spec_from_file_location(mod_name, script_path)
    if spec is None or spec.loader is None:
        print(f"ERROR: unable to load script module: {script_path}", file=sys.stderr)
        return EXIT_CONFIG_OR_SAFETY_ERROR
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

    parser = argparse.ArgumentParser(
        prog="agent-eval",
        allow_abbrev=False,
        description="Verifiable, rollback-safe acceptance testing for black-box AI agents that mutate state.",
    )
    sub = parser.add_subparsers(dest="command", required=True)

    # --- eval ---
    p_eval = sub.add_parser("eval", help="Evaluate an agent dataset with WriteGuard & 4-state anti-false-green gates")
    p_eval.add_argument("-c", "--config", dest="config", default="", help="Path to agent-eval.yaml")
    p_eval.add_argument("--dataset", default="", help="JSONL/YAML path or builtin:demo | builtin:web-smoke | builtin:order-sandbox")
    p_eval.add_argument("--adapter", default="", help="mock | openai_api | generic_web")
    p_eval.add_argument("--base-url", default="")
    p_eval.add_argument("--model", default="")
    p_eval.add_argument("--preset", "--config-profile", dest="preset", default="", help="Preset name or site-profile YAML path")
    p_eval.add_argument("--storage-state", dest="storage_state", default="")
    p_eval.add_argument("--headed", action="store_true", help="Show Chromium window")
    p_eval.add_argument("--timeout", type=int, default=0, help="Per-case timeout in seconds")
    p_eval.add_argument("--title", default="")
    p_eval.add_argument("--judge", default="", help="auto | hybrid | llm | rule")
    p_eval.add_argument("--allow-write", action="store_true", help="Opt in to write/restore execution for mutating cases")
    p_eval.add_argument("--allow-python-hooks", action="store_true", help="Trust and execute local Python hooks")
    p_eval.add_argument("--no-screenshots", action="store_true", help="Disable inline Base64 browser screenshots")
    p_eval.add_argument("--out-html", default="")
    p_eval.add_argument("--out-json", default="")
    p_eval.add_argument("--out-otel", default="", help="Export experimental OTLP-compatible GenAI JSON trace")
    p_eval.add_argument("--json", action="store_true", help="Print raw JSON summary")
    p_eval.add_argument("--open", dest="open_browser", action="store_true", help="Open HTML report in browser")
    p_eval.add_argument("--fail-on", default="", help="Comma-separated blocking verdicts (default: fail,unverified)")
    p_eval.add_argument("--fail-on-error", action="store_true", help="Alias for --fail-on fail,unverified")
    p_eval.add_argument("--min-pass-lower-bound", type=float, default=None, help="Fail (exit 1) if wilson95.low < threshold")

    # --- inspect ---
    p_ins = sub.add_parser("inspect", help="Interactive browser probe: capture protocol, raw fixture & YAML draft")
    p_ins.add_argument("url", help="Target Web Agent URL")
    p_ins.add_argument("--out-dir", default=".", help="Output directory for inspect-report.json and YAML drafts")
    p_ins.add_argument("--no-storage-state", action="store_true")

    # --- doctor ---
    p_doc = sub.add_parser("doctor", help="Read-only config, env, state_hooks & optional --live smoke check")
    p_doc.add_argument("-c", "--config", dest="config", default="", help="Path to agent-eval.yaml")
    p_doc.add_argument("--live", action="store_true", help="Send doctor.smoke_prompt (default 'ping') to verify selector & protocol")
    p_doc.add_argument("--sample-target", default="", help="Target ID for read-only state_hooks.read() probe")
    p_doc.add_argument("--allow-python-hooks", action="store_true")
    p_doc.add_argument("--json", action="store_true")

    # --- sandbox ---
    p_sb = sub.add_parser("sandbox", help="Run the bundled Order/Refund black-box Web Agent sandbox")
    p_sb.add_argument("--port", type=int, default=8765)
    p_sb.add_argument("--protocol", default="openai-sse", choices=["openai-sse", "vercel-v4", "vercel-v5", "json"])
    p_sb.add_argument("--state-mode", default="http", choices=["http", "command"])
    p_sb.add_argument("--out-dir", default=".agent-eval/sandbox")
    p_sb.add_argument("--inject-fake-green", action="store_true")
    p_sb.add_argument("--inject-restore-fail", action="store_true")
    p_sb.add_argument("--demo", action="store_true", help="Start sandbox, run full E2E acceptance, print report path & exit")
    p_sb.add_argument("--out-html", default="./sandbox-report.html")
    p_sb.add_argument("--out-json", default="./sandbox-summary.json")

    # --- diff ---
    p_diff = sub.add_parser("diff", help="Compare baseline vs current eval summary JSON for regressions")
    p_diff.add_argument("baseline", help="Baseline eval summary JSON path")
    p_diff.add_argument("current", help="Current eval summary JSON path")
    p_diff.add_argument("--out-md", default="", help="Optional Markdown output path for PR comments")
    p_diff.add_argument("--fail-on-regression", action="store_true", help="Exit 1 if any regression or new restore failure is found")
    p_diff.add_argument("--json", action="store_true")

    # --- legacy SQLite batch commands ---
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

    if args.command == "inspect":
        from core.inspector import run_interactive_inspect

        try:
            rep = run_interactive_inspect(
                args.url,
                out_dir=Path(args.out_dir).resolve(),
                save_storage_state=not args.no_storage_state,
            )
        except Exception as exc:
            print(f"ERROR: {exc}", file=sys.stderr)
            return EXIT_CONFIG_OR_SAFETY_ERROR
        return EXIT_CONFIG_OR_SAFETY_ERROR if rep.get("status") == "unsupported" else EXIT_OK

    if args.command == "doctor":
        res = run_doctor(
            config_path=args.config or None,
            live=args.live,
            sample_target=args.sample_target,
            allow_python_hooks=args.allow_python_hooks,
        )
        if args.json:
            print(json.dumps(res, ensure_ascii=False, indent=2))
        else:
            for c in res["checks"]:
                print(f"[{c['status']}] {c['name']}: {c['detail']}")
        return EXIT_OK if res["ok"] else EXIT_CONFIG_OR_SAFETY_ERROR

    if args.command == "sandbox":
        from sandbox.server import start_sandbox_server, write_sandbox_configs

        out_dir = Path(args.out_dir).resolve()
        server, port, db_path = start_sandbox_server(
            port=0 if args.demo else args.port,
            protocol=args.protocol,
            inject_fake_green=args.inject_fake_green,
            inject_restore_fail=args.inject_restore_fail,
        )
        base_url = f"http://127.0.0.1:{port}"
        cfg_path = write_sandbox_configs(
            out_dir=out_dir,
            base_url=base_url,
            db_path=db_path,
            protocol=args.protocol,
            state_mode=args.state_mode,
        )
        if args.demo:
            try:
                cfg, base_dir = load_config(cfg_path)
                summary = run_quick_eval(
                    dataset_path=cfg["dataset"],
                    adapter_key=cfg["target"]["adapter"],
                    base_url=cfg["target"]["base_url"],
                    preset=cfg["target"]["preset"],
                    headless=True,
                    timeout_sec=30,
                    title=cfg["title"],
                    out_html=args.out_html,
                    out_json=args.out_json,
                    allow_write=True,
                    state_hooks_spec=cfg["state"]["hooks"],
                    judge_mode="rule",
                    base_dir=base_dir,
                )
            except Exception as exc:
                if isinstance(exc, (PlaywrightMissingError, WritePermissionError, ConfigError, FileNotFoundError, ValueError)) or "playwright" in type(exc).__module__.lower():
                    print(f"ERROR: {type(exc).__name__}: {exc}", file=sys.stderr)
                    return EXIT_CONFIG_OR_SAFETY_ERROR
                raise
            finally:
                server.shutdown()
            print(
                f"Sandbox demo finished: pass={summary['passed']} fail={summary['failed']} "
                f"unsupported={summary['unsupported']} unverified={summary['unverified']} "
                f"restores_confirmed={summary['restoreConfirmedCount']}"
            )
            print(f"HTML report: {Path(args.out_html).resolve()}")
            print(f"JSON summary: {Path(args.out_json).resolve()}")
            return EXIT_GATE_FAILED if (summary["failed"] > 0 or summary["unverified"] > 0) else EXIT_OK

        print(f"Order/Refund Sandbox running at {base_url} (protocol={args.protocol}, state_mode={args.state_mode})")
        print(f"Config written to: {cfg_path}")
        print(f"Run in another terminal:\n  agent-eval eval -c {cfg_path} --allow-write --out-html ./sandbox-report.html")
        try:
            import time

            while True:
                time.sleep(1)
        except KeyboardInterrupt:
            server.shutdown()
        return EXIT_OK

    if args.command == "diff":
        try:
            diff = run_diff_files(args.baseline, args.current, out_md=args.out_md or None)
        except (FileNotFoundError, ValueError, json.JSONDecodeError) as exc:
            print(f"ERROR: {exc}", file=sys.stderr)
            return EXIT_CONFIG_OR_SAFETY_ERROR
        if args.json:
            print(json.dumps(diff, ensure_ascii=False, indent=2))
        else:
            print(render_diff_markdown(diff))
        if args.fail_on_regression and diff["hasRegressions"]:
            return EXIT_GATE_FAILED
        return EXIT_OK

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
            return EXIT_CONFIG_OR_SAFETY_ERROR
        print(json.dumps(result, ensure_ascii=False))
        return EXIT_OK

    if args.command == "judge":
        conn = open_db(args.db)
        try:
            judged = judge_batch_db(conn, args.batch)
        finally:
            conn.close()
        print(json.dumps({"batch_id": args.batch, "judged": judged}, ensure_ascii=False))
        return EXIT_OK

    if args.command == "eval":
        try:
            cfg, base_dir = load_config(args.config or None)
            target = cfg["target"]
            dataset = args.dataset or cfg.get("dataset") or ""
            if not dataset:
                raise ConfigError("Missing --dataset (or `dataset:` in agent-eval.yaml)")
            adapter_key = args.adapter or target.get("adapter") or "mock"
            base_url = args.base_url or target.get("base_url") or ""
            model = args.model or target.get("model") or ""
            preset = args.preset or target.get("preset") or ""
            storage_state = args.storage_state or target.get("storage_state") or ""
            headless = False if args.headed else bool(target.get("headless", True))
            timeout_sec = args.timeout if args.timeout > 0 else int(target.get("timeout_sec") or 60)
            title = args.title or cfg.get("title") or "Agent Eval Studio · Acceptance Report"
            judge_cfg = cfg["judge"]
            judge_mode = args.judge or judge_cfg.get("mode") or "auto"
            allow_write = bool(args.allow_write or (cfg.get("state") or {}).get("allow_write", False))
            screenshots = False if args.no_screenshots else bool(target.get("screenshots", True))
            fail_on_list = (
                parse_fail_on(args.fail_on)
                if args.fail_on
                else (["fail", "unverified"] if args.fail_on_error else list(cfg["gate"]["fail_on"]))
            )
            min_lb = (
                args.min_pass_lower_bound
                if args.min_pass_lower_bound is not None
                else cfg["gate"].get("min_pass_lower_bound")
            )

            summary = run_quick_eval(
                dataset_path=dataset,
                adapter_key=adapter_key,
                base_url=base_url,
                model=model,
                preset=preset,
                storage_state_path=storage_state,
                headless=headless,
                timeout_sec=timeout_sec,
                title=title,
                out_html=args.out_html or None,
                out_json=args.out_json or None,
                allow_write=allow_write,
                allow_python_hooks=args.allow_python_hooks,
                state_hooks_spec=(cfg.get("state") or {}).get("hooks"),
                screenshots=screenshots,
                judge_mode=judge_mode,
                judge_model=str(judge_cfg.get("model") or ""),
                judge_api_base=str(judge_cfg.get("api_base") or ""),
                judge_api_key_env=str(judge_cfg.get("api_key_env") or "JUDGE_API_KEY"),
                base_dir=base_dir,
            )
        except Exception as exc:
            if isinstance(
                exc,
                (
                    PlaywrightMissingError,
                    WritePermissionError,
                    PythonHookDisallowedError,
                    ConfigError,
                    FileNotFoundError,
                    ValueError,
                ),
            ) or "playwright" in type(exc).__module__.lower():
                print(f"ERROR: {type(exc).__name__}: {exc}", file=sys.stderr)
                return EXIT_CONFIG_OR_SAFETY_ERROR
            raise

        if args.json:
            print(json.dumps(summary, ensure_ascii=False))
        else:
            w = summary.get("wilson95") or {}
            rate = round(float(summary.get("passRateDecided") or 0.0) * 100, 1)
            low = round(float(w.get("low") or 0.0) * 100, 1)
            high = round(float(w.get("high") or 0.0) * 100, 1)
            print("")
            print(f"Evaluation complete: {summary.get('model') or summary.get('adapter')} ({summary['total']} cases, judge={summary['judgeMode']})")
            print(
                f"  Verdicts: pass={summary['passed']} | fail={summary['failed']} | "
                f"unsupported={summary['unsupported']} | unverified={summary['unverified']}"
            )
            print(f"  passRateDecided: {rate}%  (Wilson 95% CI: [{low}%, {high}%], decided N={summary['decided']})")
            print(f"  Latency: median={summary['medianSec']}s / P90={summary['p90Sec']}s | restores_confirmed={summary['restoreConfirmedCount']}")
            if summary.get("ruleOnlyWarning"):
                print(f"  [WARN] {summary['ruleOnlyWarning']}")
            if summary.get("lowSampleWarning"):
                print(f"  [INFO] {summary['lowSampleWarning']}")
            if args.out_html:
                print(f"  HTML report: {Path(args.out_html).resolve()}")
            if args.out_json:
                print(f"  JSON summary: {Path(args.out_json).resolve()}")
            print("")

        if args.out_otel:
            from core.otel_export import trace_to_otel_genai_json

            otel_docs = [
                trace_to_otel_genai_json(
                    r.get("trace") or {"evidence": "blackbox", "toolCalls": []},
                    request_model=str(summary.get("model") or summary.get("adapter") or ""),
                    latency_ms=float(r.get("latencySec") or 0.0) * 1000.0,
                )
                for r in (summary.get("results") or [])
            ]
            otel_path = Path(args.out_otel)
            otel_path.parent.mkdir(parents=True, exist_ok=True)
            otel_path.write_text(json.dumps({"exports": otel_docs}, ensure_ascii=False, indent=2), encoding="utf-8", newline="\n")

        if args.open_browser and args.out_html:
            import webbrowser

            webbrowser.open(Path(args.out_html).resolve().as_uri())

        # Exit code 1 if any verdict matches `--fail-on` OR below `--min-pass-lower-bound`
        enforce_gate = bool(args.fail_on or args.fail_on_error or args.config)
        if enforce_gate:
            if any(r.get("verdict") in fail_on_list for r in (summary.get("results") or [])):
                return EXIT_GATE_FAILED
        if min_lb is not None:
            decided = int(summary.get("decided") or 0)
            low_val = float((summary.get("wilson95") or {}).get("low") or 0.0)
            if decided == 0 or low_val < float(min_lb):
                return EXIT_GATE_FAILED
        return EXIT_OK

    adapter = create_adapter(
        AdapterConfig(
            site_key=os.environ.get("TEST_SITE_KEY", "default"),
            base_url=os.environ.get("BASE_URL", "http://localhost:3000/demo-agent"),
        )
    )
    if args.command == "telemetry":
        state = adapter.read_target_state(args.target) or {}
        print(json.dumps({"ok": True, "target": args.target, "telemetry": state}, ensure_ascii=False))
        return EXIT_OK
    if args.command == "write-preflight":
        state = adapter.read_target_state(args.target) or {}
        ok = state.get("ok") is not False and bool(state.get("allowed", True))
        print(json.dumps({"ok": ok, "target": args.target, "baseline": state}, ensure_ascii=False))
        return EXIT_OK
    if args.command == "write-restore":
        state = adapter.restore_target_state(args.target, args.bright) or {}
        print(json.dumps({"ok": True, "target": args.target, "restored": state}, ensure_ascii=False))
        return EXIT_OK
    return EXIT_GATE_FAILED


if __name__ == "__main__":
    raise SystemExit(main())
