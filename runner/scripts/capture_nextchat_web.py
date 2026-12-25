#!/usr/bin/env python3
"""Thin wrapper for capturing read-only black-box Web UI evidence against local NextChat v2.16.1.

Delegates browser lifecycle, declarative setup_steps, pre-send baseline waiting, and non-blocking
SSE trace summarization entirely to `GenericWebAdapter` (single source of truth with `agent-eval eval`).
Never overwrites the frozen `docs/web-third-party-nextchat-v080.json` artifact by default.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import sys
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

RUNNER_DIR = Path(__file__).resolve().parent.parent
REPO_ROOT = RUNNER_DIR.parent
for _candidate in (str(REPO_ROOT), str(RUNNER_DIR)):
    if _candidate not in sys.path:
        sys.path.insert(0, _candidate)

from adapters import AdapterConfig  # noqa: E402
from adapters.generic_web import GenericWebAdapter  # noqa: E402
from core.judge import evaluate_run_rule  # noqa: E402
from core.quick_eval import load_dataset, resolve_preset_path  # noqa: E402


def _lf_sha256_short(raw: bytes) -> str:
    return hashlib.sha256(raw.replace(b"\r\n", b"\n")).hexdigest()[:16]


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Capture black-box Web UI evidence from local NextChat v2.16.1")
    parser.add_argument("--base-url", default="http://127.0.0.1:3000")
    parser.add_argument("--dataset", default=str(REPO_ROOT / "datasets" / "web-third-party-smoke-10.jsonl"))
    parser.add_argument("--preset", default="nextchat")
    parser.add_argument("--target-model-label", default="deepseek-ai/DeepSeek-V4.1-Flash")
    parser.add_argument("--out", default=str(REPO_ROOT / "reports" / "web-third-party-nextchat.json"))
    parser.add_argument("--timeout-sec", type=float, default=60.0)
    parser.add_argument("--limit", type=int, default=10)
    parser.add_argument("--headless", action="store_true", default=True)
    args = parser.parse_args(argv)

    from playwright.sync_api import sync_playwright

    cases = load_dataset(args.dataset)[: max(1, int(args.limit))]
    preset_path = resolve_preset_path(args.preset)
    ds_path = Path(args.dataset)
    if ds_path.is_file():
        ds_name = ds_path.name
        ds_hash = _lf_sha256_short(ds_path.read_bytes())
    else:
        ds_name = str(args.dataset)
        ds_hash = _lf_sha256_short(
            ("\n".join(json.dumps(c, ensure_ascii=False) for c in cases) + "\n").encode("utf-8")
        )

    timeout_ms = max(1000, int(float(args.timeout_sec) * 1000))
    adapter = GenericWebAdapter(
        AdapterConfig(
            site_key="generic_web",
            base_url=args.base_url,
            timeout_ms=timeout_ms,
            extra={"config_path": str(preset_path), "model": args.target_model_label},
        )
    )

    results: list[dict[str, Any]] = []
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=args.headless)
        ctx = browser.new_context(viewport={"width": 1280, "height": 800})
        try:
            page = ctx.new_page()
            adapter.login(page, adapter.config)
            adapter.run_setup_steps(page, model=args.target_model_label)
            adapter.attach_response_listener(page)

            for idx, case in enumerate(cases, start=1):
                seq = int(case.get("seq") or idx)
                q = str(case.get("question") or case.get("content") or case.get("prompt") or "")
                expected = str(case.get("expectedVerdict") or "pass")
                assertions = list(case.get("assertions") or [])

                t0 = time.monotonic()
                error_msg = ""
                answer = ""
                completed = False
                try:
                    adapter.send_prompt(page, q)
                    adapter.wait_for_response(page, timeout_ms)
                    answer = adapter.extract_answer(page)
                    completed = bool(answer)
                except TimeoutError as exc:
                    error_msg = str(exc) or "timeout_waiting_for_stable_dom_answer"
                except Exception as exc:  # noqa: BLE001
                    error_msg = f"{type(exc).__name__}: {str(exc)[:160]}"

                latency_sec = round(time.monotonic() - t0, 2)
                trace = adapter.get_last_trace()
                sse_delta_count = int(trace.get("sseDeltaCount") or 0)
                sse_read_errors = int(trace.get("sseReadErrors") or 0)
                requested_models = list(trace.get("requestedModels") or [])
                sse_models = list(trace.get("sseModels") or [])

                verdict_obj = evaluate_run_rule(
                    question=q,
                    answer=answer,
                    status="completed" if completed else "failed",
                    error=error_msg,
                    trace=trace,
                    assertions=assertions,
                    latency_ms=latency_sec * 1000.0,
                )
                rule_verdict = str(verdict_obj["auto_verdict"])
                matched = rule_verdict == expected

                results.append(
                    {
                        "seq": seq,
                        "category": str(case.get("category") or ""),
                        "question": q,
                        "expectedVerdict": expected,
                        "ruleVerdict": rule_verdict,
                        "matched": matched,
                        "ruleReason": str(verdict_obj["auto_reason"]),
                        "completed": completed,
                        "error": error_msg,
                        "latencySec": latency_sec,
                        "sseDeltaEvents": sse_delta_count,
                        "sseReadErrors": sse_read_errors,
                        "requestedModels": requested_models,
                        "sseModels": sse_models,
                        "answer": answer,
                    }
                )
                tag = "OK" if matched else "MISS"
                print(
                    f"  [{tag}] W{seq:02d} ({case.get('category')}) exp={expected} got={rule_verdict} "
                    f"lat={latency_sec}s sseDeltas={sse_delta_count} sseErr={sse_read_errors}",
                    file=sys.stderr,
                )
        finally:
            ctx.close()
            browser.close()

    completed_cnt = sum(1 for r in results if r["completed"])
    matched_cnt = sum(1 for r in results if r["matched"])
    out_data: dict[str, Any] = {
        "schemaVersion": "1.0",
        "generatedAt": datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M UTC"),
        "mode": "live_web_capture",
        "targetUi": "NextChat v2.16.1 (third-party open-source Web UI, local 127.0.0.1:3000)",
        "targetUiCommit": "557a2cce357749c6fb3176d42e03ff6f7de4d355",
        "backendModelLabel": args.target_model_label,
        "backendNote": "Target is the third-party NextChat v2.16.1 Web UI proxying to an OpenAI-compatible cloud API (API key held server-side only, never exposed to browser DOM/storage).",
        "dataset": ds_name,
        "datasetHash": ds_hash,
        "totalCases": len(results),
        "completedCases": completed_cnt,
        "matchedCases": matched_cnt,
        "ruleMatchRate": round(matched_cnt / len(results), 4) if results else None,
        "sseCaptureMode": "non_blocking_response_queue_post_wait_read",
        "redacted": False,
        "redactedMatches": 0,
        "redactedPaths": [],
        "results": results,
    }
    out_path = Path(args.out)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(out_data, ensure_ascii=False, indent=2), encoding="utf-8", newline="\n")
    print(f"WEB CAPTURE SAVED: {out_path} ({completed_cnt}/{len(results)} completed, {matched_cnt}/{len(results)} rule-matched)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
