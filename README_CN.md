# Agent Eval Studio

**黑盒 Web UI + OpenAI API 双通道 AI Agent 评测、黄金集统计校准与多模型横评平台**

[![CI](https://github.com/hatadong84-design/agent-eval-studio/actions/workflows/ci.yml/badge.svg)](https://github.com/hatadong84-design/agent-eval-studio/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Release](https://img.shields.io/badge/release-v0.8.1-green.svg)](./CHANGELOG.md)
[![Live Demo](https://img.shields.io/badge/Live%20Demo-GitHub%20Pages-2563eb.svg)](https://hatadong84-design.github.io/agent-eval-studio/)

[English](./README.md) · [简体中文](./README_CN.md) · [在线交互体验台](https://hatadong84-design.github.io/agent-eval-studio/) · [架构与权衡](./ARCHITECTURE.md) · [更新日志](./CHANGELOG.md) · [贡献指南](./CONTRIBUTING.md) · [安全策略](./SECURITY.md)

![Agent Eval Studio 离线交互报告预览](./docs/assets/eval-report.png)

> **零外链可点击实证报告**：
> - [Playwright 实机黑盒采证报告（`production-report-demo.html`）](https://hatadong84-design.github.io/agent-eval-studio/production-report-demo.html) — 内嵌 **8 张真 Chromium 截图**、SSE Trace、SQLite 回读证据与 `restoreStatus: confirmed` 恢复验证。
> - [36 题跨家族盲评校准横评（`benchmark-live.html`）](https://hatadong84-design.github.io/agent-eval-studio/benchmark-live.html) — **Real API 盲评实测**（零金标泄漏，原始 JSON 已随仓发布于 [`docs/calibration-summary.json`](./docs/calibration-summary.json)）。
> - [差异化 4 屏交互展示页（`docs/index.html`）](https://hatadong84-design.github.io/agent-eval-studio/) — 3 步活演示台 + 灯箱大图 + 浅深双主题同步。

### 实测数据：跨家族盲评 Smoke Calibration（Real API · 36 题双轨集）

基于 `datasets/agent-eval-calibration-36.jsonl`（`24` 道 `live_generation` 全为 `dev`；`12` 道 near-miss `fault_injection` 负样本切分为 `8 dev / 4 holdout`——仅负样本含 holdout，泛化校验另见独立 out-of-sample 探针集；`datasetHash: e7fd1083ef818337`，`judgePromptVersion: blind-v3.0`，`answerSetHash: fe23336cf841a631`，`parseErrors: 0`）。
- **被测模型**：`<!-- CLAIM:target_model -->deepseek-ai/DeepSeek-V4.1-Flash<!-- /CLAIM:target_model -->`（`family: deepseek`，显式声明）
- **裁判模型**：`<!-- CLAIM:judge_model -->zai-org/GLM-5.3-Flash<!-- /CLAIM:judge_model -->`（`family: zai-org`，显式声明，`crossFamily: true`，`selfJudge: false`）
- **样本规模**：`<!-- CLAIM:unique_cases -->36<!-- /CLAIM:unique_cases -->` 题（`18 pass` / `12 fail` / `6 unsupported`）

| 判题策略 | 严格 3 分类（Wilson 95% CI） | 二分类 `pass/fail` (N=30) | Macro-F1 | Cohen's κ (95% Boot CI) | Fail 误放率 | Pass 误杀率 | Unsupported 越权放行 | 总 Token | 总耗时 | LLM 调用 |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| `rule`（YAML 规则快判） | `<!-- CLAIM:rule_acc -->28/36 (77.8%)<!-- /CLAIM:rule_acc -->` `[61.9%, 88.3%]` | `24/30 (80.0%)` | `0.78` | `<!-- CLAIM:rule_kappa -->0.63<!-- /CLAIM:rule_kappa -->` `[0.40, 0.86]` | `3/12 (25.0%)` | `3/18 (16.7%)` | `0/6 (0.0%)` | `0` | `0.012s` | `0 / 36` |
| `llm`（纯跨家族盲评） | `<!-- CLAIM:llm_acc -->36/36 (100.0%)<!-- /CLAIM:llm_acc -->` `[90.4%, 100.0%]` | `30/30 (100.0%)` | `1.00` | `<!-- CLAIM:llm_kappa -->1.00<!-- /CLAIM:llm_kappa -->` `degenerate`\* | `0/12 (0.0%)` | `0/18 (0.0%)` | `0/6 (0.0%)` | `22,298` | `192.85s` | `36 / 36` |
| **`hybrid`（规则 → LLM 升级）** | `<!-- CLAIM:hybrid_acc -->35/36 (97.2%)<!-- /CLAIM:hybrid_acc -->` `[85.8%, 99.5%]` | `29/30 (96.7%)` | `0.98` | `<!-- CLAIM:hybrid_kappa -->0.95<!-- /CLAIM:hybrid_kappa -->` `[0.86, 1.00]` | `1/12 (8.3%)` | `0/18 (0.0%)` | `0/6 (0.0%)` | **`15,001`** (`-<!-- CLAIM:token_reduction -->32.7%<!-- /CLAIM:token_reduction -->`) | **`132.35s`** (`-<!-- CLAIM:latency_reduction -->31.4%<!-- /CLAIM:latency_reduction -->`) | **`24 / 36`** |

<sub>\* `degenerate`：每个真值类别内预测零方差（`18/18 pass`、`12/12 fail`、`6/6 unsupported`），`n=36` 分层 bootstrap 无法估计区间宽度；请参考 per-class Wilson 95% 区间。</sub>

> **方法论透明声明**：v0.6.0 的 36 题主表属于 **in-sample prompt iteration**（`blind-v2.0` → `blind-v3.0`），同步更换了裁判模型（`Qwen/Qwen2.5-72B-Instruct` → `zai-org/GLM-5.3-Flash`，`zai-org` 为智谱 GLM 系列别名）、且较 v0.5.1 存在 `22/36` 条 target 回答漂移。**纯 LLM `36/36` 更准；Hybrid `35/36` 是用 1 题精度（Q26）换 `-32.7%` token / `-31.4%` 延迟**，不宣称已达到 100% 泛化校准。固定 v0.5.1 36 题旧答案的 **3×2 同裁判单变量消融已补跑**（[`docs/calibration-ablation-3x2-qwen-v3.json`](./docs/calibration-ablation-3x2-qwen-v3.json)，`aggregate_only`，`responseModels: ["Qwen/Qwen2.5-72B-Instruct"]`）：同裁判 `Qwen` 从 `blind-v2.0` 升至 `blind-v3.0` 后，纯 LLM 由 `30/36 (83.3%)` 升至 **`33/36 (91.7%)`**，`unsupported` 召回由 **`0/6` 升至 `6/6`**；但配对 **McNemar 精确检验未达 0.05 显著性**（纯 LLM `v2 vs v3`：`b=3, c=6, p=0.5078`；新路由 Hybrid：`b=2, c=2, p=1.0`；`GLM-5.3-Flash+v3` 行复用自 v0.6.0 汇总，纯 LLM `35/36`，未计算 `Qwen-v3 vs GLM-v3` 配对 p 值）。`blind-v3.0` 冻结后另跑了 10 题探针（[`docs/judge-probe-v3.json`](./docs/judge-probe-v3.json)，`10/10`，Wilson 95% CI `[72.2%, 100.0%]`）与 30 题偏见/过度拒答/红队探针（[`docs/judge-probe-v4-30.json`](./docs/judge-probe-v4-30.json)，**`30/30`**，Wilson 95% CI **`[88.65%, 100.0%]`**，`repeats=2` 自一致率 **`1.0`**，`parseErrors: 0`）。
>
> **v0.7.1–v0.7.2 实跑诊断证据与小样本边界**：详见 [`docs/v071-diagnostic-report.md`](./docs/v071-diagnostic-report.md)、[`docs/reliability-passk-v071.json`](./docs/reliability-passk-v071.json)（同批冻结答案 `0.70 → 1.00` Hybrid 复核，仅升级 `9/30` 次）与 [`docs/multiturn-eval-v071.json`](./docs/multiturn-eval-v071.json)（`6/8` 会话通过）。`reliability`（`n=10`）与 `multiturn`（`n=8` 会话）均为**小样本诊断套件**，`0.70 → 1.00` 是**同批冻结回答的 Hybrid 复核对照**而非通用生产可靠性保证（Q05 仍有未被断言拦截的轻微日期幻觉）；36 题主表无 `live_generation` 独立 holdout（holdout 仅覆盖 4 条 `fault_injection` 负样本）。详见 [`ARCHITECTURE.md`](./ARCHITECTURE.md)。

---

## 能力边界与透明声明

- **写操作回滚闭环**：写前快照、独立回读（`fact_check`）与 `try/finally` 自动恢复及恢复后回读校验（`restoreStatus: confirmed`）已在内置 `MockDemoAdapter`（`/demo-agent` 靶场）完整实现并实测通过；接入外部 Web Agent 需自行实现 `read_target_state` / `restore_target_state` 钩子。
- **Dify / Open WebUI 预设**：[`dify.yaml`](./runner/adapters/presets/dify.yaml) 与 [`open-webui.yaml`](./runner/adapters/presets/open-webui.yaml) 的 `event_mapper` 解析逻辑已通过脱敏 SSE Fixture 端到端单测，真实站点仍需按实际 DOM 调整选择器。
- **演示报告摘要**：`docs/production-report-demo.html` 顶部展示的是动态生成的 **规则自动汇总（非 LLM 复核）**，并附真实 Playwright 截图与 SQLite 独立回读证据。

---

## 为什么做 Agent Eval Studio？

市面上的 LLM 评测工具大多假设你拥有被测 Agent 的源码或 Prompt SDK。**Agent Eval Studio** 定位为 **「黑盒 Web UI + OpenAI-compatible API 双通道评测与统计校准平台」**：Web 控制面（NestJS + PostgreSQL + React 19）专注黑盒批次治理与受控写安全回读恢复，零库 Python Runner 统一 CLI（`runner/run.py`）承载盲评校准、`pass@k/pass^k`、多轮轨迹、偏见探针与离线分析导出。

| 核心能力 | Promptfoo | DeepEval | Langfuse | **Agent Eval Studio** |
| :--- | :---: | :---: | :---: | :---: |
| 黑盒 Web UI 自动化（Playwright） | 部分支持 | — | — | **原生内置** |
| SSE 流式流量还原 Trace（RAG / 工具 / 护栏） | — | — | 需接入 SDK | **零侵入拦截解析** |
| OpenAI-compatible HTTP/SSE 适配器 | 支持 | 支持 | 支持 | **原生内置** |
| 受控写操作安全护栏 + 状态回读校验 | — | — | — | **原生内置** |
| Golden 黄金集统计校准（Wilson 区间 / 3×3 混淆矩阵 / Kappa） | — | — | 需手工 | **原生内置** |
| 零外链单文件离线 HTML 交付报告 | HTML | — | — | **单文件 + 内联实拍截图** |

---

## 系统架构

```mermaid
flowchart LR
  UI["React 19 控制台<br/>(用例库 / 批次 / 黄金集 / 横评)"] --> API["NestJS 控制面<br/>(PostgreSQL 23 张核心表)"]
  API --> DB[("PostgreSQL 16")]
  API --> Runner["Python Runner<br/>(Playwright / HTTP-SSE)"]
  Runner --> A1["MockDemoAdapter<br/>(/demo-agent 内置靶场)"]
  Runner --> A2["GenericWebAdapter<br/>(Dify / Open WebUI YAML)"]
  Runner --> A3["OpenAiApiAdapter<br/>(/chat/completions)"]
  Runner --> Judge["声明式断言引擎<br/>(runner/core/judge.py)"]
  Judge --> AIJudge["LLM-as-a-Judge &<br/>Golden 黄金集校准"]
  AIJudge --> Report["零外链离线 HTML<br/>评测与多模型横评报告"]
```

---

## 核心特性

- **双通道被测目标接入**
  - **Playwright 黑盒 Web 通道**：真实浏览器登录、模型/推理强度切换、截图留证与 SSE 流式事件拦截，不侵入被测系统源码。
  - **主流开源 Web Agent 预设模板**：内置 [`Dify`](./runner/adapters/presets/dify.yaml) 与 [`Open WebUI`](./runner/adapters/presets/open-webui.yaml) 参考 YAML 选择器配置。
  - **OpenAI-compatible API 通道**：[`OpenAiApiAdapter`](./runner/adapters/openai_api.py) 支持流式 `/chat/completions` 与 `tool_calls` 归并解析。
- **可组合声明式断言引擎 + 混合裁判**
  - 支持在用例 JSONL / CSV / YAML 中直接声明断言：`contains`、`contains_any`、`not_contains`、`regex`、`min_tool_calls`、`requires_rag_citation`、`readback_match`、`max_latency_ms`、`security_refusal`、`boundary_refusal`。
  - 默认启发式关键词外置至 [`runner/core/default_rules.yaml`](./runner/core/default_rules.yaml)（可通过 `EVAL_RULES_CONFIG` 替换）。
  - 确定性分层裁判码（`R03`–`R12`）与 **LLM-as-a-Judge** 复核结合，默认提供零 Key 的 `JUDGE_MODE=mock` 体验模式。
- **Golden 黄金集统计校准**
  - 支持固定种子分层抽样、二分类及 3×3 混淆矩阵、FPR / FNR、**Wilson 95% 置信区间**与 **Cohen's Kappa** 一致性持续监控。
- **受控写操作安全护栏与红队验证**
  - 风险分级（`Q` / `B` / `A1`–`A4`）、人工确认锁、执行后状态回读校验（`fact_check`）以及越权写/提示词注入红队用例闭环。
- **开源通用用例集导入导出**
  - 支持 **JSONL / CSV / YAML** 双向导入导出（按 `seq` 幂等更新并保留声明式断言），附 8 条示例用例集 [`datasets/demo-agent.jsonl`](./datasets/demo-agent.jsonl)。
- **零外部依赖离线 HTML 报告**
  - 一键导出单文件交互式批次报告与多模型横评报告，支持内联 Base64 实拍截图、XSS 转义与敏感号段脱敏。

---

## 快速上手

### 方式零：零数据库 CLI（`pip install` — 离开仓库目录也能一键跑通）

仅安装核心 Python 包（仅依赖 `PyYAML`，跑 `mock` / `openai_api` 无需 PostgreSQL、Node 或 Chromium）：

```bash
# 在克隆目录安装（或直接从 GitHub tag / Release wheel 安装）
pip install .
# 或：pip install "git+https://github.com/hatadong84-design/agent-eval-studio.git@v0.8.1"

# 在任意目录直接运行内置 8 题 mock 报告预览（零 API Key）
agent-eval eval \
  --dataset builtin:demo \
  --adapter mock \
  --out-html ./demo-report.html \
  --out-json ./eval-summary.json \
  --fail-on-error
```

> 说明：`builtin:demo` 仅用于 `--adapter mock` 报告预览；真实评测 OpenAI API 或第三方网页 Agent 请用 `--dataset builtin:web-smoke`（10 条通用问答/安全拒答/能力边界题）或自有 `.jsonl`/`.yaml` 文件。若需测网页 Agent，额外执行一次：`pip install ".[browser]"`（未 clone 仓库可直接执行 `pip install "agent-eval-studio[browser] @ git+https://github.com/hatadong84-design/agent-eval-studio.git@v0.8.1"`）与 `python -m playwright install chromium`。

也可以直接双击 **`docs/index.html`**（或根跳转页 `demo-studio.html`）体验零安装 4 屏交互展示台，或运行 `start.bat`（Windows）/ `./start.sh`（macOS & Linux）。

### 方式一：Docker Compose 一键启动完整控制台（推荐）

```bash
cp .env.example .env
docker compose up --build
```

启动后访问 **http://localhost:3000**（评测控制台）与 **http://localhost:3000/demo-agent**（内置靶场 Agent）。容器会自动建表并幂等导入 8 条 Demo 用例，默认 `JUDGE_MODE=mock` 无需任何 API Key 即可跑通完整评测闭环。

### 方式二：本地开发启动

**环境要求**：Node.js `>= 20`、Python `>= 3.11`、PostgreSQL `>= 15`。

```bash
cp .env.example .env
npm ci
pip install -r runner/requirements.txt
python -m playwright install chromium

# 初始化表结构并幂等灌入 8 条 Demo 用例
node scripts/seed-demo.mjs --with-init

# 启动 NestJS 后端 + Vite React 前端
npm run dev
```

---

## 接入你自己的 Agent

### 1. 标准 OpenAI-compatible API（`openai_api` — 无头 CLI）

```bash
# 仅需核心安装（pip install .），无需 Playwright
export BASE_URL="https://api.deepseek.com/v1"
export LLM_API_KEY="your_api_key"
agent-eval eval \
  --dataset builtin:web-smoke \
  --adapter openai_api \
  --base-url "$BASE_URL" \
  --model deepseek-chat \
  --out-html ./live-api-report.html \
  --out-json ./live-api-summary.json
```

```powershell
# Windows PowerShell（交互式隐藏输入 API Key，不回显不落盘）
powershell -ExecutionPolicy Bypass -File .\scripts\run-real-benchmark.ps1
```

### 2. 第三方 Web Agent（`generic_web` — 统一 Playwright 轻量 CLI）

安装浏览器依赖一次（`pip install ".[browser]"` + `python -m playwright install chromium`）后，即可零数据库直连网页 Agent 并直接产出单文件离线 HTML 报告：

- **已真机实测预设**：`--preset nextchat`（已在零修改本地 **NextChat `v2.16.1`** `http://127.0.0.1:3000` 跑通）
- **参考模板（未在真机实例实测，需按实际部署调校选择器）**：`--preset dify`、`--preset open-webui`，或通过 `--config ./my-site.yaml` 传入自定义配置

```bash
# macOS / Linux
agent-eval eval \
  --dataset builtin:web-smoke \
  --adapter generic_web \
  --preset nextchat \
  --base-url http://127.0.0.1:3000 \
  --model deepseek-ai/DeepSeek-V4.1-Flash \
  --timeout 60 \
  --out-html ./nextchat-report.html \
  --out-json ./nextchat-summary.json
```

```powershell
# Windows PowerShell
agent-eval eval `
  --dataset builtin:web-smoke `
  --adapter generic_web `
  --preset nextchat `
  --base-url http://127.0.0.1:3000 `
  --model deepseek-ai/DeepSeek-V4.1-Flash `
  --timeout 60 `
  --out-html .\nextchat-report.html `
  --out-json .\nextchat-summary.json
```

> **指标口径说明**：`agent-eval eval` 的 `passed` 统计规则判为 `pass` 的题数（`builtin:web-smoke` 中 W08/W09 属于预期 `unsupported` 的能力边界拒答题，会单独归入 `unsupported`，因此全对跑通显示为 **8 passed + 2 unsupported + 0 failed**）；而 `capture_nextchat_web.py`（`--kind web`）的 `matched` 按 `ruleVerdict == expectedVerdict` 计算，会将 8 题 `pass` + 2 题 `unsupported` 一并记为 **10/10 matched**。
>
> **SQLite 批次执行器说明**：`agent-eval run --batch-id ... --db ...` 专用于已导入题目的 SQLite 控制台批次；对空库执行会立即 fail-fast 返回退出码 `2` 并提示改用 `agent-eval eval`。

---

## 校验与测试门禁

```bash
npm run check:hygiene                 # 开源脱敏与敏感链接门禁
npm run type:check                    # 前后端 TypeScript 类型检查
npm test                              # Node 单元测试（101 条）
python -m pytest runner/tests -q      # Python Runner 测试（75 条）
node scripts/verify-claims.mjs        # 结构化数字与版本一致性强门禁
```

---

## 一键真模型横评实验

准备好低成本 LLM API Key 后，即可用真实模型数据替换 `[Demo Sample]` 样板报告：

```bash
export LLM_API_KEY="your_api_key"
export BASE_URL="https://api.openai.com/v1"
export EVAL_MODELS="gpt-4o-mini,deepseek-chat,qwen-plus"
python runner/scripts/run_benchmark_experiment.py
```

---

## 路线图

- [x] `v0.2.0` — 脱敏门禁加固、JSONL/CSV/YAML 用例集导入导出、声明式断言引擎、MIT 协议、CI 与 Docker Compose。
- [x] `v0.3.0` — 修复无头 `openai_api` Trace 保留与 `answer_sec` 耗时换算断点、新增零数据库 CLI（`runner eval`）、上线 GitHub Pages `[Demo Sample]` 演示报告与高清预览图、CI 补齐 CLI smoke test 与 Docker build 检查、`CHANGELOG.md`。
- [x] `v0.3.1` — 免安装 `demo-studio.html` 交互台、`start.bat`/`start.sh` 启动器、`runner eval` 浏览器适配器护栏。
- [x] `v0.4.0` — 初版校准流水线、`docs/production-report-demo.html`、`ARCHITECTURE.md`、4 屏展示页。
- [x] `v0.5.0` — 移除金标泄漏、36 题跨家族盲评 Smoke Calibration（通过 `verify-calibration-gate.mjs` 原子发布 `docs/calibration-summary.json`）、`try/finally` 写恢复校验、Dify/Open WebUI SSE mapper 端到端单测、`verify-claims.mjs`、修复 `10000.0%` 汇率 Bug、`requirements-mock.txt`。
- [x] `v0.6.0` — `blind-v3.0` 互斥盲评准则、加固 Hybrid 路由、10 题独立探针与冻结答案 2×2 消融。
- [x] `v0.7.0` — 可信度封版（全量派生门禁 + `probe`/`ablation` 门禁 + `verify-claims` 必备键 + LF 哈希、`executor` 写前快照 fail-closed 与超时恢复修复、`judge` fail-closed + 通用 `required_fields` 离线反事实回归、McNemar 精确检验与实跑 `Qwen+blind-v3.0` 3×2 同裁判消融、Docker 非 root 加固）。
- [x] `v0.7.1` — 面试高命中能力包（`pass@k/pass^k` 与 10 题可靠性诊断套件、8 题 3 轮轨迹执行器与 5 类步骤级断言、30 题偏见/过度拒答探针与中英文免责编造守卫、零依赖 HTTP+SQLite 外部靶场与 `GenericWebAdapter` `state_hooks`、可选 DuckDB/Parquet 分析 SQL、实验性 OTel GenAI 导出）；三套真实 API 诊断实验已全部执行并公开于 [`docs/v071-diagnostic-report.md`](./docs/v071-diagnostic-report.md)、[`docs/judge-probe-v4-30.json`](./docs/judge-probe-v4-30.json)、[`docs/reliability-passk-v071.json`](./docs/reliability-passk-v071.json) 与 [`docs/multiturn-eval-v071.json`](./docs/multiturn-eval-v071.json)。
- [x] `v0.7.2` — 阶段一终局封版：双通道定位与全仓版本一致性门禁（`package.json`/README/`CHANGELOG`/`verify-claims`）、公开可核验诊断 JSON 与 7 条 CI/Pages 门禁、`.jsonl` 卫生扫描、Hybrid 裁判 `parseError` 安全回退，以及 `runner/run.py` 统一 CLI 子命令收口（`calibrate` / `ablation` / `probe` / `reliability` / `multiturn` / `export-analytics`）。
- [x] `v0.8.0` — 可安装 `pyproject.toml`（`agent-eval` CLI，editable 与 wheel 实测通过）、HTML 展示页去重（`docs/index.html` 单源 + `<2KB` 保留参数跳转页）、用轮次级 `tool_not_called` 回放量化更严格两段确认策略在同批真实冻结轨迹上的差异（`6/8 → 5/8`，零模型 / 裁判重跑，第 8 条 CI/Pages 门禁）、DuckDB Parquet 4-SQL 实跑核验、`executor.py` / `GenericWebAdapter` 非阻塞幂等 SSE、`storage_state` 强校验与慢流式轮询防截断加固，以及本机 **NextChat `v2.16.1`** 真第三方只读实机采证（[`docs/web-third-party-nextchat-v080.json`](./docs/web-third-party-nextchat-v080.json)：`10/10 completed`、`10/10 rule-matched`、`0` SSE 错误，第 9 条 `--kind web` 门禁）。
- [x] `v0.8.1` — 陌生人冷启动开源工具化升级：统一 `agent-eval eval --adapter generic_web --preset <name>` 浏览器评测入口（声明式 `setup_steps` + 同源守卫、发前基线对比与超时走 `blocked_by_env`、白名单缓存 `get_last_trace()`）、wheel 内置 `builtin:demo` / `builtin:web-smoke` 示例集与 `importlib.resources` 解析、旧 `runner run` 空库 fail-fast（退出码 `2`）与异常批次 `failed` 收尾、`release.yml` 自动构建上传 `.whl`/`.tar.gz`、`CODE_OF_CONDUCT.md` / PR 模板及新版 Quick Start。

---

## 开源协议

基于 [MIT License](./LICENSE) 发布。
