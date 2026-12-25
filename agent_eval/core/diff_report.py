"""Regression diff engine (`agent-eval diff <baseline.json> <current.json>`).

Maps legacy verdicts (`blocked_by_env`, `review`) transparently to `unverified`
when reading pre-v1.0 JSON summaries.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any


def _norm_verdict(raw: str | None) -> str:
    v = str(raw or "").strip().lower()
    if v in ("blocked_by_env", "review"):
        return "unverified"
    return v or "unverified"


def _restore_failed(row: dict[str, Any]) -> bool:
    rs = row.get("restore")
    return isinstance(rs, dict) and str(rs.get("restoreStatus") or "").lower() == "failed"


def compute_diff(baseline: dict[str, Any], current: dict[str, Any]) -> dict[str, Any]:
    base_rows = {str(r.get("seq")): r for r in (baseline.get("results") or []) if isinstance(r, dict)}
    curr_rows = {str(r.get("seq")): r for r in (current.get("results") or []) if isinstance(r, dict)}

    regressions: list[dict[str, Any]] = []
    fixes: list[dict[str, Any]] = []
    unchanged = 0
    added: list[str] = []
    removed: list[str] = []

    all_keys = sorted(set(base_rows.keys()) | set(curr_rows.keys()), key=lambda k: (0, int(k)) if k.isdigit() else (1, k))
    for seq in all_keys:
        if seq not in base_rows:
            added.append(seq)
            continue
        if seq not in curr_rows:
            removed.append(seq)
            continue
        b = base_rows[seq]
        c = curr_rows[seq]
        bv = _norm_verdict(b.get("verdict"))
        cv = _norm_verdict(c.get("verdict"))
        b_rf = _restore_failed(b)
        c_rf = _restore_failed(c)

        new_restore_fail = c_rf and not b_rf
        if (bv == "pass" and cv in ("fail", "unverified")) or new_restore_fail:
            regressions.append(
                {
                    "seq": seq,
                    "from": bv,
                    "to": cv,
                    "question": str(c.get("question") or b.get("question") or ""),
                    "reason": str(c.get("reason") or ""),
                    "unverifiedReason": str(c.get("unverifiedReason") or ""),
                    "newRestoreFail": new_restore_fail,
                }
            )
        elif bv in ("fail", "unverified") and cv == "pass":
            fixes.append(
                {
                    "seq": seq,
                    "from": bv,
                    "to": cv,
                    "question": str(c.get("question") or b.get("question") or ""),
                }
            )
        else:
            unchanged += 1

    def _rate(obj: dict[str, Any]) -> float:
        if obj.get("passRateDecided") is not None:
            return float(obj["passRateDecided"])
        w = obj.get("wilson95") or {}
        return float(w.get("rate") or 0.0)

    def _ci_str(obj: dict[str, Any]) -> str:
        w = obj.get("wilson95") or {}
        return f"[{float(w.get('low') or 0.0) * 100:.1f}%, {float(w.get('high') or 0.0) * 100:.1f}%]"

    b_rate = _rate(baseline)
    c_rate = _rate(current)
    b_unv = sum(1 for r in base_rows.values() if _norm_verdict(r.get("verdict")) == "unverified")
    c_unv = sum(1 for r in curr_rows.values() if _norm_verdict(r.get("verdict")) == "unverified")
    b_p90 = float(baseline.get("p90Sec") or 0.0)
    c_p90 = float(current.get("p90Sec") or 0.0)

    out: dict[str, Any] = {
        "hasRegressions": len(regressions) > 0,
        "regressionCount": len(regressions),
        "fixCount": len(fixes),
        "unchangedCount": unchanged,
        "addedCases": added,
        "removedCases": removed,
        "passRateDecided": {
            "baseline": round(b_rate, 4),
            "current": round(c_rate, 4),
            "deltaPct": round((c_rate - b_rate) * 100.0, 2),
            "baselineCI95": _ci_str(baseline),
            "currentCI95": _ci_str(current),
        },
        "unverified": {"baseline": b_unv, "current": c_unv, "delta": c_unv - b_unv},
        "p90Sec": {"baseline": b_p90, "current": c_p90, "delta": round(c_p90 - b_p90, 3)},
        "regressions": regressions,
        "fixes": fixes,
    }
    if baseline.get("passAllKRate") is not None or current.get("passAllKRate") is not None:
        b_pk = float(baseline.get("passAllKRate") or 0.0)
        c_pk = float(current.get("passAllKRate") or 0.0)
        k_val = int(current.get("repeatK") or baseline.get("repeatK") or 1)
        out["passAllKRate"] = {
            "k": k_val,
            "baseline": round(b_pk, 4),
            "current": round(c_pk, 4),
            "deltaPct": round((c_pk - b_pk) * 100.0, 2),
        }
    return out


def render_diff_markdown(diff: dict[str, Any]) -> str:
    pr = diff["passRateDecided"]
    unv = diff["unverified"]
    p90 = diff["p90Sec"]
    status_badge = "FAIL (regressions detected)" if diff["hasRegressions"] else "PASS (no regressions)"
    lines = [
        f"## Agent Eval Regression Diff — **{status_badge}**",
        "",
        "| Metric | Baseline | Current | Delta |",
        "| :--- | :---: | :---: | :---: |",
        f"| `passRateDecided` | {pr['baseline'] * 100:.1f}% {pr['baselineCI95']} | {pr['current'] * 100:.1f}% {pr['currentCI95']} | {pr['deltaPct']:+.1f} pp |",
    ]
    if diff.get("passAllKRate"):
        pk = diff["passAllKRate"]
        lines.append(
            f"| `pass^{pk['k']}` (`passAllK`) | {pk['baseline'] * 100:.1f}% | {pk['current'] * 100:.1f}% | {pk['deltaPct']:+.1f} pp |"
        )
    lines.extend(
        [
            f"| `unverified` | {unv['baseline']} | {unv['current']} | {unv['delta']:+d} |",
            f"| P90 Latency | {p90['baseline']:.2f}s | {p90['current']:.2f}s | {p90['delta']:+.2f}s |",
            "",
        ]
    )
    if diff["regressions"]:
        lines.append(f"### Regressions ({len(diff['regressions'])})")
        lines.append("")
        for item in diff["regressions"]:
            note = " (`restoreStatus: failed`)" if item.get("newRestoreFail") else ""
            lines.append(f"- **Q{item['seq']}** `{item['from']} -> {item['to']}`{note}: {item['question']} — {item['reason']}")
        lines.append("")
    if diff["fixes"]:
        lines.append(f"### Fixes ({len(diff['fixes'])})")
        lines.append("")
        for item in diff["fixes"]:
            lines.append(f"- **Q{item['seq']}** `{item['from']} -> {item['to']}`: {item['question']}")
        lines.append("")
    return "\n".join(lines).strip() + "\n"


def run_diff_files(
    baseline_path: str | Path,
    current_path: str | Path,
    *,
    out_md: str | Path | None = None,
) -> dict[str, Any]:
    bp = Path(baseline_path)
    cp = Path(current_path)
    if not bp.is_file():
        raise FileNotFoundError(f"Baseline JSON not found: {bp}")
    if not cp.is_file():
        raise FileNotFoundError(f"Current JSON not found: {cp}")
    diff = compute_diff(
        json.loads(bp.read_text(encoding="utf-8")),
        json.loads(cp.read_text(encoding="utf-8")),
    )
    if out_md:
        mp = Path(out_md)
        mp.parent.mkdir(parents=True, exist_ok=True)
        mp.write_text(render_diff_markdown(diff), encoding="utf-8")
    return diff
