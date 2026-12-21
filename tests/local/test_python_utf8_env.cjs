const assert = require('node:assert/strict');
const { test } = require('node:test');
const { execFileSync } = require('node:child_process');
const { transformFileSync } = require('@swc/core');

require.extensions['.ts'] = (module, filename) => {
  const { code } = transformFileSync(filename, {
    jsc: { parser: { syntax: 'typescript', decorators: true } },
    module: { type: 'commonjs' },
    sourceMaps: false,
  });
  module._compile(code, filename);
};

const {
  TestBenchPythonService,
} = require('../../server/modules/test-bench/test-bench-python.service.ts');

test('TestBenchPythonService.buildEnv 强制注入 UTF-8 环境变量，防止 Windows 子进程中文输出乱码', () => {
  const prevUtf8 = process.env.PYTHONUTF8;
  const prevIo = process.env.PYTHONIOENCODING;
  delete process.env.PYTHONUTF8;
  delete process.env.PYTHONIOENCODING;
  try {
    const service = new TestBenchPythonService(
      {
        getEnvPatch: () => ({}),
        browsersPath: '',
      },
      {},
    );
    const env = service.buildEnv(
      {
        root: process.cwd(),
        dbPath: '',
        sourceDb: '',
        sourceKey: '',
      },
      false,
    );

    assert.equal(env.PYTHONUTF8, '1');
    assert.equal(env.PYTHONIOENCODING, 'utf-8');

    const pythonBin =
      process.env.PYTHON_BIN?.trim() ||
      (process.platform === 'win32' ? 'python' : 'python3');
    const expected = '演示站点当前运行状态：在线节点总数 45 个，在线率 62.2%';
    const stdout = execFileSync(
      pythonBin,
      [
        '-c',
        `import json; print(json.dumps({"answer": "${expected}"}, ensure_ascii=False))`,
      ],
      {
        env,
        encoding: 'utf8',
      },
    );
    const parsed = JSON.parse(stdout.trim());
    assert.equal(parsed.answer, expected);
    assert.ok(!parsed.answer.includes('\uFFFD'));
  } finally {
    if (prevUtf8 !== undefined) process.env.PYTHONUTF8 = prevUtf8;
    if (prevIo !== undefined) process.env.PYTHONIOENCODING = prevIo;
  }
});
