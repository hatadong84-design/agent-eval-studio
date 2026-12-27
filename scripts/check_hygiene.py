#!/usr/bin/env python3
"""Open-source repository hygiene & secret-leakage gate (Python port).

Cross-platform (Windows / macOS / Linux), zero external dependencies.
- Always runs built-in generic security regex rules (safe to publish).
- Optionally loads a local private blocklist (.hygiene-blocklist.local.json by default, gitignored).
- Never prints raw matched secret values (always masked).
"""

from __future__ import annotations

import json
import os
import re
import sys
from pathlib import Path
from typing import Any, Callable

ROOT = Path.cwd()

SKIP_DIRS = {
    ".git",
    "node_modules",
    "dist",
    "build",
    ".vite",
    ".venv",
    "venv",
    "__pycache__",
    "storage",
    ".pytest_cache",
    ".ruff_cache",
    ".agent-eval",
}

SKIP_FILES = {
    ".hygiene-blocklist.local.json",
    "package-lock.json",
}

TEXT_EXTENSIONS = {
    ".ts",
    ".tsx",
    ".js",
    ".mjs",
    ".cjs",
    ".json",
    ".jsonl",
    ".sql",
    ".md",
    ".html",
    ".css",
    ".scss",
    ".yaml",
    ".yml",
    ".py",
    ".sh",
    ".ps1",
    ".toml",
}

ALLOWED_EMAIL_DOMAINS = {
    "example.com",
    "example.org",
    "example.net",
    "example.invalid",
    "localhost",
}

PLACEHOLDER_VALUE_RE = re.compile(
    r"^(?:\"\"|''|\s*|your_[a-z0-9_]+|changeme|placeholder|example[_-]?[a-z0-9_-]*"
    r"|replace[_-]?me|dummy[_-]?[a-z0-9_-]*|test[_-]?[a-z0-9_-]*|mock[_-]?[a-z0-9_-]*"
    r"|\*+|x+|\$\{[^}]+\}|<[^>]+>)$",
    re.IGNORECASE,
)

CODE_FILE_RE = re.compile(r"\.(?:ts|tsx|js|mjs|cjs|py)$", re.IGNORECASE)
CODE_EXPR_RE = re.compile(
    r"^(?:process\.env\.|os\.environ|env\.|req\.|options\.|config\.|this\.|input\.|dto\.|body\.|String\(|Boolean\()"
)
IDENT_RE = re.compile(r"^[a-zA-Z_][a-zA-Z0-9_]*$")
TS_TYPE_RE = re.compile(r"^(?:string|number|boolean|unknown|null|undefined)$", re.IGNORECASE)


def _filter_hardcoded_assignment(match: re.Match[str], rel_path: str) -> bool:
    quote = match.group(1) or ""
    value = (match.group(2) or "").strip()
    if not value or PLACEHOLDER_VALUE_RE.match(value):
        return False
    if CODE_FILE_RE.search(rel_path) and not quote:
        if CODE_EXPR_RE.match(value):
            return False
        if IDENT_RE.match(value):
            return False
    if TS_TYPE_RE.match(value):
        return False
    return True


def _filter_email(match: re.Match[str], _rel_path: str) -> bool:
    domain = (match.group(1) or "").lower()
    return domain not in ALLOWED_EMAIL_DOMAINS


RuleFilter = Callable[[re.Match[str], str], bool]

GENERIC_RULES: list[tuple[str, re.Pattern[str], RuleFilter | None]] = [
    (
        "SECRET_PREFIX",
        re.compile(
            r"\b(?:sk-(?:proj-|live-|test-)?[A-Za-z0-9_-]{20,}|AIza[0-9A-Za-z_-]{35}"
            r"|ghp_[A-Za-z0-9]{36}|gho_[A-Za-z0-9]{36}|AKIA[0-9A-Z]{16}"
            r"|xox[bp]-[0-9A-Za-z-]{20,}|SG\.[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,})\b"
        ),
        None,
    ),
    (
        "PRIVATE_KEY_HEADER",
        re.compile(r"-----BEGIN (?:RSA |EC |DSA |OPENSSH |)PRIVATE KEY-----"),
        None,
    ),
    (
        "JWT_OR_BEARER_LITERAL",
        re.compile(
            r"(?:\bBearer\s+[A-Za-z0-9._-]{24,}\b"
            r"|\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b)"
        ),
        None,
    ),
    (
        "PRIVATE_IPV4",
        re.compile(
            r"\b(?:10\.(?:\d{1,3}\.){2}\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}"
            r"|192\.168\.\d{1,3}\.\d{1,3})\b"
        ),
        None,
    ),
    (
        "HARDCODED_SENSITIVE_ASSIGNMENT",
        re.compile(
            r"\b(?:API_KEY|SECRET_KEY|APP_SECRET|ACCESS_TOKEN|PRIVATE_KEY|LOGIN_PASS|DB_PASSWORD|SIGNING_SECRET)"
            r"\s*[:=]\s*(['\"]?)([^\s'\"`,;]{6,})\1",
            re.IGNORECASE,
        ),
        _filter_hardcoded_assignment,
    ),
    (
        "NON_PLACEHOLDER_EMAIL",
        re.compile(r"\b[A-Za-z0-9._%+-]+@([A-Za-z0-9.-]+\.[A-Za-z]{2,})\b"),
        _filter_email,
    ),
    (
        "CN_MOBILE_LITERAL",
        re.compile(r"(?<!\d)1[3-9]\d{9}(?!\d)"),
        None,
    ),
    (
        "INTERNAL_CORP_DOMAIN",
        re.compile(r"\bhttps?://[a-z0-9.-]+\.(?:internal|corp|intranet|lan|localdomain)(?::\d+)?\b", re.IGNORECASE),
        None,
    ),
    (
        "PRIVATE_COLLAB_URL",
        re.compile(
            r"\bhttps?://[a-z0-9.-]*(?:feishu\.cn|larksuite\.com|dingtalk\.com|kdocs\.cn|yuque\.com)/[^\s'\"`)]+",
            re.IGNORECASE,
        ),
        None,
    ),
]


def _parse_args(argv: list[str]) -> tuple[str | None, bool]:
    blocklist_path: str | None = None
    no_local_blocklist = False
    i = 0
    while i < len(argv):
        arg = argv[i]
        if arg == "--no-local-blocklist":
            no_local_blocklist = True
        elif arg == "--blocklist" and i + 1 < len(argv):
            blocklist_path = argv[i + 1]
            i += 1
        elif arg.startswith("--blocklist="):
            blocklist_path = arg[len("--blocklist=") :]
        i += 1
    return blocklist_path, no_local_blocklist


def _load_blocklist_entries(file_path: Path) -> list[dict[str, str]]:
    raw = json.loads(file_path.read_text(encoding="utf-8"))
    entries: list[dict[str, str]] = []
    if isinstance(raw, list):
        for term in raw:
            if isinstance(term, str) and term.strip():
                entries.append({"category": "BLOCKLIST", "term": term.strip()})
    elif isinstance(raw, dict):
        groups = raw.get("categories") if isinstance(raw.get("categories"), dict) else raw
        for category, items in groups.items():
            if not isinstance(items, list):
                continue
            for term in items:
                if isinstance(term, str) and term.strip():
                    entries.append({"category": f"BLOCKLIST:{category.upper()}", "term": term.strip()})
    return entries


def _is_binary(buf: bytes) -> bool:
    return b"\x00" in buf[:4096]


def _should_scan_file(file_name: str) -> bool:
    if file_name in SKIP_FILES:
        return False
    if file_name == ".env.example":
        return True
    return Path(file_name).suffix.lower() in TEXT_EXTENSIONS


def _walk_files(root: Path) -> list[Path]:
    out: list[Path] = []
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = sorted(d for d in dirnames if d not in SKIP_DIRS)
        for fname in sorted(filenames):
            if _should_scan_file(fname):
                out.append(Path(dirpath) / fname)
    return out


def scan_repository(
    root: Path | None = None,
    *,
    blocklist_path: str | None = None,
    no_local_blocklist: bool = False,
) -> tuple[int, list[dict[str, Any]], int, str]:
    target_root = root or Path.cwd()
    blocklist_entries: list[dict[str, str]] = []
    if no_local_blocklist:
        blocklist_summary = "disabled (--no-local-blocklist)"
    else:
        resolved = (target_root / blocklist_path).resolve() if blocklist_path else (target_root / ".hygiene-blocklist.local.json")
        if resolved.exists():
            blocklist_entries = _load_blocklist_entries(resolved)
            blocklist_summary = f"{resolved.name} ({len(blocklist_entries)} terms)"
        elif blocklist_path:
            raise FileNotFoundError(f"Specified blocklist not found: {resolved}")
        else:
            blocklist_summary = "generic rules only (no .hygiene-blocklist.local.json)"

    files = _walk_files(target_root)
    findings: list[dict[str, Any]] = []
    self_scripts = {"scripts/check_hygiene.py", "scripts/check-open-source-hygiene.mjs"}

    for full_path in files:
        rel_path = full_path.relative_to(target_root).as_posix()
        is_self = rel_path in self_scripts
        buf = full_path.read_bytes()
        if _is_binary(buf):
            continue
        try:
            text = buf.decode("utf-8")
        except UnicodeDecodeError:
            text = buf.decode("utf-8", errors="ignore")
        for line_no, line in enumerate(text.splitlines(), start=1):
            if not is_self:
                for rule_id, pattern, filt in GENERIC_RULES:
                    for match in pattern.finditer(line):
                        if filt is not None and not filt(match, rel_path):
                            continue
                        findings.append({"rule": rule_id, "file": rel_path, "line": line_no})
                        break
            if blocklist_entries:
                lowered = line.lower()
                hit_categories: set[str] = set()
                for entry in blocklist_entries:
                    cat = entry["category"]
                    if cat in hit_categories:
                        continue
                    if entry["term"].lower() in lowered:
                        hit_categories.add(cat)
                        findings.append({"rule": cat, "file": rel_path, "line": line_no})

    code = 1 if findings else 0
    return code, findings, len(files), blocklist_summary


def main(argv: list[str] | None = None) -> int:
    args = sys.argv[1:] if argv is None else argv
    blocklist_path, no_local_blocklist = _parse_args(args)
    if no_local_blocklist:
        print("INFO: Running generic hygiene rules only (--no-local-blocklist).")
    try:
        code, findings, file_count, blocklist_summary = scan_repository(
            Path.cwd(),
            blocklist_path=blocklist_path,
            no_local_blocklist=no_local_blocklist,
        )
    except FileNotFoundError as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        return 2

    if not no_local_blocklist and blocklist_summary.startswith("generic rules only"):
        print("INFO: .hygiene-blocklist.local.json not found; running generic security hygiene rules only.")

    if findings:
        for item in findings:
            print(
                f"[{item['rule']}] {item['file']}:{item['line']} ([MATCH:{item['rule']}])",
                file=sys.stderr,
            )
        print(
            f"HYGIENE FAIL ({len(findings)} findings across {file_count} files; blocklist: {blocklist_summary})",
            file=sys.stderr,
        )
        return 1

    print(f"HYGIENE PASS (0 findings, scanned {file_count} files; blocklist: {blocklist_summary})")
    return code


if __name__ == "__main__":
    raise SystemExit(main())
