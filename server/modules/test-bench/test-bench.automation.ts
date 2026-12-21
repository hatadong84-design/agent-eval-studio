import { Inject, Logger } from '@nestjs/common';
import { Automation, BindTrigger } from '@server/platform-core';
import {
  DRIZZLE_DATABASE,
  type PostgresJsDatabase,
} from '@server/platform-core';
import { desc } from 'drizzle-orm';
import { TEST_MVP_CASE_SEQS } from '@shared/api.interface';
import { testBatch } from '../../database/schema';
import { TestBenchAiReviewService } from './test-bench-ai-review.service';
import { TestBenchExecutorService } from './test-bench-executor.service';
import { TestBenchPlanService } from './test-bench-plan.service';
import { TestBenchService } from './test-bench.service';
import { TestBenchDataLifecycleService } from './test-bench-data-lifecycle.service';

@Automation()
export class TestBenchAutomation {
  private readonly logger = new Logger(TestBenchAutomation.name);

  constructor(
    private readonly service: TestBenchService,
    private readonly plans: TestBenchPlanService,
    private readonly executor: TestBenchExecutorService,
    private readonly aiReview: TestBenchAiReviewService,
    private readonly lifecycle: TestBenchDataLifecycleService,
    @Inject(DRIZZLE_DATABASE) private readonly db: PostgresJsDatabase,
  ) {}

  @BindTrigger('runtime_smoke')
  async runRuntimeSmoke(): Promise<void> {
    const [last] = await this.db
      .select({ createdBy: testBatch.createdBy })
      .from(testBatch)
      .orderBy(desc(testBatch.createdAt))
      .limit(1);
    if (!last?.createdBy) {
      throw new Error('运行态冒烟缺少可用的创建人，无法写入审计字段');
    }
    const { batchId } = await this.service.startBatch(
      {
        caseSeqs: [...TEST_MVP_CASE_SEQS],
        runType: 'dev_test',
      },
      last.createdBy,
      'runtime',
    );
    this.logger.log(`运行态冒烟批次已创建：${batchId}`);
  }

  @BindTrigger('test_data_archive')
  async archiveColdPayloads(): Promise<void> {
    if (process.env.TEST_ARCHIVE_CRON_ENABLED !== 'true') {
      this.logger.log('冷数据归档定时入口未启用，跳过');
      return;
    }
    const preview = await this.lifecycle.preview();
    if (preview.candidateBatchCount === 0) {
      this.logger.log('冷数据归档定时巡检：没有候选批次');
      return;
    }
    const result = await this.lifecycle.execute(
      preview.planHash,
      preview.policy.maxBatchesPerRun,
      null,
    );
    this.logger.log(
      `冷数据归档定时巡检完成：${result.processedBatchCount} 批，释放 ${result.releasedBytes} bytes`,
    );
  }

  @BindTrigger('test_plan_tick')
  async tickPlans(): Promise<void> {
    await this.plans.tickActive();
    const reviewed = await this.aiReview.reviewPendingAuto(10);
    this.logger.log(
      `长跑计划兜底推进完成；AI 补判 ${reviewed.reviewed} 条，失败 ${reviewed.failed} 条`,
    );
  }

  @BindTrigger('executor_watchdog')
  async watchdog(): Promise<void> {
    const envKey = this.executor.resolveEnvKey();
    if (!envKey) {
      this.logger.warn('执行端巡检跳过：未配置 TEST_EXECUTOR_ENV');
      return;
    }
    await this.service.ensureEffectiveMode();
    const previous = await this.executor.readHeartbeat(envKey);
    await this.service.reapStaleInlineBatches();
    const activeBatchId = await this.service.activeBatchId();
    let kernelPresent = this.executor.kernelPresent();
    let kernelVerified = previous?.lastCheckKernelVerified ?? false;
    let pythonVersion: string | null = previous?.pythonVersion ?? null;
    let error: string | null | undefined = undefined;
    let resumed = { resumed: 0, skipped: 0 };
    if (activeBatchId) {
      this.logger.log(
        `执行端巡检：有活跃批次 ${activeBatchId}，跳过预热与续跑`,
      );
    } else {
      const prewarm = await this.service.prewarmExecutor();
      kernelPresent = prewarm.kernelPresent;
      kernelVerified = prewarm.kernelVerified;
      pythonVersion = prewarm.pythonVersion;
      error = prewarm.error;
      resumed = await this.service.autoResumeInterrupted();
    }
    await this.executor.recordCheck({
      envKey,
      mode: this.executor.resolveMode(),
      activeBatchId,
      kernelPresent,
      kernelVerified,
      pythonVersion,
      error,
    });
    this.logger.log(
      `执行端巡检完成：内核 ${kernelVerified ? '实测可用' : '未通过'}，自动续跑 ${resumed.resumed} 条，跳过 ${resumed.skipped} 条`,
    );
  }
}
