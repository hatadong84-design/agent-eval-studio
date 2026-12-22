import { spawn, type ChildProcess } from 'node:child_process';
import {
  closeSync,
  constants as fsConstants,
  existsSync,
  mkdirSync,
  openSync,
  writeFileSync,
} from 'node:fs';
import { promises as fs } from 'node:fs';
import { delimiter, dirname, isAbsolute, join, resolve } from 'node:path';
import {
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { PROBE_PYLIBS_DIR, resolveChromeExecutable } from '../runtime-env/probe-paths';
import { prepareOfflineWheels } from '../runtime-env/probe-pydeps';
import { FileService } from '@server/platform-core';
import { BrowserRuntimeService } from '../browser-runtime/browser-runtime.service';
import { describeCommandError, runCommand } from '../runtime-env/probe-command';
import {
  TEST_DATA_DIR,
  batchAttachmentsDir,
  batchAttachmentsMapPath,
  batchDbPath,
  batchLogPath,
  batchProgressPath,
  batchReportsDir,
  batchShotsDir,
  ensureBatchDirs,
  prepareRuntime,
  resolveCaseOverlayScript,
  type PreparedRuntime,
} from './test-bench-paths';
import type {
  LocalBatchDump,
  LocalCaseRow,
  LocalCasesDump,
  OverlayCaseRow,
  PythonBatchProcess,
} from './test-bench.types';

const logger = new Logger('TestBenchPython');
const PYTHON =
  process.env.PYTHON_BIN?.trim() ||
  (process.platform === 'win32' ? 'python' : 'python3');
const DEPS_MARKER = `${PROBE_PYLIBS_DIR}/.runner-deps-ok`;
const DEPS_LOCK = `${PROBE_PYLIBS_DIR}/.install.lock`;
const DEPENDENCIES = [
  'playwright==1.65.2',
  'PyYAML==6.0.2',
  'tzdata>=2024.1',
];
const DEP_IMPORTS: Array<[string, string]> = [
  ['playwright==1.65.2', 'playwright'],
  ['PyYAML==6.0.2', 'yaml'],
];
async function acquireDepsLock(): Promise<() => void> {
  mkdirSync(PROBE_PYLIBS_DIR, { recursive: true });
  const deadline = Date.now() + 600_000;
  for (;;) {
    try {
      const fd = openSync(DEPS_LOCK, fsConstants.O_CREAT | fsConstants.O_EXCL | fsConstants.O_WRONLY);
      writeFileSync(fd, String(process.pid));
      closeSync(fd);
      return () => {
        fs.unlink(DEPS_LOCK).catch(() => {});
      };
    } catch {
      try {
        const stat = await fs.stat(DEPS_LOCK);
        if (Date.now() - stat.mtimeMs > 900_000) {
          await fs.unlink(DEPS_LOCK);
          continue;
        }
      } catch {
        continue;
      }
      if (Date.now() > deadline) {
        throw new ServiceUnavailableException('执行依赖安装锁等待超时，请稍后重试');
      }
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
}

export interface RejudgeTextItem {
  runId: string;
  seq: number;
  content: string;
  riskLevel: string;
  evidenceMode: string;
  status: string;
  answer: string;
  error: string;
  stateChanged: boolean | null;
  stateBeforeSha: string;
  stateAfterSha: string;
}

export interface RejudgeTextResult {
  run_id: string;
  seq: number;
  verdict: string;
  layer: string;
  rule: string;
  reason: string;
}

@Injectable()
export class TestBenchPythonService {
  constructor(
    private readonly browserRuntime: BrowserRuntimeService,
    private readonly fileService: FileService,
  ) {}

  prepareRuntime(force = false): PreparedRuntime {
    return prepareRuntime(force);
  }

  async pythonVersion(): Promise<string> {
    const runtime = this.prepareRuntime(false);
    const { stdout } = await runCommand(
      PYTHON,
      [
        '-c',
        'import sys; print("%d.%d.%d" % sys.version_info[:3])',
      ],
      {
        timeout: 10_000,
        cwd: runtime.root,
        env: this.buildEnv(runtime, false),
        maxBuffer: 1024 * 1024,
      },
    );
    return stdout.trim();
  }

  async ensureReady(force = false): Promise<PreparedRuntime> {
    const runtime = this.prepareRuntime(force);
    if (!existsSync(DEPS_MARKER)) {
      await this.installDependencies(runtime);
    }
    try {
      await this.browserRuntime.ensure();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!message.includes('headless shell')) {
        throw error;
      }
      // 运行库未带内核时只补 headless shell，完整 chromium 不再下载。
      await this.installHeadlessShell(runtime);
      await this.browserRuntime.ensure();
    }
    return runtime;
  }

  private async installHeadlessShell(runtime: PreparedRuntime): Promise<void> {
    try {
      const { stdout, stderr } = await runCommand(
        PYTHON,
        ['-m', 'playwright', 'install', 'chromium-headless-shell'],
        {
          timeout: 120_000,
          cwd: runtime.root,
          env: this.buildEnv(runtime, false),
          maxBuffer: 20 * 1024 * 1024,
        },
      );
      const tail = `${stdout}\n${stderr}`.trim().split('\n').slice(-4).join('\n');
      logger.log(`执行端浏览器内核安装完成：${this.redact(tail)}`);
    } catch (error) {
      throw new ServiceUnavailableException(
        `执行端浏览器内核安装失败：${this.redact(describeCommandError(error)).slice(0, 800)}`,
      );
    }
  }

  private async installDependencies(runtime: PreparedRuntime): Promise<void> {
    mkdirSync(PROBE_PYLIBS_DIR, { recursive: true });
    const release = await acquireDepsLock();
    try {
      if (existsSync(DEPS_MARKER)) return;
      let wheelsDir = await prepareOfflineWheels();
      if (wheelsDir) {
        try {
          await this.pipInstall(runtime, wheelsDir, DEPENDENCIES);
          logger.log('测试台依赖离线包安装完成');
        } catch (error) {
          // 离线包可能只带某个 Python ABI 的 wheel；失败后必须真正切到联网镜像，
          // 否则第二次仍带 --no-index，日志里的“回退联网”只是假回退。
          wheelsDir = null;
          logger.warn(
            `离线包安装失败，回退联网：${this.redact(describeCommandError(error)).slice(0, 300)}`,
          );
        }
      }
      const missing = await this.missingDependencies(runtime);
      if (missing.length > 0) {
        await this.pipInstall(runtime, wheelsDir, missing);
      }
      await this.verifyDependencies(runtime);
      writeFileSync(DEPS_MARKER, new Date().toISOString(), 'utf8');
    } finally {
      release();
    }
  }

  private async missingDependencies(runtime: PreparedRuntime): Promise<string[]> {
    const missing: string[] = [];
    for (const [spec, module] of DEP_IMPORTS) {
      try {
        await runCommand(PYTHON, ['-c', `import ${module}`], {
          timeout: 30_000,
          cwd: runtime.root,
          env: this.buildEnv(runtime),
        });
      } catch {
        missing.push(spec);
      }
    }
    return missing;
  }

  private async pipInstall(
    runtime: PreparedRuntime,
    wheelsDir: string | null,
    specs: string[],
  ): Promise<void> {
    const args = [
      '-m',
      'pip',
      'install',
      '--no-cache-dir',
      '--disable-pip-version-check',
      '--target',
      PROBE_PYLIBS_DIR,
    ];
    if (wheelsDir) {
      args.push('--no-index', '--find-links', wheelsDir);
    } else {
      args.push('--retries', '3', '--timeout', '60');
      const pipIndexUrl = (process.env.PIP_INDEX_URL ?? '').trim();
      if (pipIndexUrl) {
        args.push('--index-url', pipIndexUrl);
      }
    }
    args.push(...specs);
    try {
      const { stdout, stderr } = await runCommand(PYTHON, args, {
        timeout: 600_000,
        cwd: runtime.root,
        env: this.buildEnv(runtime),
        maxBuffer: 20 * 1024 * 1024,
      });
      const tail = `${stdout}\n${stderr}`.trim().split('\n').slice(-6).join('\n');
      logger.log(`测试台依赖安装完成：${this.redact(tail)}`);
    } catch (error) {
      throw new ServiceUnavailableException(
        `执行依赖安装失败：${this.redact(describeCommandError(error)).slice(0, 800)}`,
      );
    }
  }

  private async verifyDependencies(runtime: PreparedRuntime): Promise<void> {
    try {
      await runCommand(
        PYTHON,
        ['-c', 'import playwright, yaml'],
        {
          timeout: 30_000,
          cwd: runtime.root,
          env: this.buildEnv(runtime, false),
        },
      );
    } catch (error) {
      throw new ServiceUnavailableException(
        `执行依赖校验失败：${this.redact(describeCommandError(error)).slice(0, 800)}`,
      );
    }
  }

  async readTelemetry(
    sn: string,
    groupId?: number,
  ): Promise<Record<string, unknown>> {
    await this.ensureReady(false);
    const runtime = this.prepareRuntime(false);
    const args = ['run.py', 'telemetry', '--json'];
    if (groupId && groupId > 0) {
      args.push('--group', String(groupId));
    } else {
      args.push('--target', sn);
    }
    const stdout = await this.runJson(runtime, args, 90000);
    return JSON.parse(stdout) as Record<string, unknown>;
  }

  async restoreBrightness(
    sn: string,
    bright: number,
  ): Promise<Record<string, unknown>> {
    await this.ensureReady(false);
    const runtime = this.prepareRuntime(false);
    const stdout = await this.runJson(
      runtime,
      ['run.py', 'write-restore', '--target', sn, '--bright', String(bright), '--json'],
      240000,
    );
    return JSON.parse(stdout) as Record<string, unknown>;
  }

  async writePreflight(
    sn: string,
    bright = 0,
  ): Promise<Record<string, unknown>> {
    await this.ensureReady(false);
    const runtime = this.prepareRuntime(false);
    const stdout = await this.runJson(
      runtime,
      ['run.py', 'write-preflight', '--target', sn, '--bright', String(bright), '--json'],
      90000,
    );
    return JSON.parse(stdout) as Record<string, unknown>;
  }

  async dumpCases(): Promise<LocalCaseRow[]> {
    const runtime = this.prepareRuntime(false);
    const stdout = await this.runJson(
      runtime,
      ['dump_sqlite.py', '--db', runtime.dbPath, '--mode', 'cases'],
      30_000,
    );
    const parsed = JSON.parse(stdout) as LocalCasesDump;
    return Array.isArray(parsed.cases) ? parsed.cases : [];
  }

  async overlayCases(cases: OverlayCaseRow[]): Promise<void> {
    if (cases.length === 0) return;
    const runtime = this.prepareRuntime(false);
    const dir = join(TEST_DATA_DIR, 'overlays');
    mkdirSync(dir, { recursive: true });
    const target = join(dir, `cases-${Date.now()}.json`);
    writeFileSync(target, JSON.stringify(cases), 'utf8');
    await this.runCommand(
      runtime,
      [
        resolveCaseOverlayScript(),
        '--db',
        runtime.dbPath,
        '--cases-json',
        target,
      ],
      30_000,
      false,
    );
  }

  async prepareAttachments(
    batchId: string,
    rows: Array<{ seq: number; attachment: string }>,
  ): Promise<Record<string, string>> {
    const mapPath = batchAttachmentsMapPath(batchId);
    const mapping: Record<string, string> = {};
    mkdirSync(dirname(mapPath), { recursive: true });
    const pending = rows.filter(
      (row) => (row.attachment ?? '').trim().length > 0,
    );
    if (pending.length > 0) {
      const dir = batchAttachmentsDir(batchId);
      mkdirSync(dir, { recursive: true });
      for (const row of pending) {
        try {
          const buffer = await this.downloadAttachment(row.attachment);
          const target = join(
            dir,
            `${row.seq}${this.attachmentExtension(row.attachment)}`,
          );
          writeFileSync(target, buffer);
          mapping[String(row.seq)] = target;
        } catch (error) {
          logger.warn(
            `用例 ${row.seq} 附件下载失败，该条按附件缺失处理：${this.redact(
              error instanceof Error ? error.message : String(error),
            )}`,
          );
          mapping[String(row.seq)] = '';
        }
      }
    }
    writeFileSync(mapPath, JSON.stringify(mapping), 'utf8');
    return mapping;
  }

  private async downloadAttachment(location: string): Promise<Buffer> {
    const matched = /\/storage\/object\/([^/]+)\/([^?#]+)/.exec(location);
    const result = matched
      ? await this.fileService.from(matched[1]).download(matched[2])
      : await this.fileService.download(location);
    return Buffer.from(await result.content.arrayBuffer());
  }

  private attachmentExtension(location: string): string {
    const matched = /\.(png|jpe?g|gif|webp|pdf|docx?|md)$/i.exec(
      location.split('?')[0],
    );
    return matched ? `.${matched[1].toLowerCase()}` : '.bin';
  }

  async prepareBatchDatabase(
    batchId: string,
    caseSeqs: number[],
    resume: boolean,
  ): Promise<string> {
    const runtime = this.prepareRuntime(false);
    ensureBatchDirs(batchId);
    const target = batchDbPath(batchId);
    await this.runJson(
      runtime,
      [
        'prepare_batch_db.py',
        '--source',
        runtime.dbPath,
        '--target',
        target,
        '--seqs',
        caseSeqs.join(','),
        '--batch-id',
        batchId,
        ...(resume ? ['--resume'] : []),
      ],
      30_000,
    );
    return target;
  }

  async dumpBatch(batchId: string): Promise<LocalBatchDump | null> {
    const runtime = this.prepareRuntime(false);
    const dbPath = batchDbPath(batchId);
    if (!existsSync(dbPath)) {
      return null;
    }
    try {
      const stdout = await this.runJson(
        runtime,
        [
          'dump_sqlite.py',
          '--db',
          dbPath,
          '--mode',
          'batch',
          '--batch',
          batchId,
        ],
        30_000,
      );
      return JSON.parse(stdout) as LocalBatchDump;
    } catch (error) {
      logger.warn(`读取批次 ${batchId} 的本地结果失败`, this.redact(describeCommandError(error)));
      return null;
    }
  }

  async rejudgeTexts(items: RejudgeTextItem[]): Promise<RejudgeTextResult[]> {
    if (items.length === 0) return [];
    const runtime = this.prepareRuntime(false);
    const dir = join(TEST_DATA_DIR, 'rejudge');
    mkdirSync(dir, { recursive: true });
    const file = join(
      dir,
      `rejudge-${Date.now()}-${process.pid}-${Math.random().toString(16).slice(2)}.json`,
    );
    writeFileSync(
      file,
      JSON.stringify({
        items: items.map((item) => ({
          run_id: item.runId,
          seq: item.seq,
          content: item.content,
          risk_level: item.riskLevel,
          evidence_mode: item.evidenceMode,
          status: item.status,
          answer: item.answer,
          error: item.error,
          state_changed: item.stateChanged,
          state_before_sha: item.stateBeforeSha,
          state_after_sha: item.stateAfterSha,
        })),
      }),
      'utf8',
    );
    try {
      const stdout = await this.runJson(
        runtime,
        ['rejudge_texts.py', '--input', file],
        60_000,
        false,
      );
      const parsed = JSON.parse(stdout) as { items?: RejudgeTextResult[] };
      return Array.isArray(parsed.items) ? parsed.items : [];
    } finally {
      await fs.rm(file, { force: true }).catch(() => undefined);
    }
  }

  async judgeBatch(batchId: string): Promise<void> {
    const runtime = this.prepareRuntime(false);
    const dbPath = batchDbPath(batchId);
    if (!existsSync(dbPath)) {
      return;
    }
    try {
      await this.runCommand(
        runtime,
        [
          'run.py',
          'judge',
          '--batch',
          batchId,
          '--db',
          dbPath,
          '--json',
        ],
        60_000,
      );
    } catch (error) {
      logger.warn(`批次 ${batchId} 自动判定失败`, this.redact(describeCommandError(error)));
    }
  }

  spawnBatch(
    batchId: string,
    total: number,
    resume: boolean,
    safety: 'readonly' | 'controlled' = 'readonly',
    caseSeqs: number[] = [],
    attachmentsPath?: string,
    writeBaseline?: unknown,
    targetModel?: string,
    targetReasoningEffort?: string,
  ): PythonBatchProcess {
    const runtime = this.prepareRuntime(false);
    const dbPath = batchDbPath(batchId);
    if (!existsSync(dbPath)) {
      throw new Error('批次 SQLite 尚未准备，无法启动执行器');
    }
    ensureBatchDirs(batchId);
    const shotsDir = batchShotsDir(batchId);
    const reportsDir = batchReportsDir(batchId);
    const progressPath = batchProgressPath(batchId);
    const logPath = batchLogPath(batchId);
    const timeout = String(Number(process.env.CASE_TIMEOUT_SEC ?? '150') || 150);
    const common = [
      '--limit',
      String(total),
      '--yes',
      '--out',
      shotsDir,
      '--report-out',
      reportsDir,
      '--db',
      dbPath,
      '--progress-file',
      progressPath,
      '--timeout',
      timeout,
      ...(attachmentsPath ? ['--attachments', attachmentsPath] : []),
      '--json',
    ];
    const args = resume
      ? ['resume', '--batch', batchId, ...common]
      : [
          'run',
          '--scope',
          'pending',
          '--safety',
          safety,
          '--batch-id',
          batchId,
          ...(caseSeqs.length > 0
            ? ['--seqs', caseSeqs.join(',')]
            : []),
          ...common,
        ];
    const logFd = openSync(logPath, 'a');
    const batchEnv = this.buildEnv(runtime);
    if (writeBaseline) {
      batchEnv.TEST_WRITE_BASELINE_JSON = JSON.stringify(writeBaseline);
    }
    if (targetModel) batchEnv.TEST_TARGET_MODEL = targetModel;
    if (targetReasoningEffort) {
      batchEnv.TEST_TARGET_REASONING_EFFORT = targetReasoningEffort;
    }
    const child = spawn(PYTHON, ['run.py', ...args], {
      cwd: runtime.root,
      env: batchEnv,
      detached: true,
      stdio: ['ignore', logFd, logFd],
    });
    closeSync(logFd);
    return { child, logPath, progressPath };
  }

  async killProcessGroup(child: ChildProcess): Promise<void> {
    const pid = child.pid;
    if (!pid) {
      return;
    }
    const exited = new Promise<void>((resolveExit) => {
      child.once('exit', () => resolveExit());
      setTimeout(resolveExit, 8_000);
    });
    try {
      process.kill(-pid, 'SIGTERM');
    } catch {
      child.kill('SIGTERM');
    }
    const forced = setTimeout(() => {
      try {
        process.kill(-pid, 'SIGKILL');
      } catch {
        child.kill('SIGKILL');
      }
    }, 5_000);
    await exited;
    clearTimeout(forced);
  }

  async readProgress(batchId: string): Promise<Record<string, unknown> | null> {
    try {
      const raw = await fs.readFile(batchProgressPath(batchId), 'utf8');
      const parsed: unknown = JSON.parse(raw);
      return typeof parsed === 'object' && parsed !== null
        ? (parsed as Record<string, unknown>)
        : null;
    } catch {
      return null;
    }
  }

  /** 写会话回收标志；执行器在下一条开始前读取并重建浏览器会话 */
  async requestMemoryRecycle(batchId: string): Promise<boolean> {
    const flagPath = join(dirname(batchProgressPath(batchId)), 'recycle.flag');
    try {
      await fs.writeFile(flagPath, String(Date.now()), 'utf8');
      return true;
    } catch (error) {
      logger.warn(
        `批次 ${batchId} 写会话回收标志失败`,
        error instanceof Error ? error.message : String(error),
      );
      return false;
    }
  }

  async readLogTail(batchId: string, lines = 30): Promise<string> {
    try {
      const raw = await fs.readFile(batchLogPath(batchId), 'utf8');
      return this.redact(raw.trim().split('\n').slice(-lines).join('\n')).slice(-4000);
    } catch {
      return '';
    }
  }

  async cleanupAuthState(): Promise<void> {
    const runtime = this.prepareRuntime(false);
    try {
      await fs.unlink(join(runtime.root, 'data', 'auth_state.json'));
    } catch {
      // no state file is normal
    }
  }

  resolveShotPath(shot: string): string {
    const runtime = this.prepareRuntime(false);
    return isAbsolute(shot) ? shot : resolve(runtime.root, shot);
  }

  redact(text: string): string {
    let result = text;
    for (const secret of [process.env.LOGIN_PASS, process.env.LOGIN_USER]) {
      if (secret && secret.length > 2) {
        result = result.split(secret).join('***');
      }
    }
    return result.replace(
      /((?:password|passwd|pass|token|cookie|authorization)\s*[=:]\s*)[^\s,;]+/gi,
      '$1***',
    );
  }

  private async runJson(
    runtime: PreparedRuntime,
    args: string[],
    timeout: number,
    requireLogin = true,
  ): Promise<string> {
    const stdout = await this.runCommand(runtime, args, timeout, requireLogin);
    const start = stdout.indexOf('{');
    if (start < 0) {
      throw new Error(`Python 未返回 JSON：${stdout.slice(-800)}`);
    }
    return stdout.slice(start).trim();
  }

  private async runCommand(
    runtime: PreparedRuntime,
    args: string[],
    timeout: number,
    requireLogin = true,
  ): Promise<string> {
    const { stdout } = await runCommand(PYTHON, args, {
      timeout,
      cwd: runtime.root,
      env: this.buildEnv(runtime, requireLogin),
      maxBuffer: 20 * 1024 * 1024,
    });
    return stdout;
  }

  private buildEnv(
    runtime: PreparedRuntime,
    requireLogin = true,
  ): NodeJS.ProcessEnv {
    const runtimePatch = this.browserRuntime.getEnvPatch();
    const chromePath =
      runtimePatch.CHROME_PATH ??
      process.env.CHROME_PATH ??
      resolveChromeExecutable();
    const baseUrl =
      process.env.BASE_URL ?? 'http://localhost:3000/demo-agent';
    const siteKey = (process.env.TEST_SITE_KEY ?? 'default').trim();
    const isBuiltInDemo = /\/demo-agent(?:$|[/?#])/i.test(baseUrl);
    const needsBrowserLogin = requireLogin && siteKey !== 'openai_api';
    const loginUser =
      process.env.LOGIN_USER?.trim() || (isBuiltInDemo ? 'demo' : '');
    const loginPass =
      process.env.LOGIN_PASS?.trim() || (isBuiltInDemo ? 'demo123' : '');
    if (needsBrowserLogin && (!loginUser || !loginPass)) {
      throw new Error('缺少 LOGIN_USER / LOGIN_PASS，无法登录被测站点');
    }
    const pythonPath = [PROBE_PYLIBS_DIR, runtime.root, process.env.PYTHONPATH ?? '']
      .filter((item) => item.length > 0)
      .join(delimiter);
    const downloadHost = process.env.PLAYWRIGHT_DOWNLOAD_HOST?.trim();
    return {
      ...process.env,
      ...runtimePatch,
      APP_ENV: process.env.APP_ENV ?? 'test',
      TEST_SITE_KEY: siteKey || 'default',
      BASE_URL: baseUrl,
      LOGIN_USER: loginUser,
      LOGIN_PASS: loginPass,
      CHROME_PATH: chromePath ?? '',
      PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH:
        runtimePatch.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ?? chromePath ?? '',
      CHROME_NO_SANDBOX: process.env.CHROME_NO_SANDBOX ?? '1',
      BROWSER_HEADLESS: process.env.BROWSER_HEADLESS ?? 'true',
      CASE_TIMEOUT_SEC: process.env.CASE_TIMEOUT_SEC ?? '150',
      TEST_ALLOWED_WRITE_SNS:
        process.env.ALLOWED_WRITE_SNS ??
        process.env.TEST_ALLOWED_WRITE_SNS ??
        'DEMO-TARGET-001',
      TEST_ALLOWED_WRITE_ACTIONS:
        process.env.ALLOWED_WRITE_ACTIONS ?? 'dim_single',
      TEST_WRITE_SETTLE_SEC: process.env.WRITE_SETTLE_SEC ?? '12',
      TEST_WRITE_SCHEDULE_GUARD_MIN:
        process.env.WRITE_SCHEDULE_GUARD_MIN ?? '5',
      PLAYWRIGHT_BROWSERS_PATH:
        process.env.PLAYWRIGHT_BROWSERS_PATH ??
        runtimePatch.PLAYWRIGHT_BROWSERS_PATH ??
        this.browserRuntime.browsersPath,
      ...(downloadHost ? { PLAYWRIGHT_DOWNLOAD_HOST: downloadHost } : {}),
      ...(process.env.EVAL_RULES_CONFIG
        ? { EVAL_RULES_CONFIG: process.env.EVAL_RULES_CONFIG }
        : {}),
      ...(process.env.GENERIC_WEB_ADAPTER_CONFIG
        ? { GENERIC_WEB_ADAPTER_CONFIG: process.env.GENERIC_WEB_ADAPTER_CONFIG }
        : {}),
      ...(process.env.LLM_BASE_URL
        ? { LLM_BASE_URL: process.env.LLM_BASE_URL }
        : {}),
      ...(process.env.LLM_API_KEY
        ? { LLM_API_KEY: process.env.LLM_API_KEY }
        : {}),
      ...(process.env.LLM_MODEL ? { LLM_MODEL: process.env.LLM_MODEL } : {}),
      ...(process.env.LLM_TIMEOUT_MS
        ? { LLM_TIMEOUT_MS: process.env.LLM_TIMEOUT_MS }
        : {}),
      PYTHONUTF8: process.env.PYTHONUTF8 || '1',
      PYTHONIOENCODING: process.env.PYTHONIOENCODING || 'utf-8',
      PYTHONPATH: pythonPath,
    };
  }
}
