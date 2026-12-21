import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  DRIZZLE_DATABASE,
  type PostgresJsDatabase,
} from '@server/platform-core';
import { desc, eq, sql } from 'drizzle-orm';
import {
  isTestExecutorEnvKey,
  type TestExecutorEnvKey,
  type TestExecutorHealth,
} from '@shared/api.interface';
import {
  testExecutorHeartbeat,
  testWorker,
} from '../../database/schema';
import { BrowserRuntimeService } from '../browser-runtime/browser-runtime.service';
import {
  configuredExecutorMode,
  effectiveExecutorMode,
  pinExecutorMode,
  WORKER_OFFLINE_MS,
  type ExecutorMode,
} from './test-executor-mode';

const EXECUTOR_BOOT_ID = randomUUID().slice(0, 12);
const MAX_ERROR_LENGTH = 800;
const logger = new Logger('TestBenchExecutor');

type HeartbeatRow = typeof testExecutorHeartbeat.$inferSelect;

@Injectable()
export class TestBenchExecutorService {
  constructor(
    @Inject(DRIZZLE_DATABASE) private readonly db: PostgresJsDatabase,
    private readonly browserRuntime: BrowserRuntimeService,
  ) {}

  /** 请求侧用 req.userContext.env，自动化任务只认显式配置的 TEST_EXECUTOR_ENV，不猜 NODE_ENV */
  resolveEnvKey(requestEnv?: string): TestExecutorEnvKey | null {
    const fromRequest = (requestEnv ?? '').trim();
    if (isTestExecutorEnvKey(fromRequest)) {
      return fromRequest;
    }
    const configured = (process.env.TEST_EXECUTOR_ENV ?? '').trim();
    if (isTestExecutorEnvKey(configured)) {
      return configured;
    }
    return null;
  }

  resolveMode(): ExecutorMode {
    return effectiveExecutorMode();
  }

  private modeReady: Promise<void> | null = null;

  /**
   * 配置为 worker 但没有任何在线 Worker 时，自动按云上内联执行：
   * 环境变量被改回 worker 也不会让页面停留在「Worker 离线」或挡住开始执行。
   */
  ensureEffectiveMode(): Promise<void> {
    if (!this.modeReady) {
      this.modeReady = this.resolveEffectiveMode();
    }
    return this.modeReady;
  }

  private async resolveEffectiveMode(): Promise<void> {
    const configured = configuredExecutorMode();
    if (configured !== 'worker') {
      pinExecutorMode(configured);
      return;
    }
    try {
      const [row] = await this.db
        .select({ lastHeartbeatAt: testWorker.lastHeartbeatAt })
        .from(testWorker)
        .orderBy(desc(testWorker.lastHeartbeatAt))
        .limit(1);
      const age = row?.lastHeartbeatAt
        ? Date.now() - row.lastHeartbeatAt.getTime()
        : Number.POSITIVE_INFINITY;
      if (age <= WORKER_OFFLINE_MS) {
        pinExecutorMode('worker');
        return;
      }
      pinExecutorMode('inline');
      logger.warn(
        '未检测到在线 Worker，执行端自动切换为云上内联执行',
      );
    } catch (error) {
      pinExecutorMode('inline');
      logger.warn(
        `执行端在线判定失败，按云上内联执行：${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  bootId(): string {
    return EXECUTOR_BOOT_ID;
  }

  kernelPresent(): boolean {
    return this.browserRuntime.kernelPresent();
  }

  async verifyKernel(): Promise<{ ok: boolean; detail: string }> {
    const result = await this.browserRuntime.verifyKernel();
    return { ok: result.ok, detail: result.detail };
  }

  async readHeartbeat(
    envKey: TestExecutorEnvKey,
  ): Promise<HeartbeatRow | null> {
    const [row] = await this.db
      .select()
      .from(testExecutorHeartbeat)
      .where(eq(testExecutorHeartbeat.key, envKey))
      .limit(1);
    return row ?? null;
  }

  async recordCheck(input: {
    envKey: TestExecutorEnvKey;
    mode: string;
    activeBatchId: string | null;
    kernelVerified: boolean;
    kernelPresent: boolean;
    pythonVersion?: string | null;
    error?: string | null;
  }): Promise<void> {
    const now = new Date();
    const errorText = input.error
      ? input.error.slice(0, MAX_ERROR_LENGTH)
      : null;
    const preserveError = input.error === undefined;
    await this.db
      .insert(testExecutorHeartbeat)
      .values({
        key: input.envKey,
        mode: input.mode,
        bootId: EXECUTOR_BOOT_ID,
        kernelPresent: input.kernelPresent,
        lastCheckKernelVerified: input.kernelVerified,
        activeBatchId: input.activeBatchId,
        lastSeenAt: now,
        lastCheckAt: now,
        consecutiveFailures: errorText ? 1 : 0,
        lastError: errorText,
        pythonVersion: input.pythonVersion ?? null,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: testExecutorHeartbeat.key,
        set: {
          mode: input.mode,
          bootId: EXECUTOR_BOOT_ID,
          kernelPresent: input.kernelPresent,
          lastCheckKernelVerified: input.kernelVerified,
          activeBatchId: input.activeBatchId,
          lastSeenAt: now,
          lastCheckAt: now,
          consecutiveFailures: preserveError
            ? sql`${testExecutorHeartbeat.consecutiveFailures}`
            : errorText
              ? sql`${testExecutorHeartbeat.consecutiveFailures} + 1`
              : 0,
          lastError: preserveError
            ? sql`${testExecutorHeartbeat.lastError}`
            : errorText,
          pythonVersion: input.pythonVersion ?? null,
          updatedAt: now,
        },
      });
  }

  async setAutoResume(
    envKey: TestExecutorEnvKey,
    autoResume: boolean,
  ): Promise<void> {
    const now = new Date();
    await this.db
      .insert(testExecutorHeartbeat)
      .values({
        key: envKey,
        bootId: EXECUTOR_BOOT_ID,
        autoResume,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: testExecutorHeartbeat.key,
        set: { autoResume, updatedAt: now },
      });
  }

  async getHealth(input: {
    envKey: TestExecutorEnvKey | null;
    activeBatchId: string | null;
    resumableCount: number;
    resumableBatchId: string | null;
  }): Promise<TestExecutorHealth> {
    const row = input.envKey
      ? await this.readHeartbeat(input.envKey)
      : null;
    return {
      mode: this.resolveMode(),
      envKey: input.envKey,
      envKeyMissing: input.envKey === null,
      kernelPresent: this.kernelPresent(),
      lastCheckKernelVerified: row?.lastCheckKernelVerified ?? false,
      lastSeenAt: row?.lastSeenAt ? row.lastSeenAt.toISOString() : null,
      lastCheckAt: row?.lastCheckAt ? row.lastCheckAt.toISOString() : null,
      consecutiveFailures: row?.consecutiveFailures ?? 0,
      lastError: row?.lastError ?? null,
      pythonVersion: row?.pythonVersion ?? null,
      activeBatchId: input.activeBatchId,
      autoResume: row?.autoResume ?? true,
      resumableCount: input.resumableCount,
      resumableBatchId: input.resumableBatchId,
    };
  }
}
