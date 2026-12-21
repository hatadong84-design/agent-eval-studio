import {
  BadRequestException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  DRIZZLE_DATABASE,
  type PostgresJsDatabase,
} from '@server/platform-core';
import { eq } from 'drizzle-orm';
import type {
  RetryTestBatchRestoreResponse,
  TestCase,
  TestWriteBaseline,
  TestWritePolicy,
  TestWritePreflightRequest,
  TestWritePreflightResponse,
} from '@shared/api.interface';
import { testBatch } from '../../database/schema';
import { parseWriteBaseline } from './test-bench.mapper';
import {
  allowedWriteSns,
  getWritePolicy,
  isWriteCase,
  validateWriteCases,
} from './test-bench-write-policy';
import { TestBenchPythonService } from './test-bench-python.service';

const stringList = (value: unknown): string[] =>
  Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string')
    : [];

const objectValue = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

@Injectable()
export class TestBenchWriteService {
  constructor(
    @Inject(DRIZZLE_DATABASE) private readonly db: PostgresJsDatabase,
    private readonly python: TestBenchPythonService,
  ) {}

  policy(): TestWritePolicy {
    return getWritePolicy();
  }

  validateCases(cases: TestCase[]): string[] {
    return validateWriteCases(cases);
  }

  isWriteBatch(cases: TestCase[]): boolean {
    return cases.some((item) => isWriteCase(item));
  }

  async preflight(
    dto: TestWritePreflightRequest,
  ): Promise<TestWritePreflightResponse> {
    const sn = String(dto.sn || '').trim();
    const payload = await this.python.writePreflight(sn, dto.bright ?? 0);
    const blockers = stringList(payload.blockers);
    if (sn && !allowedWriteSns().includes(sn)) {
      blockers.unshift(`目标设备不在白名单：${sn}`);
    }
    const baseline = parseWriteBaseline(payload.baseline);
    return {
      sn,
      online: payload.online === true,
      canStart: blockers.length === 0,
      blockers: Array.from(new Set(blockers)),
      baseline,
      schedule: objectValue(payload.schedule),
    };
  }

  async baselineForCases(cases: TestCase[]): Promise<TestWriteBaseline | null> {
    const writeCase = cases.find((item) => isWriteCase(item));
    const sn = writeCase?.writeSpec?.sn;
    if (!sn) return null;
    const snapshot = await this.python.readTelemetry(sn);
    return parseWriteBaseline(snapshot);
  }

  async retryRestore(
    batchId: string,
    userId: string,
  ): Promise<RetryTestBatchRestoreResponse> {
    const [batch] = await this.db
      .select()
      .from(testBatch)
      .where(eq(testBatch.id, batchId))
      .limit(1);
    if (!batch) throw new NotFoundException('批次不存在');
    if (batch.safety !== 'controlled') {
      throw new BadRequestException('只有受控 A 级批次可以执行复原');
    }
    const baseline = parseWriteBaseline(batch.writeBaseline);
    if (!baseline?.sn || typeof baseline.bright !== 'number') {
      throw new BadRequestException('批次没有可用的初始亮度基线');
    }
    let ok = false;
    try {
      const result = await this.python.restoreBrightness(
        baseline.sn,
        baseline.bright,
      );
      ok = result.ok === true;
    } catch {
      ok = false;
    }
    const checkedAt = new Date();
    await this.db
      .update(testBatch)
      .set({
        restoreStatus: ok ? 'confirmed' : 'failed',
        restoreCheckedAt: checkedAt,
        updatedAt: checkedAt,
        ...(userId ? { updatedBy: userId } : {}),
      })
      .where(eq(testBatch.id, batchId));
    return {
      batchId,
      restoreStatus: ok ? 'confirmed' : 'failed',
      checkedAt: checkedAt.toISOString(),
    };
  }
}
