import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { basename, extname } from 'node:path';
import {
  BadRequestException,
  GoneException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  PayloadTooLargeException,
} from '@nestjs/common';
import {
  DRIZZLE_DATABASE,
  FileService,
  type PostgresJsDatabase,
} from '@server/platform-core';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { testArtifact, testRun } from '../../database/schema';
import { ProbeEnvironmentService } from '../runtime-env/probe-environment.service';
import type { TestArtifact } from '@shared/api.interface';
import { mapTestArtifact } from './test-bench.mapper';
import { TestBenchPythonService } from './test-bench-python.service';

const logger = new Logger('TestBenchArtifact');
const MAX_BATCH_INLINE_BYTES = 20 * 1024 * 1024;

@Injectable()
export class TestBenchArtifactService {
  constructor(
    @Inject(DRIZZLE_DATABASE) private readonly db: PostgresJsDatabase,
    private readonly files: FileService,
    private readonly environment: ProbeEnvironmentService,
    private readonly python: TestBenchPythonService,
  ) {}

  async replaceRunArtifacts(
    runId: string,
    shots: string[],
    createdBy: string,
  ): Promise<number> {
    await this.db.delete(testArtifact).where(eq(testArtifact.runId, runId));
    let saved = 0;
    for (const shot of Array.from(new Set(shots))) {
      const localPath = this.python.resolveShotPath(shot);
      try {
        const buffer = await fs.readFile(localPath);
        const sha256 = createHash('sha256').update(buffer).digest('hex');
        const label = basename(localPath);
        let storage = 'local_tmp';
        let locator = localPath;
        try {
          const bucket = await this.files.getDefaultBucket();
          const uploaded = await this.files.from(bucket).upload(buffer, {
            fileName: `test-${runId}-${label}`,
            contentType: this.contentType(localPath),
          });
          storage = 'platform_file';
          locator = uploaded.filePath;
        } catch (error) {
          logger.warn(
            `截图上传平台存储失败，保留本地路径：${label}`,
            error instanceof Error ? error.message : String(error),
          );
        }
        await this.db.insert(testArtifact).values({
          runId,
          kind: 'screenshot',
          storage,
          locator,
          sizeBytes: buffer.byteLength,
          sha256,
          bootId: this.environment.bootId,
          label,
          createdBy,
        });
        saved += 1;
      } catch (error) {
        logger.warn(
          `读取截图失败：${localPath}`,
          error instanceof Error ? error.message : String(error),
        );
      }
    }
    return saved;
  }

  async uploadWorkerArtifact(input: {
    runId: string;
    label: string;
    contentType: string;
    buffer: Buffer;
    createdBy: string | null;
  }): Promise<TestArtifact> {
    if (input.buffer.byteLength > 700 * 1024) {
      throw new PayloadTooLargeException(
        '截图解码后超过 700KB，Worker 必须压缩或分片后再上传',
      );
    }
    const sha256 = createHash('sha256').update(input.buffer).digest('hex');
    await this.db
      .delete(testArtifact)
      .where(
        and(eq(testArtifact.runId, input.runId), eq(testArtifact.label, input.label)),
      );
    let storage = 'platform_file';
    let locator: string;
    try {
      const bucket = await this.files.getDefaultBucket();
      const uploaded = await this.files.from(bucket).upload(input.buffer, {
        fileName: `test-${input.runId}-${input.label}`,
        contentType: input.contentType,
      });
      locator = uploaded.filePath;
    } catch (error) {
      const inlineBytes = await this.batchInlineBytes(input.runId);
      if (inlineBytes + input.buffer.byteLength > MAX_BATCH_INLINE_BYTES) {
        throw new PayloadTooLargeException(
          '单批内联截图已超过 20MB，拒绝继续写入数据库',
        );
      }
      storage = 'inline';
      locator = input.buffer.toString('base64');
      logger.warn(
        `Worker 截图平台存储不可用，改存数据库内联证据：${input.label}`,
        error instanceof Error ? error.message : String(error),
      );
    }
    const [saved] = await this.db
      .insert(testArtifact)
      .values({
        runId: input.runId,
        kind: 'screenshot',
        storage,
        locator,
        sizeBytes: input.buffer.byteLength,
        sha256,
        bootId: this.environment.bootId,
        label: input.label,
        ...(input.createdBy ? { createdBy: input.createdBy } : {}),
      })
      .returning();
    return mapTestArtifact(saved);
  }

  async readFile(
    artifactId: string,
  ): Promise<{ buffer: Buffer; contentType: string; fileName: string }> {
    const [row] = await this.db
      .select()
      .from(testArtifact)
      .where(eq(testArtifact.id, artifactId))
      .limit(1);
    if (!row) {
      throw new NotFoundException('截图不存在');
    }
    if (row.archivedAt) {
      throw new GoneException('截图原文件已按冷数据策略归档');
    }
    if (row.sizeBytes > 8 * 1024 * 1024) {
      throw new BadRequestException('截图超过 8 MB，不在页面内预览');
    }
    if (row.storage === 'inline') {
      return {
        buffer: Buffer.from(row.locator, 'base64'),
        contentType: this.contentType(row.label),
        fileName: row.label,
      };
    }
    if (row.storage === 'platform_file') {
      const result = await this.files.download(row.locator);
      const buffer = Buffer.from(await result.content.arrayBuffer());
      return {
        buffer,
        contentType:
          result.metadata.metadata.mimeType || this.contentType(row.label),
        fileName: row.label,
      };
    }
    const buffer = await fs.readFile(row.locator);
    return {
      buffer,
      contentType: this.contentType(row.locator),
      fileName: row.label,
    };
  }

  private async batchInlineBytes(runId: string): Promise<number> {
    const [run] = await this.db
      .select({ batchId: testRun.batchId })
      .from(testRun)
      .where(eq(testRun.id, runId))
      .limit(1);
    if (!run) return 0;
    const [row] = await this.db
      .select({
        value: sql<number>`coalesce(sum(octet_length(${testArtifact.locator})), 0)`,
      })
      .from(testArtifact)
      .innerJoin(testRun, eq(testArtifact.runId, testRun.id))
      .where(
        and(
          eq(testRun.batchId, run.batchId),
          eq(testArtifact.storage, 'inline'),
        ),
      );
    return Number(row?.value ?? 0);
  }

  async listByRunIds(runIds: string[]): Promise<Map<string, TestArtifact[]>> {
    const grouped = new Map<string, TestArtifact[]>();
    if (runIds.length === 0) {
      return grouped;
    }
    const rows = await this.db
      .select()
      .from(testArtifact)
      .where(inArray(testArtifact.runId, runIds))
      .orderBy(desc(testArtifact.createdAt));
    for (const row of rows) {
      const list = grouped.get(row.runId) ?? [];
      list.push(mapTestArtifact(row));
      grouped.set(row.runId, list);
    }
    return grouped;
  }

  private contentType(path: string): string {
    const ext = extname(path).toLowerCase();
    if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
    if (ext === '.webp') return 'image/webp';
    return 'image/png';
  }
}
