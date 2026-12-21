import { Module } from '@nestjs/common';
import { BrowserRuntimeModule } from '../browser-runtime/browser-runtime.module';
import { RuntimeEnvModule } from '../runtime-env/runtime-env.module';
import { TestBenchAiReviewService } from './test-bench-ai-review.service';
import { TestBenchArtifactService } from './test-bench-artifact.service';
import { TestBenchBaselineService } from './test-bench-baseline.service';
import { TestBenchBatchLabelService } from './test-bench-batch-label.service';
import { TestBenchBatchSummaryService } from './test-bench-batch-summary.service';
import { TestBenchBenchmarkController } from './test-bench-benchmark.controller';
import { TestBenchBenchmarkService } from './test-bench-benchmark.service';
import { TestBenchCaseGenerationService } from './test-bench-case-generation.service';
import { TestBenchCaseGroupController } from './test-bench-case-group.controller';
import { TestBenchCaseGroupService } from './test-bench-case-group.service';
import { TestBenchCaseQualityService } from './test-bench-case-quality.service';
import { TestBenchDataLifecycleController } from './test-bench-data-lifecycle.controller';
import { TestBenchDataLifecycleService } from './test-bench-data-lifecycle.service';
import { TestBenchExecutorService } from './test-bench-executor.service';
import { TestBenchGoldenController } from './test-bench-golden.controller';
import { TestBenchGoldenService } from './test-bench-golden.service';
import { TestBenchPlanController } from './test-bench-plan.controller';
import { TestBenchPlanService } from './test-bench-plan.service';
import { TestBenchPythonService } from './test-bench-python.service';
import { TestBenchRejudgeService } from './test-bench-rejudge.service';
import { TestBenchReportService } from './test-bench-report.service';
import { TestBenchResultService } from './test-bench-result.service';
import { TestBenchRunInsightService } from './test-bench-run-insight.service';
import { TestBenchRunnerService } from './test-bench-runner.service';
import { TestBenchSettingsService } from './test-bench-settings.service';
import { TestBenchVerifyOpenApiController } from './test-bench-verify.openapi.controller';
import { TestBenchWorkerController } from './test-bench-worker.controller';
import { TestBenchWorkerGuard } from './test-bench-worker.guard';
import { TestBenchWorkerOpenApiController } from './test-bench-worker.openapi.controller';
import { TestBenchWorkerService } from './test-bench-worker.service';
import { TestBenchWriteService } from './test-bench-write.service';
import { TestBenchAutomation } from './test-bench.automation';
import { TestBenchController } from './test-bench.controller';
import { TestBenchService } from './test-bench.service';
import { TestCaseClassifierService } from './test-case-classifier.service';
import { TestSiteLockService } from './test-site-lock.service';

@Module({
  imports: [RuntimeEnvModule, BrowserRuntimeModule],
  controllers: [
    TestBenchController,
    TestBenchBenchmarkController,
    TestBenchCaseGroupController,
    TestBenchDataLifecycleController,
    TestBenchPlanController,
    TestBenchGoldenController,
    TestBenchWorkerController,
    TestBenchWorkerOpenApiController,
    TestBenchVerifyOpenApiController,
  ],
  providers: [
    TestBenchService,
    TestBenchBenchmarkService,
    TestBenchCaseGroupService,
    TestBenchBatchLabelService,
    TestBenchPlanService,
    TestBenchGoldenService,
    TestBenchAiReviewService,
    TestBenchRunInsightService,
    TestBenchCaseQualityService,
    TestBenchDataLifecycleService,
    TestBenchCaseGenerationService,
    TestBenchBatchSummaryService,
    TestCaseClassifierService,
    TestBenchWorkerService,
    TestBenchWriteService,
    TestBenchWorkerGuard,
    TestBenchRunnerService,
    TestBenchResultService,
    TestBenchPythonService,
    TestBenchExecutorService,
    TestBenchArtifactService,
    TestBenchReportService,
    TestBenchRejudgeService,
    TestBenchSettingsService,
    TestBenchBaselineService,
    TestSiteLockService,
    TestBenchAutomation,
  ],
})
export class TestBenchModule {}
