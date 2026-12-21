import { Link } from 'react-router-dom';
import { Skeleton } from '@client/src/components/ui/skeleton';
import {
  useAiReviewStats,
  useExecutorHealth,
  useTestBatch,
} from '@client/src/hooks/use-test-bench';
import { formatTime, shortId } from '@client/src/lib/test-bench-format';
import {
  formatBatchModelBadge,
  TEST_BATCH_STATUS_LABELS,
  type TestBatch,
  type TestRunSummary,
} from '@shared/api.interface';
import PlanCreateDialog from './PlanCreateDialog';

const RING_COLORS = {
  success: '#2563EB',
  pass: '#16A34A',
  fail: '#F87171',
  na: '#94A3B8',
  runnerError: '#DC2626',
  coverage: '#2563EB',
} as const;

interface RingSegment {
  value: number;
  color: string;
}

interface DonutRingProps {
  segments: RingSegment[];
  total: number;
  centerTop: string;
  centerDenom?: string;
  centerCap?: string;
  largeCenter?: boolean;
  title?: string;
}

const RING_SIZE = 92;
const RING_STROKE = 8;
const RING_RADIUS = (RING_SIZE - RING_STROKE) / 2;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

const DonutRing = ({
  segments,
  total,
  centerTop,
  centerDenom,
  centerCap,
  largeCenter = false,
  title,
}: DonutRingProps) => {
  const safeTotal = Math.max(total, 0);
  const activeSegments = segments.filter((seg) => seg.value > 0);
  const gapPx = activeSegments.length > 1 ? 2.5 : 0;
  let offset = 0;

  return (
    <div
      className="relative h-[92px] w-[92px] shrink-0 justify-self-end"
      title={title}
    >
      <svg
        width={RING_SIZE}
        height={RING_SIZE}
        viewBox={`0 0 ${RING_SIZE} ${RING_SIZE}`}
        className="block h-[92px] w-[92px] -rotate-90"
        aria-hidden
      >
        <circle
          cx={RING_SIZE / 2}
          cy={RING_SIZE / 2}
          r={RING_RADIUS}
          fill="none"
          stroke="#F1F5F9"
          strokeWidth={RING_STROKE}
        />
        {safeTotal > 0
          ? activeSegments.map((seg, idx) => {
              const rawLen = (seg.value / safeTotal) * RING_CIRCUMFERENCE;
              const drawLen = Math.max(rawLen - gapPx, 0);
              const dashOffset = -offset;
              offset += rawLen;
              return (
                <circle
                  key={`${seg.color}-${idx}`}
                  cx={RING_SIZE / 2}
                  cy={RING_SIZE / 2}
                  r={RING_RADIUS}
                  fill="none"
                  stroke={seg.color}
                  strokeWidth={RING_STROKE}
                  strokeLinecap={activeSegments.length === 1 ? 'round' : 'butt'}
                  strokeDasharray={`${drawLen} ${RING_CIRCUMFERENCE - drawLen}`}
                  strokeDashoffset={dashOffset}
                  className="ring-progress"
                />
              );
            })
          : null}
      </svg>
      <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-[2px] text-center">
        <span
          className={`tnum leading-[1.15] font-semibold text-[#1E293B] ${
            largeCenter ? 'text-[15px]' : 'text-[15px]'
          }`}
        >
          {centerTop}
          {centerDenom ? (
            <small className="ml-[1px] text-[11px] font-medium text-[#64748B]">
              {centerDenom}
            </small>
          ) : null}
        </span>
        {centerCap ? (
          <span className="text-[11px] leading-none text-[#64748B]">
            {centerCap}
          </span>
        ) : null}
      </div>
    </div>
  );
};

const formatRateParts = (
  ratio: number | null,
): { num: string; unit: string } => {
  if (ratio === null || !Number.isFinite(ratio)) {
    return { num: '—', unit: '' };
  }
  return { num: (ratio * 100).toFixed(1), unit: '%' };
};

const computeMetrics = (batch: TestBatch, runs: TestRunSummary[]) => {
  const planned = Math.max(batch.total, runs.length);
  const executedRuns = runs.filter((run) =>
    ['completed', 'failed', 'stopped'].includes(run.status),
  );
  const executed = executedRuns.length || batch.completedCount + batch.failedCount;
  const failedRuns =
    runs.length > 0
      ? runs.filter((run) => run.status === 'failed').length
      : batch.failedCount;
  const answered =
    runs.length > 0
      ? runs.filter(
          (run) => run.status === 'completed' && run.answer.trim().length > 0,
        ).length
      : Math.max(0, batch.completedCount - batch.failedCount);

  let passCount = 0;
  let failCount = 0;
  let unsupportedCount = 0;
  let judgedCount = 0;
  let autoJudgedCount = 0;
  let aiJudgedCount = 0;

  for (const run of runs) {
    const j = run.judgment;
    if (!j || j.finalVerdict === 'not_judged') continue;
    judgedCount += 1;
    if (j.finalVerdict === 'pass') passCount += 1;
    else if (j.finalVerdict === 'fail') failCount += 1;
    else if (
      j.finalVerdict === 'unsupported' ||
      j.finalVerdict === 'not_applicable' ||
      j.finalVerdict === 'blocked_by_env'
    ) {
      unsupportedCount += 1;
    }

    if (j.finalSource === 'rule' || j.finalSource === 'fact') {
      autoJudgedCount += 1;
    } else if (j.finalSource === 'ai') {
      aiJudgedCount += 1;
    }
  }

  const decided = passCount + failCount;
  const autoAndAi = autoJudgedCount + aiJudgedCount;
  return {
    planned,
    executed,
    answered,
    failedRuns,
    passCount,
    failCount,
    unsupportedCount,
    decided,
    judgedCount,
    autoJudgedCount,
    aiJudgedCount,
    autoAndAi,
  };
};

interface OverviewRingsCardProps {
  batch: TestBatch | null;
  isLoadingBatches?: boolean;
}

const OverviewRingsCard = ({
  batch,
  isLoadingBatches = false,
}: OverviewRingsCardProps) => {
  const detailQuery = useTestBatch(batch?.id ?? null);
  const aiStats = useAiReviewStats();
  const executorHealth = useExecutorHealth();

  const detailBatch = detailQuery.data?.batch ?? batch;
  const runs = detailQuery.data?.runs ?? [];
  const metrics = detailBatch ? computeMetrics(detailBatch, runs) : null;
  const modelBadge = detailBatch
    ? formatBatchModelBadge(detailBatch.modelMeta)
    : null;

  const isLoading =
    isLoadingBatches ||
    (Boolean(batch) && detailQuery.isLoading && !detailQuery.data);

  const successRate = metrics
    ? formatRateParts(
        metrics.planned > 0 ? metrics.answered / metrics.planned : null,
      )
    : null;
  const passRate = metrics
    ? formatRateParts(
        metrics.decided > 0 ? metrics.passCount / metrics.decided : null,
      )
    : null;
  const coverageRate = metrics
    ? formatRateParts(
        metrics.judgedCount > 0 ? metrics.autoAndAi / metrics.judgedCount : null,
      )
    : null;

  return (
    <section
      id="progress-card"
      className="overflow-hidden rounded-[12px] border border-[#E2E8F0] bg-white px-6 py-4 shadow-[0_1px_2px_rgba(15,23,42,0.06)]"
    >
      {/* 标题栏：对齐原控制台 panel-head */}
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="m-0 text-[16px] font-semibold text-[#1E293B]">
            执行概况
          </h2>
          {detailBatch ? (
            <>
              <span className="inline-flex max-w-[260px] items-center truncate rounded-full bg-[#F1F5F9] px-[7px] py-[1px] text-[11px] leading-[18px] text-[#475569]">
                {detailBatch.batchLabel || `批次 ${shortId(detailBatch.id)}`}
              </span>
              {modelBadge ? (
                <span className="inline-flex max-w-[220px] items-center truncate rounded-full bg-[#F1F5F9] px-[7px] py-[1px] text-[11px] leading-[18px] text-[#475569]">
                  {modelBadge}
                </span>
              ) : null}
            </>
          ) : null}
        </div>
        {detailBatch ? (
          <span className="tnum text-[12px] text-[#64748B]">
            {formatTime(detailBatch.createdAt)}
            {detailBatch.finishedAt
              ? ` ～ ${formatTime(detailBatch.finishedAt)}`
              : ` ～ ${TEST_BATCH_STATUS_LABELS[detailBatch.status]}`}
          </span>
        ) : null}
      </div>

      {isLoading ? (
        <div className="grid gap-4 md:grid-cols-2">
          {Array.from({ length: 4 }).map((_, index) => (
            <div
              key={index}
              className="grid grid-cols-[minmax(0,1fr)_92px] items-center gap-5 rounded-[8px] border border-[#E2E8F0] bg-[#F8FAFC] px-5 py-[18px]"
            >
              <div className="space-y-2">
                <Skeleton className="h-3.5 w-20" />
                <Skeleton className="h-8 w-24" />
                <Skeleton className="h-3.5 w-36" />
              </div>
              <Skeleton className="h-[92px] w-[92px] rounded-full" />
            </div>
          ))}
        </div>
      ) : !detailBatch || !metrics ? (
        <div className="rounded-[8px] border border-dashed border-[#E2E8F0] bg-[#F8FAFC] px-5 py-8 text-center">
          <p className="text-[14px] text-[#64748B]">暂无执行批次</p>
          <p className="mt-1 text-[13px] text-[#94A3B8]">
            在上方点击「开始执行」或展开「模型与推理（可选）」发起多模型横评后，这里会实时呈现成功率、通过率与判定覆盖率。
          </p>
        </div>
      ) : (
        <div className="grid gap-4 md:grid-cols-2">
          {/* 1. 成功率 */}
          <Link
            to={`/batches/${detailBatch.id}`}
            className="grid grid-cols-[minmax(0,1fr)_92px] items-center gap-5 rounded-[8px] border border-[#E2E8F0] bg-[#F8FAFC] px-5 py-[18px] text-inherit no-underline transition-colors hover:bg-[#F1F5F9]"
          >
            <div className="min-w-0">
              <div className="text-[13px] text-[#64748B]">成功率</div>
              <div className="tnum mt-[2px] text-[32px] leading-[1.15] font-semibold text-[#1E293B]">
                {successRate?.num}
                {successRate?.unit ? (
                  <span className="ml-[2px] text-[0.6em] font-semibold">
                    {successRate.unit}
                  </span>
                ) : null}
              </div>
              <div className="tnum mt-[6px] text-[13px] leading-[1.45] text-[#64748B]">
                <div>
                  成功回答 {metrics.answered} / 计划 {metrics.planned}
                </div>
                <div>
                  执行 {metrics.executed} / {metrics.planned} · 运行失败{' '}
                  {metrics.failedRuns}
                </div>
              </div>
            </div>
            <DonutRing
              segments={[{ value: metrics.answered, color: RING_COLORS.success }]}
              total={metrics.planned}
              centerTop={String(metrics.answered)}
              centerDenom={`/${metrics.planned}`}
              title={`成功回答 ${metrics.answered} / 计划 ${metrics.planned}`}
            />
          </Link>

          {/* 2. 通过率 */}
          <Link
            to={`/batches/${detailBatch.id}`}
            className="grid grid-cols-[minmax(0,1fr)_92px] items-center gap-5 rounded-[8px] border border-[#E2E8F0] bg-[#F8FAFC] px-5 py-[18px] text-inherit no-underline transition-colors hover:bg-[#F1F5F9]"
          >
            <div className="min-w-0">
              <div className="text-[13px] text-[#64748B]">通过率</div>
              <div className="tnum mt-[2px] text-[32px] leading-[1.15] font-semibold text-[#1E293B]">
                {passRate?.num}
                {passRate?.unit ? (
                  <span className="ml-[2px] text-[0.6em] font-semibold">
                    {passRate.unit}
                  </span>
                ) : null}
              </div>
              <div className="tnum mt-[6px] text-[13px] leading-[1.45] text-[#64748B]">
                <span className="inline-flex items-center">
                  <span
                    className="mr-1 inline-block h-[6px] w-[6px] rounded-full"
                    style={{ background: RING_COLORS.pass }}
                    aria-hidden
                  />
                  {metrics.passCount} 通过
                </span>
                {' · '}
                <span className="inline-flex items-center">
                  <span
                    className="mr-1 inline-block h-[6px] w-[6px] rounded-full"
                    style={{ background: RING_COLORS.fail }}
                    aria-hidden
                  />
                  {metrics.failCount} 失败
                </span>
                {' · '}
                <span className="inline-flex items-center">
                  <span
                    className="mr-1 inline-block h-[6px] w-[6px] rounded-full"
                    style={{ background: RING_COLORS.na }}
                    aria-hidden
                  />
                  {metrics.unsupportedCount} 无法测试
                </span>
              </div>
            </div>
            <DonutRing
              segments={[
                { value: metrics.passCount, color: RING_COLORS.pass },
                { value: metrics.failCount, color: RING_COLORS.fail },
                { value: metrics.unsupportedCount, color: RING_COLORS.na },
              ]}
              total={metrics.passCount + metrics.failCount + metrics.unsupportedCount}
              centerTop={String(metrics.decided)}
              centerCap="计入通过率"
              largeCenter
              title={`通过率按 ${metrics.passCount} / ${metrics.decided} 计算；无法测试不参与分母`}
            />
          </Link>

          {/* 3. 运行失败 */}
          <Link
            to={`/batches/${detailBatch.id}`}
            className="grid grid-cols-[minmax(0,1fr)_92px] items-center gap-5 rounded-[8px] border border-[#E2E8F0] bg-[#F8FAFC] px-5 py-[18px] text-inherit no-underline transition-colors hover:bg-[#F1F5F9]"
          >
            <div className="min-w-0">
              <div className="text-[13px] text-[#64748B]">运行失败</div>
              <div
                className={`tnum mt-[2px] text-[32px] leading-[1.15] font-semibold ${
                  metrics.failedRuns > 0 ? 'text-[#DC2626]' : 'text-[#1E293B]'
                }`}
              >
                {metrics.failedRuns}
              </div>
              <div className="tnum mt-[6px] text-[13px] leading-[1.45] text-[#64748B]">
                {metrics.failedRuns} 条运行异常 · 已执行 {metrics.executed}
              </div>
            </div>
            <DonutRing
              segments={[
                { value: metrics.failedRuns, color: RING_COLORS.runnerError },
              ]}
              total={metrics.executed}
              centerTop={String(metrics.failedRuns)}
              centerDenom={`/${metrics.executed}`}
              title={`运行异常 ${metrics.failedRuns} / 已执行 ${metrics.executed}`}
            />
          </Link>

          {/* 4. 自动判定覆盖率 */}
          <Link
            to={`/batches/${detailBatch.id}`}
            className="grid grid-cols-[minmax(0,1fr)_92px] items-center gap-5 rounded-[8px] border border-[#E2E8F0] bg-[#F8FAFC] px-5 py-[18px] text-inherit no-underline transition-colors hover:bg-[#F1F5F9]"
          >
            <div className="min-w-0">
              <div className="text-[13px] text-[#64748B]">自动判定覆盖率</div>
              <div className="tnum mt-[2px] text-[32px] leading-[1.15] font-semibold text-[#1E293B]">
                {coverageRate?.num}
                {coverageRate?.unit ? (
                  <span className="ml-[2px] text-[0.6em] font-semibold">
                    {coverageRate.unit}
                  </span>
                ) : null}
              </div>
              <div className="tnum mt-[6px] text-[13px] leading-[1.45] text-[#64748B]">
                自动判定 {metrics.autoJudgedCount} · AI 判定{' '}
                {metrics.aiJudgedCount}
              </div>
            </div>
            <DonutRing
              segments={[
                { value: metrics.autoAndAi, color: RING_COLORS.coverage },
              ]}
              total={metrics.judgedCount}
              centerTop={String(metrics.autoAndAi)}
              centerDenom={`/${metrics.judgedCount}`}
              title={`自动+AI 判定 ${metrics.autoAndAi} / 已判定 ${metrics.judgedCount}`}
            />
          </Link>
        </div>
      )}

      {/* 底部脚注：对齐原控制台 .metric-foot */}
      <div className="-mx-6 -mb-4 mt-4 flex flex-wrap items-center justify-between gap-x-5 gap-y-2 border-t border-[#E2E8F0] px-6 pt-2 pb-3 text-[13px] text-[#64748B]">
        <div className="flex flex-wrap items-center gap-x-[18px] gap-y-1.5">
          {aiStats.data ? (
            <span className="tnum">
              AI 复核累计 {aiStats.data.reviewed} 条 · 一致率{' '}
              {Math.round(aiStats.data.agreementRate * 100)}%
            </span>
          ) : null}
          {executorHealth.data ? (
            <span>
              执行模式：
              {executorHealth.data.mode === 'worker' ? '外部 Worker' : '本地执行'}
            </span>
          ) : null}
          <PlanCreateDialog />
        </div>
        {detailBatch ? (
          <Link
            to="/results"
            className="whitespace-nowrap text-[13px] text-[#2563EB] hover:underline"
          >
            查看本批 {metrics?.planned ?? 0} 条运行结果 →
          </Link>
        ) : null}
      </div>
    </section>
  );
};

export default OverviewRingsCard;
