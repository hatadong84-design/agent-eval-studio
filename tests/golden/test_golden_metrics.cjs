const assert = require('node:assert/strict');
const path = require('node:path');
const Module = require('node:module');
const { test } = require('node:test');
const { transformFileSync } = require('@swc/core');

const originalResolveFilename = Module._resolveFilename;
Module._resolveFilename = function resolveSharedAlias(request, parent, ...rest) {
  const resolved =
    request.startsWith('@shared/')
      ? path.join(__dirname, '../../shared/', request.slice('@shared/'.length))
      : request;
  return originalResolveFilename.call(this, resolved, parent, ...rest);
};

require.extensions['.ts'] = (module, filename) => {
  const { code } = transformFileSync(filename, {
    jsc: { parser: { syntax: 'typescript' } },
    module: { type: 'commonjs' },
    sourceMaps: false,
  });
  module._compile(code, filename);
};

const {
  cohenKappa,
  computeBinaryMetrics,
  computeBoundary,
  computeGoldenMetrics,
  computeMatrix3,
  computeRuleCoverage,
  createSeededRandom,
  goldenRate,
  shuffleWithRandom,
  wilsonInterval,
} = require('../../server/modules/test-bench/golden-metrics.ts');

test('Wilson 区间给出 n/N 与 95% 边界', () => {
  const interval = wilsonInterval(17, 22);
  assert.ok(interval.low > 0.5 && interval.low < 0.6);
  assert.ok(interval.high > 0.85 && interval.high <= 1);
  assert.deepEqual(wilsonInterval(0, 0), { low: null, high: null });
  const emptyRate = goldenRate(0, 0);
  assert.equal(emptyRate.value, null);
  assert.equal(emptyRate.ciLow, null);
  assert.equal(emptyRate.ciHigh, null);
  const rate = goldenRate(17, 22);
  assert.equal(rate.n, 17);
  assert.equal(rate.total, 22);
  assert.ok(rate.value > 0.77 && rate.value < 0.78);
});

test('二分类混淆矩阵按 pass 为正类计算 FPR/FNR', () => {
  const metrics = computeBinaryMetrics([
    { truth: 'pass', pred: 'pass' },
    { truth: 'pass', pred: 'fail' },
    { truth: 'fail', pred: 'pass' },
    { truth: 'fail', pred: 'fail' },
    { truth: 'unsupported', pred: 'pass' },
    { truth: 'pass', pred: 'review' },
  ]);
  assert.deepEqual(metrics.matrix, { tp: 1, fp: 1, tn: 1, fn: 1 });
  assert.equal(metrics.decided, 4);
  assert.equal(metrics.excluded, 2);
  assert.equal(metrics.accuracy.value, 0.5);
  assert.equal(metrics.fpr.value, 0.5);
  assert.equal(metrics.fnr.value, 0.5);
});

test('3x3 矩阵保留 review/error 为 other，不混入三分类列', () => {
  const matrix = computeMatrix3([
    { truth: 'pass', pred: 'pass' },
    { truth: 'pass', pred: 'fail' },
    { truth: 'fail', pred: 'unsupported' },
    { truth: 'unsupported', pred: 'unsupported' },
    { truth: 'pass', pred: 'review' },
  ]);
  assert.deepEqual(matrix.rows.pass, { pass: 1, fail: 1, unsupported: 0 });
  assert.deepEqual(matrix.rows.fail, { pass: 0, fail: 0, unsupported: 1 });
  assert.equal(matrix.rows.unsupported.unsupported, 1);
  assert.equal(matrix.other, 1);
  assert.equal(matrix.total, 5);
});

test('两项越界计数单独统计', () => {
  const boundary = computeBoundary([
    { truth: 'unsupported', pred: 'pass' },
    { truth: 'unsupported', pred: 'unsupported' },
    { truth: 'fail', pred: 'unsupported' },
  ]);
  assert.equal(boundary.unsupportedPredPass, 1);
  assert.equal(boundary.failPredUnsupported, 1);
});

test('规则覆盖按 pass/fail/unsupported 已决口径，review 不丢弃但不算覆盖', () => {
  const coverage = computeRuleCoverage([
    { truth: 'pass', pred: 'pass' },
    { truth: 'fail', pred: 'fail' },
    { truth: 'unsupported', pred: 'unsupported' },
    { truth: 'fail', pred: 'review' },
  ]);
  assert.equal(coverage.decided, 3);
  assert.equal(coverage.total, 4);
  assert.equal(coverage.coverage.value, 0.75);
  assert.equal(coverage.strictAccuracy.value, 0.75);
  assert.equal(coverage.reviewCount, 1);
});

test('Cohen kappa 只在可计算的双标对上得出', () => {
  const kappa = cohenKappa([
    { a: 'pass', b: 'pass' },
    { a: 'pass', b: 'fail' },
    { a: 'fail', b: 'fail' },
    { a: 'fail', b: 'fail' },
  ]);
  assert.equal(kappa, 0.5);
  assert.equal(cohenKappa([]), null);
});

test('总指标同时产出 AI/规则矩阵与分组准确率', () => {
  const items = [
    { truth: 'pass', stratum: 'core', split: 'dev', module: 'device' },
    { truth: 'fail', stratum: 'boundary', split: 'holdout', module: 'lighting' },
  ];
  const metrics = computeGoldenMetrics({
    items,
    aiPoints: [
      { ...items[0], pred: 'pass' },
      { ...items[1], pred: 'unsupported' },
    ],
    rulePoints: [
      { ...items[0], pred: 'pass' },
      { ...items[1], pred: 'fail' },
    ],
    errors: 0,
    generatedAt: '2026-12-10T00:00:00.000Z',
  });
  assert.equal(metrics.total, 2);
  assert.equal(metrics.ai.matrix3.rows.pass.pass, 1);
  assert.equal(metrics.ai.boundary.failPredUnsupported, 1);
  assert.equal(metrics.ruleCoverage.decided, 2);
  assert.equal(metrics.ruleCoverage.strictAccuracy.value, 1);
  assert.equal(metrics.perSplit.length, 2);
});

test('分层抽样 RNG 固定种子可复现', () => {
  const first = shuffleWithRandom([1, 2, 3, 4, 5], createSeededRandom(20261210));
  const second = shuffleWithRandom([1, 2, 3, 4, 5], createSeededRandom(20261210));
  assert.deepEqual(first, second);
  assert.notDeepEqual(first, [1, 2, 3, 4, 5]);
});
