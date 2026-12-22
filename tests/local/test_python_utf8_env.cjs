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

test('TestBenchPythonService.buildEnv 在 openai_api 模式下免登录校验、无镜像硬编码并透传规则配置', () => {
  const saved = {
    TEST_SITE_KEY: process.env.TEST_SITE_KEY,
    BASE_URL: process.env.BASE_URL,
    LOGIN_USER: process.env.LOGIN_USER,
    LOGIN_PASS: process.env.LOGIN_PASS,
    PLAYWRIGHT_DOWNLOAD_HOST: process.env.PLAYWRIGHT_DOWNLOAD_HOST,
    EVAL_RULES_CONFIG: process.env.EVAL_RULES_CONFIG,
    GENERIC_WEB_ADAPTER_CONFIG: process.env.GENERIC_WEB_ADAPTER_CONFIG,
    LLM_MODEL: process.env.LLM_MODEL,
  };
  try {
    process.env.TEST_SITE_KEY = 'openai_api';
    process.env.BASE_URL = 'https://api.example.invalid/v1';
    delete process.env.LOGIN_USER;
    delete process.env.LOGIN_PASS;
    delete process.env.PLAYWRIGHT_DOWNLOAD_HOST;
    process.env.EVAL_RULES_CONFIG = '/tmp/rules.yaml';
    process.env.GENERIC_WEB_ADAPTER_CONFIG = '/tmp/dify.yaml';
    process.env.LLM_MODEL = 'gpt-4o-mini';

    const service = new TestBenchPythonService(
      { getEnvPatch: () => ({}), browsersPath: '' },
      {},
    );
    const env = service.buildEnv(
      { root: process.cwd(), dbPath: '', sourceDb: '', sourceKey: '' },
      true,
    );
    assert.equal(env.TEST_SITE_KEY, 'openai_api');
    assert.equal(env.PLAYWRIGHT_DOWNLOAD_HOST, undefined);
    assert.equal(env.EVAL_RULES_CONFIG, '/tmp/rules.yaml');
    assert.equal(env.GENERIC_WEB_ADAPTER_CONFIG, '/tmp/dify.yaml');
    assert.equal(env.LLM_MODEL, 'gpt-4o-mini');
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});
