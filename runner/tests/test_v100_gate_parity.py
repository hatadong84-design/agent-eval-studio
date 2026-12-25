"""Parity tests ensuring Python gate ports match legacy Node `.mjs` gates on all repo artifacts."""

from __future__ import annotations

import shutil
import subprocess
import sys
from pathlib import Path

import pytest

REPO_ROOT = Path(__file__).resolve().parents[2]
HAS_NODE = shutil.which("node") is not None

CALIBRATION_GATE_CASES = [
    ["--candidate", "docs/calibration-summary.json", "--dry-run"],
    ["--kind", "probe", "--candidate", "docs/judge-probe-v3.json", "--dry-run"],
    ["--kind", "probe", "--candidate", "docs/judge-probe-v4-30.json", "--dry-run"],
    ["--kind", "ablation", "--candidate", "docs/calibration-ablation-v2x2.json", "--dry-run"],
    ["--kind", "ablation", "--candidate", "docs/calibration-ablation-3x2-qwen-v3.json", "--dry-run"],
    ["--kind", "reliability", "--dataset", "datasets/reliability-passk-10.jsonl", "--candidate", "docs/reliability-passk-v071.json", "--dry-run"],
    ["--kind", "multiturn", "--dataset", "datasets/multiturn-trajectory-8.jsonl", "--candidate", "docs/multiturn-eval-v071.json", "--dry-run"],
    ["--kind", "multiturn", "--dataset", "datasets/multiturn-trajectory-8.jsonl", "--candidate", "docs/multiturn-assertion-v2-replay.json", "--dry-run"],
    ["--kind", "web", "--dataset", "datasets/web-third-party-smoke-10.jsonl", "--candidate", "docs/web-third-party-nextchat-v080.json", "--dry-run"],
]


@pytest.mark.parametrize("cli_args", CALIBRATION_GATE_CASES)
def test_verify_calibration_gate_python_passes(cli_args: list[str]) -> None:
    py_res = subprocess.run(
        [sys.executable, "scripts/verify_calibration_gate.py", *cli_args],
        cwd=REPO_ROOT,
        capture_output=True,
        text=True,
        encoding="utf-8",
    )
    assert py_res.returncode == 0, f"Python gate failed: {py_res.stderr}\n{py_res.stdout}"

    legacy_mjs = REPO_ROOT / "scripts/verify-calibration-gate.mjs"
    if HAS_NODE and legacy_mjs.is_file():
        js_res = subprocess.run(
            ["node", "scripts/verify-calibration-gate.mjs", *cli_args],
            cwd=REPO_ROOT,
            capture_output=True,
            text=True,
            encoding="utf-8",
        )
        assert js_res.returncode == py_res.returncode, f"Parity mismatch: JS={js_res.returncode}, PY={py_res.returncode}"


def test_verify_claims_python_passes() -> None:
    py_res = subprocess.run(
        [sys.executable, "scripts/verify_claims.py"],
        cwd=REPO_ROOT,
        capture_output=True,
        text=True,
        encoding="utf-8",
    )
    assert py_res.returncode == 0, f"verify_claims.py failed: {py_res.stderr}\n{py_res.stdout}"

    legacy_mjs = REPO_ROOT / "scripts/verify-claims.mjs"
    if HAS_NODE and legacy_mjs.is_file():
        js_res = subprocess.run(
            ["node", "scripts/verify-claims.mjs"],
            cwd=REPO_ROOT,
            capture_output=True,
            text=True,
            encoding="utf-8",
        )
        assert js_res.returncode == py_res.returncode


def test_check_hygiene_python_passes() -> None:
    py_res = subprocess.run(
        [sys.executable, "scripts/check_hygiene.py", "--no-local-blocklist"],
        cwd=REPO_ROOT,
        capture_output=True,
        text=True,
        encoding="utf-8",
    )
    assert py_res.returncode == 0, f"check_hygiene.py failed: {py_res.stderr}\n{py_res.stdout}"

    legacy_mjs = REPO_ROOT / "scripts/check-open-source-hygiene.mjs"
    if HAS_NODE and legacy_mjs.is_file():
        js_res = subprocess.run(
            ["node", "scripts/check-open-source-hygiene.mjs", "--no-local-blocklist"],
            cwd=REPO_ROOT,
            capture_output=True,
            text=True,
            encoding="utf-8",
        )
        assert js_res.returncode == py_res.returncode
