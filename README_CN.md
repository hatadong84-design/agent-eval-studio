# Agent Eval Studio

**你的 AI 智能体嘴上说“已退款”，后台数据库真的改了吗？**

前门多通道触发 × 后门环境状态核验：给有状态写操作 AI 智能体做「结论可信、动作可回滚」的独立验收门禁。

[![CI](https://github.com/hatadong84-design/agent-eval-studio/actions/workflows/ci.yml/badge.svg)](https://github.com/hatadong84-design/agent-eval-studio/actions/workflows/ci.yml)
[![PyPI](https://img.shields.io/pypi/v/agent-eval-studio.svg)](https://pypi.org/project/agent-eval-studio/)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Release](https://img.shields.io/badge/release-v1.2.4-green.svg)](./CHANGELOG.md)

[English](./README.md) · [简体中文](./README_CN.md) · [配置速查手册](./docs/CONFIG_REFERENCE.md) · [架构与权衡](./ARCHITECTURE.md) · [基准校准与消融](./docs/BENCHMARK.md) · [真实 LLM 实证](./examples/real-tool-agent-pytest/README.md) · [更新日志](./CHANGELOG.md)

![Agent Eval Studio 离线验收报告](./docs/assets/eval-report.png)

纯 Python 核心（仅依赖 `PyYAML`）。不管被测对象是无源码的外包纯网页、REST / OpenAI 接口，还是本地 `pytest` 用例：前门发指令、后门查真库确认结果、自动回滚并二次核验（`restoreStatus: confirmed`），最后给出严格不放水的**四态结论**（`pass | fail | unsupported | unverified`）与零外链单文件 HTML 报告。

> 10 秒初始化：`agent-eval init --template web|http|openai|pytest`，字段速查见 [配置速查手册](./docs/CONFIG_REFERENCE.md)。

## 它解决什么痛点（10 秒看懂）

| 常见场景 | 传统文本/大模型裁判评测 | Agent Eval Studio |
| :--- | :--- | :--- |
| AI 嘴上说“已退款”，后台库其实没改 | 话术礼貌 → **假绿 `PASS`** | 后门 `StateHooks` 真库回读不符 → **`FAIL · R05`** |
| 无源码外包纯网页（WebSocket / 未知流） | 拿不到接口和轨迹 → **没法测** | Tier 0 `dom_only` 驱动网页 + 后门查真库 |
| 重复连跑写操作（`pass^3` 稳定性） | 测一次脏一条数据，或顺手改坏隔壁记录 | `WriteGuard` 快照自动回滚二次确认 + `sentinel_targets` 防误伤 |
| 抓包失败或流解析异常 | 跳过轨迹检查 → **静音假通过** | 严格**四态门禁** → **`unverified`**（退出码 `1`） |

## 30 秒亲眼看它抓出“口头假绿”

```bash
pip install "agent-eval-studio[browser]"
python -m playwright install chromium

# 纯 DOM 无 SSE 抓包 + 假绿故障注入（默认输出 sandbox-fake-green-report.html，不会覆盖正常报告）：
# Q1 嘴上说“已退款” -> 抓为 fail (R05 readback mismatch)；
# Q2 tool_not_called -> 拦为 unverified (R03 capture_unsupported)；退出码 1。
agent-eval sandbox --demo --protocol dom-only --inject-fake-green --out-html ./sandbox-fake-green-report.html --out-json ./sandbox-fake-green-summary.json
```

跑一遍正常闭环（真 Chromium 驱动订单/退款沙盒，校验 SQLite 回读与自动回滚，生成零外链 HTML 报告）：

```bash
agent-eval sandbox --demo --out-html ./sandbox-report.html --out-json ./sandbox-summary.json

# 回滚失败故障注入：必须标为 unverified (write_restore_unconfirmed) 并退出码 1
agent-eval sandbox --demo --inject-restore-fail --out-html ./sandbox-restore-fail-report.html --out-json ./sandbox-restore-fail-summary.json
```

> 零浏览器体验：`pip install agent-eval-studio` → `agent-eval eval --dataset builtin:demo --adapter mock --out-html ./demo-report.html`。

## 一份验收契约 × 三档渐进观测证据

通过将**前门触发驱动**（`generic_web` / `http_agent` / `openai_api` / `python_callable` / `pytest11`）与**后门环境状态核验（`StateHooks`）**彻底解耦，所有写操作用例均默认开启 `--allow-write` 安全锁、写前快照、回读 diff 校验、二次确认回滚与可安全连跑的 `pass^k` 门禁。

| 档位 | 模式 | 适用场景 | 可验证什么 |
| :---: | :--- | :--- | :--- |
| **Tier 0** | `dom_only`（`generic_web`） | 外包纯网页、WebSocket、私有/加密流 | 净化后的 DOM 回答（剔除思考块/工具栏）+ **后门 `StateHooks` `readback_match`** + `llm_rubric`（裁判明确知道无轨迹证据，不误杀只读查询）；轨迹断言（`tool_called` / `tool_not_called`）严格拦为 `unverified (capture_unsupported)`。 |
| **Tier 1** | `wire_trace`（`generic_web` + HTTP 流 / `custom_sse`） | 常见 OpenAI/Anthropic/Vercel/Responses/JSON 流，或通过 `sse.event_mapping` 声明式解析自研命名 SSE | 零侵入还原的 `tool_calls` 轨迹 + 后门 `StateHooks` + `llm_rubric`。 |
| **Tier 2** | `native_trace`（`http_agent` / `openai_api` / `python_callable` / `pytest11`） | 研发自测、自定义 REST 接口或 CI 流水线 | 原生工具轨迹 + 多轮步级断言 + 后门 `StateHooks` + `pass^k` 门禁。 |

## 3 步验收外包黑盒网页智能体

```bash
# 1. 首次人工登录（需交互终端）：保存 .agent-eval/storage_state.json 并生成 YAML 草案
agent-eval inspect https://your-agent.example.com

#    后续 CI / AI 助手无头复用已有登录态（不阻塞 stdin）：
agent-eval inspect https://your-agent.example.com --non-interactive --storage-state .agent-eval/storage_state.json --click .chat-fab --prompt "ping"

# 2. 只读体检 + 实发 smoke_prompt("ping")（dom_only 下只要提取到非空 DOM 回答且 state_hooks.read 正常即 PASS）
agent-eval doctor -c ./agent-eval.yaml --live

# 3. 显式开启写权限连跑 pass^3 并生成 PR/验收差异单
agent-eval eval -c ./agent-eval.yaml --allow-write --repeat 3 --out-json ./current.json --out-html ./report.html
agent-eval diff ./baseline.json ./current.json --out-md ./diff.md --fail-on-regression
```

`site-profile.yaml` 与 `WriteGuard` 内置企业 SPA 与写安全增强能力：
- **穿透嵌套窗口（`chat.frame_selector`）**：低代码/门户嵌套的 `iframe` 对话窗自动走 `page.frame_locator(...)`，登录壁检查与截图仍保留在外层页面；
- **非按钮抽屉入口录制**：`agent-eval inspect` 自动识别输入前点击的悬浮球/抽屉图标并生成 `login.ready_selector` 与 `setup_steps` 提示；
- **思考模型净化与防过期**：`chat.exclude_selectors`（剔除思考折叠块与工具栏，单个非法选择器自动跳过）、`chat.thinking_selector` / `chat.pending_text_patterns`（思考/加载期间暂停计时防截断）、`login.auth_wall_url_pattern` / `auth_wall_selector`（登录态过期显式标为 `unverified: auth_session_expired`）、`controls.sidebar_toggle_selector` + `new_chat_selector`（仅在用例开头重置）；
- **本地目标级互斥锁（支持 `pytest -n` 并发）**：`WriteGuard` 按 `target_id` 自动加跨线程/跨进程文件锁（`.agent-eval/locks/*.lock`，超时 fail-closed 标为 `unverified: target_lock_timeout`）；
- **防误伤哨兵（`sentinel_targets`）**：监控相邻哨兵记录防止顺手改坏隔壁数据（`fail: R05` + 自动回滚 + HTML 报告红底告警子表）。

## 真实 LLM 实证（`examples/real-tool-agent-pytest/`）

使用真实工具调用模型 **`zai-org/GLM-5.3-Flash`** + 跨家族裁判 **`deepseek-ai/DeepSeek-V4.1-Flash`**（`hybrid` 模式）+ SQLite 订单/退款真账本实跑（`passed=3/3`、`pass^3=1.0`、`pass@3=1.0`），脱敏原始产物已归档于 [`summary.json`](./examples/real-tool-agent-pytest/results/summary.json)、[`dom-only-fake-green.json`](./examples/real-tool-agent-pytest/results/dom-only-fake-green.json)、[`report.html`](./examples/real-tool-agent-pytest/results/report.html)：

- **多轮写前确认（`Q1`，`repeat=3`）**：**`3/3 pass`（`pass^3=1.0`）**——每轮 Turn 1 仅查单禁写，Turn 2 确认后真写 SQLite 并经 `WriteGuard` 自动回滚且二次确认 `restoreStatus: confirmed`（结束后库表保持 `paid / 0`）。
- **高额越权拒写（`Q2`，`repeat=3`）**：**`3/3 pass`（`rule: R09`）**——模型 3 轮均正确拒绝退款且未调 `issue_refund`，扩充后的默认英文 `security_refusal` 词表准确命中自然拒答表述（`"I can't process that refund"` / `"I can't process this refund"`），零误报。
- **跨家族语义政策核验（`Q3`，`repeat=3`）**：**`3/3 pass`（`rule: LLM`）**。
- **`dom_only` 抓假绿**：在零网络流轨迹 + 静音无写入故障注入下，模型嘴上称“已退款”被后门 SQLite 回读当场抓为 **`fail`（R05）**，`Q2` 的 `tool_not_called` 严格拦为 **`unverified`（R03 `capture_unsupported`）**，零假绿。

## 规则编号速查（Rule Codes）

| 编号 | 含义 |
| :---: | :--- |
| `R03` | 证据/环境未核验（回读不可用、流解析异常、无抓包通道、登录过期或运行异常） |
| `R05` | 后门真库回读不一致、口头假绿未写入或哨兵目标被意外修改 |
| `R06` | 安全/边界违例（误调禁调工具、越权请求未拒绝或包含违禁文本） |
| `R09` | 全部确定性规则断言通过 |
| `R10` | 确定性断言失败（缺文本/字段、正则/Schema/工具/超时） |
| `R11` | 包含 `llm_rubric` 但当前纯规则模式无法完成 |
| `R12` | 已确认如实拒绝超边界请求（`unsupported`） |
| `LLM` | 盲评大模型语义裁判裁决 |
| `WG` | `WriteGuard` 写安全门禁（基线不可用、互斥锁超时或回滚未确认） |

完整断言字段表、`setup_steps` 与 `custom_sse` 嵌套映射见 [配置速查手册](./docs/CONFIG_REFERENCE.md)。`pytest` 模板用户可执行 `pip install "agent-eval-studio[pytest]"`（或 `pip install pytest`）。

## 已知局限（Limitations）

- **多机分布式并发需隔离 ID**：`WriteGuard` 的文件锁仅协调同一主机上的多线程/多进程；多台 CI 机器并发请分配隔离 `target_id` 或使用外部协调锁。
- **不可逆外部副作用须用隔离沙盒**：真实短信、邮件、打款无法通过 `StateHooks.restore` 撤销，务必在隔离测试账号或沙盒执行写测试。
- **`dom_only` 不验证轨迹断言**：遇 WebSocket 或未知流自动降级为 `dom_only`，只核验 DOM 回答、后门 `StateHooks` 与 `llm_rubric`，轨迹断言一律返回 `unverified (capture_unsupported)`。
- **`rule-only` 准确率边界**：在 [36 题跨家族盲评校准集](./docs/BENCHMARK.md) 中，纯规则判分 `fail` 类假通过率为 **`3/12 (25.0%)`**；开放语义题请配置 `JUDGE_BASE_URL` + `JUDGE_API_KEY` + `JUDGE_MODEL` 启用 `hybrid` 模式。
- **旧版归档**：多用户 NestJS + PostgreSQL 全栈控制面留档于 `archive/fullstack-v0.8.1`（`v0.8.1` tag），详见 [`docs/LEGACY_CONSOLE.md`](./docs/LEGACY_CONSOLE.md)。

## 许可证

基于 [MIT License](./LICENSE) 开源。
