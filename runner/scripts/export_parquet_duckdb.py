#!/usr/bin/env python3
"""Flatten calibration / eval JSON into Parquet via optional DuckDB (or JSONL fallback)."""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from typing import Any


def flatten_calibration_rows(data: dict[str, Any]) -> list[dict[str, Any]]:
    rows: list[dict[str, Any]] = []
    if isinstance(data.get("models"), list):
        dataset = str(data.get("dataset") or "")
        prompt_ver = str(data.get("judgePromptVersion") or "")
        judge_model = str(data.get("judgeModel") or "")
        for m in data["models"]:
            target_model = str(m.get("model") or "")
            for r in m.get("results") or []:
                rows.append(
                    {
                        "dataset": dataset,
                        "judge_prompt_version": prompt_ver,
                        "judge_model": judge_model,
                        "target_model": target_model,
                        "seq": int(r.get("seq") or 0),
                        "stratum": str(r.get("stratum") or ""),
                        "source": str(r.get("source") or ""),
                        "split": str(r.get("split") or ""),
                        "expected_verdict": str(r.get("expectedVerdict") or ""),
                        "rule_verdict": str(r.get("ruleVerdict") or ""),
                        "llm_verdict": str(r.get("llmVerdict") or ""),
                        "hybrid_verdict": str(r.get("hybridVerdict") or ""),
                        "escalated": bool(r.get("escalated", False)),
                        "route_reason": str(r.get("routeReason") or ""),
                        "hybrid_tokens": int(r.get("hybridTokens") or 0),
                        "hybrid_latency_sec": float(r.get("hybridLatencySec") or 0.0),
                        "target_latency_sec": float(r.get("latencySec") or 0.0),
                        "parse_error": bool(r.get("parseError", False)),
                    }
                )
    elif isinstance(data.get("results"), list):
        for r in data["results"]:
            rows.append(
                {
                    "dataset": str(data.get("dataset") or ""),
                    "seq": int(r.get("seq") or 0),
                    "stratum": str(r.get("stratum") or ""),
                    "expected_verdict": str(r.get("expectedVerdict") or ""),
                    "hybrid_verdict": str(r.get("verdict") or ""),
                    "target_latency_sec": float(r.get("latencySec") or 0.0),
                }
            )
    return rows


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Export calibration summary to Parquet (DuckDB) or JSONL fallback")
    parser.add_argument("--input", default="docs/calibration-summary.json")
    parser.add_argument("--out", default="reports/analytics/calibration.parquet")
    parser.add_argument("--fallback-jsonl", action="store_true", help="Write flattened JSONL without requiring DuckDB")
    args = parser.parse_args(argv)

    in_path = Path(args.input)
    if not in_path.is_file():
        print(f"ERROR: input file not found: {in_path}", file=sys.stderr)
        return 2

    data = json.loads(in_path.read_text(encoding="utf-8"))
    rows = flatten_calibration_rows(data)
    out_path = Path(args.out)
    out_path.parent.mkdir(parents=True, exist_ok=True)

    if args.fallback_jsonl or out_path.suffix.lower() == ".jsonl":
        out_path.write_text(
            "\n".join(json.dumps(r, ensure_ascii=False) for r in rows) + "\n",
            encoding="utf-8",
            newline="\n",
        )
        print(f"JSONL EXPORTED: {out_path} ({len(rows)} rows)")
        return 0

    try:
        import duckdb  # type: ignore[import-not-found]
    except ImportError:
        print(
            "ERROR: optional dependency 'duckdb' is not installed.\n"
            "Install it with: pip install -r runner/requirements-analytics.txt\n"
            "Or pass --fallback-jsonl to emit flattened JSONL without DuckDB.",
            file=sys.stderr,
        )
        return 3

    tmp_jsonl = out_path.with_suffix(".tmp.jsonl")
    try:
        tmp_jsonl.write_text(
            "\n".join(json.dumps(r, ensure_ascii=False) for r in rows) + "\n",
            encoding="utf-8",
            newline="\n",
        )
        con = duckdb.connect(":memory:")
        con.execute(f"COPY (SELECT * FROM read_json_auto('{tmp_jsonl.as_posix()}')) TO '{out_path.as_posix()}' (FORMAT PARQUET)")
        con.close()
    finally:
        if tmp_jsonl.exists():
            tmp_jsonl.unlink()
    print(f"PARQUET EXPORTED: {out_path} ({len(rows)} rows)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
