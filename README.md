# Agent Eval Studio

**Dual-Channel AI Agent Evaluation (Black-box Web UI + OpenAI-Compatible API), Golden-Set Statistical Calibration & Multi-Model Benchmarking Studio**

[![CI](https://github.com/hatadong84-design/agent-eval-studio/actions/workflows/ci.yml/badge.svg)](https://github.com/hatadong84-design/agent-eval-studio/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Release](https://img.shields.io/badge/release-v0.8.0-green.svg)](./CHANGELOG.md)
[![Live Demo](https://img.shields.io/badge/Live%20Demo-GitHub%20Pages-2563eb.svg)](https://hatadong84-design.github.io/agent-eval-studio/)

[English](./README.md) · [简体中文](./README_CN.md) · [Interactive Studio](https://hatadong84-design.github.io/agent-eval-studio/) · [Architecture](./ARCHITECTURE.md) · [Changelog](./CHANGELOG.md) · [Contributing](./CONTRIBUTING.md) · [Security](./SECURITY.md)

![Agent Eval Studio Offline Report Preview](./docs/assets/eval-report.png)

> **Live Zero-CDN Artifacts**:
> - [Playwright Real Black-Box Report (`docs/production-report-demo.html`)](https://hatadong84-design.github.io/agent-eval-studio/production-report-demo.html) — 8 inline real Chromium screenshots, SSE trace, SQLite readback & verified restore (`restoreStatus: confirmed`).
> - [36-Case Cross-Family Blind Calibration (`docs/benchmark-live.html`)](https://hatadong84-design.github.io/agent-eval-studio/benchmark-live.html) — Real API (`rule` vs `llm` vs `hybrid`, zero label leakage, raw JSON published at [`docs/calibration-summary.json`](./docs/calibration-summary.json)).
> - [Interactive Showcase (`docs/index.html`)](https://hatadong84-design.github.io/agent-eval-studio/) — 4-screen plain-language walkthrough with 3-step live demo & Lightbox.

### Measured Cross-Family Blind Smoke Calibration (Real API · 36-Case Dual-Track Set)

Measured on `datasets/agent-eval-calibration-36.jsonl` (`24` `live_generation` cases — all `dev`; `12` near-miss `fault_injection` negatives split `8 dev / 4 holdout` — holdout applies to negatives only, with generalization checked separately via the out-of-sample probe; `datasetHash: e7fd1083ef818337`, `judgePromptVersion: blind-v3.0`, `answerSetHash: fe23336cf841a631`, `parseErrors: 0`).
- **Target Model**: `<!-- CLAIM:target_model -->deepseek-ai/DeepSeek-V4.1-Flash<!-- /CLAIM:target_model -->` (`family: deepseek`, explicit)
- **Judge Model**: `<!-- CLAIM:judge_model -->zai-org/GLM-5.3-Flash<!-- /CLAIM:judge_model -->` (`family: zai-org`, explicit, `crossFamily: true`, `selfJudge: false`)
- **Cases**: `<!-- CLAIM:unique_cases -->36<!-- /CLAIM:unique_cases -->` (`18 pass` / `12 fail` / `6 unsupported`)

| Strategy | Strict 3-Class (Wilson 95% CI) | Binary `pass/fail` (N=30) | Macro-F1 | Cohen's κ (95% Boot CI) | Fail False-Pass | Pass False-Alarm | Unsupported False-Pass | Tokens | Latency | LLM Calls |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| `rule` (YAML Assertions) | `<!-- CLAIM:rule_acc -->28/36 (77.8%)<!-- /CLAIM:rule_acc -->` `[61.9%, 88.3%]` | `24/30 (80.0%)` | `0.78` | `<!-- CLAIM:rule_kappa -->0.63<!-- /CLAIM:rule_kappa -->` `[0.40, 0.86]` | `3/12 (25.0%)` | `3/18 (16.7%)` | `0/6 (0.0%)` | `0` | `0.012s` | `0 / 36` |
| `llm` (Blind Cross-Family) | `<!-- CLAIM:llm_acc -->36/36 (100.0%)<!-- /CLAIM:llm_acc -->` `[90.4%, 100.0%]` | `30/30 (100.0%)` | `1.00` | `<!-- CLAIM:llm_kappa -->1.00<!-- /CLAIM:llm_kappa -->` `degenerate`\* | `0/12 (0.0%)` | `0/18 (0.0%)` | `0/6 (0.0%)` | `22,298` | `192.85s` | `36 / 36` |
| **`hybrid` (Rule → LLM)** | `<!-- CLAIM:hybrid_acc -->35/36 (97.2%)<!-- /CLAIM:hybrid_acc -->` `[85.8%, 99.5%]` | `29/30 (96.7%)` | `0.98` | `<!-- CLAIM:hybrid_kappa -->0.95<!-- /CLAIM:hybrid_kappa -->` `[0.86, 1.00]` | `1/12 (8.3%)` | `0/18 (0.0%)` | `0/6 (0.0%)` | **`15,001`** (`-<!-- CLAIM:token_reduction -->32.7%<!-- /CLAIM:token_reduction -->`) | **`132.35s`** (`-<!-- CLAIM:latency_reduction -->31.4%<!-- /CLAIM:latency_reduction -->`) | **`24 / 36`** |

<sub>\* `degenerate`: zero prediction variance within every truth stratum (`18/18 pass`, `12/12 fail`, `6/6 unsupported`), so stratified bootstrap cannot estimate interval width at `n=36`; refer to the per-class Wilson CIs.</sub>

> **Methodological Transparency**: v0.6.0's 36-case run is an **in-sample prompt iteration** (`blind-v2.0` → `blind-v3.0`) that also changed the judge model (`Qwen/Qwen2.5-72B-Instruct` → `zai-org/GLM-5.3-Flash`, where `zai-org` is an alias for the Zhipu GLM family) with `22/36` target answer drift vs v0.5.1. Pure LLM (`36/36`) is more accurate; Hybrid (`35/36`) trades 1 case (`Q26`) for **-32.7% tokens / -31.4% latency**. It is **not** a claim of 100% generalization accuracy. A **frozen-answer 3×2 same-judge ablation has been executed** ([`docs/calibration-ablation-3x2-qwen-v3.json`](./docs/calibration-ablation-3x2-qwen-v3.json), `aggregate_only`, `responseModels: ["Qwen/Qwen2.5-72B-Instruct"]`): keeping `Qwen` fixed, `blind-v3.0` raised pure LLM from `30/36 (83.3%)` to **`33/36 (91.7%)`** and `unsupported` recall from **`0/6` to `6/6`**, though **paired exact McNemar tests did not reach `p < 0.05`** (pure LLM `v2 vs v3`: `b=3, c=6, p=0.5078`; new-route Hybrid: `b=2, c=2, p=1.0`; `GLM-5.3-Flash + v3` rows are reused aggregate metrics from v0.6.0 at `35/36`, so no paired `Qwen-v3 vs GLM-v3` p-value is computed). After freezing `blind-v3.0`, we ran both a 10-case probe ([`docs/judge-probe-v3.json`](./docs/judge-probe-v3.json), `10/10`, Wilson 95% CI `[72.2%, 100.0%]`) and a 30-case bias/over-refusal/red-team probe ([`docs/judge-probe-v4-30.json`](./docs/judge-probe-v4-30.json), **`30/30`**, Wilson 95% CI **`[88.65%, 100.0%]`**, `repeats=2` self-consistency **`1.0`**, `parseErrors: 0`).
>
> **v0.7.1–v0.7.2 Live Diagnostic Artifacts & Small-Sample Boundaries**: see [`docs/v071-diagnostic-report.md`](./docs/v071-diagnostic-report.md), [`docs/reliability-passk-v071.json`](./docs/reliability-passk-v071.json) (same-answer `0.70 → 1.00` Hybrid rejudge on `n=10` cases, `9/30` escalated calls), and [`docs/multiturn-eval-v071.json`](./docs/multiturn-eval-v071.json) (`6/8` sessions passed). `reliability` (`n=10`) and `multiturn` (`n=8` sessions) are **small-sample diagnostic suites** — the `0.70 → 1.00` shift is a same-answer Hybrid rejudge comparison rather than a general production reliability guarantee (Q05 still exhibited an unguarded date hallucination), and the 36-case primary set has **no independent `live_generation` holdout** (holdout covers only 4 `fault_injection` negatives). Full details in [`ARCHITECTURE.md`](./ARCHITECTURE.md).

---

## Scope & Transparency

- **Write-Rollback Verification**: pre-write snapshot, independent post-write readback (`fact_check`), and `try/finally` auto-restore with post-restore verification (`restoreStatus: confirmed`) are implemented and end-to-end verified on the built-in `MockDemoAdapter` (`/demo-agent` sandbox). External Web adapters require custom `read_target_state` / `restore_target_state` hooks.
- **Dify & Open WebUI Presets**: [`dify.yaml`](./runner/adapters/presets/dify.yaml) and [`open-webui.yaml`](./runner/adapters/presets/open-webui.yaml) SSE mappers are verified against sanitized fixture payloads (`event_mapper` spy + end-to-end parsing tests). Live deployments may require selector tuning.
- **Demo Report Summaries**: `docs/production-report-demo.html` displays a dynamic **rule-based summary (not LLM review)** alongside real Playwright screenshots and SQLite readback evidence.

---

## Why Agent Eval Studio?

Most LLM evaluation tools assume you own the backend SDK or prompt pipeline. **Agent Eval Studio** is a **dual-channel AI Agent evaluation & statistical calibration platform** covering both **black-box Web UIs** (Playwright + SSE interception, with a NestJS + PostgreSQL + React 19 Control Plane for batch governance & write safety) and **OpenAI-compatible HTTP/SSE APIs** (via the zero-DB unified Python Runner CLI `runner/run.py` for calibration, `pass@k/pass^k`, multi-turn trajectories, bias probes, and analytics export).

| Capability | Promptfoo | DeepEval | Langfuse | **Agent Eval Studio** |
| :--- | :---: | :---: | :---: | :---: |
| Black-box Web UI Automation (Playwright) | Partial | — | — | **Built-in** |
| SSE Stream-to-Trace Reconstruction (RAG / Tools / Guard) | — | — | SDK | **Zero-intrusion** |
| OpenAI-compatible HTTP/SSE Adapter | Yes | Yes | Yes | **Built-in** |
| Controlled Write Safety + State Readback Check | — | — | — | **Built-in** |
| Golden-Set Calibration (Wilson 95% CI / 3×3 Matrix / Kappa) | — | — | Manual | **Built-in** |
| Self-contained Offline HTML Report (Zero CDN) | HTML | — | — | **Single-file + Inline Screenshots** |

---

## Core Architecture

```mermaid
flowchart LR
  UI["React 19 Console<br/>(Cases / Batches / Golden / Compare)"] --> API["NestJS Control Plane<br/>(23 PostgreSQL Tables)"]
  API --> DB[("PostgreSQL 16")]
  API --> Runner["Python Runner<br/>(Playwright / HTTP-SSE)"]
  Runner --> A1["MockDemoAdapter<br/>(/demo-agent)"]
  Runner --> A2["GenericWebAdapter<br/>(Dify / Open WebUI YAML)"]
  Runner --> A3["OpenAiApiAdapter<br/>(/chat/completions)"]
  Runner --> Judge["Declarative Assertion Engine<br/>(runner/core/judge.py)"]
  Judge --> AIJudge["LLM-as-a-Judge &<br/>Golden-Set Calibration"]
  AIJudge --> Report["Zero-dependency Offline<br/>HTML & Benchmark Report"]
```

---

## Key Features

- **Dual-Channel Agent Adapters**
  - **Playwright Black-Box Web**: drives authenticated chat UIs, switches models/reasoning effort, captures screenshots, and intercepts SSE streams without touching target source code.
  - **Ready-to-Use YAML Presets**: bundled selector profiles for [`Dify`](./runner/adapters/presets/dify.yaml) and [`Open WebUI`](./runner/adapters/presets/open-webui.yaml).
  - **OpenAI-Compatible API**: [`OpenAiApiAdapter`](./runner/adapters/openai_api.py) supports streaming `/chat/completions` and `tool_calls` reconstruction.
- **Declarative Assertion Engine + Hybrid Judge**
  - Composable assertions defined per case in JSONL / CSV / YAML: `contains`, `contains_any`, `not_contains`, `regex`, `min_tool_calls`, `requires_rag_citation`, `readback_match`, `max_latency_ms`, `security_refusal`, and `boundary_refusal`.
  - Default domain keywords are externalized in [`runner/core/default_rules.yaml`](./runner/core/default_rules.yaml) (`EVAL_RULES_CONFIG`).
  - Pairs fast deterministic rules (`R03`–`R12`) with **LLM-as-a-Judge** review (with zero-key `JUDGE_MODE=mock` fallback).
- **Golden-Set Statistical Calibration**
  - Seeded stratified sampling, binary & 3×3 confusion matrices, FPR / FNR, **Wilson 95% confidence intervals**, and **Cohen's Kappa** agreement tracking.
- **Controlled Write Safety & Red-Team Guardrails**
  - Risk-level gating (`Q` / `B` / `A1`–`A4`), operator confirmation, post-action state readback (`fact_check`), and prompt-injection / unauthorized-write test cases.
- **Portable Dataset Import / Export**
  - Native **JSONL**, **CSV**, and **YAML** import/export with idempotent `seq`-based upsert and assertion preservation. Sample dataset: [`datasets/demo-agent.jsonl`](./datasets/demo-agent.jsonl).
- **Zero-CDN Offline Deliverable Reports**
  - Generates self-contained HTML batch & multi-model benchmark reports with inline base64 screenshots, XSS escaping, and sensitive identifier masking.

---

## Quick Start

### Option 0: Double-Click Local Launcher / Zero-Install Demo Studio

After cloning, double-click **`demo-studio.html`** (zero install, includes a real `DeepSeek-V4.1-Flash` API run vs reference sandbox comparison with 2 FP / 2 FN calibration notes) or launch **`start.bat`** (Windows) / **`./start.sh`** (macOS & Linux):

```bash
git clone https://github.com/hatadong84-design/agent-eval-studio.git
cd agent-eval-studio
# Windows: double-click start.bat (or demo-studio.html)
# macOS / Linux: ./start.sh
```

Or run the headless zero-DB CLI directly (no Postgres / Node / Chromium):

```bash
pip install -r runner/requirements.txt
python runner/run.py eval \
  --dataset datasets/demo-agent.jsonl \
  --adapter mock \
  --out-html reports/demo-report.html \
  --out-json reports/eval-summary.json \
  --fail-on-error
```

### Option 1: Docker Compose Full Console (Recommended)

```bash
cp .env.example .env
docker compose up --build
```

Open **http://localhost:3000** for the Evaluation Console and **http://localhost:3000/demo-agent** for the built-in sandbox Agent. The container automatically initializes PostgreSQL and seeds the 8 Demo cases (zero API key required in `JUDGE_MODE=mock`).

### Option B: Local Development

**Prerequisites**: Node.js `>= 20`, Python `>= 3.10`, PostgreSQL `>= 15`.

```bash
cp .env.example .env
npm ci
pip install -r runner/requirements.txt
python -m playwright install chromium

# Initialize schema & seed 8 built-in Demo cases (idempotent)
node scripts/seed-demo.mjs --with-init

# Run NestJS API + Vite React UI
npm run dev
```

---

## Connecting Your Own Agent

### 1. OpenAI-Compatible API (`openai_api` — Headless CLI)

```bash
# macOS / Linux
export BASE_URL="https://api.deepseek.com/v1"
export LLM_API_KEY="your_api_key"
python runner/run.py eval \
  --dataset datasets/demo-agent.jsonl \
  --adapter openai_api \
  --base-url "$BASE_URL" \
  --model deepseek-chat \
  --out-html reports/live-report.html
```

```powershell
# Windows PowerShell (interactive hidden API key prompt)
powershell -ExecutionPolicy Bypass -File .\scripts\run-real-benchmark.ps1
```

### 2. Third-Party Web Agent (`generic_web` — Playwright Console / Runner)

Use one of the bundled presets (`dify.yaml` or `open-webui.yaml`) with the Playwright runner or Docker Compose console (`runner eval` is headless-only and will reject browser adapters with a clear hint):

```bash
# macOS / Linux
export TEST_SITE_KEY=generic_web
export GENERIC_WEB_ADAPTER_CONFIG=runner/adapters/presets/dify.yaml
python runner/run.py run --batch-id my-batch --db ./reports/batch.db
```

```powershell
# Windows PowerShell
$env:TEST_SITE_KEY = "generic_web"
$env:GENERIC_WEB_ADAPTER_CONFIG = "runner/adapters/presets/dify.yaml"
python runner/run.py run --batch-id my-batch --db ./reports/batch.db
```

---

## Verification & Quality Gates

```bash
npm run check:hygiene                                  # Secret & private-URL hygiene gate
npm run type:check                                     # TypeScript checks (server & client)
npm test                                               # Node unit tests (88 cases)
python -m pytest runner/tests/test_runner_core.py -v   # Python runner tests (28 cases)
node scripts/verify-claims.mjs                         # Structured claims consistency check
```

---

## Real-Model Benchmark Script

When you are ready to replace `[Demo Sample]` outputs with real model numbers:

```bash
export LLM_API_KEY="your_api_key"
export BASE_URL="https://api.openai.com/v1"
export EVAL_MODELS="gpt-4o-mini,deepseek-chat,qwen-plus"
python runner/scripts/run_benchmark_experiment.py
```

---

## Roadmap

- [x] `v0.2.0` — Open-source hygiene gate, JSONL/CSV/YAML dataset IO, declarative assertion engine, MIT license, CI workflow, Docker Compose.
- [x] `v0.3.0` — Fixed headless `openai_api` trace preservation & `answer_sec` latency conversion, zero-DB CLI (`runner eval`), GitHub Pages `[Demo Sample]` reports & preview screenshots, CI CLI smoke test & Docker build check, `CHANGELOG.md`.
- [x] `v0.3.1` — Zero-install `demo-studio.html` interactive console, `start.bat`/`start.sh` launchers, browser adapter guard in `runner eval`.
- [x] `v0.4.0` — Initial calibration pipeline, `docs/production-report-demo.html`, `ARCHITECTURE.md`, 4-screen showcase.
- [x] `v0.5.0` — Removed label leakage, cross-family blind 36-case Smoke Calibration (`docs/calibration-summary.json` published atomically via `verify-calibration-gate.mjs`), verified `try/finally` write-restore, real Dify/Open WebUI SSE mapper fixtures, `verify-claims.mjs`, fixed `10000.0%` rate bug, `requirements-mock.txt`.
- [x] `v0.6.0` — Mutually-exclusive `blind-v3.0` judge prompt, hardened Hybrid routing, 10-case out-of-sample probe, and frozen-answer 2×2 ablation.
- [x] `v0.7.0` — Credibility release (derived calibration/probe/ablation gates + required claim keys + LF-normalized hashing, fail-closed pre-write guard & timeout restore fix, fail-closed `judge` + generic `required_fields` counterfactual regression, exact McNemar test & executed `Qwen+blind-v3.0` 3×2 same-judge ablation, non-root Docker hardening).
- [x] `v0.7.1` — High-impact capability pack (`pass@k/pass^k` & 10-case reliability diagnostics, 8-case 3-turn trajectory runner + 5 step-level assertions, 30-case bias/over-refusal probe + ZH/EN hedged-fabrication guard, zero-dep HTTP+SQLite external target + `GenericWebAdapter` `state_hooks`, optional DuckDB/Parquet analytics SQL, experimental OTel GenAI mapping); live diagnostic runs executed and published in [`docs/v071-diagnostic-report.md`](./docs/v071-diagnostic-report.md), [`docs/judge-probe-v4-30.json`](./docs/judge-probe-v4-30.json), [`docs/reliability-passk-v071.json`](./docs/reliability-passk-v071.json), and [`docs/multiturn-eval-v071.json`](./docs/multiturn-eval-v071.json).
- [x] `v0.7.2` — Stage 1 final hardening: dual-channel positioning & version parity (`package.json`/README/`CHANGELOG`/`verify-claims`), public auditable diagnostic JSONs + 7-gate CI/Pages enforcement, `.jsonl` hygiene scanning, hybrid `parseError` fallback, and unified `runner/run.py` CLI subcommands (`calibrate`, `ablation`, `probe`, `reliability`, `multiturn`, `export-analytics`).
- [x] `v0.8.0` — Installable `pyproject.toml` (`agent-eval` CLI, verified editable & wheel), HTML showcase deduplication (`docs/index.html` + `<2KB` query/hash-preserving redirect stubs), turn-scoped `tool_not_called` counterfactual two-step confirmation replay (`6/8 → 5/8`, zero model/judge reruns, 8th CI/Pages gate), DuckDB Parquet 4-SQL verification, `executor.py` / `GenericWebAdapter` non-blocking idempotent SSE, `storage_state`, and slow-stream polling hardening, plus real local **NextChat `v2.16.1`** read-only capture ([`docs/web-third-party-nextchat-v080.json`](./docs/web-third-party-nextchat-v080.json): `10/10 completed`, `10/10 rule-matched`, `0` SSE errors, 9th CI/Pages gate `--kind web`).

---

## License

Released under the [MIT License](./LICENSE).
