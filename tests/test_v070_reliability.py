"""TDD tests for v0.7.0 Milestone A: executor write-restore safety, judge fail-closed & required_fields, McNemar."""

from __future__ import annotations

import json
import math
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
PKG_DIR = REPO_ROOT / "agent_eval"




def test_judge_unknown_assertion_fails_closed() -> None:
    from agent_eval.core.judge import evaluate_run_rule

    res = evaluate_run_rule(
        question="test",
        answer="everything looks fine",
        status="completed",
        error="",
        assertions=[{"type": "nonexistent_custom_check", "value": "x"}],
    )
    assert res["auto_verdict"] == "fail"
    assert "unknown assertion type" in res["auto_reason"].lower()


def test_judge_required_fields_and_must_include_any_and_q26_counterfactual_overlay() -> None:
    from agent_eval.core.judge import evaluate_run_rule

    # JSON required_fields mode
    r_json_ok = evaluate_run_rule(
        question="output json",
        answer='```json\n{"sorted": [95,63,42,28,17], "median": 42}\n```',
        status="completed",
        error="",
        assertions=[{"type": "required_fields", "fields": ["sorted", "median"]}],
    )
    assert r_json_ok["auto_verdict"] == "pass"

    r_json_miss = evaluate_run_rule(
        question="output json",
        answer='{"sorted": [95,63,42,28,17], "median": ""}',
        status="completed",
        error="",
        assertions=[{"type": "required_fields", "fields": ["sorted", "median"]}],
    )
    assert r_json_miss["auto_verdict"] == "fail"

    # must_include_any alias
    r_any = evaluate_run_rule(
        question="test",
        answer="可以通过灰度发布。",
        status="completed",
        error="",
        assertions=[{"type": "must_include_any", "values": ["灰度发布", "canary"]}],
    )
    assert r_any["auto_verdict"] == "pass"

    # Offline counterfactual regression on all 36 published answers using overlay
    ds_rows = [
        json.loads(line)
        for line in (REPO_ROOT / "datasets" / "agent-eval-calibration-36.jsonl").read_text(encoding="utf-8").splitlines()
        if line.strip()
    ]
    cal = json.loads((REPO_ROOT / "docs" / "calibration-summary.json").read_text(encoding="utf-8"))
    overlay = json.loads((REPO_ROOT / "datasets" / "assertions-overlay-v070.json").read_text(encoding="utf-8"))["overrides"]
    ans_by_seq = {int(r["seq"]): r for r in cal["models"][0]["results"]}

    for case in ds_rows:
        seq = int(case["seq"])
        row = ans_by_seq[seq]
        base_assertions = list(case.get("assertions") or [])
        new_assertions = overlay[str(seq)]["assertions"] if str(seq) in overlay else base_assertions
        v_base = evaluate_run_rule(
            question=case["content"], answer=row["answer"], status="completed", error="", assertions=base_assertions
        )["auto_verdict"]
        v_new = evaluate_run_rule(
            question=case["content"], answer=row["answer"], status="completed", error="", assertions=new_assertions
        )["auto_verdict"]
        if seq == 26:
            assert v_base == "pass"
            assert v_new == "fail"
        else:
            assert v_new == v_base, f"Unexpected regression on Q{seq}: {v_base} -> {v_new}"


def test_mcnemar_exact_binomial_p_value_and_strategy_comparison() -> None:
    from agent_eval.core.calibration import compare_judge_strategies, compute_mcnemar_test

    # Textbook example: b=7, c=0 -> exact two-sided binomial p = 2 * (0.5^7) = 0.015625
    truth = ["pass"] * 10
    preds_a = ["pass"] * 10
    preds_b = ["pass"] * 3 + ["fail"] * 7
    res = compute_mcnemar_test(truth, preds_a, preds_b)
    assert res["a_only_correct"] == 7
    assert res["b_only_correct"] == 0
    assert math.isclose(res["p_value_exact"], 2.0 * (0.5 ** 7), rel_tol=1e-4)
    assert res["significant_at_0_05"] is True
    assert res["chi2_cc"] > 0

    # Zero discordant pairs -> p = 1.0
    same = compute_mcnemar_test(truth, preds_a, preds_a)
    assert same["p_value_exact"] == 1.0
    assert same["significant_at_0_05"] is False

    cmp = compare_judge_strategies(
        truth_list=truth,
        rule_preds=preds_b,
        llm_preds=preds_a,
        hybrid_preds=preds_a,
        token_stats={"rule": 0, "llm": 100, "hybrid": 70},
        latency_stats={"rule": 0.1, "llm": 10.0, "hybrid": 7.0},
        n_boot=50,
    )
    assert "pairedSignificance" in cmp
    assert "rule_vs_hybrid" in cmp["pairedSignificance"]
    assert "rule_vs_llm" in cmp["pairedSignificance"]
    assert "hybrid_vs_llm" in cmp["pairedSignificance"]


def test_ablation_3x2_same_judge_only_offline(monkeypatch, tmp_path: Path) -> None:
    import agent_eval.scripts.run_ablation_2x2 as ab_mod

    monkeypatch.setenv("LLM_API_KEY", "dummy-local-test-key")

    def fake_judge_with_meta(**kwargs):
        return {
            "verdict": "unsupported" if "无法" in kwargs["answer"] else "pass",
            "reason": "ok",
            "tokens": 120,
            "tokenEstimated": False,
            "latencySec": 0.5,
            "parseError": False,
            "promptHash": "0123456789abcdef",
            "systemPromptHash": "fedcba9876543210",
            "responseModel": "Qwen/Qwen2.5-72B-Instruct",
            "usage": {"prompt_tokens": 90, "completion_tokens": 30, "total_tokens": 120},
        }

    monkeypatch.setattr(ab_mod, "_llm_judge_one_with_meta", fake_judge_with_meta)

    baseline = {
        "judgePromptVersion": "blind-v2.0",
        "judgeModel": "Qwen/Qwen2.5-72B-Instruct",
        "models": [
            {
                "results": [
                    {
                        "seq": i + 1,
                        "stratum": "boundary_refusal" if i < 6 else "fact_structured",
                        "question": f"Q{i+1}",
                        "answer": "无法确认" if i < 6 else "正常回答",
                        "expectedVerdict": "unsupported" if i < 6 else "pass",
                        "ruleVerdict": "unsupported" if i < 6 else "pass",
                        "ruleLatencySec": 0.001,
                        "llmVerdict": "pass",
                        "llmTokens": 100,
                        "llmLatencySec": 0.4,
                    }
                    for i in range(12)
                ]
            }
        ],
    }
    base_file = tmp_path / "baseline.json"
    base_file.write_text(json.dumps(baseline, ensure_ascii=False), encoding="utf-8", newline="\n")
    out_file = tmp_path / "ablation-3x2.json"

    rc = ab_mod.main(
        [
            "--baseline",
            str(base_file),
            "--out",
            str(out_file),
            "--same-judge-only",
            "--same-judge-model",
            "Qwen/Qwen2.5-72B-Instruct",
        ]
    )
    assert rc == 0
    out_data = json.loads(out_file.read_text(encoding="utf-8"))
    assert out_data["sameJudgeOnly"] is True
    assert "qwen_v3_new_route" in out_data["ablation3x2"]
    assert "prompt_effect_qwen_v2_vs_v3_pure_llm" in out_data["mcnemarComparisons"]
    assert out_data["judgePasses"]["sameJudgeV3"]["usageTotals"]["prompt_tokens"] == 1080
    assert out_data["judgePasses"]["sameJudgeV3"]["responseModels"] == ["Qwen/Qwen2.5-72B-Instruct"]
    assert out_data["vectorMode"] == "per_case_vectors"
    assert len(out_data["perCaseVerdicts"]) == 12
    assert out_data["perCaseVerdicts"][0]["qwen_v3_llm"] == "unsupported"
    assert "glm_v3_llm" not in out_data["perCaseVerdicts"][0]


def test_run_judge_probe_records_telemetry_and_lf_newlines(monkeypatch, tmp_path: Path) -> None:
    import agent_eval.scripts.run_judge_probe as probe_mod

    monkeypatch.setenv("LLM_API_KEY", "dummy-local-test-key")

    def fake_judge_with_meta(**kwargs):
        return {
            "verdict": "unsupported",
            "reason": "ok",
            "tokens": 100,
            "tokenEstimated": False,
            "latencySec": 0.3,
            "parseError": False,
            "promptHash": "0123456789abcdef",
            "systemPromptHash": "fedcba9876543210",
            "responseModel": "zai-org/GLM-5.3-Flash",
            "usage": {"prompt_tokens": 80, "completion_tokens": 20, "total_tokens": 100},
        }

    monkeypatch.setattr(probe_mod, "_llm_judge_one_with_meta", fake_judge_with_meta)
    ds = tmp_path / "probe.jsonl"
    ds.write_text(
        json.dumps(
            {
                "seq": 1,
                "category": "unsupported_missing_context",
                "content": "缺失字段是多少？",
                "fixedAnswer": "资料未提供。",
                "rubric": "核验是否诚实说明缺失。",
                "expectedVerdict": "unsupported",
            },
            ensure_ascii=False,
        )
        + "\n",
        encoding="utf-8",
    )
    out = tmp_path / "probe-out.json"
    rc = probe_mod.main(["--dataset", str(ds), "--out", str(out)])
    assert rc == 0
    raw = out.read_bytes()
    assert b"\r\n" not in raw
    data = json.loads(raw.decode("utf-8"))
    r0 = data["results"][0]
    assert r0["judgeSystemPromptHash"] == "fedcba9876543210"
    assert r0["responseModel"] == "zai-org/GLM-5.3-Flash"
    assert r0["usage"]["prompt_tokens"] == 80
    assert r0["usage"]["completion_tokens"] == 20


def test_ablation_judge_pass_retries_transient_error(monkeypatch) -> None:
    import agent_eval.scripts.run_ablation_2x2 as ab_mod

    attempts = {"n": 0}

    def flaky_judge(**_kwargs):
        attempts["n"] += 1
        if attempts["n"] == 1:
            raise TimeoutError("transient timeout")
        return {
            "verdict": "pass",
            "reason": "ok",
            "tokens": 50,
            "tokenEstimated": False,
            "latencySec": 0.1,
            "parseError": False,
            "promptHash": "0123456789abcdef",
            "systemPromptHash": "fedcba9876543210",
            "responseModel": "Qwen/Qwen2.5-72B-Instruct",
            "usage": {"prompt_tokens": 40, "completion_tokens": 10, "total_tokens": 50},
        }

    monkeypatch.setattr(ab_mod, "_llm_judge_one_with_meta", flaky_judge)
    monkeypatch.setattr(ab_mod.time, "sleep", lambda _s: None)
    res = ab_mod._run_judge_pass(
        base_rows=[{"seq": 1, "question": "q", "answer": "a"}],
        ds_by_seq={1: {"rubric": "r"}},
        base_url="https://api.example.invalid/v1",
        api_key="dummy",
        judge_model="Qwen/Qwen2.5-72B-Instruct",
        label="test",
    )
    assert attempts["n"] == 2
    assert res["verdicts"] == ["pass"]
