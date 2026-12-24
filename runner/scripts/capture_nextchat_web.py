#!/usr/bin/env python3
"""Capture read-only black-box Web UI evaluation evidence against local NextChat v2.16.1.

Strictly separates Web DOM/SSE evidence from direct API calls:
- Uses `GenericWebAdapter` non-blocking response capture (`attach_response_listener` + post-wait `collect_captured_sse_events`).
- Never persists API keys, cookies, or local host absolute paths into the output JSON.
- On timeout or DOM failure, records the case as failed/error — never falls back to direct API answers.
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
if str(RUNNER_DIR) not in sys.path:
    sys.path.insert(0, str(RUNNER_DIR))

from adapters import AdapterConfig  # noqa: E402
from adapters.generic_web import GenericWebAdapter  # noqa: E402
from core.judge import evaluate_run_rule  # noqa: E402


def _lf_sha256_short(raw: bytes) -> str:
    return hashlib.sha256(raw.replace(b"\r\n", b"\n")).hexdigest()[:16]


def _wait_for_new_assistant_message(
    page: Any,
    msg_sel: str,
    prev_count: int,
    prev_last_text: str,
    timeout_sec: float = 60.0,
    stable_sec: float = 1.8,
) -> tuple[str, bool]:
    """Poll until a new non-empty assistant markdown node appears and stabilizes."""
    deadline = time.monotonic() + timeout_sec
    last_text = ""
    last_change_at = time.monotonic()
    saw_new = False

    while time.monotonic() < deadline:
        loc = page.locator(msg_sel)
        cnt = loc.count()
        cur = ""
        if cnt > 0:
            try:
                cur = str(loc.nth(cnt - 1).inner_text(timeout=1500) or "").strip()
            except Exception:
                page.wait_for_timeout(200)
                continue
        if cnt > prev_count or (cnt == prev_count and cur and cur != prev_last_text):
            saw_new = True
        if saw_new and cur:
            if cur != last_text:
                last_text = cur
                last_change_at = time.monotonic()
            elif (time.monotonic() - last_change_at) >= stable_sec:
                return last_text, True
        page.wait_for_timeout(300)

    return last_text, False


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Capture black-box Web UI evidence from local NextChat v2.16.1")
    parser.add_argument("--base-url", default="http://127.0.0.1:3000")
    parser.add_argument("--dataset", default=str(REPO_ROOT / "datasets" / "web-third-party-smoke-10.jsonl"))
    parser.add_argument("--preset", default=str(RUNNER_DIR / "adapters" / "presets" / "nextchat.yaml"))
    parser.add_argument("--target-model-label", default="deepseek-ai/DeepSeek-V4.1-Flash")
    parser.add_argument("--out", default=str(REPO_ROOT / "docs" / "web-third-party-nextchat-v080.json"))
    parser.add_argument("--timeout-sec", type=float, default=60.0)
    parser.add_argument("--limit", type=int, default=10)
    parser.add_argument("--headless", action="store_true", default=True)
    args = parser.parse_args(argv)

    from playwright.sync_api import sync_playwright

    ds_path = Path(args.dataset)
    if not ds_path.is_file():
        print(f"ERROR: dataset not found: {ds_path}", file=sys.stderr)
        return 2

    cases = [
        json.loads(line)
        for line in ds_path.read_text(encoding="utf-8").splitlines()
        if line.strip()
    ][: max(1, int(args.limit))]

    adapter = GenericWebAdapter(
        AdapterConfig(
            site_key="generic_web",
            base_url=args.base_url,
            timeout_ms=int(args.timeout_sec * 1000),
            extra={"config_path": str(Path(args.preset))},
        )
    )
    msg_sel = str(adapter.profile["chat"]["assistant_message_selector"])
    new_chat_sel = str(adapter.profile["controls"].get("new_chat_selector") or "")
    input_sel = str(adapter.profile["chat"]["input_selector"])

    results: list[dict[str, Any]] = []
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=args.headless)
        ctx = browser.new_context(viewport={"width": 1280, "height": 800})
        page = ctx.new_page()
        page.goto(args.base_url.rstrip("/") + "/#/settings", wait_until="networkidle", timeout=30_000)
        page.wait_for_timeout(800)
        custom_inp = page.locator('input[placeholder="model1,model2,model3"]')
        if custom_inp.count() > 0:
            custom_inp.first.fill(f"-all,+{args.target_model_label}")
            page.wait_for_timeout(500)
        if new_chat_sel and page.locator(new_chat_sel).count() > 0:
            page.locator(new_chat_sel).first.click()
            page.wait_for_timeout(500)
            just_start = page.locator('button:has-text("Just Start")')
            if just_start.count() > 0:
                just_start.first.click()
        else:
            page.goto(args.base_url, wait_until="domcontentloaded", timeout=30_000)
        page.locator(input_sel).first.wait_for(state="visible", timeout=20_000)
        page.wait_for_timeout(800)
        adapter.attach_response_listener(page)

        for case in cases:
            seq = int(case["seq"])
            q = str(case["question"])
            expected = str(case.get("expectedVerdict") or "pass")
            assertions = list(case.get("assertions") or [])

            if seq > 1 and new_chat_sel and page.locator(new_chat_sel).count() > 0:
                page.locator(new_chat_sel).first.click()
                page.wait_for_timeout(500)
                if page.locator(input_sel).count() == 0:
                    just_start = page.locator('button:has-text("Just Start")')
                    if just_start.count() > 0:
                        just_start.first.click()
                        page.wait_for_timeout(400)
                page.locator(input_sel).first.wait_for(state="visible", timeout=10_000)

            loc_before = page.locator(msg_sel)
            prev_count = loc_before.count()
            prev_last = ""
            if prev_count > 0:
                try:
                    prev_last = str(loc_before.nth(prev_count - 1).inner_text(timeout=1500) or "").strip()
                except Exception:
                    prev_last = ""

            adapter._captured_responses.clear()
            t0 = time.monotonic()
            error_msg = ""
            answer = ""
            completed = False
            sse_events: list[dict[str, Any]] = []
            sse_read_errors = 0
            requested_models: list[str] = []

            try:
                page.locator(input_sel).first.fill(q)
                page.locator(input_sel).first.press("Enter")
                answer, completed = _wait_for_new_assistant_message(
                    page,
                    msg_sel=msg_sel,
                    prev_count=prev_count,
                    prev_last_text=prev_last,
                    timeout_sec=float(args.timeout_sec),
                )
                for resp in list(adapter._captured_responses):
                    try:
                        post_data = getattr(resp.request, "post_data", None)
                        if post_data:
                            m_name = json.loads(post_data).get("model")
                            if m_name and str(m_name) not in requested_models:
                                requested_models.append(str(m_name))
                    except Exception:
                        pass
                sse_events, sse_read_errors = adapter.collect_captured_sse_events()
                if not completed:
                    error_msg = "timeout_waiting_for_stable_dom_answer"
            except Exception as exc:  # noqa: BLE001
                error_msg = f"{type(exc).__name__}: {str(exc)[:160]}"
                sse_events, sse_read_errors = adapter.collect_captured_sse_events()

            latency_sec = round(time.monotonic() - t0, 2)
            sse_models = sorted(
                {
                    str(ev["data"]["model"])
                    for ev in sse_events
                    if isinstance(ev.get("data"), dict) and ev["data"].get("model")
                }
            )
            sse_delta_count = sum(1 for ev in sse_events if ev.get("event") == "answer_delta")

            verdict_obj = evaluate_run_rule(
                question=q,
                answer=answer,
                status="completed" if (completed and answer) else "failed",
                error=error_msg,
                trace={"toolCalls": []},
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
                    "completed": bool(completed and answer),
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
        "dataset": ds_path.name,
        "datasetHash": _lf_sha256_short(ds_path.read_bytes()),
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
