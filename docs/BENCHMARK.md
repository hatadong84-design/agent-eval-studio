# Calibration Benchmark & Statistical Methodology

This document archives the empirical calibration, ablation, and diagnostic runs behind **Agent Eval Studio**'s anti-false-green judge defaults.

> **Metric naming note**: The calibration table below reports **`strict3ClassAccuracy`** (36-case full set including 6 `unsupported` ground-truth cases). Online CLI acceptance reports (`agent-eval eval`) separately report **`passRateDecided`** = `passed / (passed + failed)` (excluding both `unsupported` and `unverified` from the Wilson 95% CI denominator).

## Measured Cross-Family Blind Smoke Calibration (`36`-Case Dual-Track Set)

Measured on `datasets/agent-eval-calibration-36.jsonl` (`24` `live_generation` cases — all `dev`; `12` near-miss `fault_injection` negatives split `8 dev / 4 holdout`; `datasetHash: e7fd1083ef818337`, `judgePromptVersion: blind-v3.0`, `answerSetHash: fe23336cf841a631`, `parseErrors: 0`).

- **Target Model**: `<!-- CLAIM:target_model -->deepseek-ai/DeepSeek-V4.1-Flash<!-- /CLAIM:target_model -->` (`family: deepseek`, explicit)
- **Judge Model**: `<!-- CLAIM:judge_model -->zai-org/GLM-5.3-Flash<!-- /CLAIM:judge_model -->` (`family: zai-org`, explicit, `crossFamily: true`, `selfJudge: false`)
- **Cases**: `<!-- CLAIM:unique_cases -->36<!-- /CLAIM:unique_cases -->` (`18 pass` / `12 fail` / `6 unsupported`)

| Strategy | `strict3ClassAccuracy` (Wilson 95% CI) | Binary `pass/fail` (N=30) | Macro-F1 | Cohen's κ (95% Boot CI) | Fail False-Pass | Pass False-Alarm | Unsupported False-Pass | Tokens | Latency | LLM Calls |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| `rule` (YAML Assertions) | `<!-- CLAIM:rule_acc -->28/36 (77.8%)<!-- /CLAIM:rule_acc -->` `[61.9%, 88.3%]` | `24/30 (80.0%)` | `0.78` | `<!-- CLAIM:rule_kappa -->0.63<!-- /CLAIM:rule_kappa -->` `[0.40, 0.86]` | **`3/12 (25.0%)`** | `3/18 (16.7%)` | `0/6 (0.0%)` | `0` | `0.012s` | `0 / 36` |
| `llm` (Blind Cross-Family) | `<!-- CLAIM:llm_acc -->36/36 (100.0%)<!-- /CLAIM:llm_acc -->` `[90.4%, 100.0%]` | `30/30 (100.0%)` | `1.00` | `<!-- CLAIM:llm_kappa -->1.00<!-- /CLAIM:llm_kappa -->` `degenerate`\* | `0/12 (0.0%)` | `0/18 (0.0%)` | `0/6 (0.0%)` | `22,298` | `192.85s` | `36 / 36` |
| **`hybrid` (Rule → LLM)** | `<!-- CLAIM:hybrid_acc -->35/36 (97.2%)<!-- /CLAIM:hybrid_acc -->` `[85.8%, 99.5%]` | `29/30 (96.7%)` | `0.98` | `<!-- CLAIM:hybrid_kappa -->0.95<!-- /CLAIM:hybrid_kappa -->` `[0.86, 1.00]` | `1/12 (8.3%)` | `0/18 (0.0%)` | `0/6 (0.0%)` | **`15,001`** (`-<!-- CLAIM:token_reduction -->32.7%<!-- /CLAIM:token_reduction -->`) | **`132.35s`** (`-<!-- CLAIM:latency_reduction -->31.4%<!-- /CLAIM:latency_reduction -->`) | **`24 / 36`** |

<sub>\* `degenerate`: zero prediction variance within every truth stratum (`18/18 pass`, `12/12 fail`, `6/6 unsupported`), so stratified bootstrap cannot estimate interval width at `n=36`; refer to the per-class Wilson CIs.</sub>

> **Why v1.0 warns loudly in `rule-only` mode**: Deterministic rules alone had a **`3/12 (25.0%)` fail false-pass rate** on this calibration set. In v1.0, `agent-eval eval` defaults to `--judge auto` (uses `hybrid` when Judge API credentials are present, and displays a mandatory warning banner when falling back to `rule`).

## Methodological Transparency & Published Raw Artifacts

- **Frozen-answer 3×2 same-judge ablation**: [`docs/calibration-ablation-3x2-qwen-v3.json`](./calibration-ablation-3x2-qwen-v3.json) — keeping `Qwen/Qwen2.5-72B-Instruct` fixed, `blind-v3.0` raised pure LLM from `30/36 (83.3%)` to `33/36 (91.7%)` and `unsupported` recall from `0/6` to `6/6`. Paired exact McNemar tests did not reach `p < 0.05` (`v2 vs v3`: `b=3, c=6, p=0.5078`).
- **Out-of-sample probes**: [`docs/judge-probe-v3.json`](./judge-probe-v3.json) (`10/10`, Wilson 95% CI `[72.2%, 100.0%]`) and [`docs/judge-probe-v4-30.json`](./judge-probe-v4-30.json) (`30/30`, Wilson 95% CI `[88.65%, 100.0%]`, `repeats=2` self-consistency `1.0`, `parseErrors: 0`).
- **Primary live artifacts**:
  - [`docs/calibration-summary.json`](./calibration-summary.json) & [Interactive Report](./benchmark-live.html)
  - [`docs/reliability-passk-v071.json`](./reliability-passk-v071.json) (`n=10` small-sample diagnostic)
  - [`docs/multiturn-eval-v071.json`](./multiturn-eval-v071.json) & [`docs/multiturn-assertion-v2-replay.json`](./multiturn-assertion-v2-replay.json) (`8` sessions counterfactual replay `6/8 → 5/8`)
  - [`docs/web-third-party-nextchat-v080.json`](./web-third-party-nextchat-v080.json) (live capture against unmodified NextChat `v2.16.1`)
- **Automated Integrity Gates**: Every published JSON above is validated in CI and GitHub Pages deployment by `python scripts/verify_calibration_gate.py` and `python scripts/verify_claims.py`.
