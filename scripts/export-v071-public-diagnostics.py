#!/usr/bin/env python3
"""Export auditable public v0.7.1 diagnostic JSON artifacts into `docs/`.

Guarantees:
- Never prints or embeds any term from `.hygiene-blocklist.local.json`.
- `docs/multiturn-eval-v071.json`: zero content redaction (`redacted: false`), only appends
  top-level audit metadata (`sourceSha256`, `redacted`, `redactedMatches`, `redactedPaths`).
- `docs/reliability-passk-v071.json`: strictly allowlisted minimal redaction of
  `caseTrials[3].trials[1].answer` (1 hit -> `[REDACTED]`) + verified backfill of
  non-fallback `judgeParseError: false` / `judgeParseErrorCount: 0` across all 9 escalated trials.
- Deep-equality self-verification guarantees zero metric/verdict drift.
"""

from __future__ import annotations

import argparse
import copy
import hashlib
import json
import re
import sys
from pathlib import Path
from typing import Any

REPO_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_ARCHIVE_DIR = REPO_ROOT.parent / ".local-archive" / "agent-eval-studio" / "v071-live"
ALLOWED_RELIABILITY_REDACTION_PATHS = ["caseTrials[3].trials[1].answer"]
AUDIT_KEYS = ("redacted", "redactedMatches", "redactedPaths", "sourceSha256", "redactionNote")


def _sha256_file(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def _load_blocklist_terms(blocklist_path: Path) -> list[str]:
    if not blocklist_path.is_file():
        return []
    raw = json.loads(blocklist_path.read_text(encoding="utf-8"))
    terms: list[str] = []
    cats = raw.get("categories") if isinstance(raw, dict) else None
    if isinstance(cats, dict):
        for arr in cats.values():
            if isinstance(arr, list):
                terms.extend(str(t) for t in arr if str(t).strip())
    # Match longer terms first to avoid partial overlaps
    return sorted(set(terms), key=len, reverse=True)


def _redact_string(text: str, terms: list[str]) -> tuple[str, int]:
    total_hits = 0
    out = text
    for term in terms:
        pat = re.compile(re.escape(term), flags=re.IGNORECASE)
        out, n = pat.subn("[REDACTED]", out)
        total_hits += n
    return out, total_hits


def _walk_and_redact(obj: Any, terms: list[str], prefix: str = "") -> tuple[Any, list[str], int]:
    if isinstance(obj, dict):
        paths: list[str] = []
        total = 0
        out_dict: dict[str, Any] = {}
        for k, v in obj.items():
            child_path = f"{prefix}.{k}" if prefix else k
            nv, np, nt = _walk_and_redact(v, terms, child_path)
            out_dict[k] = nv
            paths.extend(np)
            total += nt
        return out_dict, paths, total
    if isinstance(obj, list):
        paths = []
        total = 0
        out_list: list[Any] = []
        for idx, v in enumerate(obj):
            child_path = f"{prefix}[{idx}]"
            nv, np, nt = _walk_and_redact(v, terms, child_path)
            out_list.append(nv)
            paths.extend(np)
            total += nt
        return out_list, paths, total
    if isinstance(obj, str):
        nv, n = _redact_string(obj, terms)
        if n > 0:
            return nv, [prefix], n
        return obj, [], 0
    return obj, [], 0


def export_multiturn(src_path: Path, out_path: Path, terms: list[str]) -> dict[str, Any]:
    src_sha = _sha256_file(src_path)
    src_data = json.loads(src_path.read_text(encoding="utf-8"))
    _, matched_paths, matched_count = _walk_and_redact(src_data, terms)
    if matched_count != 0 or matched_paths:
        raise AssertionError(
            f"Expected zero blocklist matches in multiturn source, got {matched_count} across {matched_paths}"
        )

    out_data = copy.deepcopy(src_data)
    out_data["redacted"] = False
    out_data["redactedMatches"] = 0
    out_data["redactedPaths"] = []
    out_data["sourceSha256"] = src_sha

    # Self-verify deep equality after stripping top-level audit fields
    stripped = {k: v for k, v in out_data.items() if k not in AUDIT_KEYS}
    assert stripped == src_data, "Multiturn exported payload drifted from source data"

    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(out_data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n")
    return out_data


def export_reliability(src_path: Path, out_path: Path, terms: list[str]) -> dict[str, Any]:
    src_sha = _sha256_file(src_path)
    src_data = json.loads(src_path.read_text(encoding="utf-8"))

    # Pre-check all 9 escalated trials before backfilling non-fallback judgeParseError audit fields
    escalated = [
        t
        for c in (src_data.get("caseTrials") or [])
        for t in (c.get("trials") or [])
        if t.get("escalatedReason")
    ]
    assert len(escalated) == 9, f"Expected 9 escalated trials, got {len(escalated)}"
    tok_sum = 0
    for tr in escalated:
        assert tr.get("judgeVerdict") == "pass", f"Unexpected judgeVerdict: {tr.get('judgeVerdict')}"
        reason = str(tr.get("reason") or "")
        assert reason.startswith("hybrid(") and "fallback" not in reason.lower(), f"Unexpected reason: {reason}"
        jtok = int(tr.get("judgeTokens") or 0)
        assert jtok > 0, "Expected positive judgeTokens"
        tok_sum += jtok
    assert tok_sum == 5385, f"Expected judgeTokens sum 5385, got {tok_sum}"

    redacted_data, matched_paths, matched_count = _walk_and_redact(src_data, terms)
    if matched_paths != ALLOWED_RELIABILITY_REDACTION_PATHS or matched_count != 1:
        raise AssertionError(
            f"Unexpected reliability redaction scope: paths={matched_paths}, count={matched_count}"
        )

    # Backfill non-fallback judgeParseError audit fields (verified above)
    for c in redacted_data.get("caseTrials") or []:
        for t in c.get("trials") or []:
            if t.get("escalatedReason"):
                t["judgeParseError"] = False
    redacted_data["judgeParseErrorCount"] = 0

    redacted_data["redacted"] = True
    redacted_data["redactedMatches"] = matched_count
    redacted_data["redactedPaths"] = matched_paths
    redacted_data["sourceSha256"] = src_sha
    redacted_data["redactionNote"] = (
        "Replaced 1 local-blocklist term in caseTrials[3].trials[1].answer with [REDACTED] "
        "and backfilled non-fallback judgeParseError=false / judgeParseErrorCount=0 "
        "(verified across all 9 escalated trials, total judgeTokens=5385); "
        "all verdicts, latencies, token counts, and summary metrics are unmodified."
    )

    # Self-verify deep equality outside the allowlisted path & backfilled audit keys
    check_copy = copy.deepcopy(redacted_data)
    for k in AUDIT_KEYS:
        check_copy.pop(k, None)
    check_copy.pop("judgeParseErrorCount", None)
    for c in check_copy.get("caseTrials") or []:
        for t in c.get("trials") or []:
            t.pop("judgeParseError", None)
    check_copy["caseTrials"][3]["trials"][1]["answer"] = src_data["caseTrials"][3]["trials"][1]["answer"]
    assert check_copy == src_data, "Reliability exported payload drifted outside allowlisted fields"

    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(redacted_data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n")
    return redacted_data


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Export auditable public v0.7.1 diagnostic JSONs to docs/")
    parser.add_argument("--archive-dir", default=str(DEFAULT_ARCHIVE_DIR))
    parser.add_argument("--blocklist", default=str(REPO_ROOT / ".hygiene-blocklist.local.json"))
    parser.add_argument("--out-dir", default=str(REPO_ROOT / "docs"))
    args = parser.parse_args(argv)

    arch = Path(args.archive_dir)
    out_dir = Path(args.out_dir)
    terms = _load_blocklist_terms(Path(args.blocklist))
    if not terms:
        print("ERROR: local blocklist required to verify allowlisted redaction.", file=sys.stderr)
        return 2

    mt_out = export_multiturn(arch / "multiturn-eval-live.json", out_dir / "multiturn-eval-v071.json", terms)
    rel_out = export_reliability(
        arch / "reliability-passk-hybrid-rejudged.json",
        out_dir / "reliability-passk-v071.json",
        terms,
    )
    print(
        f"EXPORTED OK: multiturn(redacted={mt_out['redacted']}, matches={mt_out['redactedMatches']}, sha={mt_out['sourceSha256'][:12]}...) "
        f"| reliability(redacted={rel_out['redacted']}, matches={rel_out['redactedMatches']}, sha={rel_out['sourceSha256'][:12]}...)"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
