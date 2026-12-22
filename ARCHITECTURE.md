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

#### Measured Calibration Benchmark (24-case Stratified Golden Set · Real API)

> Measured on `datasets/agent-eval-benchmark-24.jsonl` (target model: `deepseek-ai/DeepSeek-V4.1-Flash`, judge: `deepseek-ai/DeepSeek-V3`, recorded `2026-12-22 05:17 UTC`). Reproduce locally via `powershell -ExecutionPolicy Bypass -File .\scripts\run-golden-calibration.ps1`.

| Judge Strategy | Strict Accuracy (Wilson 95% CI) | Cohen's κ | FNR (Miss Rate) | Total Tokens | Total Latency | LLM Calls |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: |
| **`rule` (YAML Assertions)** | 75.0% `[55.1%, 88.0%]` | `0.52` | 22.2% (4/18) | `0` | `0.02s` | `0 / 24` |
| **`llm` (Pure LLM-as-a-Judge)** | 100.0% `[86.2%, 100.0%]` | `1.00` | 0.0% (0/18) | `6,331` | `55.43s` | `24 / 24` |
| **`hybrid` (Rule → LLM Escalation)** | **100.0%** `[86.2%, 100.0%]` | **`1.00`** | **0.0%** (0/18) | **`4,886` (-22.8%)** | **`36.89s` (-33.4%)** | **`16 / 24`** |

See the interactive rendered report at [`docs/benchmark-live.html`](./docs/benchmark-live.html) and the real Playwright black-box capture report at [`docs/production-report-demo.html`](./docs/production-report-demo.html).

### 3. Why Controlled Write Safety + Independent State Readback + Auto-Restore?
- **Problem**: Evaluating write-capable agents against live state carries severe blast radius, and trusting the agent's own claim ("Updated to 80%") hides silent tool failures or hallucinations.
- **Decision**: Write cases require risk-tier classification (`A1`–`A4`), operator confirmation, a pre-write baseline snapshot (`SHA-256`), an **independent post-write state readback** (`fact_check`), and **automatic state restoration** so regression suites stay idempotent and safe to rerun.

### 4. How Long-Running Batches Stay Reliable in the Control Plane
- **Leased Worker Scheduling & Site Locking**: [`test-bench-worker.service.ts`](./server/modules/test-bench/test-bench-worker.service.ts) and [`test-site-lock.service.ts`](./server/modules/test-bench/test-site-lock.service.ts) prevent concurrent writes against the same target site while supporting crash recovery, heartbeat renewal, and sequence-level resume.
- **Capacity Awareness & Data Lifecycle**: tracks batch memory peaks and supports archiving old runs while retaining statistical snapshots.

### 5. Security & Portability of Deliverable HTML Reports
- **Zero-CDN Single-File Design**: [`test-bench-report-template.ts`](./server/modules/test-bench/test-bench-report-template.ts) (2,519 lines) and [`test-bench-benchmark-report.template.ts`](./server/modules/test-bench/test-bench-benchmark-report.template.ts) inline deduplicated Base64 screenshots and interactive JS directly inside a single HTML file that works offline in email attachments, air-gapped reviews, and GitHub Pages.
- **Sanitization by Construction**: every untrusted prompt, agent reply, and AI review reason passes strict HTML escaping against XSS, and 12–18 digit device identifiers are masked before export (verified by [`test_report_format.cjs`](./tests/report/test_report_format.cjs)).
