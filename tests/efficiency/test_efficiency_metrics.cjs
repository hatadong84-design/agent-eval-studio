const assert = require('node:assert/strict');
const { test } = require('node:test');
const { transformFileSync } = require('@swc/core');

require.extensions['.ts'] = (module, filename) => {
  const { code } = transformFileSync(filename, {
    jsc: { parser: { syntax: 'typescript' } },
    module: { type: 'commonjs' },
    sourceMaps: false,
  });
  module._compile(code, filename);
};

const {
  buildEfficiencyComparison,
  calculateChangeRate,
  countEffectiveChars,
  evaluateEfficiency,
  formatEfficiencySeconds,
  percentile,
  summarizeEfficiency,
} = require('../../shared/efficiency-metrics.ts');

const run = (overrides = {}) =>
  evaluateEfficiency({
    durationMs: 1000,
    answer: '正常',
    question: '目标节点当前状态？',
    caseMeta: { module: 'device', accessMode: 'readonly' },
    ...overrides,
  });

test('有效字数剔除空白并与效率口径一致', () => {
  assert.equal(countEffectiveChars(' 正 常\n\n状态 '), 4);
  assert.equal(run({ answer: ' 正 常\n\n状态 ' }).charCount, 4);
});

test('简单与复杂场景按模块、关键词和写操作分档', () => {
  assert.equal(run({ question: '当前亮度是多少' }).tier, 'simple');
  assert.equal(run({ question: '请分析过去一周趋势' }).tier, 'complex');
  assert.equal(
    run({ question: '当前亮度是多少', caseMeta: { module: 'energy' } }).tier,
    'complex',
  );
  assert.equal(
    run({ question: '当前亮度是多少', caseMeta: { accessMode: 'write' } }).tier,
    'complex',
  );
});

test('5s/120字与12s/300字阈值边界', () => {
  const simpleLimit = run({
    durationMs: 5000,
    answer: '字'.repeat(120),
  });
  assert.equal(simpleLimit.speedOk, true);
  assert.equal(simpleLimit.conciseOk, true);
  assert.equal(run({ durationMs: 5001, answer: '字'.repeat(120) }).speedOk, false);
  assert.equal(
    run({ durationMs: 5000, answer: '字'.repeat(121) }).conciseOk,
    false,
  );
  const complexLimit = run({
    durationMs: 12000,
    answer: '字'.repeat(300),
    caseMeta: { module: 'knowledge' },
  });
  assert.equal(complexLimit.speedOk, true);
  assert.equal(complexLimit.conciseOk, true);
  assert.equal(
    run({
      durationMs: 12001,
      answer: '字'.repeat(300),
      caseMeta: { module: 'knowledge' },
    }).speedOk,
    false,
  );
  assert.equal(
    run({
      durationMs: 12000,
      answer: '字'.repeat(301),
      caseMeta: { module: 'knowledge' },
    }).conciseOk,
    false,
  );
});

test('三类冗余特征分别命中并仅对简单查询检测表格', () => {
  const menu = run({ answer: '要推进的话，回个数字 1。' });
  assert.ok(menu.bloatFlags.includes('numbered_menu'));
  const repeated = run({ answer: '这是第 3 次核对，不再重复说明。' });
  assert.ok(repeated.bloatFlags.includes('context_repeat'));
  const table = run({
    answer: '| 项目 | 值 |\n| --- | --- |\n| 状态 | 开 |',
  });
  assert.ok(table.bloatFlags.includes('simple_table_bloat'));
  const complex = run({
    question: '请分析趋势',
    answer: '| 项目 | 值 |\n| --- | --- |\n| 状态 | 开 |',
  });
  assert.ok(!complex.bloatFlags.includes('simple_table_bloat'));
});

test('中位数、P90 与批次汇总按样本计算', () => {
  assert.equal(percentile([1000], 0.9), 1000);
  assert.equal(percentile([1000, 2000, 3000, 4000], 0.9), 4000);
  const summary = summarizeEfficiency([
    run({ seq: 1, durationMs: 1000, answer: '字'.repeat(200) }),
    run({
      seq: 2,
      durationMs: 2000,
      answer: '这是第3次回答',
      trace: { toolCalls: [{ name: 'a' }, { name: 'b' }] },
    }),
    run({
      seq: 3,
      durationMs: 3000,
      answer: '字'.repeat(300),
      caseMeta: { module: 'knowledge' },
      trace: { toolCalls: [{ name: 'a' }, { name: 'b' }, { name: 'c' }] },
    }),
    run({ seq: 4, durationMs: 4000, answer: '回个数字 1' }),
  ]);
  assert.ok(summary);
  assert.equal(summary.reviewed, 4);
  assert.equal(summary.medianDurationMs, 2500);
  assert.equal(summary.p90DurationMs, 4000);
  assert.equal(summary.speedPassCount, 4);
  assert.equal(summary.speedPassRate, 1);
  assert.equal(summary.concisePassCount, 3);
  assert.equal(summary.concisePassRate, 0.75);
  assert.equal(summary.bloatCount, 2);
  assert.deepEqual(summary.bloatSeqs, [2, 4]);
  assert.equal(summary.traceRunCount, 2);
  assert.equal(summary.avgToolCalls, 2.5);
});

test('降幅计算覆盖零基线、0 变化与负变化', () => {
  assert.equal(calculateChangeRate(0, 0), 0);
  assert.equal(calculateChangeRate(0, 5), null);
  assert.equal(calculateChangeRate(100, 50), -0.5);
  assert.equal(calculateChangeRate(100, 100), 0);
  assert.equal(formatEfficiencySeconds(11600), '11.6s');
});

test('双批次对比输出均值、比率与冗余变化', () => {
  const baseline = summarizeEfficiency([
    run({ seq: 1, durationMs: 2000, answer: '字'.repeat(200) }),
    run({ seq: 2, durationMs: 4000, answer: '字'.repeat(200) }),
  ]);
  const current = summarizeEfficiency([
    run({ seq: 1, durationMs: 1000, answer: '短' }),
    run({ seq: 2, durationMs: 1000, answer: '短' }),
  ]);
  const compare = buildEfficiencyComparison(baseline, current);
  assert.ok(compare);
  assert.ok(Math.abs(compare.medianDurationPct + 2 / 3) < 0.0001);
  assert.ok(Math.abs(compare.avgCharPct + 0.995) < 0.0001);
  assert.equal(compare.speedPassRateDelta, 0);
  assert.equal(compare.concisePassRateDelta, 1);
  assert.equal(compare.bloatCountDelta, 0);
  assert.equal(buildEfficiencyComparison(null, current), null);
});
