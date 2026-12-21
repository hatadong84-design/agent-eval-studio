const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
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
  resolveLlmRuntimeStatus,
} = require('../server/platform-core/llm-client.service.ts');
const {
  LocalStorageService,
} = require('../server/platform-core/local-storage.service.ts');
const {
  LocalContextMiddleware,
  RequestContextService,
} = require('../server/platform-core/local-context.middleware.ts');

test('LlmClientService 在无 API Key 或 JUDGE_MODE=mock 时安全降级不抛错', () => {
  const noKey = resolveLlmRuntimeStatus({ LLM_API_KEY: '', JUDGE_MODE: 'llm' });
  assert.equal(noKey.mode, 'mock');
  assert.equal(noKey.configured, false);

  const explicitMock = resolveLlmRuntimeStatus({
    LLM_API_KEY: 'sk-live-demo',
    JUDGE_MODE: 'mock',
  });
  assert.equal(explicitMock.mode, 'mock');

  const live = resolveLlmRuntimeStatus({
    LLM_API_KEY: 'sk-live-demo',
    LLM_BASE_URL: 'https://api.example.com/v1/',
    LLM_MODEL: 'gpt-4o-mini',
    JUDGE_MODE: 'llm',
  });
  assert.equal(live.mode, 'llm');
  assert.equal(live.baseUrl, 'https://api.example.com/v1');
});

test('LocalStorageService 支持自动建目录、保存文件与 readAsBase64DataUri 离线内联', async () => {
  const prevDir = process.env.LOCAL_STORAGE_DIR;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aes-storage-'));
  process.env.LOCAL_STORAGE_DIR = tmpDir;
  try {
    const storage = new LocalStorageService();
    storage.onModuleInit();
    const saved = await storage.saveBuffer(
      'shots/sample.png',
      Buffer.from('fake-png-bytes'),
    );
    assert.equal(saved.publicUrl, '/uploads/shots/sample.png');
    const dataUri = await storage.readAsBase64DataUri('shots/sample.png');
    assert.ok(dataUri.startsWith('data:image/png;base64,'));
    assert.equal(
      Buffer.from(dataUri.split(',')[1], 'base64').toString('utf8'),
      'fake-png-bytes',
    );
  } finally {
    if (prevDir === undefined) delete process.env.LOCAL_STORAGE_DIR;
    else process.env.LOCAL_STORAGE_DIR = prevDir;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('LocalContextMiddleware 在请求对象上挂载单用户本地上下文', () => {
  const reqCtx = new RequestContextService();
  const middleware = new LocalContextMiddleware(reqCtx);
  const req = {};
  let observedUserId = '';
  middleware.use(req, {}, () => {
    observedUserId = reqCtx.get('userId');
  });
  assert.deepEqual(req.localContext, {
    userId: 'local-admin',
    tenantId: 'local-workspace',
    username: 'Admin',
    roles: ['test_operator', 'admin'],
    env: 'local',
  });
  assert.equal(req.userContext.userId, 'local-admin');
  assert.equal(observedUserId, 'local-admin');
});
