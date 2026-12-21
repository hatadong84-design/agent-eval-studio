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
  formatBatchModelBadge,
  isTestReasoningEffort,
} = require('../../shared/test-bench.interface.ts');

test('优先展示实际模型与推理强度', () => {
  assert.equal(
    formatBatchModelBadge({
      targetModel: 'eval-balanced',
      targetReasoningEffort: 'medium',
      actualModelLabel: 'eval-fast',
      actualModelId: 'eval-fast',
      actualReasoningEffort: 'low',
    }),
    'eval-fast · 轻量',
  );
});

test('尚未回读实际值时回退目标配置', () => {
  assert.equal(
    formatBatchModelBadge({
      targetModel: 'eval-pro',
      targetReasoningEffort: 'high',
    }),
    'eval-pro · 深度',
  );
});

test('历史无模型记录时静默为空', () => {
  assert.equal(formatBatchModelBadge(null), '');
  assert.equal(formatBatchModelBadge({}), '');
});

test('推理强度只接受三档原始值', () => {
  assert.equal(isTestReasoningEffort('low'), true);
  assert.equal(isTestReasoningEffort('medium'), true);
  assert.equal(isTestReasoningEffort('high'), true);
  assert.equal(isTestReasoningEffort('轻量'), false);
  assert.equal(isTestReasoningEffort(''), false);
});
