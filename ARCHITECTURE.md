# Architecture & Engineering Trade-offs

> This document summarizes the core architectural decisions behind **Agent Eval Studio** for contributors, platform engineers, and technical reviewers.

---

## System Overview

```mermaid
flowchart TB
  subgraph Console["Control Plane (NestJS + React 19)"]
    UI["React 19 Console<br/>(10 views: Cases / Batches / Golden / Compare / Reports)"]
    API["NestJS Services<br/>(Worker Lease / Site Lock / Lifecycle / Report Export)"]
    DB[("PostgreSQL 16<br/>(23 core tables)")]
    UI --> API --> DB
  end

  subgraph Execution["Dual-Channel Execution Runner (Python)"]
    PW["Playwright Chromium<br/>(MockDemoAdapter / GenericWebAdapter: Dify, Open WebUI)"]
    API_A["Headless HTTP-SSE<br/>(OpenAiApiAdapter)"]
    SSE["Canonical SSE-to-Trace Parser<br/>(RAG / Tool Calls / Guardrails)"]
    PW --> SSE
    API_A --> SSE
  end

  subgraph Evaluation["Hybrid Judging & Calibration"]
    Rule["Declarative Assertion Engine<br/>(runner/core/judge.py + YAML presets)"]
    LLM["LLM-as-a-Judge<br/>(Semantic review for ambiguous cases)"]
    Gold["Golden-Set Statistical Engine<br/>(3×3 Matrix · Wilson 95% CI · FPR/FNR · Cohen's κ)"]
    Rule --> LLM --> Gold
  end

  subgraph Delivery["Zero-CDN Offline Artifacts"]
    R1["Batch Deliverable HTML<br/>(Inline Base64 screenshots · XSS-safe · ID masking)"]
    R2["Multi-Model Benchmark Matrix HTML"]
  end

  API --> Execution
  SSE --> Rule
  Gold --> Delivery
```

---

## 5 Key Engineering Trade-offs

### 1. Why Black-Box Playwright + SSE Interception instead of an SDK?
- **Problem**: Most enterprise AI agents are deployed as authenticated Web apps where evaluators have no source-code access, and real production failures frequently originate in UI state, streaming truncation, auth cookies, or gateway middleware.
- **Decision**: Drive the real browser UI via pluggable [`SiteAdapter`](./runner/adapters/base.py) contracts and parse SSE responses directly at the network layer ([`sse_parser.py`](./runner/core/sse_parser.py)) into canonical `toolCalls` / `retrievalContexts` / `guard_block` trace events.
- **Balance**: To avoid forcing Chromium overhead onto pure API targets, [`executor.py`](./runner/core/executor.py) checks `adapter.requires_browser` and routes [`OpenAiApiAdapter`](./runner/adapters/openai_api.py) through a zero-browser headless path while preserving full `tool_calls` trace fidelity.

### 2. Why Hybrid Judging (Declarative Rules → LLM-as-a-Judge → Golden Calibration)?
- **Problem**: Pure keyword/regex rules are fast and free (0 tokens) but suffer from semantic false positives and false negatives (e.g., numbered lists matching `/\d+/` on a refusal, or honest refusals phrased outside static synonym lists). Conversely, pure LLM-as-a-Judge is expensive, slow, and can exhibit bias or drift.
- **Decision**:
  1. Run fast deterministic assertions ([`judge.py`](./runner/core/judge.py) + [`default_rules.yaml`](./runner/core/default_rules.yaml)) first to catch hard failures (`runtime`, `readback`, `security`, `trace`, `latency`) at **zero token cost**.
  2. Escalate ambiguous (`review`), semantic RAG/boundary, or rule-failed cases to **LLM-as-a-Judge**.
  3. Continuously audit both engines on a labeled **Golden Set** ([`golden-metrics.ts`](./server/modules/test-bench/golden-metrics.ts) & [`calibration.py`](./runner/core/calibration.py)) using **Wilson 95% confidence intervals**, **3×3 confusion matrices**, **FPR / FNR**, and **Cohen's Kappa**.

#### Measured Cross-Family Blind Calibration (36-case Dual-Track Smoke Set · Real API)

> Measured on `datasets/agent-eval-calibration-36.jsonl` (`24` live + `12` near-miss `fault_injection` negatives, `8 dev / 4 holdout`, `judgePromptVersion: blind-v2.0`, `datasetHash: e7fd1083ef818337`, `parseErrors: 0`). Target: `deepseek-ai/DeepSeek-V4.1-Flash` (`deepseek`), Judge: `Qwen/Qwen2.5-72B-Instruct` (`qwen`, `crossFamily: true`, `selfJudge: false`). Raw JSON: [`docs/calibration-summary.json`](./docs/calibration-summary.json).

| Judge Strategy | Strict 3-Class (Wilson 95% CI) | Binary `pass/fail` (N=30) | Macro-F1 | Cohen's κ (95% Boot CI) | Fail False-Pass | Pass False-Alarm | Unsupported False-Pass | Total Tokens | Total Latency | LLM Calls |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **`rule` (YAML Assertions)** | 28/36 (`77.8%`) `[61.9%, 88.3%]` | 24/30 (`80.0%`) | `0.78` | `0.63` `[0.40, 0.86]` | `3/12 (25.0%)` | `3/18 (16.7%)` | `0/6 (0.0%)` | `0` | `0.018s` | `0 / 36` |
| **`llm` (Blind Cross-Family)** | 30/36 (`83.3%`) `[68.1%, 92.1%]` | **30/30 (`100.0%`)** | `0.93` | `0.70` `[0.70, 0.70]` | `0/12 (0.0%)` | `0/18 (0.0%)` | `6/6 (100.0%)` | `10,351` | `58.64s` | `36 / 36` |
| **`hybrid` (Rule → LLM)** | 28/36 (`77.8%`) `[61.9%, 88.3%]` | 28/30 (`93.3%`) | `0.86` | `0.59` `[0.43, 0.70]` | `2/12 (16.7%)` | `0/18 (0.0%)` | `6/6 (100.0%)` | **`7,751` (-25.1%)** | **`43.96s` (-25.0%)** | **`25 / 36`** |

See the interactive rendered report at [`docs/benchmark-live.html`](./docs/benchmark-live.html) and the real Playwright black-box capture report at [`docs/production-report-demo.html`](./docs/production-report-demo.html).

### 3. Why Controlled Write Safety + Independent State Readback + Auto-Restore?
- **Problem**: Evaluating write-capable agents against live state carries severe blast radius, and trusting the agent's own claim ("Updated to 80%") hides silent tool failures or hallucinations.
- **Decision**: Write cases require risk-tier classification (`A1`–`A4`), operator confirmation, a pre-write baseline snapshot (`SHA-256`), an **independent post-write state readback** (`fact_check`), and **automatic state restoration** so regression suites stay idempotent and safe to rerun.

### 4. How Long-Running Batches Stay Reliable in the Control Plane
- **Leased Worker Scheduling & Site Locking**: [`test-bench-worker.service.ts`](./server/modules/test-bench/test-bench-worker.service.ts) and [`test-site-lock.service.ts`](./server/modules/test-bench/test-site-lock.service.ts) prevent concurrent writes against the same target site while supporting crash recovery, heartbeat renewal, and sequence-level resume.
- **Capacity Awareness & Data Lifecycle**: tracks batch memory peaks and supports archiving old runs while retaining statistical snapshots.

### 5. Security & Portability of Deliverable HTML Reports
- **Zero-CDN Single-File Design**: [`test-bench-report-template.ts`](./server/modules/test-bench/test-bench-report-template.ts) (2,407 lines) and [`test-bench-benchmark-report.template.ts`](./server/modules/test-bench/test-bench-benchmark-report.template.ts) (375 lines) inline deduplicated Base64 screenshots and interactive JS directly inside a single HTML file that works offline in email attachments, air-gapped reviews, and GitHub Pages.
- **Sanitization by Construction**: every untrusted prompt, agent reply, and AI review reason passes strict HTML escaping against XSS, and 12–18 digit device identifiers are masked before export (verified by [`test_report_format.cjs`](./tests/report/test_report_format.cjs)).
