# Changelog

All notable changes to **Agent Eval Studio** are documented in this file.

## [0.4.0] - 2026-12-22

### Added
- **24-Case Stratified Golden Benchmark & 3-Strategy Calibration (`rule` / `llm` / `hybrid`)**:
  - Added `datasets/agent-eval-benchmark-24.jsonl` (6 balanced strata × 4 cases with `expectedVerdict`, declarative `assertions`, and `rubric`).
  - Added `runner/core/calibration.py` — 1:1 Python port of `golden-metrics.ts` (`wilson_ci_95`, `compute_matrix_3x3`, `compute_binary_metrics`, `compute_cohens_kappa`, `compare_judge_strategies`).
  - Added `runner/scripts/run_golden_calibration.py` and Windows launcher `scripts/run-golden-calibration.ps1` (hidden API-key input, never written to disk).
  - **Real API calibration results** (`deepseek-ai/DeepSeek-V4.1-Flash` evaluated by `deepseek-ai/DeepSeek-V3`, 24 cases):
    - `rule`: 75.0% accuracy (κ = `0.52`, FNR `22.2%`, 0 tokens, `0.02s`)
    - `llm`: 100.0% accuracy (κ = `1.00`, FNR `0.0%`, `6,331` tokens, `55.43s`, `24/24` calls)
    - `hybrid`: **100.0% accuracy (κ = `1.00`, FNR `0.0%`)** with **`4,886` tokens (-22.8%)**, **`36.89s` (-33.4%)**, **`16/24` LLM calls**
- **Native Zero-DB Production Report Demos**:
  - Added `scripts/run-blackbox-demo-report.mjs` driving real Playwright Chromium against `/demo-agent` and feeding native `buildReportHtml()` → `docs/production-report-demo.html` (8 inline base64 PNG screenshots, zero external CDN).
  - Added `scripts/render-benchmark-report.mjs` rendering `reports/calibration/calibration-summary.json` through native `buildBenchmarkReportHtml()` → `docs/benchmark-live.html`.
- **Architecture & Trade-offs Document (`ARCHITECTURE.md`)**: documents 5 key engineering trade-offs with Mermaid diagram and measured calibration benchmarks.
- **Redesigned Interactive Showcase (`demo-studio.html` & `docs/index.html`)**: single-line Hero with `vs Promptfoo / Langfuse / DeepEval` differentiator pills, 4-panel interactive workbench, comparison table, and 3-choice dark quickstart cards.
- **CLI UX Upgrade (`runner/run.py eval`)**: prints concise human-readable summary by default, with `--json` for raw JSON and `--open` to open HTML reports.

## [0.3.1] - 2026-12-22

### Added
- **Zero-Install Local Interactive Demo Studio (`demo-studio.html` & `docs/demo-studio.html`)**: 3-in-1 offline HTML console comparing a real API run (`deepseek-ai/DeepSeek-V4.1-Flash`, 4/8 passed, median 2.50s / P90 25.07s) against the reference sandbox target, highlighting 2 real false positives (`Q1`/`Q4`) and 2 real false negatives (`Q6`/`Q7`) to illustrate why hybrid judging + Golden-set calibration matter.
- **One-Click Local Launchers (`start.bat` / `start.sh`)**: interactive menu to open `demo-studio.html`, run mock CLI evaluation, run real multi-model benchmarks with hidden API key input, or launch Docker Compose.
- **Windows Real-Model Benchmark Launcher (`scripts/run-real-benchmark.ps1`)**: provider presets (SiliconFlow, DeepSeek, Qwen, OpenAI, custom) with `Read-Host -AsSecureString` key handling.

### Fixed
- **`runner eval` browser adapter guard**: `runner/core/quick_eval.py` now raises a clear actionable error when passed a Playwright browser adapter (e.g. `generic_web`) instead of crashing with `AttributeError: 'NoneType' object has no attribute 'locator'`.
- **Cross-platform README commands**: documented both Bash (`export`) and Windows PowerShell (`$env:`) instructions with exact runnable commands.
- **Python SyntaxWarning**: escaped backslash in `scripts/build-demo-studio.py`.

## [0.3.0] - 2026-12-21

### Added
- **Zero-Database Lightweight CLI (`runner eval`)**: run evaluation datasets (`.jsonl` / `.yaml` / `.yml`) with `mock`, `openai_api`, or `generic_web` adapters and emit self-contained zero-CDN HTML reports and CI gate JSON summaries (`--fail-on-error`).
- **GitHub Pages Live Demo Site**: added `docs/index.html`, `docs/demo-report.html` (generated via `runner eval --adapter mock`), `docs/benchmark-demo.html` (`[Demo Sample]`), and 2x Retina preview screenshots in `docs/assets/`.
- **Real-Model Benchmark Helper**: added `runner/scripts/run_benchmark_experiment.py` for running multi-model comparisons when `LLM_API_KEY` is provided.
- **CI/CD Enhancements**: added `cli-smoke-test` and `docker-build` jobs in `.github/workflows/ci.yml`, plus `.github/workflows/pages.yml` for automated GitHub Pages deployment.

### Fixed
- **Headless `openai_api` execution**: `runner/core/executor.py` now bypasses Playwright when `adapter.requires_browser` is `False` and preserves `adapter.get_last_trace()` (`toolCalls` / `modelId`) in SQLite.
- **`max_latency_ms` assertion unit mismatch**: `runner/core/judge.py` now converts `runs.answer_sec` to milliseconds when `answer_ms` is absent.
- **`buildEnv` API mode & mirror neutrality**: `server/modules/test-bench/test-bench-python.service.ts` now skips browser login credential checks in `openai_api` mode, forwards `EVAL_RULES_CONFIG` / `GENERIC_WEB_ADAPTER_CONFIG` / `LLM_*`, and removes the hardcoded `cdn.npmmirror.com` default.

## [0.2.0] - 2026-12-21

### Added
- Initial open-source release with MIT license, `CONTRIBUTING.md`, `SECURITY.md`, GitHub Actions CI, `Dockerfile`, and `docker-compose.yml`.
- Universal JSONL / CSV / YAML dataset import/export replacing proprietary sync workflows.
- Composable declarative assertion engine (`runner/core/judge.py` + `runner/core/default_rules.yaml`).
- `OpenAiApiAdapter` and bundled `Dify` / `Open WebUI` YAML selector presets.
- Bilingual `README.md` and `README_CN.md`.
- Enhanced repository hygiene gate (`PRIVATE_COLLAB_URL` rule).
