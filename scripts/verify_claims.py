#!/usr/bin/env python3
"""Structured claim verifier (Python port of verify-claims.mjs).

Reads canonical numbers from `docs/calibration-summary.json` (single rounding source)
and compares ONLY structured markers:
- HTML: `data-claim="<key>"...><value></...>`
- Markdown: `<!-- CLAIM:<key> -->value<!-- /CLAIM:<key> -->`

In Python-only v1.0+, `pyproject.toml` is the single version source of truth.
When legacy `package.json` is still present (e.g. during Phase 0 parity check),
it also verifies parity with `package.json` / `package-lock.json`.
"""

from __future__ import annotations

import json
import re
import sys
import tomllib
from pathlib import Path
from typing import Any

ALL_CANONICAL_CLAIMS = [
    "unique_cases",
    "rule_acc",
    "rule_kappa",
    "llm_acc",
    "llm_kappa",
    "hybrid_acc",
    "hybrid_kappa",
    "token_reduction",
    "latency_reduction",
    "target_model",
    "judge_model",
]

SHOWCASE_REQUIRED_CLAIMS = [
    "rule_acc",
    "rule_kappa",
    "llm_acc",
    "llm_kappa",
    "hybrid_acc",
    "hybrid_kappa",
    "token_reduction",
    "latency_reduction",
]

REQUIRED_HTML_CLAIMS: dict[str, list[str]] = {
    "docs/benchmark-live.html": ALL_CANONICAL_CLAIMS,
    "docs/index.html": SHOWCASE_REQUIRED_CLAIMS,
}

# Redirect stubs are checked only when present (demo-studio.html stub removed in v1.0 hard cut).
OPTIONAL_REDIRECT_STUBS: dict[str, str] = {
    "docs/demo-studio.html": "./index.html",
    "demo-studio.html": "./docs/index.html",
}

HTML_CLAIM_RE = re.compile(r'data-claim="([a-z0-9_]+)"[^>]*>([^<]*)<', re.IGNORECASE)
MD_CLAIM_RE = re.compile(r"<!--\s*CLAIM:([a-z0-9_]+)\s*-->([\s\S]*?)<!--\s*/CLAIM:\1\s*-->", re.IGNORECASE)


def build_expected_claims(cal: dict[str, Any]) -> dict[str, str] | None:
    models = cal.get("models") if isinstance(cal.get("models"), list) else []
    m0 = models[0] if models else None
    cmp = (m0 or {}).get("strategyComparison") or cal.get("strategyComparison")
    if not m0 or not cmp:
        return None
    strategies = cmp.get("strategies") or {}
    rule = strategies.get("rule") or {}
    llm = strategies.get("llm") or {}
    hybrid = strategies.get("hybrid") or {}

    def fmt_pct1(val: Any) -> str:
        return "N/A" if val is None else f"{float(val) * 100:.1f}%"

    def fmt_kappa(val: Any) -> str:
        return "N/A" if val is None else f"{float(val):.2f}"

    def fmt_acc(block: dict[str, Any]) -> str:
        sa = block.get("strictAccuracy") or {}
        return f"{sa.get('n', 0)}/{sa.get('N', 0)} ({fmt_pct1(sa.get('rate'))})"

    return {
        "unique_cases": str(cal.get("uniqueCases") if cal.get("uniqueCases") is not None else cal.get("caseCountPerModel", 0)),
        "rule_acc": fmt_acc(rule),
        "rule_kappa": fmt_kappa(rule.get("kappa")),
        "llm_acc": fmt_acc(llm),
        "llm_kappa": fmt_kappa(llm.get("kappa")),
        "hybrid_acc": fmt_acc(hybrid),
        "hybrid_kappa": fmt_kappa(hybrid.get("kappa")),
        "token_reduction": f"{float(cmp.get('tokenReductionPct') or 0):.1f}%",
        "latency_reduction": f"{float(cmp.get('latencyReductionPct') or 0):.1f}%",
        "target_model": str(m0.get("model") or ""),
        "judge_model": str(cal.get("judgeModel") or ""),
    }


def extract_html_claims(html_text: str) -> dict[str, str]:
    return {m.group(1): m.group(2).strip() for m in HTML_CLAIM_RE.finditer(html_text)}


def extract_md_claims(md_text: str) -> dict[str, str]:
    return {m.group(1): m.group(2).strip() for m in MD_CLAIM_RE.finditer(md_text)}


def check_redirect_stub(rel_path: str, html_text: str, expected_target: str, max_bytes: int = 4096) -> list[str]:
    errors: list[str] = []
    size = len(html_text.encode("utf-8"))
    if size >= max_bytes:
        errors.append(f"{rel_path}: redirect stub too large ({size} bytes >= {max_bytes})")
    if f'href="{expected_target}"' not in html_text or f"url={expected_target}" not in html_text:
        errors.append(f'{rel_path}: redirect stub missing target "{expected_target}"')
    if "location.search" not in html_text or "location.hash" not in html_text:
        errors.append(f"{rel_path}: redirect stub must preserve location.search and location.hash")
    return errors


def _required_md_targets(root: Path) -> dict[str, list[str]]:
    # In v1.0+, benchmark claims live in docs/BENCHMARK.md; before Phase 4 migration they live in README.md/README_CN.md.
    bench_md = root / "docs/BENCHMARK.md"
    if bench_md.is_file():
        return {"docs/BENCHMARK.md": ALL_CANONICAL_CLAIMS}
    return {
        "README.md": ALL_CANONICAL_CLAIMS,
        "README_CN.md": ALL_CANONICAL_CLAIMS,
    }


def _check_versions(root: Path) -> list[str]:
    errors: list[str] = []
    pyproject_path = root / "pyproject.toml"
    changelog_path = root / "CHANGELOG.md"
    if not pyproject_path.is_file():
        return ["pyproject.toml missing"]

    py_ver = str(tomllib.loads(pyproject_path.read_text(encoding="utf-8")).get("project", {}).get("version") or "").strip()
    if not py_ver:
        return ["pyproject.toml missing [project].version"]

    # Legacy parity check while package.json still exists
    pkg_path = root / "package.json"
    if pkg_path.is_file():
        pkg_ver = str(json.loads(pkg_path.read_text(encoding="utf-8")).get("version") or "").strip()
        if py_ver != pkg_ver:
            errors.append(f"pyproject.toml version ({py_ver}) != package.json version ({pkg_ver})")
        lock_path = root / "package-lock.json"
        if lock_path.is_file():
            lock = json.loads(lock_path.read_text(encoding="utf-8"))
            if str(lock.get("version") or "") != pkg_ver:
                errors.append(f"package-lock.json version ({lock.get('version')}) != package.json version ({pkg_ver})")
            root_pkg_ver = str((lock.get("packages") or {}).get("", {}).get("version") or "")
            if root_pkg_ver and root_pkg_ver != pkg_ver:
                errors.append(f'package-lock.json packages[""].version ({root_pkg_ver}) != package.json version ({pkg_ver})')
        build_path = root / "scripts/build-demo-studio.py"
        index_path = root / "docs/index.html"
        if build_path.is_file() and index_path.is_file():
            build_text = build_path.read_text(encoding="utf-8")
            index_text = index_path.read_text(encoding="utf-8")
            nm = re.search(r"TEST_COUNT_NODE\s*=\s*(\d+)", build_text)
            pm = re.search(r"TEST_COUNT_PYTHON\s*=\s*(\d+)", build_text)
            if nm and pm:
                n_node, n_py = int(nm.group(1)), int(pm.group(1))
                total = n_node + n_py
                if f"{total} 条自动化测试" not in index_text or f"Node {n_node} + Python {n_py}" not in index_text:
                    errors.append(
                        f'docs/index.html test count mismatch: expected "{total} 条自动化测试" and "Node {n_node} + Python {n_py}"'
                    )

    if changelog_path.is_file():
        cl_text = changelog_path.read_text(encoding="utf-8")
        cl_match = re.search(r"^##\s+\[([^\]]+)\]", cl_text, re.MULTILINE)
        # Allow prerelease dev version (e.g. 1.0.0a1) to match [1.0.0] or [Unreleased]
        if cl_match:
            cl_ver = cl_match.group(1).strip()
            base_py = re.sub(r"(?:a|b|rc)\d+$", "", py_ver)
            if cl_ver not in (py_ver, base_py, "Unreleased"):
                errors.append(f"CHANGELOG.md latest release ({cl_ver}) != pyproject.toml version ({py_ver})")

    for rel in ("README.md", "README_CN.md"):
        p = root / rel
        if p.is_file():
            text = p.read_text(encoding="utf-8")
            m = re.search(r"release-v([0-9]+\.[0-9]+\.[0-9]+(?:(?:a|b|rc)[0-9]+)?)", text)
            if m and m.group(1) != py_ver:
                errors.append(f"{rel} release badge ({m.group(1)}) != pyproject.toml version ({py_ver})")
    return errors


def verify_claims(root: Path | None = None, *, allow_missing: bool = False) -> tuple[int, list[str], int]:
    target_root = root or Path.cwd()
    cal_path = target_root / "docs/calibration-summary.json"
    if not cal_path.is_file():
        if allow_missing:
            return 0, [], 0
        return 1, ["docs/calibration-summary.json is missing."], 0

    cal = json.loads(cal_path.read_text(encoding="utf-8"))
    expected = build_expected_claims(cal)
    if not expected:
        return 1, ["unable to derive expected claims from docs/calibration-summary.json."], 0

    errors: list[str] = []
    for rel, req_keys in REQUIRED_HTML_CLAIMS.items():
        abs_path = target_root / rel
        if not abs_path.is_file():
            errors.append(f"{rel}: file missing")
            continue
        found = extract_html_claims(abs_path.read_text(encoding="utf-8"))
        for k in req_keys:
            if k not in found:
                errors.append(f'{rel}: missing required data-claim="{k}"')
        for k, v in found.items():
            if k in expected and v != expected[k]:
                errors.append(f'{rel} [data-claim="{k}"]: got "{v}", expected "{expected[k]}"')

    for rel, req_keys in _required_md_targets(target_root).items():
        abs_path = target_root / rel
        if not abs_path.is_file():
            errors.append(f"{rel}: file missing")
            continue
        found = extract_md_claims(abs_path.read_text(encoding="utf-8"))
        for k in req_keys:
            if k not in found:
                errors.append(f"{rel}: missing required CLAIM:{k}")
        for k, v in found.items():
            if k in expected and v != expected[k]:
                errors.append(f'{rel} [CLAIM:{k}]: got "{v}", expected "{expected[k]}"')

    for rel, expected_target in OPTIONAL_REDIRECT_STUBS.items():
        abs_path = target_root / rel
        if abs_path.is_file():
            errors.extend(check_redirect_stub(rel, abs_path.read_text(encoding="utf-8"), expected_target))

    errors.extend(_check_versions(target_root))
    return (1 if errors else 0), errors, len(expected)


def main(argv: list[str] | None = None) -> int:
    args = sys.argv[1:] if argv is None else argv
    allow_missing = "--allow-missing" in args
    code, errors, claim_count = verify_claims(Path.cwd(), allow_missing=allow_missing)
    if code == 0 and claim_count == 0 and allow_missing:
        print("CLAIM CHECK SKIPPED: docs/calibration-summary.json not yet published.")
        return 0
    if errors:
        print("CLAIM CHECK FAIL:", file=sys.stderr)
        for e in errors:
            print(f"  - {e}", file=sys.stderr)
        return 1
    print(f"CLAIM CHECK PASS (checked {claim_count} canonical claims + required keys).")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
