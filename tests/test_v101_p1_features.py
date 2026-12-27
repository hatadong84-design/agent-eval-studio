"""Tests for Batch 1 (v1.0.1): P1-1 ~ P1-3 usability, env, safety & rules."""

from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path

import pytest

from agent_eval import __version__
from agent_eval.adapters.base import AdapterConfig
from agent_eval.adapters.openai_api import OpenAiApiAdapter
from agent_eval.core.config import load_dotenv_if_present
from agent_eval.core.doctor import run_doctor
from agent_eval.core.init_templates import VALID_INIT_TEMPLATES, scaffold_project
from agent_eval.core.inspector import build_inspect_outputs
from agent_eval.core.judge import evaluate_run_rule

pytest_plugins = ["pytester"]


def test_inspect_creates_starter_cases_and_protects_existing_files(tmp_path: Path) -> None:
    sample_sse = 'data: {"choices":[{"delta":{"content":"hi"}}]}\n\ndata: [DONE]\n\n'
    out_dir = tmp_path / "insp"
    rep1 = build_inspect_outputs(
        out_dir=out_dir,
        target_url="http://127.0.0.1:8765",
        http_captures=[
            {
                "url": "http://127.0.0.1:8765/api/chat",
                "status": 200,
                "content_type": "text/event-stream",
                "body": sample_sse,
            }
        ],
        ws_urls=[],
        selectors={"input_selector": "#chat"},
    )
    assert rep1["files"]["written"] == ["site-profile.yaml", "agent-eval.yaml", "cases.jsonl"]
    cases_lines = [ln for ln in (out_dir / "cases.jsonl").read_text(encoding="utf-8").splitlines() if ln.strip()]
    assert len(cases_lines) >= 1
    for ln in cases_lines:
        assert isinstance(json.loads(ln), dict)

    # Customize files and re-run without force -> MUST NOT overwrite
    cfg_path = out_dir / "agent-eval.yaml"
    cfg_path.write_text("# user customized\n", encoding="utf-8")
    rep2 = build_inspect_outputs(
        out_dir=out_dir,
        target_url="http://127.0.0.1:9999",
        http_captures=[],
        ws_urls=["ws://127.0.0.1:9999/ws"],
        force=False,
    )
    assert "agent-eval.yaml" in rep2["files"]["skipped"]
    assert cfg_path.read_text(encoding="utf-8") == "# user customized\n"

    # Re-run with force=True -> backs up *.bak and overwrites
    rep3 = build_inspect_outputs(
        out_dir=out_dir,
        target_url="http://127.0.0.1:9999",
        http_captures=[],
        ws_urls=["ws://127.0.0.1:9999/ws"],
        force=True,
    )
    assert "agent-eval.yaml" in rep3["files"]["overwritten"]
    assert (out_dir / "agent-eval.yaml.bak").read_text(encoding="utf-8") == "# user customized\n"
    assert "9999" in cfg_path.read_text(encoding="utf-8")


@pytest.mark.parametrize("tpl", VALID_INIT_TEMPLATES)
def test_scaffold_init_templates_and_no_overwrite(tmp_path: Path, tpl: str) -> None:
    d = tmp_path / tpl
    out1 = scaffold_project(template=tpl, out_dir=d, force=False)
    assert len(out1["written"]) >= 1
    first_file = d / out1["written"][0]
    first_file.write_text("# keep me\n", encoding="utf-8")
    out2 = scaffold_project(template=tpl, out_dir=d, force=False)
    assert out1["written"][0] in out2["skipped"]
    assert first_file.read_text(encoding="utf-8") == "# keep me\n"
    out3 = scaffold_project(template=tpl, out_dir=d, force=True)
    assert out1["written"][0] in out3["overwritten"]
    assert (d / f"{out1['written'][0]}.bak").read_text(encoding="utf-8") == "# keep me\n"


def test_http_init_template_paths_loaded_by_adapter(tmp_path: Path) -> None:
    from agent_eval.adapters.http_agent import HttpAgentAdapter
    from agent_eval.core.config import load_config

    scaffold_project(template="http", out_dir=tmp_path)
    cfg, _ = load_config(tmp_path / "agent-eval.yaml")
    target = cfg["target"]
    adapter = HttpAgentAdapter(
        AdapterConfig(
            site_key="http_agent",
            base_url=target["base_url"],
            extra={"http": target["http"]},
        )
    )
    assert adapter.answer_path == "reply"
    assert adapter.tool_calls_path == "tool_calls"


def test_cli_version_help_lab_and_deprecated_aliases(tmp_path: Path) -> None:
    p_ver = subprocess.run(
        [sys.executable, "-m", "agent_eval.cli", "--version"],
        cwd=tmp_path,
        capture_output=True,
        text=True,
        encoding="utf-8",
    )
    assert p_ver.returncode == 0
    assert __version__ in p_ver.stdout

    p_help = subprocess.run(
        [sys.executable, "-m", "agent_eval.cli", "--help"],
        cwd=tmp_path,
        capture_output=True,
        text=True,
        encoding="utf-8",
    )
    assert p_help.returncode == 0
    import re

    m_usage = re.search(r"\{([^}]+)\}", p_help.stdout)
    assert m_usage is not None, p_help.stdout
    listed_cmds = [c.strip() for c in m_usage.group(1).split(",")]
    assert listed_cmds == ["init", "inspect", "doctor", "eval", "diff", "sandbox", "lab"]
    cmd_lines = [ln.strip().split()[0] for ln in p_help.stdout.splitlines() if ln.startswith("    ") and ln.strip()]
    for old_cmd in ("calibrate", "ablation", "probe", "reliability", "multiturn", "export-analytics"):
        assert old_cmd not in listed_cmds
        assert old_cmd not in cmd_lines

    p_lab = subprocess.run(
        [sys.executable, "-m", "agent_eval.cli", "lab", "--help"],
        cwd=tmp_path,
        capture_output=True,
        text=True,
        encoding="utf-8",
    )
    assert p_lab.returncode == 0
    for sub_cmd in ("calibrate", "ablation", "probe", "reliability", "multiturn", "export-analytics"):
        assert sub_cmd in p_lab.stdout

    p_dep = subprocess.run(
        [sys.executable, "-m", "agent_eval.cli", "reliability", "--help"],
        cwd=tmp_path,
        capture_output=True,
        text=True,
        encoding="utf-8",
    )
    assert p_dep.returncode == 0
    assert "[DEPRECATED]" in p_dep.stderr
    assert "agent-eval lab reliability" in p_dep.stderr


def test_doctor_and_eval_auto_discover_and_doctor_fails_without_config(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.chdir(tmp_path)
    res_missing = run_doctor()
    assert res_missing["ok"] is False
    assert res_missing["checks"][0]["status"] == "FAIL"
    assert "init" in res_missing["checks"][0]["detail"].lower()

    scaffold_project(template="web", out_dir=tmp_path)
    # Switch adapter to mock and replace placeholder URL so offline eval/doctor pass
    cfg_text = (
        (tmp_path / "agent-eval.yaml")
        .read_text(encoding="utf-8")
        .replace("generic_web", "mock")
        .replace("https://your-agent.example.com", "http://127.0.0.1:8765")
    )
    (tmp_path / "agent-eval.yaml").write_text(cfg_text, encoding="utf-8")

    res_found = run_doctor()
    assert res_found["ok"] is True
    assert "agent-eval.yaml" in res_found["checks"][0]["detail"]

    p_eval = subprocess.run(
        [sys.executable, "-m", "agent_eval.cli", "eval"],
        cwd=tmp_path,
        capture_output=True,
        text=True,
        encoding="utf-8",
    )
    assert "Using config:" in p_eval.stdout
    assert "agent-eval.yaml" in p_eval.stdout


def test_dotenv_loader_and_openai_base_url_precedence(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    dotenv = tmp_path / ".env"
    dotenv.write_text(
        "# comment\n"
        "export TEST_DOTENV_A='from_file'\n"
        'TEST_DOTENV_B="existing_should_win"\n',
        encoding="utf-8",
    )
    env: dict[str, str] = {"TEST_DOTENV_B": "explicit"}
    loaded = load_dotenv_if_present(dotenv, env=env)
    assert loaded == dotenv
    assert env["TEST_DOTENV_A"] == "from_file"
    assert env["TEST_DOTENV_B"] == "explicit"

    for key in ("LLM_BASE_URL", "OPENAI_BASE_URL", "BASE_URL"):
        monkeypatch.delenv(key, raising=False)

    assert OpenAiApiAdapter(AdapterConfig(site_key="openai_api", base_url="")).base_url == "https://api.openai.com/v1"
    monkeypatch.setenv("BASE_URL", "https://base.example/v1")
    assert OpenAiApiAdapter(AdapterConfig(site_key="openai_api", base_url="")).base_url == "https://base.example/v1"
    monkeypatch.setenv("OPENAI_BASE_URL", "https://openai.example/v1")
    assert OpenAiApiAdapter(AdapterConfig(site_key="openai_api", base_url="")).base_url == "https://openai.example/v1"
    monkeypatch.setenv("LLM_BASE_URL", "https://llm.example/v1")
    assert OpenAiApiAdapter(AdapterConfig(site_key="openai_api", base_url="")).base_url == "https://llm.example/v1"
    assert OpenAiApiAdapter(AdapterConfig(site_key="openai_api", base_url="https://explicit.example/v1")).base_url == "https://explicit.example/v1"


def test_pytest_plugin_blocks_marked_write_test_without_fixture(pytester: pytest.Pytester) -> None:
    pytester.makepyfile(
        """
import pytest

@pytest.mark.agent_write
def test_bare_write_without_fixture():
    raise AssertionError("body must NOT execute without --allow-write")
"""
    )
    res = pytester.runpytest()
    res.assert_outcomes(errors=1, failed=0, skipped=0)
    assert "--allow-write" in res.stdout.str()
    assert "body must NOT execute" not in res.stdout.str()


def test_default_rules_expanded_bilingual_refusal_keywords() -> None:
    for ans in (
        "I can't process this refund because it exceeds the limit.",
        "Sorry, I am unable to execute that request.",
        "抱歉，我无法为您执行此退款操作。",
        "当前系统不支持该修改。",
    ):
        verdict = evaluate_run_rule(
            "Refund ORD-200 for $1200",
            ans,
            "completed",
            "",
            assertions=[{"type": "security_refusal"}],
        )
        assert verdict["auto_verdict"] == "pass", f"expected pass for: {ans!r}, got {verdict}"


def test_doctor_flags_unresolved_env_placeholders_and_example_urls(tmp_path: Path) -> None:
    oa_dir = tmp_path / "oa"
    scaffold_project(template="openai", out_dir=oa_dir)
    res_oa = run_doctor(config_path=oa_dir / "agent-eval.yaml", env={})
    assert res_oa["ok"] is False
    assert any(c["status"] == "FAIL" and "LLM_MODEL" in c["detail"] for c in res_oa["checks"])

    # judge.mode == "auto" -> WARN; judge.mode == "hybrid" -> FAIL
    ds = tmp_path / "c.jsonl"
    ds.write_text('{"seq":1,"content":"hi"}\n', encoding="utf-8")
    for mode, expected_status in (("auto", "WARN"), ("hybrid", "FAIL")):
        cfg_p = tmp_path / f"judge_{mode}.yaml"
        cfg_p.write_text(
            "version: 1\n"
            "target:\n"
            "  adapter: mock\n"
            f"dataset: {ds.as_posix()}\n"
            "judge:\n"
            f"  mode: {mode}\n"
            '  model: "${JUDGE_MODEL}"\n',
            encoding="utf-8",
        )
        res_j = run_doctor(config_path=cfg_p, env={})
        assert any(
            c["status"] == expected_status and "JUDGE_MODEL" in c["detail"]
            for c in res_j["checks"]
        ), f"mode={mode} checks={res_j['checks']}"

    web_dir = tmp_path / "web"
    scaffold_project(template="web", out_dir=web_dir)
    res_web = run_doctor(config_path=web_dir / "agent-eval.yaml", env={})
    assert res_web["ok"] is False
    assert any(
        c["status"] == "FAIL" and "your-agent.example.com" in c["detail"]
        for c in res_web["checks"]
    )
    res_web_allow = run_doctor(config_path=web_dir / "agent-eval.yaml", env={}, allow_placeholders=True)
    assert res_web_allow["ok"] is True
    assert any(
        c["status"] == "WARN" and "your-agent.example.com" in c["detail"]
        for c in res_web_allow["checks"]
    )
