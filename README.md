# Agent Eval Studio

**Black-box Web AI Agent Evaluation, Golden-Set Calibration & Multi-Model Benchmarking Studio**

[![CI](https://github.com/hatadong84-design/agent-eval-studio/actions/workflows/ci.yml/badge.svg)](https://github.com/hatadong84-design/agent-eval-studio/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Release](https://img.shields.io/badge/release-v0.4.0-green.svg)](./CHANGELOG.md)
[![Live Demo](https://img.shields.io/badge/Live%20Demo-GitHub%20Pages-2563eb.svg)](https://hatadong84-design.github.io/agent-eval-studio/)

[English](./README.md) · [简体中文](./README_CN.md) · [Interactive Studio](https://hatadong84-design.github.io/agent-eval-studio/) · [Architecture](./ARCHITECTURE.md) · [Changelog](./CHANGELOG.md) · [Contributing](./CONTRIBUTING.md) · [Security](./SECURITY.md)

![Agent Eval Studio Offline Report Preview](./docs/assets/eval-report.png)

> **Live Zero-CDN Artifacts**:
> - [Playwright Real Black-Box Report (`docs/production-report-demo.html`)](https://hatadong84-design.github.io/agent-eval-studio/production-report-demo.html) — 8 inline real Chromium screenshots, SSE trace, Q4 write readback/restore.
> - [3-Strategy Golden Calibration Benchmark (`docs/benchmark-live.html`)](https://hatadong84-design.github.io/agent-eval-studio/benchmark-live.html) — Real API (`rule` vs `llm` vs `hybrid` on 24 stratified cases).
> - [Interactive Showcase (`docs/index.html`)](https://hatadong84-design.github.io/agent-eval-studio/) — `vs Promptfoo / Langfuse / DeepEval` workbench.

### Measured Hybrid Judging Benchmark (Real API · 24-Case Golden Set)

Measured on `datasets/agent-eval-benchmark-24.jsonl` (target: `deepseek-ai/DeepSeek-V4.1-Flash`, judge: `deepseek-ai/DeepSeek-V3`, `2026-12-22 05:17 UTC`).

| Strategy | Accuracy (Wilson 95% CI) | Cohen's κ | FNR | Tokens | Latency | LLM Calls |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: |
| `rule` (YAML Assertions) | 75.0% `[55.1%, 88.0%]` | `0.52` | 22.2% (4/18) | `0` | `0.02s` | `0 / 24` |
| `llm` (Pure LLM-as-a-Judge) | 100.0% `[86.2%, 100.0%]` | `1.00` | 0.0% (0/18) | `6,331` | `55.43s` | `24 / 24` |
| **`hybrid` (Rule → LLM)** | **100.0%** `[86.2%, 100.0%]` | **`1.00`** | **0.0%** (0/18) | **`4,886` (-22.8%)** | **`36.89s` (-33.4%)** | **`16 / 24`** |

---

## Why Agent Eval Studio?

Most LLM evaluation tools assume you own the backend SDK or prompt pipeline. **Agent Eval Studio** is built for real-world **black-box Web AI Agents** (and OpenAI-compatible HTTP/SSE APIs) where you need end-to-end quality gates, traceable root-cause diagnostics, and safe write-operation verification.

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
npm test                                               # Node unit tests (84 cases)
python -m pytest runner/tests/test_runner_core.py -v   # Python runner tests (11 cases)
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
- [ ] `v0.3.1` — Publish real multi-model benchmark & Golden-Set Cohen's Kappa numbers.
- [ ] `v0.4.0` — Full English UI i18n and additional community Web Agent adapters.

---

## License

Released under the [MIT License](./LICENSE).
