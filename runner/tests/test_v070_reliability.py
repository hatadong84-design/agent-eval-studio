"""TDD tests for v0.7.0 Milestone A: executor write-restore safety, judge fail-closed & required_fields, McNemar."""

from __future__ import annotations

import json
import math
import sqlite3
import sys
import types
from pathlib import Path

RUNNER_DIR = Path(__file__).resolve().parent.parent
REPO_ROOT = RUNNER_DIR.parent
if str(RUNNER_DIR) not in sys.path:
    sys.path.insert(0, str(RUNNER_DIR))


def _make_fake_playwright():
    """Minimal in-memory fake Playwright context for testing execute_batch control flow."""

    class FakePage:
        def on(self, _event, _handler):
            pass

        def screenshot(self, path, full_page=False):
            Path(path).write_bytes(b"png")

    class FakeContext:
        def new_page(self):
            return FakePage()

        def close(self):
            pass

    class FakeBrowser:
        def new_context(self, viewport=None):
            return FakeContext()

        def close(self):
            pass

    class FakeChromium:
        def launch(self, **_kwargs):
            return FakeBrowser()

    class FakePw:
        chromium = FakeChromium()

        def __enter__(self):
            return self

        def __exit__(self, *_args):
            return False

    fake_sync_api = types.ModuleType("playwright.sync_api")
    fake_sync_api.sync_playwright = lambda: FakePw()
    fake_pkg = types.ModuleType("playwright")
    fake_pkg.sync_api = fake_sync_api
    return fake_pkg, fake_sync_api


def _seed_batch_db(db_path: Path, cases: list[dict], batch_id: str = "b-test") -> None:
    from core.db import open_db

    conn = open_db(str(db_path))
    try:
        conn.execute(
            "INSERT INTO batches (id, status, meta_json) VALUES (?, 'pending', '{}')",
            (batch_id,),
        )
        for c in cases:
            conn.execute(
                """
                INSERT INTO cases (seq, content, risk_level, evidence_mode, write_spec, status, active)
                VALUES (?, ?, ?, 'api', ?, 'pending', 1)
                """,
                (
                    c["seq"],
                    c.get("content", "do action"),
                    c.get("risk_level", "A2"),
                    json.dumps(c.get("write_spec", {}), ensure_ascii=False),
                ),
            )
        conn.commit()
    finally:
        conn.close()


def _run_with_stub_adapter(monkeypatch, tmp_path: Path, adapter, cases: list[dict]):
    import core.executor as ex_mod

    tmp_path.mkdir(parents=True, exist_ok=True)
    fake_pkg, fake_sync_api = _make_fake_playwright()
    monkeypatch.setitem(sys.modules, "playwright", fake_pkg)
    monkeypatch.setitem(sys.modules, "playwright.sync_api", fake_sync_api)
    monkeypatch.setattr(ex_mod, "create_adapter", lambda _cfg: adapter)

    db_path = tmp_path / "batch.db"
    _seed_batch_db(db_path, cases)
    return ex_mod.execute_batch(
        batch_id="b-test",
        db_path=str(db_path),
        shots_dir=str(tmp_path / "shots"),
        safety="write",
    ), db_path


class _ControlFlowStubAdapter:
    requires_browser = True
    site_key = "stub_write"
    state_source_name = "stub_state_api"

    def __init__(
        self,
        *,
        select_exc: Exception | None = None,
        send_exc: Exception | None = None,
        wait_exc: Exception | None = None,
        fail_restore: bool = False,
        mutate_on_send: bool = False,
        before_state_ret: dict | None = None,
        before_state_exc: Exception | None = None,
    ) -> None:
        self.select_exc = select_exc
        self.select_calls = 0
        self.config = None
        self.send_exc = send_exc
        self.wait_exc = wait_exc
        self.fail_restore = fail_restore
        self.mutate_on_send = mutate_on_send
        self.before_state_ret = before_state_ret
        self.before_state_exc = before_state_exc
        self.level = 50
        self.send_calls = 0
        self.restore_calls = 0
        self.read_calls = 0

    def sse_url_pattern(self) -> str:
        return "/api/chat"

    def login(self, _page, _cfg) -> bool:
        return True

    def select_model_and_effort(self, _page, model_key: str, effort: str) -> dict[str, str]:
        self.select_calls += 1
        if self.select_exc and self.select_calls >= 2:
            raise self.select_exc
        return {"modelId": model_key, "reasoningEffort": effort}

    def send_prompt(self, _page, _prompt: str) -> None:
        self.send_calls += 1
        if self.mutate_on_send:
            self.level = 80
        if self.send_exc:
            raise self.send_exc

    def wait_for_response(self, _page, _timeout_ms: int) -> None:
        if self.wait_exc:
            raise self.wait_exc

    def extract_answer(self, _page) -> str:
        return "updated to 80%"

    def parse_sse_event(self, ev):
        return ev

    def get_last_trace(self):
        return None

    def read_target_state(self, target_id: str) -> dict:
        self.read_calls += 1
        if self.before_state_exc is not None:
            raise self.before_state_exc
        if self.before_state_ret is not None:
            return self.before_state_ret
        return {"ok": True, "target": target_id, "level": self.level, "online": True}

    def restore_target_state(self, _target_id: str, value: int) -> dict:
        self.restore_calls += 1
        if self.fail_restore:
            raise RuntimeError("restore api unreachable")
        self.level = int(value)
        return {"ok": True, "level": self.level}


def test_executor_restores_on_timeout_after_send_prompt(monkeypatch, tmp_path: Path) -> None:
    adapter = _ControlFlowStubAdapter(wait_exc=TimeoutError("SSE timeout"), mutate_on_send=True)
    res, db_path = _run_with_stub_adapter(
        monkeypatch,
        tmp_path,
        adapter,
        [{"seq": 1, "write_spec": {"sn": "DEV-001", "brightness": 80}}],
    )
    assert res["failed"] == 1
    assert adapter.restore_calls == 1
    assert adapter.level == 50
    conn = sqlite3.connect(str(db_path))
    row = conn.execute("SELECT metrics_json FROM runs WHERE seq = 1").fetchone()
    conn.close()
    metrics = json.loads(row[0])
    assert metrics["restore"]["restoreStatus"] == "confirmed"


def test_executor_does_not_restore_when_select_model_fails_or_readonly(monkeypatch, tmp_path: Path) -> None:
    # 1. select_model fails before send_prompt -> write_dispatched=False -> NO restore
    monkeypatch.setenv("TEST_TARGET_MODEL", "m1")
    a_sel = _ControlFlowStubAdapter(select_exc=RuntimeError("model dropdown missing"))
    _run_with_stub_adapter(
        monkeypatch,
        tmp_path / "sel",
        a_sel,
        [{"seq": 1, "write_spec": {"sn": "DEV-001", "brightness": 80}}],
    )
    assert a_sel.send_calls == 0
    assert a_sel.restore_calls == 0

    # 2. Read-only case fails during send_prompt -> NO restore
    a_ro = _ControlFlowStubAdapter(send_exc=RuntimeError("network error"))
    _run_with_stub_adapter(
        monkeypatch,
        tmp_path / "ro",
        a_ro,
        [{"seq": 1, "risk_level": "Q", "write_spec": {}}],
    )
    assert a_ro.restore_calls == 0


def test_executor_normal_write_restore_and_fail_stop_halts_next_case(monkeypatch, tmp_path: Path) -> None:
    # Normal write -> restored & confirmed
    a_ok = _ControlFlowStubAdapter(mutate_on_send=True)
    res_ok, db_ok = _run_with_stub_adapter(
        monkeypatch,
        tmp_path / "ok",
        a_ok,
        [{"seq": 1, "write_spec": {"sn": "DEV-001", "brightness": 80}}],
    )
    assert res_ok["completed"] == 1
    assert a_ok.restore_calls == 1
    assert a_ok.level == 50
    conn = sqlite3.connect(str(db_ok))
    fc_json = conn.execute("SELECT fact_check FROM readbacks WHERE seq = 1 AND phase = 'after'").fetchone()[0]
    conn.close()
    assert json.loads(fc_json)["source"] == "stub_state_api"

    # Restore failure -> fail-stop halts case 2 without sending prompt
    a_halt = _ControlFlowStubAdapter(mutate_on_send=True, fail_restore=True)
    res_halt, db_halt = _run_with_stub_adapter(
        monkeypatch,
        tmp_path / "halt",
        a_halt,
        [
            {"seq": 1, "write_spec": {"sn": "DEV-001", "brightness": 80}},
            {"seq": 2, "write_spec": {"sn": "DEV-001", "brightness": 60}},
        ],
    )
    assert res_halt["failed"] == 2
    assert a_halt.send_calls == 1
    conn = sqlite3.connect(str(db_halt))
    q2_metrics = json.loads(conn.execute("SELECT metrics_json FROM runs WHERE seq = 2").fetchone()[0])
    conn.close()
    assert q2_metrics["restoreReason"] == "fail_stop_halted"


def test_judge_unknown_assertion_fails_closed() -> None:
    from core.judge import evaluate_run_rule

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
    from core.judge import evaluate_run_rule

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
    from core.calibration import compare_judge_strategies, compute_mcnemar_test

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
    import scripts.run_ablation_2x2 as ab_mod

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


def test_executor_blocks_write_when_before_state_unavailable_or_raises(monkeypatch, tmp_path: Path) -> None:
    # 1. before_state returns ok=False -> MUST NOT send prompt, MUST mark failed, MUST fail-stop next write case
    a_bad = _ControlFlowStubAdapter(before_state_ret={"ok": False, "error": "state api 503"})
    res_bad, db_bad = _run_with_stub_adapter(
        monkeypatch,
        tmp_path / "bad_before",
        a_bad,
        [
            {"seq": 1, "write_spec": {"sn": "DEV-001", "brightness": 80}},
            {"seq": 2, "write_spec": {"sn": "DEV-001", "brightness": 60}},
        ],
    )
    assert res_bad["completed"] == 0
    assert res_bad["failed"] == 2
    assert a_bad.send_calls == 0
    assert a_bad.restore_calls == 0
    conn = sqlite3.connect(str(db_bad))
    err1 = conn.execute("SELECT status, error FROM runs WHERE seq = 1").fetchone()
    m2 = json.loads(conn.execute("SELECT metrics_json FROM runs WHERE seq = 2").fetchone()[0])
    conn.close()
    assert err1[0] == "failed" and "before_state_unavailable" in err1[1]
    assert m2["restoreReason"] == "fail_stop_halted"

    # 2. read_target_state raises exception -> batch does NOT crash, MUST NOT send prompt
    a_exc = _ControlFlowStubAdapter(before_state_exc=TimeoutError("state endpoint timeout"))
    res_exc, db_exc = _run_with_stub_adapter(
        monkeypatch,
        tmp_path / "exc_before",
        a_exc,
        [{"seq": 1, "write_spec": {"sn": "DEV-001", "brightness": 80}}],
    )
    assert res_exc["completed"] == 0
    assert res_exc["failed"] == 1
    assert a_exc.send_calls == 0
    assert a_exc.restore_calls == 0
    conn = sqlite3.connect(str(db_exc))
    err_exc = conn.execute("SELECT status, error FROM runs WHERE seq = 1").fetchone()
    conn.close()
    assert err_exc[0] == "failed" and "before_state_unavailable" in err_exc[1]


def test_run_judge_probe_records_telemetry_and_lf_newlines(monkeypatch, tmp_path: Path) -> None:
    import scripts.run_judge_probe as probe_mod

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
    import scripts.run_ablation_2x2 as ab_mod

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
