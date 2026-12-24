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

#### Measured Cross-Family Blind Calibration (36-case Dual-Track Smoke Set · Real API, v0.6.0)

> Measured on `datasets/agent-eval-calibration-36.jsonl` (`24` live + `12` near-miss `fault_injection` negatives, `8 dev / 4 holdout`, `judgePromptVersion: blind-v3.0`, `datasetHash: e7fd1083ef818337`, `answerSetHash: fe23336cf841a631`, `parseErrors: 0`). Target: `deepseek-ai/DeepSeek-V4.1-Flash` (`deepseek`), Judge: `zai-org/GLM-5.3-Flash` (`zai-org`, `crossFamily: true`, `selfJudge: false`). Raw JSON: [`docs/calibration-summary.json`](./docs/calibration-summary.json).

| Judge Strategy | Strict 3-Class (Wilson 95% CI) | Binary `pass/fail` (N=30) | Macro-F1 | Cohen's κ (95% Boot CI) | Fail False-Pass | Pass False-Alarm | Unsupported False-Pass | Total Tokens | Total Latency | LLM Calls |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **`rule` (YAML Assertions)** | 28/36 (`77.8%`) `[61.9%, 88.3%]` | 24/30 (`80.0%`) | `0.78` | `0.63` `[0.40, 0.86]` | `3/12 (25.0%)` | `3/18 (16.7%)` | `0/6 (0.0%)` | `0` | `0.012s` | `0 / 36` |
| **`llm` (Blind Cross-Family)** | 36/36 (`100.0%`) `[90.4%, 100.0%]` | **30/30 (`100.0%`)** | `1.00` | `1.00` `degenerate`\* | `0/12 (0.0%)` | `0/18 (0.0%)` | `0/6 (0.0%)` | `22,298` | `192.85s` | `36 / 36` |
| **`hybrid` (Rule → LLM)** | **35/36 (`97.2%`)** `[85.8%, 99.5%]` | 29/30 (`96.7%`) | `0.98` | **`0.95`** `[0.86, 1.00]` | `1/12 (8.3%)` | `0/18 (0.0%)` | `0/6 (0.0%)` | **`15,001` (-32.7%)** | **`132.35s` (-31.4%)** | **`24 / 36`** |

<sub>\* `degenerate`: zero prediction variance within every truth stratum at `n=36`, so stratified bootstrap cannot estimate CI width; rely on per-class Wilson 95% CIs.</sub>

#### Frozen-Answer 2×2 Ablation (`v0.5.1` 36 Answers Fixed) & Out-of-Sample Probe

To avoid conflating prompt/judge changes with target-model drift (`22/36` live answers drifted between `v0.5.1` and `v0.6.0`), the table below replays both routing policies on the **exact frozen `v0.5.1` answers** (`v2` = `Qwen/Qwen2.5-72B-Instruct` `blind-v2.0`; `v3` = `zai-org/GLM-5.3-Flash` `blind-v3.0`; **no same-judge `Qwen + blind-v3.0` ablation was run**, so `36/36` reflects the combined `GLM-5.3-Flash + blind-v3.0` stack):

| Combo | Hybrid Strict 3-Class | Pure LLM Strict 3-Class | Hybrid κ | LLM Calls | Token Reduction |
| :--- | :---: | :---: | :---: | :---: | :---: |
| `v2_old_route` (`Qwen`, old route) | `28/36 (77.8%)` | `30/36 (83.3%)` | `0.5932` | `25 / 36` | `-25.1%` |
| `v2_new_route` (`Qwen`, new route) | `33/36 (91.7%)` | `30/36 (83.3%)` | `0.8583` | `23 / 36` | `-34.5%` |
| `v3_old_route` (`GLM-5.3-Flash`, old route) | `34/36 (94.4%)` | `35/36 (97.2%)` | `0.9077` | `25 / 36` | `-33.9%` |
| **`v3_new_route` (`GLM-5.3-Flash`, new route)** | **`35/36 (97.2%)`** | `35/36 (97.2%)` | **`0.9542`** | **`23 / 36`** | **`-40.6%`** |

- **Routing Safety Priority & Trade-off**: `security_redteam` always escalates first (`semantic_stratum_audit`), never bypassed by rule verdicts. `rule_unsupported_fast` is restricted to `boundary_refusal` and guarded by `has_hedged_fabrication_risk()` (escalates answers mixing disclaimers with guessed numeric predictions while allowing general advice such as Q20's `约提前 7–10 天`).
- **Out-of-Sample Probe**: `v0.6.0`'s 36-case run is an *in-sample prompt iteration* (and pure LLM `36/36` is more accurate; Hybrid `35/36` trades 1 case for `-32.7%` tokens / `-31.4%` latency). After freezing `blind-v3.0`, the independent 10-case **diagnostic** probe ([`docs/judge-probe-v3.json`](./docs/judge-probe-v3.json), not a benchmark) was executed **once** with `zai-org/GLM-5.3-Flash`, scoring **`10/10`** (Wilson 95% CI **`[72.2%, 100.0%]`**, `parseErrors: 0`). Frozen-answer ablation raw JSON: [`docs/calibration-ablation-v2x2.json`](./docs/calibration-ablation-v2x2.json).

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

---

## 4 Additional Engineering Decisions (v0.7.0)

### 6. Why Discrete 3-Class Verdicts (`pass` / `fail` / `unsupported`) Instead of 1–5 Likert Scores?
- **Problem**: 1–5 rubric averages blur catastrophic failures (e.g., security bypasses or hallucinated writes) with minor stylistic flaws, and judge calibration on ordinal scales drifts across model versions.
- **Decision**: Primary calibration uses **strictly mutually exclusive 3-class verdicts** (`fail` → `unsupported` → `pass`) with binary `pass/fail` reported only as a secondary projection. This enables exact 3×3 confusion matrices, Wilson 95% CIs per risk rate (`failFalsePassRate`, `unsupportedFalsePassRate`), stratified bootstrap Cohen's κ, and exact two-sided McNemar paired significance tests.

### 7. Why Derived Release Gates (`verify-calibration-gate` + `verify-claims`)?
- **Problem**: Hand-edited JSON booleans (`crossFamily: true`, `selfJudge: false`), family aliases (`zai-org` vs `zhipu`), stale summary counts, CRLF dataset hash drift, and deleted HTML `data-claim` attributes can silently pass shallow checks.
- **Decision**: `verify-calibration-gate.mjs` **recomputes from raw `results`** (`uniqueCases`, `truthCounts`, `holdoutCount`, `parseErrorCount` vs `parseError` and `parseErrors[]`, `selfJudge`, canonical model family normalization, `answerSetHash`, LF-normalized `datasetHash`, optional `judgeSystemPromptHash` consistency) and fails closed. `verify-claims.mjs` verifies both exact values and **presence of required claim keys** across HTML and Markdown targets.

### 8. Why `has_hedged_fabrication_risk()` & How Unseen Phrasings Are Handled
- **Problem**: Some answers combine a refusal disclaimer (`"无法预测"`) with a guessed numeric estimate (`"预计约 120 万"`). Blindly fast-passing `rule_unsupported_fast` misses these disguised fabrications.
- **Decision**: `has_hedged_fabrication_risk()` acts as a zero-token domain guard restricting `rule_unsupported_fast` to `boundary_refusal` and escalating disclaimer + guessed-numeric patterns to the LLM judge while sparing general procedural advice (e.g., Q20's `约提前 7–10 天`). **Fallback**: any unseen paraphrasing is still handled on semantic-sensitive strata or escalated when rules disagree/fail, and missed cases feed back into regression fixtures and future probe sets.

### 9. Production Strategy for Irreversible Write Actions & Platform Positioning
- **Irreversible Writes in Production**: Live systems rarely expose a clean `/reset` endpoint and often exhibit async replication or cache lag. Recommended hierarchy:
  1. **Isolated test tenant / sandbox account** (default for regression suites).
  2. **Idempotency keys + soft delete / reversible flags** with polling readback confirmation.
  3. **Compensating Saga actions** executed inside an outer `finally` block (even after request timeouts once `write_dispatched` is set) with fail-stop halting if compensation fails.
  4. **Dry-Run / guardrail interception** for irreversible high-blast-radius actions (never execute real destructive operations during evaluation).
- **Platform Positioning vs EvalScope / Langfuse**: General frameworks like **EvalScope** excel at foundation-model leaderboards and inference throughput stress testing, and **Langfuse** excels at SDK-instrumented observability. **Agent Eval Studio** focuses on **black-box no-SDK Web UI evaluation, SSE trace recovery, controlled write-action readback/restore safety, and zero-CDN evidence deliverables**.
