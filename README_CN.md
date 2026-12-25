# Agent Eval Studio

**给会改你东西的黑盒 AI Agent 做「结论可信、动作可回滚」的验收。**

[![CI](https://github.com/hatadong84-design/agent-eval-studio/actions/workflows/ci.yml/badge.svg)](https://github.com/hatadong84-design/agent-eval-studio/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Release](https://img.shields.io/badge/release-v1.0.0a1-green.svg)](./CHANGELOG.md)

[English](./README.md) · [简体中文](./README_CN.md) · [基准校准与消融方法论](./docs/BENCHMARK.md) · [旧版全栈控制台归档说明](./docs/LEGACY_CONSOLE.md) · [更新日志](./CHANGELOG.md)

![Agent Eval Studio 离线验收报告](./docs/assets/eval-report.png)

`v1.0` 已硬切为**纯 Python、CLI-first 轻量化工具**（核心运行时仅依赖 `PyYAML`），旧版 NestJS + PostgreSQL + React 全栈完整留档于分支 `archive/fullstack-v0.8.1` 与 tag `v0.8.1`。

### 3 个核心机制（单一论点的三层纵深）
1. **主楔子 —— 通用写安全闭环**：默认只读（需显式 `--allow-write` 否则退出码 `2`）→ 写前 JSON 字段快照 → 独立回读 `fact_check` → `try/finally` 自动恢复并二次确认（`restoreStatus: confirmed`）。内置 `http` / `command` / `python` 三种后端。
2. **证据层 —— 零侵入多协议采证**：Playwright 拦截 OpenAI SSE（含分片 `tool_calls` 聚合）、Anthropic SSE、Vercel AI SDK v4/v5、OpenAI Responses API SSE 及普通 JSON/NDJSON；不支持 WebSocket（显式标为 `unverified`）。
3. **裁决层 —— 四态反假绿门禁**：统一四态 `pass | fail | unsupported | unverified`。写恢复未确认、响应解析 0 事件、WebSocket 无抓包、缺 Judge 的 `llm_rubric` **一律拒绝给绿灯**。

## 30 秒上手（内置订单/退款沙盒）

```bash
pip install "agent-eval-studio[browser]"
python -m playwright install chromium

# 一键启动独立进程订单/退款沙盒，真 Chromium 跑完写回读与自动恢复并生成零外链 HTML 报告
agent-eval sandbox --demo --out-html ./sandbox-report.html --out-json ./sandbox-summary.json

# 故障注入自证：假绿必须被拦为 fail，恢复失败必须标为 unverified（均退出码 1）
agent-eval sandbox --demo --inject-fake-green
agent-eval sandbox --demo --inject-restore-fail
```

## 3 步接入你自己的黑盒 Web Agent

```bash
agent-eval inspect http://127.0.0.1:8080          # 有头登录 + 手发 1 条消息 -> 生成原始 fixture 与 YAML 草案
agent-eval doctor -c ./agent-eval.yaml --live     # 只读体检 + 实发 smoke_prompt("ping") 验选择器与协议
agent-eval eval -c ./agent-eval.yaml --allow-write --out-json ./current.json --out-html ./report.html
agent-eval diff ./baseline.json ./current.json --out-md ./diff.md --fail-on-regression
```

## 已知局限（Limitations）

- **不支持 WebSocket 帧拦截**：`inspect` 检测到 WS-only 时拒绝生成 YAML 草案，仅写 `inspect-report.json` 报告 `capture_unsupported`。
- **rule-only 准确率边界**：在 [36 题跨家族盲评校准集](./docs/BENCHMARK.md) 中，纯规则判分 `fail` 类假通过率为 **`3/12 (25.0%)`**；开放语义题请配置 `JUDGE_API_KEY` + `JUDGE_MODEL` 启用 `hybrid` 模式，否则报告顶部强制打警告横幅。
- **竞品边界**：Promptfoo 已内置 Playwright `browser` provider 与 OTLP `trajectory:*`；本项目的差异化聚焦在**黑盒 HTTP 网络流零侵入还原 + 通用写回读/自动恢复闭环 + 四态 `unverified` 反假绿门禁**。

## 许可证

基于 [MIT License](./LICENSE) 开源。
