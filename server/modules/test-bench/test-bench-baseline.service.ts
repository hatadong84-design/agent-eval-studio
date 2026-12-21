import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import {
  DRIZZLE_DATABASE,
  type PostgresJsDatabase,
} from '@server/platform-core';
import { and, desc, eq } from 'drizzle-orm';
import {
  testArtifact,
  testCase,
  testJudgment,
  testReadback,
  testRun,
} from '../../database/schema';
import type {
  TestBaselineCompareResponse,
  TestBaselineSummary,
  TestRunDetail,
} from '@shared/api.interface';
import {
  mapTestArtifact,
  mapTestJudgment,
  mapTestRunSummary,
  parseFactCheck,
  parseTelemetrySnapshot,
} from './test-bench.mapper';

const BASELINE_FILE = 'local_20261119.json';

@Injectable()
export class TestBenchBaselineService {
  constructor(
    @Inject(DRIZZLE_DATABASE) private readonly db: PostgresJsDatabase,
  ) {}

  list(): TestBaselineSummary[] {
    return [this.loadBaseline()];
  }

  async compare(
    id: string,
    runId?: string,
  ): Promise<TestBaselineCompareResponse> {
    const baseline = this.loadBaseline();
    if (baseline.id !== id) throw new NotFoundException('基线不存在');
    const [row] = runId
      ? await this.db
          .select({
            run: testRun,
            content: testCase.content,
            judgment: testJudgment,
          })
          .from(testRun)
          .leftJoin(testCase, eq(testRun.seq, testCase.seq))
          .leftJoin(testJudgment, eq(testRun.id, testJudgment.runId))
          .where(eq(testRun.id, runId))
          .limit(1)
      : await this.db
          .select({
            run: testRun,
            content: testCase.content,
            judgment: testJudgment,
          })
          .from(testRun)
          .leftJoin(testCase, eq(testRun.seq, testCase.seq))
          .leftJoin(testJudgment, eq(testRun.id, testJudgment.runId))
          .where(eq(testRun.seq, baseline.seq))
          .orderBy(desc(testRun.createdAt))
          .limit(1);
    if (!row) {
      return { baseline, cloudRun: null, rows: [] };
    }
    const metrics: Record<string, unknown> =
      typeof row.run.metrics === 'object' && row.run.metrics !== null
        ? (row.run.metrics as Record<string, unknown>)
        : {};
    const [artifacts, readbacks] = await Promise.all([
      this.db
        .select()
        .from(testArtifact)
        .where(eq(testArtifact.runId, row.run.id)),
      this.db
        .select()
        .from(testReadback)
        .where(
          and(
            eq(testReadback.batchId, row.run.batchId),
            eq(testReadback.seq, row.run.seq),
          ),
        ),
    ]);
    const summary = mapTestRunSummary(
      row.run,
      row.content ?? '',
      row.judgment ? mapTestJudgment(row.judgment, row.run.answer) : null,
      artifacts.length,
      readbacks[0]?.consistency ?? 'none',
    );
    const cloudRun: TestRunDetail = {
      ...summary,
      insight: null,
      shots: Array.isArray(row.run.shots)
        ? row.run.shots.filter((item): item is string => typeof item === 'string')
        : [],
      metrics: {
        loginReused: metrics.loginReused === true,
        contextSwitch: metrics.contextSwitch === true,
      },
      artifacts: artifacts.map(mapTestArtifact),
      readbacks: readbacks.map((item) => ({
        id: item.id,
        batchId: item.batchId,
        seq: item.seq,
        phase: item.phase,
        target: item.target,
        consistency: item.consistency,
        reason: item.reason,
        answer: item.answer,
        shots: Array.isArray(item.shots)
          ? item.shots.filter((shot): shot is string => typeof shot === 'string')
          : [],
        source: item.source,
        capturedAt: item.capturedAt.toISOString(),
        telemetry: parseTelemetrySnapshot(item.telemetry),
        factCheck: parseFactCheck(item.factCheck),
      })),
    };
    const cloudVerdict = summary.judgment?.finalVerdict ?? 'not_judged';
    const cloudRule = summary.judgment?.autoRule ?? '';
    const cloudShots = summary.evidence.screenshotCount;
    return {
      baseline,
      cloudRun,
      rows: [
        {
          key: 'status',
          label: '执行状态',
          baseline: baseline.status,
          cloud: summary.status,
          consistent: baseline.status === summary.status,
        },
        {
          key: 'verdict',
          label: '最终判定',
          baseline: baseline.verdict,
          cloud: cloudVerdict,
          consistent: baseline.verdict === cloudVerdict,
        },
        {
          key: 'rule',
          label: '自动规则',
          baseline: baseline.rule,
          cloud: cloudRule,
          consistent: baseline.rule === cloudRule,
        },
        {
          key: 'shots',
          label: '截图数量',
          baseline: String(baseline.shots.length),
          cloud: String(cloudShots),
          consistent: baseline.shots.length === cloudShots,
        },
        {
          key: 'answer',
          label: '回答要点',
          baseline: baseline.answer.slice(0, 160),
          cloud: summary.answer.slice(0, 160),
          consistent: null,
        },
      ],
    };
  }

  private loadBaseline(): TestBaselineSummary {
    const candidates = [
      join(__dirname, '../../assets/baselines', BASELINE_FILE),
      join(process.cwd(), 'server/assets/baselines', BASELINE_FILE),
    ];
    const path = candidates.find((candidate) => existsSync(candidate));
    if (!path) {
      throw new NotFoundException('本地基线文件未打包');
    }
    const raw = JSON.parse(readFileSync(path, 'utf8')) as TestBaselineSummary;
    return raw;
  }
}
