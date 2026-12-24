const assert = require('node:assert/strict');
const { test } = require('node:test');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const SCRIPT = path.resolve(
  __dirname,
  '../scripts/check-open-source-hygiene.mjs',
);

function runHygiene(cwd, extraArgs = []) {
  return spawnSync(process.execPath, [SCRIPT, ...extraArgs], {
    cwd,
    encoding: 'utf8',
  });
}

test('hygiene 脚本能检出通用密钥、私钥头与自定义词表且绝不回显明文', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aes-hygiene-'));
  try {
    const fakeSecret = ['sk', 'proj', 'ABCDEF1234567890abcdef123456'].join('-');
    const fakeIp = [192, 168, 10, 25].join('.');
    const customTerm = 'AcmeSecretWidget99';
    fs.writeFileSync(
      path.join(tmpDir, 'sample.ts'),
      [
        `const token = "${fakeSecret}";`,
        `const ip = "${fakeIp}";`,
        `const note = "contains ${customTerm}";`,
      ].join('\n'),
      'utf8',
    );
    fs.writeFileSync(
      path.join(tmpDir, '.hygiene-blocklist.local.json'),
      JSON.stringify({ categories: { custom: [customTerm] } }),
      'utf8',
    );

    const res = runHygiene(tmpDir);
    assert.equal(res.status, 1);
    const combined = `${res.stdout}\n${res.stderr}`;
    assert.match(combined, /\[SECRET_PREFIX\]/);
    assert.match(combined, /\[PRIVATE_IPV4\]/);
    assert.match(combined, /\[BLOCKLIST:CUSTOM\]/);
    // 绝不回显敏感明文
    assert.ok(!combined.includes(fakeSecret));
    assert.ok(!combined.includes(customTerm));
    assert.ok(!combined.includes(fakeIp));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('hygiene 脚本能检出飞书/Lark 企业协作链接且绝不回显明文', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aes-hygiene-collab-'));
  try {
    const fakeFeishu = `https://acme.${['feishu', 'cn'].join('.')}/sheets/FakeToken123456`;
    const fakeLark = `https://acme.${['larksuite', 'com'].join('.')}/base/FakeBaseToken987`;
    fs.writeFileSync(
      path.join(tmpDir, 'config.ts'),
      [`export const a = "${fakeFeishu}";`, `export const b = "${fakeLark}";`].join(
        '\n',
      ),
      'utf8',
    );
    const res = runHygiene(tmpDir, ['--no-local-blocklist']);
    assert.equal(res.status, 1);
    const combined = `${res.stdout}\n${res.stderr}`;
    assert.match(combined, /\[PRIVATE_COLLAB_URL\]/);
    assert.ok(!combined.includes(fakeFeishu));
    assert.ok(!combined.includes(fakeLark));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('hygiene 脚本在无本地词表与 --no-local-blocklist 模式下均可正常通过干净目录', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aes-hygiene-clean-'));
  try {
    fs.writeFileSync(
      path.join(tmpDir, 'clean.ts'),
      'export const endpoint = "http://127.0.0.1:3000/api";\nexport const email = "demo@example.com";\n',
      'utf8',
    );
    const resDefault = runHygiene(tmpDir);
    assert.equal(resDefault.status, 0);
    assert.match(resDefault.stdout, /HYGIENE PASS \(0 findings/);

    const resNoLocal = runHygiene(tmpDir, ['--no-local-blocklist']);
    assert.equal(resNoLocal.status, 0);
    assert.match(resNoLocal.stdout, /HYGIENE PASS \(0 findings/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('hygiene 脚本能扫描 .jsonl 数据集中的密钥与自定义词表且绝不回显明文', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aes-hygiene-jsonl-'));
  try {
    const fakeSecret = ['sk', 'live', '9876543210fedcba98765432'].join('-');
    const customTerm = 'PrivateVendorAlpha88';
    fs.writeFileSync(
      path.join(tmpDir, 'cases.jsonl'),
      JSON.stringify({ seq: 1, content: `key=${fakeSecret} vendor=${customTerm}` }) + '\n',
      'utf8',
    );
    fs.writeFileSync(
      path.join(tmpDir, '.hygiene-blocklist.local.json'),
      JSON.stringify({ categories: { custom: [customTerm] } }),
      'utf8',
    );
    const res = runHygiene(tmpDir);
    assert.equal(res.status, 1);
    const combined = `${res.stdout}\n${res.stderr}`;
    assert.match(combined, /\[SECRET_PREFIX\]/);
    assert.match(combined, /\[BLOCKLIST:CUSTOM\]/);
    assert.ok(!combined.includes(fakeSecret));
    assert.ok(!combined.includes(customTerm));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
