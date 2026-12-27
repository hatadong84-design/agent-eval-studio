#!/usr/bin/env python3
"""Unified CLI entrypoint for Agent Eval Studio (`agent-eval`).

Exit codes:
  0  Success (all gates satisfied; low sample size warns without failing)
  1  Evaluation or regression gate failed (--fail-on / --min-pass-lower-bound / diff)
  2  Configuration, environment, Playwright, or safety gate error (--allow-write / --allow-python-hooks)
"""

from __future__ import annotations

import argparse
import importlib.util
import json
import sys
from pathlib import Path

from agent_eval import __version__
from agent_eval.core.config import (
    ConfigError,
    discover_default_config,
    find_unresolved_env_vars,
    load_config,
    load_dotenv_if_present,
    parse_fail_on,
)
from agent_eval.core.diff_report import render_diff_markdown, run_diff_files
from agent_eval.core.doctor import run_doctor
from agent_eval.core.hook_loader import PythonHookDisallowedError
from agent_eval.core.init_templates import VALID_INIT_TEMPLATES, scaffold_project
from agent_eval.core.llm_judge import resolve_judge_mode
from agent_eval.core.messages import EXIT_CONFIG_OR_SAFETY_ERROR, EXIT_GATE_FAILED, EXIT_OK
from agent_eval.core.quick_eval import (
    PlaywrightMissingError,
    extract_failed_case_seqs,
    merge_rerun_summary,
    parse_case_selector,
    render_html_report,
    run_quick_eval,
)
from agent_eval.core.write_guard import WritePermissionError


def _resolve_sandbox_outputs(
    out_html: str,
    out_json: str,
    *,
    inject_fake_green: bool,
    inject_restore_fail: bool,
) -> tuple[str, str]:
    if inject_fake_green:
        prefix = "sandbox-fake-green"
    elif inject_restore_fail:
        prefix = "sandbox-restore-fail"
    else:
        prefix = "sandbox"
    return (
        out_html or f"./{prefix}-report.html",
        out_json or (f"./{prefix}-summary.json"),
    )

PKG_DIR = Path(__file__).resolve().parent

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
    script_path = PKG_DIR / "scripts" / filename
    if not script_path.is_file():
        print(f"ERROR: script not found for subcommand '{subcmd}': {script_path}", file=sys.stderr)
        return EXIT_CONFIG_OR_SAFETY_ERROR
    mod_name = f"agent_eval.scripts.{Path(filename).stem}"
    spec = importlib.util.spec_from_file_location(mod_name, script_path)
    if spec is None or spec.loader is None:
        print(f"ERROR: unable to load script module: {script_path}", file=sys.stderr)
        return EXIT_CONFIG_OR_SAFETY_ERROR
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return int(mod.main(rest) or 0)


def main() -> int:
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    if hasattr(sys.stderr, "reconfigure"):
        sys.stderr.reconfigure(encoding="utf-8")

    # 零依赖加载当前目录 .env（仅 setdefault，绝不覆盖显式环境变量）
    load_dotenv_if_present()

    parser = argparse.ArgumentParser(
        prog="agent-eval",
        allow_abbrev=False,
        description="Verifiable, rollback-safe acceptance testing for stateful AI agents.",
    )
    parser.add_argument(
        "-V",
        "--version",
        action="version",
        version=f"agent-eval {__version__}",
    )
    sub = parser.add_subparsers(dest="command", required=True)

    # --- init ---
    p_init = sub.add_parser("init", help="Scaffold minimal starter config, cases, or pytest template")
    p_init.add_argument("--template", default="web", choices=list(VALID_INIT_TEMPLATES), help="Template type (default: web)")
    p_init.add_argument("--out-dir", default=".", help="Output directory (default: current directory)")
    p_init.add_argument("--force", action="store_true", help="Overwrite existing files after creating *.bak backups")

    # --- inspect ---
    p_ins = sub.add_parser("inspect", help="Browser probe: capture protocol, raw fixture & YAML draft")
    p_ins.add_argument("url", help="Target Web Agent URL")
    p_ins.add_argument("--out-dir", default=".", help="Output directory for inspect-report.json and YAML drafts")
    p_ins.add_argument("--no-storage-state", action="store_true")
    p_ins.add_argument("--force", action="store_true", help="Overwrite existing draft files after creating *.bak backups")
    p_ins.add_argument("--non-interactive", action="store_true", help="Run headless automated inspection without stdin prompts")
    p_ins.add_argument("--storage-state", dest="storage_state", default="", help="Existing Playwright storage_state.json for --non-interactive")
    p_ins.add_argument("--click", action="append", default=[], help="CSS selector to click before typing (repeatable; writes setup_steps)")
    p_ins.add_argument("--prompt", default="Hello", help="Single read-only prompt sent in --non-interactive mode")
    p_ins.add_argument("--timeout", type=int, default=30, help="Per-step wait timeout in seconds for --non-interactive")

    # --- doctor ---
    p_doc = sub.add_parser("doctor", help="Read-only config, env, state_hooks & optional --live smoke check")
    p_doc.add_argument("-c", "--config", dest="config", default="", help="Path to agent-eval.yaml (auto-discovers ./agent-eval.yaml)")
    p_doc.add_argument("--live", action="store_true", help="Send doctor.smoke_prompt (default 'ping') to verify selector & protocol")
    p_doc.add_argument("--sample-target", default="", help="Target ID for read-only state_hooks.read() probe")
    p_doc.add_argument("--allow-python-hooks", action="store_true")
    p_doc.add_argument("--allow-placeholders", action="store_true", help="Downgrade example placeholder target.base_url from FAIL to WARN")
    p_doc.add_argument("--json", action="store_true")

    # --- eval ---
    p_eval = sub.add_parser("eval", help="Evaluate an agent dataset with WriteGuard & 4-state anti-false-green gates")
    p_eval.add_argument("-c", "--config", dest="config", default="", help="Path to agent-eval.yaml (auto-discovers ./agent-eval.yaml)")
    p_eval.add_argument("--dataset", default="", help="JSONL/YAML path or builtin:demo | builtin:web-smoke | builtin:order-sandbox")
    p_eval.add_argument("--adapter", default="", help="mock | openai_api | generic_web | python_callable | http_agent")
    p_eval.add_argument("--target", default="", help="Callable target for python_callable (module:func or file.py:func)")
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
    p_eval.add_argument("--cases", default="", help="Run only selected case IDs (e.g. 1,3,5-8 or Q1,Q3)")
    p_eval.add_argument("--rerun-failed", dest="rerun_failed", default="", help="Rerun only fail/unverified cases from a previous summary JSON (merges by default)")
    p_eval.add_argument("--no-merge-rerun", action="store_true", help="Keep --rerun-failed output as a subset instead of merging into the previous summary")
    p_eval.add_argument("--quiet", action="store_true", help="Suppress per-case progress lines on stderr")
    p_eval.add_argument("--verbose", action="store_true", help="Force per-case progress lines on stderr even when stderr is not a TTY")
    p_eval.add_argument("--out-html", default="")
    p_eval.add_argument("--out-json", default="")
    p_eval.add_argument("--out-otel", default="", help="Export experimental OTLP-compatible GenAI JSON trace")
    p_eval.add_argument("--json", action="store_true", help="Print raw JSON summary")
    p_eval.add_argument("--open", dest="open_browser", action="store_true", help="Open HTML report in browser")
    p_eval.add_argument("--fail-on", default="", help="Comma-separated blocking verdicts or 'none' (default: fail,unverified)")
    p_eval.add_argument("--fail-on-error", action="store_true", help="Alias for --fail-on fail,unverified")
    p_eval.add_argument("--no-fail", action="store_true", help="Alias for --fail-on none (always exit 0 on verdict gates)")
    p_eval.add_argument("--repeat", type=int, default=0, help="Repeat each case k times (pass^k gate; default 1 or gate.repeat)")
    p_eval.add_argument("--min-pass-all", type=float, default=None, help="Fail (exit 1) if passAllKRate (pass^k) < threshold")
    p_eval.add_argument("--min-pass-lower-bound", type=float, default=None, help="Fail (exit 1) if wilson95.low < threshold")

    # --- diff ---
    p_diff = sub.add_parser("diff", help="Compare baseline vs current eval summary JSON for regressions")
    p_diff.add_argument("baseline", help="Baseline eval summary JSON path")
    p_diff.add_argument("current", help="Current eval summary JSON path")
    p_diff.add_argument("--out-md", default="", help="Optional Markdown output path for PR comments")
    p_diff.add_argument("--fail-on-regression", action="store_true", help="Exit 1 if any regression or new restore failure is found")
    p_diff.add_argument("--json", action="store_true")

    # --- sandbox ---
    p_sb = sub.add_parser("sandbox", help="Run the bundled Order/Refund black-box Web Agent sandbox")
    p_sb.add_argument("--port", type=int, default=8765)
    p_sb.add_argument("--protocol", default="openai-sse", choices=["openai-sse", "vercel-v4", "vercel-v5", "json", "dom-only"])
    p_sb.add_argument("--state-mode", default="http", choices=["http", "command"])
    p_sb.add_argument("--out-dir", default=".agent-eval/sandbox")
    p_sb.add_argument("--inject-fake-green", action="store_true")
    p_sb.add_argument("--inject-restore-fail", action="store_true")
    p_sb.add_argument("--demo", action="store_true", help="Start sandbox, run full E2E acceptance, print report path & exit")
    p_sb.add_argument("--out-html", default="")
    p_sb.add_argument("--out-json", default="")

    # --- lab (grouped research & diagnostic subcommands) ---
    p_lab = sub.add_parser("lab", help="Research, diagnostics & analytics subcommands")
    lab_sub = p_lab.add_subparsers(dest="lab_command", required=True)
    for subcmd, (_filename, desc) in _SCRIPT_SUBCOMMANDS.items():
        lab_sub.add_parser(subcmd, add_help=False, allow_abbrev=False, help=desc)

    # Hidden legacy top-level aliases (intercepted before argparse so --help usage stays clean)
    if len(sys.argv) >= 2 and sys.argv[1] in _SCRIPT_SUBCOMMANDS:
        legacy_cmd = sys.argv[1]
        print(
            f"[DEPRECATED] Top-level '{legacy_cmd}' is deprecated; use 'agent-eval lab {legacy_cmd}' instead.",
            file=sys.stderr,
        )
        return _dispatch_script_subcommand(legacy_cmd, sys.argv[2:])

    args, rest = parser.parse_known_args()
    if args.command == "lab":
        return _dispatch_script_subcommand(args.lab_command, rest)
    if rest:
        parser.error(f"unrecognized arguments: {' '.join(rest)}")

    if args.command == "init":
        try:
            outcomes = scaffold_project(
                template=args.template,
                out_dir=args.out_dir,
                force=args.force,
            )
        except ValueError as exc:
            print(f"ERROR: {exc}", file=sys.stderr)
            return EXIT_CONFIG_OR_SAFETY_ERROR
        if outcomes["written"]:
            print(f"Created ({args.template}): {', '.join(outcomes['written'])}")
        if outcomes["overwritten"]:
            print(f"Overwritten (backup saved as *.bak): {', '.join(outcomes['overwritten'])}")
        if outcomes["skipped"]:
            print(f"Skipped existing (pass --force to overwrite): {', '.join(outcomes['skipped'])}")
        if args.template == "pytest":
            print(
                'Next: ensure pytest is installed (`pip install pytest` or `pip install "agent-eval-studio[pytest]"`), then run:'
            )
            print("  pytest test_agent_eval.py --allow-write --agent-eval-report=./report.html")
        else:
            print("Next: run `agent-eval doctor` then `agent-eval eval --allow-write`")
        return EXIT_OK

    if args.command == "inspect":
        from agent_eval.core.inspector import run_interactive_inspect, run_non_interactive_inspect

        try:
            if args.non_interactive:
                rep = run_non_interactive_inspect(
                    args.url,
                    out_dir=Path(args.out_dir).resolve(),
                    storage_state_path=args.storage_state,
                    pre_clicks=list(args.click or []),
                    prompt=args.prompt,
                    timeout_sec=args.timeout,
                    force=args.force,
                )
            else:
                rep = run_interactive_inspect(
                    args.url,
                    out_dir=Path(args.out_dir).resolve(),
                    save_storage_state=not args.no_storage_state,
                    force=args.force,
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
            allow_placeholders=args.allow_placeholders,
        )
        if args.json:
            print(json.dumps(res, ensure_ascii=False, indent=2))
        else:
            for c in res["checks"]:
                print(f"[{c['status']}] {c['name']}: {c['detail']}")
        return EXIT_OK if res["ok"] else EXIT_CONFIG_OR_SAFETY_ERROR

    if args.command == "sandbox":
        from agent_eval.sandbox.server import start_sandbox_server, write_sandbox_configs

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
            sb_html, sb_json = _resolve_sandbox_outputs(
                args.out_html,
                args.out_json,
                inject_fake_green=args.inject_fake_green,
                inject_restore_fail=args.inject_restore_fail,
            )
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
                    out_html=sb_html,
                    out_json=sb_json,
                    allow_write=True,
                    state_hooks_spec=cfg["state"]["hooks"],
                    judge_mode="rule",
                    base_dir=base_dir,
                )
            except Exception as exc:
                if (
                    isinstance(exc, (PlaywrightMissingError, WritePermissionError, ConfigError, FileNotFoundError, ValueError))
                    or "playwright" in type(exc).__module__.lower()
                ):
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
            print(f"HTML report: {Path(sb_html).resolve()}")
            print(f"JSON summary: {Path(sb_json).resolve()}")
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

    if args.command == "eval":
        try:
            resolved_cfg_path: str | Path | None = args.config or discover_default_config()
            if not args.config and resolved_cfg_path is not None and not args.json:
                print(f"Using config: {resolved_cfg_path}")
            cfg, base_dir = load_config(resolved_cfg_path)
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
            if args.no_fail:
                fail_on_list = []
            elif args.fail_on:
                fail_on_list = parse_fail_on(args.fail_on)
            elif args.fail_on_error:
                fail_on_list = ["fail", "unverified"]
            else:
                fail_on_list = list(cfg["gate"]["fail_on"])
            target_spec = args.target or target.get("callable") or ""
            repeat = args.repeat if args.repeat > 0 else int(cfg["gate"].get("repeat") or 1)
            min_pass_all = (
                args.min_pass_all
                if args.min_pass_all is not None
                else cfg["gate"].get("min_pass_all")
            )
            min_lb = (
                args.min_pass_lower_bound
                if args.min_pass_lower_bound is not None
                else cfg["gate"].get("min_pass_lower_bound")
            )

            # Preflight check: block unresolved ${ENV_VAR} before any external HTTP/browser call
            effective_target_check = dict(target)
            if args.base_url:
                effective_target_check["base_url"] = base_url
            if args.model:
                effective_target_check["model"] = model
            if args.preset:
                effective_target_check["preset"] = preset
            if args.storage_state:
                effective_target_check["storage_state"] = storage_state
            if args.target:
                effective_target_check["callable"] = target_spec
            unresolved: list[tuple[str, str]] = []
            unresolved.extend(find_unresolved_env_vars(effective_target_check, "target"))
            hooks_cfg = (cfg.get("state") or {}).get("hooks")
            if hooks_cfg:
                unresolved.extend(find_unresolved_env_vars(hooks_cfg, "state.hooks"))
            eff_j_mode, _j_key, _j_model = resolve_judge_mode(
                judge_mode,
                judge_api_key_env=str(judge_cfg.get("api_key_env") or "JUDGE_API_KEY"),
                judge_model=str(judge_cfg.get("model") or ""),
            )
            if eff_j_mode in ("hybrid", "llm"):
                unresolved.extend(find_unresolved_env_vars(judge_cfg, "judge"))
            if unresolved:
                desc = ", ".join(f"{p}=${{{v}}}" for p, v in unresolved)
                raise ConfigError(
                    f"Unresolved environment variable(s): {desc}. Set them in your shell or .env before running eval."
                )

            selected_seqs: set[int] | None = None
            prev_summary_obj: dict[str, object] | None = None
            if args.rerun_failed:
                prev_summary_obj = json.loads(Path(args.rerun_failed).read_text(encoding="utf-8-sig"))
                failed_seqs = extract_failed_case_seqs(args.rerun_failed)
                if not failed_seqs:
                    if args.json:
                        print(
                            json.dumps(
                                {
                                    "total": 0,
                                    "passed": 0,
                                    "failed": 0,
                                    "unsupported": 0,
                                    "unverified": 0,
                                    "results": [],
                                    "skippedReason": "no_failed_cases",
                                },
                                ensure_ascii=False,
                            )
                        )
                    else:
                        print(f"No fail/unverified cases found in {args.rerun_failed}; nothing to rerun.")
                    return EXIT_OK
                selected_seqs = set(failed_seqs)
            if args.cases:
                parsed_seqs = parse_case_selector(args.cases)
                selected_seqs = parsed_seqs if selected_seqs is None else (selected_seqs & parsed_seqs)
                if not selected_seqs:
                    print("ERROR: Intersection of --cases and --rerun-failed is empty.", file=sys.stderr)
                    return EXIT_CONFIG_OR_SAFETY_ERROR

            adapter_extra = {
                k: target[k]
                for k in ("stream", "headers", "temperature", "tools", "system_prompt", "max_retries")
                if k in target and target[k] is not None
            }
            defer_outputs = bool(prev_summary_obj is not None)
            summary = run_quick_eval(
                dataset_path=dataset,
                adapter_key=adapter_key,
                base_url=base_url,
                model=model,
                preset=preset,
                storage_state_path=storage_state,
                target_spec=target_spec,
                http_config=target.get("http"),
                headless=headless,
                timeout_sec=timeout_sec,
                title=title,
                out_html=None if defer_outputs else (args.out_html or None),
                out_json=None if defer_outputs else (args.out_json or None),
                allow_write=allow_write,
                allow_python_hooks=args.allow_python_hooks,
                state_hooks_spec=(cfg.get("state") or {}).get("hooks"),
                sentinel_targets=(cfg.get("state") or {}).get("sentinel_targets") or None,
                repeat=repeat,
                screenshots=screenshots,
                judge_mode=judge_mode,
                judge_model=str(judge_cfg.get("model") or ""),
                judge_api_base=str(judge_cfg.get("api_base") or ""),
                judge_api_key_env=str(judge_cfg.get("api_key_env") or "JUDGE_API_KEY"),
                base_dir=base_dir,
                quiet=args.quiet,
                verbose=args.verbose,
                adapter_extra=adapter_extra or None,
                case_seqs=selected_seqs,
            )
            if prev_summary_obj is not None:
                if args.no_merge_rerun:
                    summary["rerunInfo"] = {
                        "merged": False,
                        "rerunSubset": True,
                        "rerunFrom": str(args.rerun_failed),
                        "rerunSeqs": sorted(selected_seqs or set()),
                        "originalTotal": len(prev_summary_obj.get("results") or []),
                    }
                else:
                    summary = merge_rerun_summary(
                        prev_summary_obj,
                        summary,
                        rerun_from=str(args.rerun_failed),
                    )
                if args.out_json:
                    jp = Path(args.out_json)
                    jp.parent.mkdir(parents=True, exist_ok=True)
                    jp.write_text(json.dumps(summary, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n")
                if args.out_html:
                    hp = Path(args.out_html)
                    hp.parent.mkdir(parents=True, exist_ok=True)
                    hp.write_text(render_html_report(summary), encoding="utf-8", newline="\n")
        except Exception as exc:
            if (
                isinstance(
                    exc,
                    (
                        PlaywrightMissingError,
                        WritePermissionError,
                        PythonHookDisallowedError,
                        ConfigError,
                        FileNotFoundError,
                        ValueError,
                    ),
                )
                or "playwright" in type(exc).__module__.lower()
            ):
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
            print(
                f"Evaluation complete: {summary.get('model') or summary.get('adapter')} "
                f"({summary['total']} cases, judge={summary['judgeMode']})"
            )
            print(
                f"  Verdicts: pass={summary['passed']} | fail={summary['failed']} | "
                f"unsupported={summary['unsupported']} | unverified={summary['unverified']}"
            )
            print(f"  passRateDecided: {rate}%  (Wilson 95% CI: [{low}%, {high}%], decided N={summary['decided']})")
            if int(summary.get("repeatK") or 1) > 1:
                rk = int(summary["repeatK"])
                print(
                    f"  Repeat (k={rk}): pass^{rk}={round(float(summary.get('passAllKRate') or 0.0) * 100, 1)}% | "
                    f"pass@{rk}={round(float(summary.get('passAtKRate') or 0.0) * 100, 1)}%"
                )
            print(
                f"  Latency: median={summary['medianSec']}s / P90={summary['p90Sec']}s | "
                f"restores_confirmed={summary['restoreConfirmedCount']}"
            )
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
            from agent_eval.core.otel_export import trace_to_otel_genai_json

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
            otel_path.write_text(
                json.dumps({"exports": otel_docs}, ensure_ascii=False, indent=2),
                encoding="utf-8",
                newline="\n",
            )

        if args.open_browser and args.out_html:
            import webbrowser

            webbrowser.open(Path(args.out_html).resolve().as_uri())

        if summary.get("interrupted"):
            print("  [INTERRUPTED] Partial results saved safely after Ctrl+C.", file=sys.stderr)
            return 130

        if any(r.get("verdict") in fail_on_list for r in (summary.get("results") or [])):
            return EXIT_GATE_FAILED
        if min_lb is not None:
            decided = int(summary.get("decided") or 0)
            low_val = float((summary.get("wilson95") or {}).get("low") or 0.0)
            if decided == 0 or low_val < float(min_lb):
                return EXIT_GATE_FAILED
        if min_pass_all is not None:
            p_all = float(summary.get("passAllKRate") if summary.get("passAllKRate") is not None else summary.get("passRateDecided") or 0.0)
            if p_all < float(min_pass_all):
                return EXIT_GATE_FAILED
        return EXIT_OK

    return EXIT_GATE_FAILED


if __name__ == "__main__":
    raise SystemExit(main())
