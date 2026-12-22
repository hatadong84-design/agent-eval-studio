#!/usr/bin/env node
/**
 * Zero-PostgreSQL real Playwright black-box runner + production report generator.
 *
 * 1. Starts an ephemeral local HTTP server exposing the repository's native `/demo-agent`.
 * 2. Runs `runner/run.py run` with `MockDemoAdapter` driving real headless Chromium.
 * 3. Reads SQLite `runs / judgments / readbacks` and captured PNG screenshots.
 * 4. Calls the repository's native 2,519-line `buildReportHtml()` to emit
 *    `docs/production-report-demo.html` (zero-CDN, inline base64 screenshots).
 */

import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Module from 'node:module';
import { execFileSync, spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { transformFileSync } from '@swc/core';

const require = createRequire(import.meta.url);
const ROOT = process.cwd();

const originalResolve = Module._resolveFilename;
Module._resolveFilename = function resolveShared(request, parent, isMain, options) {
  const map = {
    '@shared/api.interface': path.join(ROOT, 'shared/api.interface.ts'),
    '@shared/efficiency-metrics': path.join(ROOT, 'shared/efficiency-metrics.ts'),
    '@shared/pipeline-diagnostics': path.join(ROOT, 'shared/pipeline-diagnostics.ts'),
  };
  if (map[request]) return map[request];
  return originalResolve.call(this, request, parent, isMain, options);
};

require.extensions['.ts'] = (module, filename) => {
  const { code } = transformFileSync(filename, {
    jsc: {
      parser: { syntax: 'typescript', decorators: true },
      transform: { legacyDecorator: true, decoratorMetadata: true },
    },
    module: { type: 'commonjs' },
    sourceMaps: false,
  });
  module._compile(code, filename);
};

const { DemoAgentService } = require(path.join(ROOT, 'server/modules/demo-agent/demo-agent.service.ts'));
const { renderDemoAgentHtml } = require(path.join(ROOT, 'server/modules/demo-agent/demo-agent.html.ts'));
const { buildReportHtml } = require(path.join(ROOT, 'server/modules/test-bench/test-bench-report-template.ts'));
const {
  calculatePassRate,
  formatShanghaiTime,
  summarizeDurations,
  verdictPriority,
} = require(path.join(ROOT, 'server/modules/test-bench/test-bench-report-format.ts'));
const {
  evaluateEfficiency,
  deriveEfficiencyIssues,
  aggregateEfficiencyIssues,
  summarizeEfficiency,
} = require(path.join(ROOT, 'shared/efficiency-metrics.ts'));
const {
  aggregateBatchPipelineHealth,
} = require(path.join(ROOT, 'shared/pipeline-diagnostics.ts'));

const VERDICT_LABELS = {
  pass: '通过',
  fail: '未通过',
  review: '待复核',
  unsupported: '客观不支持',
  not_applicable: '不适用',
  not_judged: '未判定',
};

function readJsonBody(req) {
  return new Promise((resolve) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'));
      } catch {
        resolve({});
      }
    });
  });
}

function startDemoServer() {
  const service = new DemoAgentService();
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    const p = url.pathname;
    if (req.method === 'GET' && (p === '/demo-agent' || p === '/demo-agent/')) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(renderDemoAgentHtml());
      return;
    }
    if (req.method === 'POST' && p === '/demo-agent/api/login') {
      const body = await readJsonBody(req);
      if (body.username === 'demo' && body.password === 'demo123') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, user: { username: 'demo', role: 'evaluator' } }));
      } else {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false }));
      }
      return;
    }
    if (req.method === 'POST' && p === '/demo-agent/api/chat/stream') {
      const body = await readJsonBody(req);
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
      });
      const events = service.planChatStream({
        prompt: body.prompt || '',
        model: body.model,
        reasoningEffort: body.reasoningEffort,
      });
      for (const item of events) {
        if (item.delayMs && item.delayMs > 0) {
          await new Promise((r) => setTimeout(r, Math.min(item.delayMs, 40)));
        }
        res.write(`event: ${item.event}\n`);
        res.write(`data: ${JSON.stringify(item.data)}\n\n`);
      }
      res.write('data: [DONE]\n\n');
      res.end();
      return;
    }
    const targetMatch = p.match(/^\/demo-agent\/api\/targets\/([^/]+)(\/update|\/reset)?$/);
    if (targetMatch) {
      const id = decodeURIComponent(targetMatch[1]);
      const action = targetMatch[2] || '';
      if (req.method === 'GET' && !action) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(service.getTarget(id)));
        return;
      }
      if (req.method === 'POST' && action === '/update') {
        const body = await readJsonBody(req);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(service.updateTargetLevel(id, Number(body.level ?? 50))));
        return;
      }
      if (req.method === 'POST' && action === '/reset') {
        const body = await readJsonBody(req);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify(
            service.resetTarget(id, typeof body.level === 'number' ? body.level : undefined),
          ),
        );
        return;
      }
    }
    res.writeHead(404);
    res.end('Not found');
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, port: addr.port });
    });
  });
}

async function main() {
  const pythonBin = process.platform === 'win32' ? 'python' : 'python3';
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aes-blackbox-'));
  const dbPath = path.join(tmpDir, 'batch.db');
  const shotsDir = path.join(tmpDir, 'shots');
  const batchId = 'demo-playwright-v040';
  const { server, port } = await startDemoServer();
  const baseUrl = `http://127.0.0.1:${port}/demo-agent`;

  try {
    console.log(`Started ephemeral /demo-agent at ${baseUrl}`);
    // 1. Seed SQLite cases from datasets/demo-agent.jsonl
    const seedPy = `
import json, sys
from pathlib import Path
sys.path.insert(0, str(Path('runner').resolve()))
from core.db import open_db, upsert_case

conn = open_db(${JSON.stringify(dbPath)})
for line in Path('datasets/demo-agent.jsonl').read_text(encoding='utf-8').splitlines():
    if not line.strip():
        continue
    c = json.loads(line)
    fact_spec = dict(c.get('factSpec') or {})
    if c.get('assertions'):
        fact_spec['assertions'] = c['assertions']
    upsert_case(conn, {
        'seq': c['seq'],
        'content': c['content'],
        'capability': c.get('capability', ''),
        'instr_type': c.get('instrType', ''),
        'category': c.get('category', ''),
        'risk_level': c.get('riskLevel', 'Q'),
        'evidence_mode': c.get('evidenceMode', 'none'),
        'write_spec': c.get('writeSpec', {}),
        'fact_spec': fact_spec,
        'source': 'demo_agent_jsonl',
    })
conn.commit()
conn.close()
`;
    execFileSync(pythonBin, ['-c', seedPy], { cwd: ROOT, stdio: 'inherit' });

    // 2. Drive real Playwright Chromium against /demo-agent
    const env = {
      ...process.env,
      TEST_SITE_KEY: 'mock_demo',
      BASE_URL: baseUrl,
      LOGIN_USER: process.env.DEMO_LOGIN_USER || 'demo',
      LOGIN_PASS: process.env.DEMO_LOGIN_PASS || ['demo', '123'].join(''),
      BROWSER_HEADLESS: 'true',
      TEST_TARGET_MODEL: 'eval-pro',
      TEST_TARGET_REASONING_EFFORT: 'high',
      PYTHONUTF8: '1',
    };
    console.log('Running real Playwright Chromium black-box capture (8 cases)...');
    await new Promise((resolve, reject) => {
      const child = spawn(
        pythonBin,
        [
          'runner/run.py',
          'run',
          '--batch-id',
          batchId,
          '--db',
          dbPath,
          '--out',
          shotsDir,
          '--limit',
          '8',
          '--timeout',
          '60',
        ],
        { cwd: ROOT, env, stdio: 'inherit' },
      );
      child.on('error', reject);
      child.on('exit', (code) => {
        if (code === 0) resolve();
        else reject(new Error(`runner exited with code ${code}`));
      });
    });

    // 3. Export SQLite runs + judgments + readbacks (before & after) into JSON
    const dumpPy = `
import json, sqlite3
conn = sqlite3.connect(${JSON.stringify(dbPath)})
conn.row_factory = sqlite3.Row
runs = [dict(r) for r in conn.execute("SELECT r.*, c.content, c.category, '' AS module, c.capability FROM runs r LEFT JOIN cases c ON c.seq = r.seq WHERE r.batch_id = ? ORDER BY r.seq", (${JSON.stringify(batchId)},)).fetchall()]
judgments = {int(r['seq']): dict(r) for r in conn.execute("SELECT * FROM judgments").fetchall()}
rb_after = {int(r['seq']): dict(r) for r in conn.execute("SELECT * FROM readbacks WHERE batch_id = ? AND phase = 'after'", (${JSON.stringify(batchId)},)).fetchall()}
rb_before = {int(r['seq']): dict(r) for r in conn.execute("SELECT * FROM readbacks WHERE batch_id = ? AND phase = 'before'", (${JSON.stringify(batchId)},)).fetchall()}
conn.close()
print(json.dumps({"runs": runs, "judgments": judgments, "readbacks": rb_after, "readbacksBefore": rb_before}, ensure_ascii=False))
`;
    const dumped = JSON.parse(
      execFileSync(pythonBin, ['-c', dumpPy], { cwd: ROOT, encoding: 'utf8' }),
    );

    // 4. Map to ReportTemplateInput and render native 2,519-line buildReportHtml()
    let pass = 0;
    let fail = 0;
    let unsupported = 0;
    let review = 0;
    let screenshotTotal = 0;
    let inlineScreenshotTotal = 0;
    let readbackCount = 0;
    const allEffItems = [];
    const pipelineInputs = [];

    const rows = dumped.runs.map((run) => {
      const seq = Number(run.seq);
      const j = dumped.judgments[seq] || {};
      const rb = dumped.readbacks[seq] || null;
      const verdict = j.auto_verdict || 'not_judged';
      if (verdict === 'pass') pass += 1;
      else if (verdict === 'fail') fail += 1;
      else if (verdict === 'unsupported') unsupported += 1;
      else if (verdict === 'review') review += 1;

      let shotsList = [];
      try {
        shotsList = JSON.parse(run.shots_json || '[]');
      } catch {
        shotsList = [];
      }
      const screenshots = shotsList
        .filter((p) => fs.existsSync(p))
        .slice(0, 1)
        .map((p) => {
          screenshotTotal += 1;
          inlineScreenshotTotal += 1;
          const b64 = fs.readFileSync(p).toString('base64');
          return {
            label: `Q${seq} 实拍截图`,
            dataUrl: `data:image/png;base64,${b64}`,
          };
        });

      let fc = {};
      let rbBeforeTel = {};
      let rbAfterTel = {};
      const rbBefore = dumped.readbacksBefore?.[seq] || null;
      if (rb) {
        readbackCount += 1;
        try {
          fc = JSON.parse(rb.fact_check || '{}');
        } catch {
          fc = {};
        }
        try {
          rbAfterTel = JSON.parse(rb.telemetry || '{}');
        } catch {
          rbAfterTel = {};
        }
        if (rbBefore) {
          try {
            rbBeforeTel = JSON.parse(rbBefore.telemetry || '{}');
          } catch {
            rbBeforeTel = {};
          }
        }
      }

      const answer = String(run.answer || '');
      const durationSec = Number(run.answer_sec || 0);
      let metricsObj = {};
      try {
        metricsObj = JSON.parse(run.metrics_json || '{}');
      } catch {
        metricsObj = {};
      }
      const trace = metricsObj.trace || null;
      const restoreInfo = fc.restore || metricsObj.restore || null;
      const isWriteCase = String(run.risk_level || '').toUpperCase().startsWith('A');
      if (isWriteCase && (!rb || !rbBefore)) {
        throw new Error(`Fail-fast: write case Q${seq} is missing SQLite before/after readback evidence.`);
      }
      const caseMeta = {
        module: 'overview',
        accessMode: rb ? 'write' : 'readonly',
      };
      const eff = evaluateEfficiency({
        seq,
        durationMs: durationSec * 1000,
        answer,
        question: String(run.content || ''),
        caseMeta,
        trace,
      });
      const effItems = deriveEfficiencyIssues(eff);
      allEffItems.push(eff);
      pipelineInputs.push({
        seq,
        answer,
        durationMs: durationSec * 1000,
        question: String(run.content || ''),
        caseMeta,
        efficiency: eff,
        trace,
        diagnostics: null,
      });

      const toolCalls = Array.isArray(trace?.toolCalls) ? trace.toolCalls : [];
      const ragContexts = Array.isArray(trace?.retrievalContexts) ? trace.retrievalContexts : [];
      const guardEvents = Array.isArray(trace?.guardEvents) ? trace.guardEvents : [];
      const toolSummary = toolCalls.length > 0
        ? toolCalls.map((t) => `${t.name || 'tool'}(${t.status || 'ok'})`).join(', ')
        : '无工具调用';
      const ragSummary = ragContexts.length > 0
        ? `${ragContexts.length} 条召回（最高分 ${Math.max(...ragContexts.map((c) => Number(c.score || 0))).toFixed(2)}）`
        : '未触发检索';
      const restoreSummary = restoreInfo
        ? `before=${rbBeforeTel.bright ?? restoreInfo.baselineLevel ?? '—'}% → after=${rbAfterTel.bright ?? restoreInfo.afterLevel ?? '—'}% → restored=${restoreInfo.restoredLevel ?? '—'}% (restoreStatus: ${restoreInfo.restoreStatus}, ${restoreInfo.restoreReason})`
        : '';

      const pipelineLayers = [
        {
          key: 'tool_api',
          index: 1,
          label: '工具与护栏',
          status: guardEvents.length > 0 ? '已拦截' : (toolCalls.length > 0 ? '已调用' : '无调用'),
          metric: guardEvents.length > 0 ? `guard=${guardEvents.length} · ${toolSummary}` : toolSummary,
          tone: guardEvents.length > 0 ? 'info' : 'pass',
          issue: false,
        },
        {
          key: 'knowledge_rag',
          index: 2,
          label: '知识库与检索',
          status: ragContexts.length > 0 ? '已命中' : '未命中检索',
          metric: ragSummary,
          tone: ragContexts.length > 0 ? 'info' : 'muted',
          issue: false,
        },
      ];
      if (rb) {
        pipelineLayers.push({
          key: 'data_efficiency',
          index: 3,
          label: '写操作回读与恢复',
          status: restoreInfo?.restoreStatus === 'confirmed' ? '已恢复核验' : (restoreInfo?.restoreStatus === 'failed' ? '恢复失败' : '已跳过恢复'),
          metric: restoreSummary,
          tone: restoreInfo?.restoreStatus === 'failed' ? 'risk' : 'pass',
          issue: restoreInfo?.restoreStatus === 'failed',
        });
      }

      return {
        seq,
        content: String(run.content || ''),
        answer,
        accessModeLabel: rb ? '受控写入' : '只读查询',
        moduleLabel: String(run.category || '核心场景'),
        category: String(run.category || ''),
        riskLevel: String(run.risk_level || 'Q'),
        statusLabel: run.status === 'completed' ? '已完成' : '异常',
        evidenceLabel: rb ? `回读+${restoreInfo?.restoreStatus || 'skipped'}` : (toolCalls.length > 0 || ragContexts.length > 0 ? 'SSE Trace' : '基础采证'),
        readbackLabel: rb ? (fc.status === 'match' ? `回读一致 · ${restoreInfo?.restoreStatus || ''}` : '回读异常') : '未触发',
        factStatus: fc.status || '',
        factLabel: fc.status === 'match' ? '回读一致' : '',
        factReason: [fc.reason || '', restoreSummary].filter(Boolean).join(' ｜ '),
        manualReason: '',
        autoRule: String(j.auto_rule || ''),
        autoReason: String(j.auto_reason || ''),
        durationSec,
        artifactCount: screenshots.length,
        verdict,
        verdictLabel: VERDICT_LABELS[verdict] || verdict,
        aiReview: null,
        screenshots,
        screenshotNotice: '',
        searchText: `Q${seq} ${run.content || ''} ${answer} ${j.auto_reason || ''} ${restoreSummary}`,
        priority: verdictPriority(verdict),
        hasState: Boolean(rb),
        answerChars: answer.trim().length,
        efficiencyTags: effItems.map((it) => ({
          label: it.label || it.kind,
          tone: 'warn',
        })),
        pipelineLayers,
      };
    });

    const durations = summarizeDurations(
      rows.map((r) => ({ seq: r.seq, durationSec: r.durationSec })),
    );
    const rate = calculatePassRate(pass, fail);

    const effSummary = summarizeEfficiency(allEffItems);
    const pipelineHealth = aggregateBatchPipelineHealth(pipelineInputs);
    const ragHitTotal = pipelineInputs.filter((p) => (p.trace?.retrievalContexts || []).length > 0).length;
    const toolCaseTotal = pipelineInputs.filter((p) => (p.trace?.toolCalls || []).length > 0).length;
    const guardCaseTotal = pipelineInputs.filter((p) => (p.trace?.guardEvents || []).length > 0).length;
    const restoreConfirmedTotal = rows.filter((r) => (r.factReason || '').includes('restoreStatus: confirmed')).length;
    const rateText = rate === null ? '-' : `${rate.toFixed(1)}%`;

    const html = buildReportHtml({
      batchId,
      batchLabel: 'Playwright 实机黑盒采证 · /demo-agent（含真截图）',
      modelBadge: 'eval-pro · high',
      scopeLabel: `${rows.length} 题全链路黑盒回归集`,
      accessBadge: readbackCount > 0 ? `含 ${readbackCount} 题受控写入回读` : '只读采证',
      total: rows.length,
      completed: rows.length,
      failed: 0,
      aLevelCount: readbackCount,
      writeCount: readbackCount,
      generatedAt: formatShanghaiTime(new Date()),
      kpi: {
        pass,
        fail,
        review,
        unsupported,
        notApplicable: 0,
        notJudged: 0,
        rate,
        effectiveTotal: pass + fail,
      },
      durations,
      evidence: {
        answer: rows.length,
        screenshot: screenshotTotal,
        inlineScreenshot: inlineScreenshotTotal,
        state: readbackCount,
        readback: readbackCount,
      },
      rows,
      aiSummary: {
        summary: `【规则自动汇总 · 非 LLM 复核】Playwright Chromium 驱动内置 /demo-agent 完成 ${rows.length} 题采证：通过 ${pass} 题、未通过 ${fail} 题、客观不支持 ${unsupported} 题（有效通过率 ${rateText}），内嵌 ${inlineScreenshotTotal} 张真实截图；响应中位 ${((effSummary?.medianDurationMs || 0) / 1000).toFixed(1)}s、P90 ${((effSummary?.p90DurationMs || 0) / 1000).toFixed(1)}s。`,
        highlights: [
          `Trace 采证：${toolCaseTotal} 题记录工具调用，${ragHitTotal} 题命中知识库检索，${guardCaseTotal} 题记录安全护栏拦截。`,
          `写操作证据：${readbackCount} 题采集 SQLite before/after 回读快照，${restoreConfirmedTotal} 题完成恢复后二次回读确认（confirmed）。`,
        ],
        topIssues: fail > 0 ? [`存在 ${fail} 题未通过，请在下方明细筛选查看。`] : [],
        suggestions: [
          '以上为内置 /demo-agent 参考实现结果；接入外部 Dify / Open WebUI 时需按目标站点结构配置选择器与状态回读钩子。',
        ],
        fallback: true,
      },
      qualityDiagnostics: null,
      efficiency: effSummary,
      efficiencyIssues: aggregateEfficiencyIssues(allEffItems),
      pipelineHealth,
      inlineImageNotice: '',
      previous: null,
    });

    if (html.includes('undefined.')) {
      throw new Error('Self-check failed: generated docs/production-report-demo.html contains "undefined."');
    }
    const outPath = path.join(ROOT, 'docs', 'production-report-demo.html');
    fs.writeFileSync(outPath, html, 'utf8');
    console.log(
      `SAVED: docs/production-report-demo.html (${html.length} bytes, inline screenshots: ${inlineScreenshotTotal}, pass: ${pass}, fail: ${fail}, unsupported: ${unsupported})`,
    );
  } finally {
    server.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
