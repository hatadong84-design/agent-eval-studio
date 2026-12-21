import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';

export const TEST_RUNTIME_ROOT =
  process.env.TEST_RUNTIME_ROOT || join(tmpdir(), 'agent-eval-studio');
export const TEST_RUNTIME_DIR = join(TEST_RUNTIME_ROOT, 'runtime');
export const TEST_DATA_DIR = join(TEST_RUNTIME_DIR, 'data');
export const TEST_SHOTS_ROOT = join(TEST_RUNTIME_ROOT, 'shots');
export const TEST_REPORTS_ROOT = join(TEST_RUNTIME_ROOT, 'reports');
export const TEST_PROGRESS_ROOT = join(TEST_RUNTIME_ROOT, 'progress');
export const TEST_LOGS_ROOT = join(TEST_RUNTIME_ROOT, 'logs');
export const TEST_SITE_KEY = process.env.TEST_SITE_KEY?.trim() || 'default';

const SOURCE_ROOT_CANDIDATES = [
  resolve(__dirname, '../../../runner'),
  resolve(process.cwd(), 'runner'),
];
const SOURCE_DB_CANDIDATES = ['cases_seed.db', 'cases_mvp.db', 'cases.db'];
const SOURCE_KEY_FILE = '.source-key';
const CASE_OVERLAY_CANDIDATES = [
  join(TEST_RUNTIME_DIR, 'overlay_cases.py'),
  resolve(__dirname, '../../../runner/overlay_cases.py'),
  resolve(process.cwd(), 'runner/overlay_cases.py'),
];

export interface PreparedRuntime {
  root: string;
  dbPath: string;
  sourceDb: string;
  sourceKey: string;
}

export function ensureTestDirs(): void {
  for (const dir of [
    TEST_RUNTIME_ROOT,
    TEST_RUNTIME_DIR,
    TEST_DATA_DIR,
    TEST_SHOTS_ROOT,
    TEST_REPORTS_ROOT,
    TEST_PROGRESS_ROOT,
    TEST_LOGS_ROOT,
  ]) {
    mkdirSync(dir, { recursive: true });
  }
}

export function resolveCaseOverlayScript(): string {
  for (const candidate of CASE_OVERLAY_CANDIDATES) {
    if (existsSync(candidate)) return candidate;
  }
  throw new Error('用例执行源叠加脚本不存在：请检查 runner/overlay_cases.py');
}

export function resolveSourceRoot(): string {
  for (const candidate of SOURCE_ROOT_CANDIDATES) {
    if (existsSync(join(candidate, 'run.py'))) {
      return candidate;
    }
  }
  throw new Error('Python 执行包不存在：请检查 runner 目录');
}

export function resolveSourceDb(): string {
  const sourceRoot = resolveSourceRoot();
  for (const name of SOURCE_DB_CANDIDATES) {
    const candidate = join(sourceRoot, 'data', name);
    if (existsSync(candidate)) {
      return candidate;
    }
  }
  return '';
}

function listPythonSources(): string[] {
  const sourceRoot = resolveSourceRoot();
  const files: string[] = [];
  for (const sub of ['adapters', 'core']) {
    const dir = join(sourceRoot, sub);
    if (!existsSync(dir)) continue;
    for (const item of readdirSync(dir, { recursive: true })) {
      const normalized = `${sub}/${String(item).split(sep).join('/')}`;
      if (normalized.endsWith('.py')) {
        files.push(normalized);
      }
    }
  }
  return files.sort();
}

function buildSourceKey(sourceDb: string): string {
  const sourceRoot = resolveSourceRoot();
  const dbPart =
    sourceDb && existsSync(sourceDb)
      ? (() => {
          const st = statSync(sourceDb);
          return `${sourceDb}:${st.size}:${Math.round(st.mtimeMs)}`;
        })()
      : 'no-seed-db';
  const scripts = [
    'run.py',
    'dump_sqlite.py',
    'prepare_batch_db.py',
    'overlay_cases.py',
    ...listPythonSources(),
  ]
    .map((name) => {
      const target = join(sourceRoot, name);
      if (!existsSync(target)) return `${name}:missing`;
      const stat = statSync(target);
      return `${name}:${stat.size}:${Math.round(stat.mtimeMs)}`;
    })
    .join('|');
  return `${dbPart}:${scripts}`;
}

export function prepareRuntime(force = false): PreparedRuntime {
  ensureTestDirs();
  const sourceDb = resolveSourceDb();
  const sourceKey = buildSourceKey(sourceDb);
  const markerPath = join(TEST_RUNTIME_DIR, SOURCE_KEY_FILE);
  const currentKey = existsSync(markerPath)
    ? readFileSync(markerPath, 'utf8').trim()
    : '';
  const dbPath = join(TEST_DATA_DIR, 'cases.db');

  if (
    !force &&
    existsSync(join(TEST_RUNTIME_DIR, 'run.py')) &&
    currentKey === sourceKey
  ) {
    return { root: TEST_RUNTIME_DIR, dbPath, sourceDb, sourceKey };
  }

  rmSync(TEST_RUNTIME_DIR, { recursive: true, force: true });
  cpSync(resolveSourceRoot(), TEST_RUNTIME_DIR, {
    recursive: true,
    force: true,
    filter: (src) => !src.includes('__pycache__') && !src.includes('.pytest_cache'),
  });
  ensureTestDirs();
  if (sourceDb && existsSync(sourceDb)) {
    cpSync(sourceDb, dbPath);
  }
  writeFileSync(markerPath, sourceKey, 'utf8');
  return { root: TEST_RUNTIME_DIR, dbPath, sourceDb, sourceKey };
}

export function batchShotsDir(batchId: string): string {
  return join(TEST_SHOTS_ROOT, batchId);
}

export function batchReportsDir(batchId: string): string {
  return join(TEST_REPORTS_ROOT, batchId);
}

export function batchProgressPath(batchId: string): string {
  return join(TEST_PROGRESS_ROOT, `${batchId}.json`);
}

export function batchLogPath(batchId: string): string {
  return join(TEST_LOGS_ROOT, `${batchId}.log`);
}

export function batchDbPath(batchId: string): string {
  return join(TEST_DATA_DIR, 'batches', `${batchId}.db`);
}

export function batchAttachmentsDir(batchId: string): string {
  return join(TEST_DATA_DIR, 'batches', `${batchId}-attachments`);
}

export function batchAttachmentsMapPath(batchId: string): string {
  return join(TEST_DATA_DIR, 'batches', `${batchId}-attachments.json`);
}

export function ensureBatchDirs(batchId: string): void {
  ensureTestDirs();
  mkdirSync(batchShotsDir(batchId), { recursive: true });
  mkdirSync(batchReportsDir(batchId), { recursive: true });
  mkdirSync(join(TEST_DATA_DIR, 'batches'), { recursive: true });
}
